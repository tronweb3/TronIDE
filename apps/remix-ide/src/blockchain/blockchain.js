/*
 * Original work Copyright © 2018-2021 Remix Team
 * Licensed under the MIT License.
 *
 * Modifications Copyright © 2022 TronIDE
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import Web3 from 'web3'
import { toBuffer, addHexPrefix, BN } from 'ethereumjs-util'
import { waterfall } from 'async'
import { EventEmitter } from 'events'
import { ExecutionContext } from './execution-context'
import VMProvider from './providers/vm.js'
import InjectedProvider from './providers/injected.js'
import NodeProvider from './providers/node.js'
import { util, execution, EventManager, helpers } from '@remix-project/remix-lib'
const {
  guardPluginTransactionCommit,
  inheritExternalPluginTransaction,
  verifyPluginTransactionNetwork
} = require('./transaction-network-security')
const { txFormat, txExecution, typeConversion, txListener: Txlistener, TxRunner, TxRunnerWeb3, txHelper } = execution
const walletProviderAdapter = execution.walletProviderAdapter
const { txResultHelper: resultToRemixTx } = helpers
const { createRuntimeFacade } = execution.runtimeFacade

const { compilerSnapshot } = require('../app/tabs/runTab/model/recorded-compiler')
const { isWalletRejectedBeforeBroadcast, isCompatibilityRejectedBeforeBroadcast, isPreflightRejectedBeforeBroadcast } = require('../app/ui/transaction-status')
const { captureWorkspaceOutputId } = require('../app/lib/workspace-output-scopes')
const { bindTransactionAttempt } = require('../app/lib/transaction-attempt-context')

const { captureDeploymentRequest } = require('./deployment-operation-context')

const ZERO_BN = new BN('0', 10)
const NETWORK_STATUS_POLL_INTERVAL = 30000

class Blockchain {
  // NOTE: the config object will need to be refactored out in remix-lib
  constructor (config) {
    this.event = new EventManager()
    this.executionContext = new ExecutionContext()

    this.events = new EventEmitter()
    this.config = config
    const web3Runner = new TxRunnerWeb3({
      config: this.config,
      getProviderContextEpoch: () => this.executionContext.getProviderContextEpoch(),
      detectNetwork: (cb) => {
        this.executionContext.detectNetwork(cb)
      },
      isVM: () => { return this.executionContext.isVM() },
      personalMode: () => {
        return this.getProvider() === 'web3' ? this.config.get('settings/personal-mode') : false
      }
    }, _ => this.executionContext.web3(), _ => this.executionContext.currentblockGasLimit())
    this.txRunner = new TxRunner(web3Runner, { runAsync: true })

    this.executionContext.event.register('contextChanged', () => this.resetEnvironment({ preserveVmState: true }))

    this.networkcallid = 0
    this.networkStatus = { name: ' - ', id: ' - ' }
    this.setupEvents()
    this.setupProviders()
  }

  setupEvents () {
    this.executionContext.event.register('contextChanged', (context, silent) => {
      // Refresh the network status when the execution context changes. Cache invalidation is
      // delegated to executionContext, which preserves the rate-limit backoff so context
      // switching cannot be used to bypass throttling against a slow/offline/throttled endpoint.
      this.executionContext.invalidateNetworkDetectionCache()
      this.detectNetwork((error, network) => {
        this.networkStatus = { network, error }
        this.event.trigger('networkStatus', [this.networkStatus])
      })
      this.event.trigger('contextChanged', [context, silent])
    })

    this.executionContext.event.register('addProvider', (network) => {
      this.event.trigger('addProvider', [network])
    })

    this.executionContext.event.register('removeProvider', (name) => {
      this.event.trigger('removeProvider', [name])
    })

    if (this.networkStatusInterval) clearInterval(this.networkStatusInterval)
    this.networkStatusInterval = setInterval(() => {
      this._refreshNetworkStatus()
    }, NETWORK_STATUS_POLL_INTERVAL)

    this._refreshNetworkStatus()

    // A provider/environment switch must refresh the status IMMEDIATELY: the
    // pending-tx snapshot label is read from networkStatus, so the FIRST
    // transaction sent right after switching to Injected otherwise compares
    // the wallet's live network against the PREVIOUS provider's stale label
    // and false-positives "Wallet network changed" (30s poll gap). Until the
    // refresh completes the status is STALE — mark it, and the snapshot code
    // below omits the network for that window (the facade only compares when
    // both sides are known, matching its flaky-detection philosophy; the
    // account check, the fund-critical one, always stays on).
    this._networkSnapshotFresh = true
    this.executionContext.event.register('contextChanged', () => {
      this._networkSnapshotFresh = false
      this.executionContext.invalidateNetworkDetectionCache()
      const refreshed = this._refreshNetworkStatus()
      if (refreshed && typeof refreshed.finally === 'function') {
        refreshed.finally(() => { this._networkSnapshotFresh = true })
      } else {
        this._networkSnapshotFresh = true
      }
    })

    // WAL-NET-1: TronLink 4.9 gives no in-page event when the user switches
    // network in the wallet — but it does swap the provider's fullNode host.
    // Watch that synchronous string every second (no RPC) and refresh the
    // network status on change, instead of leaving the indicator and the
    // pending-tx snapshot stale for up to the 30s poll.
    if (typeof window !== 'undefined' && !this._injectedHostWatchInterval) {
      this._injectedHostWatchInterval = setInterval(() => {
        if (this.getProvider() !== 'injected') {
          this._lastInjectedHost = undefined
          return
        }
        const injected = walletProviderAdapter.getInjectedWalletProvider(window)
        const tronWeb = injected.tronWeb || this.executionContext.web3()
        const host = (tronWeb && tronWeb.fullNode && tronWeb.fullNode.host) || ''
        if (!host) return
        if (this._lastInjectedHost === undefined) {
          this._lastInjectedHost = host
          return
        }
        if (host === this._lastInjectedHost) return
        this._lastInjectedHost = host
        // Record the transition before refreshing. Even if the wallet returns
        // to the prior host before a transaction-status poll finishes, the
        // monotonic context epoch still proves that its RPC evidence crossed a
        // provider transition.
        this.executionContext.getProviderContextEpoch()
        this.executionContext.invalidateNetworkDetectionCache()
        this._refreshNetworkStatus()
      }, 1000)
    }
  }

  // detectNetwork is async; these callers are fire-and-forget on 1s/30s polls.
  // A throwing networkStatus listener (or a wallet that's locked/mid-update)
  // would otherwise reject the unawaited promise and surface in the runtime
  // error overlay as a phantom IDE P0. Swallow + log instead — a failed
  // background network refresh is benign.
  // Resolves once networkStatus has been updated (or the detect failed), so the
  // context-switch handler can flip _networkSnapshotFresh back on only when the
  // status truly reflects the new provider — not a tick too early.
  _refreshNetworkStatus () {
    return new Promise((resolve) => {
      let settled = false
      const done = () => { if (!settled) { settled = true; resolve() } }
      try {
        const ret = this.detectNetwork((error, network) => {
          this.networkStatus = { network, error }
          this.event.trigger('networkStatus', [this.networkStatus])
          done()
        })
        if (ret && typeof ret.catch === 'function') {
          ret.catch((e) => { console.warn('[blockchain] network status refresh failed:', e); done() })
        }
        // detectNetwork's callback is normally async; guard against a provider
        // that never calls back so the freshness flag can't latch off forever.
        setTimeout(done, 8000)
      } catch (e) {
        console.warn('[blockchain] network status refresh failed:', e)
        done()
      }
    })
  }

  getCurrentNetworkStatus () {
    return this.networkStatus
  }

  getProviderContextEpoch () {
    return this.executionContext.getProviderContextEpoch()
  }

  setupProviders () {
    this.providers = {}
    this.providers.vm = new VMProvider(this.executionContext)
    this.providers.injected = new InjectedProvider(this.executionContext)
    this.providers.web3 = new NodeProvider(this.executionContext, this.config)
  }

  getCurrentProvider () {
    const provider = this.getProvider()
    if (this.providers[provider]) return this.providers[provider]
    return this.providers.web3 // default to the common type of provider
  }

  /** Return the list of accounts */
  // note: the dual promise/callback is kept for now as it was before
  getAccounts (cb) {
    return new Promise((resolve, reject) => {
      this.getCurrentProvider().getAccounts((error, accounts) => {
        if (cb) {
          return cb(error, accounts)
        }
        if (error) {
          reject(error)
        }
        resolve(accounts)
      })
    })
  }

  // txMeta (optional): per-call overrides for the panel's value/TRC10 inputs —
  // { value, tokenId, tokenValue } in SUN / raw token units. Programmatic
  // callers (the AI tools) pass amounts here; UI flows omit it and keep
  // reading the Deploy & Run fields. Libraries deploy value-less either way.
  deployContractAndLibraries (selectedContract, args, contractMetadata, compilerContracts, callbacks, confirmationCb, txMeta) {
    const statusCb = bindTransactionAttempt(callbacks.statusCb)
    const execute = operation => {
      if (operation) txMeta = operation.meta
      const { continueCb, promptCb, finalCb } = callbacks
      let completed = false
      let librarySubmissionPossible = false
      let libraryFailureResult
      const finish = (error, contract, address, result) => {
        if (completed) return
        completed = true
        if (operation) ({ error, result } = operation.finish(error, result))
        // The runner's no-broadcast proof covers one transaction, not libraries
        // already submitted by this higher-level deployment operation.
        if (error && librarySubmissionPossible && result?.nothingSent === true) result = { ...result, priorTransactions: true }
        return finalCb(error, contract, address, result)
      }
      const constructor = operation ? operation.constructor : selectedContract.getConstructorInterface()
      try { operation?.beforeBuild() } catch (error) {
        return finish(error, undefined, undefined, { compatibilityRejected: true, broadcastStarted: false, nothingSent: true })
      }
      try {
        txFormat.buildData(selectedContract.name, selectedContract.object, compilerContracts, true, constructor, operation ? operation.args : args, (error, data) => {
          if (completed) return
          if (error) {
            statusCb(`creation of ${selectedContract.name} errored: ` + error)
            return finish(error, undefined, undefined, libraryFailureResult)
          }

          statusCb(`creation of ${selectedContract.name} pending...`)
          try {
            if (operation) operation.bind(data, true)
          } catch (error) { return finish(error, undefined, undefined, { compatibilityRejected: true, broadcastStarted: false, nothingSent: true }) }
          try { this.createContract(selectedContract, data, continueCb, promptCb, confirmationCb, finish, txMeta, statusCb) } catch (error) { finish(error) }
        }, statusCb, (data, runTxCallback) => {
          if (completed) return
          // called for libraries deployment
          if (data) {
            // Only the main constructor receives the captured payment.
            data.value = '0'
            data.tokenId = '0x0'
            data.tokenValue = '0x0'
            inheritExternalPluginTransaction(txMeta, data)
            data.cancelState = txMeta && txMeta.cancelState
            data.compatibilityApprovalExpiresAt = txMeta && txMeta.compatibilityApprovalExpiresAt
            if (data.data) data.data.compiler = compilerSnapshot(selectedContract.metadata)
          }
          try {
            if (operation) operation.bind(data.data, false)
          } catch (error) {
            libraryFailureResult = { compatibilityRejected: true, broadcastStarted: false, nothingSent: true }
            return runTxCallback(error, libraryFailureResult)
          }
          const prior = librarySubmissionPossible
          librarySubmissionPossible = true // a throwing runner cannot prove no submission
          let libraryCompleted = false
          try {
            this.runTx(data, confirmationCb, continueCb, promptCb, (error, result, ...rest) => {
              if (completed || libraryCompleted) return
              libraryCompleted = true
              const possible = !error || (!isWalletRejectedBeforeBroadcast(result) && !isCompatibilityRejectedBeforeBroadcast(result) && !isPreflightRejectedBeforeBroadcast(result))
              librarySubmissionPossible = prior || possible
              try { operation?.libraryResult(data.data, error, result, possible) } catch (failure) { error = failure }
              if (error) libraryFailureResult = result
              runTxCallback(error, result, ...rest)
            })
          } catch (error) {
            operation?.libraryResult(data.data, error, undefined, true)
            finish(error)
          }
        })
      } catch (error) { finish(error) }
    }
    if (!selectedContract.object?.evm?.bytecode?.object?.includes('_')) return execute(null)
    const rejected = error => {
      statusCb(`creation of ${selectedContract.name} errored: ${error.message || error}`)
      callbacks.finalCb(error, undefined, undefined, { compatibilityRejected: true, broadcastStarted: false, nothingSent: true })
    }
    try {
      const request = this.transactionContextAPI?.validateDeploymentCompatibility
        ? captureDeploymentRequest(this, selectedContract, args, compilerContracts, txMeta) : null
      return import(/* webpackChunkName: "library-deployment-operation" */ './deployment-operation.js')
        .then(async module => {
          txMeta = await module.captureDeploymentPayment(this, request?.meta || txMeta, () => request?.assertCurrent())
          return request ? module.prepareDeploymentOperation(this, txFormat, selectedContract, compilerContracts, { ...request, meta: txMeta }) : null
        })
        .then(execute, rejected)
    } catch (error) { rejected(error) }
  }

  deployContractWithLibrary (selectedContract, args, contractMetadata, compilerContracts, callbacks, confirmationCb, txMeta = null) {
    const { continueCb, promptCb, finalCb } = callbacks
    const statusCb = bindTransactionAttempt(callbacks.statusCb)
    let completed = false
    let executionStarted = false
    const finish = (error, contract, address, result) => {
      if (completed) return
      completed = true
      // Encoding/link validation has no transaction effects. Once createContract
      // starts, preserve the runner's evidence instead of guessing from errors.
      if (error && !executionStarted) result = { preflightRejected: true, broadcastStarted: false, nothingSent: true, ...result }
      return finalCb(error, contract, address, result)
    }
    try {
      const constructor = selectedContract.getConstructorInterface()
      txFormat.encodeConstructorCallAndLinkLibraries(selectedContract.object, args, constructor, contractMetadata.linkReferences, selectedContract.bytecodeLinkReferences, (error, data) => {
        if (completed || executionStarted) return
        if (error) {
          statusCb(`creation of ${selectedContract.name} errored: ` + (error.message ? error.message : error))
          return finish(error)
        }
        statusCb(`creation of ${selectedContract.name} pending...`)
        executionStarted = true
        this.createContract(selectedContract, data, continueCb, promptCb, confirmationCb, finish, txMeta, statusCb)
      })
    } catch (error) { finish(error) }
  }

  createContract (selectedContract, data, continueCb, promptCb, confirmationCb, finalCb, txMeta, statusCb) {
    if (data) {
      data.contractName = selectedContract.name
      data.linkReferences = selectedContract.bytecodeLinkReferences
      data.contractABI = selectedContract.abi
      data.compiler = compilerSnapshot(selectedContract.metadata)
      data.deployedBytecode = selectedContract.deployedBytecode
      data.creationSourceMap = selectedContract.object?.evm?.bytecode?.sourceMap
      data.runtimeSourceMap = selectedContract.object?.evm?.deployedBytecode?.sourceMap
    }

    const runArgs = { data: data, useCall: false, from: txMeta && txMeta.from, value: txMeta && txMeta.value, tokenId: txMeta && txMeta.tokenId, tokenValue: txMeta && txMeta.tokenValue, cancelState: txMeta && txMeta.cancelState, resourceEstimate: txMeta && txMeta.resourceEstimate, environmentFingerprint: txMeta && txMeta.environmentFingerprint }
    runArgs.compatibilityApprovalExpiresAt = txMeta && txMeta.compatibilityApprovalExpiresAt
    inheritExternalPluginTransaction(txMeta, runArgs)
    this.runTx(runArgs, confirmationCb, continueCb, promptCb,
      (error, txResult, address) => {
        if (error) {
          const message = `creation of ${selectedContract.name} errored: ${(error.message ? error.message : error)}`
          if (statusCb) statusCb(message, { phase: 'error', operation: `creation of ${selectedContract.name}`, error, txResult })
          return finalCb(message, undefined, undefined, txResult)
        }
        if (txResult.receipt.status === false || txResult.receipt.status === '0x0') {
          const message = `creation of ${selectedContract.name} errored: transaction execution failed`
          if (statusCb) statusCb(message, { phase: 'error', operation: `creation of ${selectedContract.name}`, txResult })
          return finalCb(message)
        }
        // Preserve the receipt/hash for programmatic callers. Existing UI
        // callbacks ignore the fourth argument; AI deploy needs it to resolve
        // the exact transaction instead of asking the model to guess.
        if (statusCb) statusCb(`creation of ${selectedContract.name} succeeded.`, { phase: 'success', operation: `creation of ${selectedContract.name}`, txResult, address })
        finalCb(null, selectedContract, address, txResult)
      }
    )
  }

  determineGasPrice (cb) {
    this.getCurrentProvider().getGasPrice((error, gasPrice) => {
      const warnMessage = ' Please fix this issue before sending any transaction. '
      if (error) {
        return cb('Unable to retrieve the current network gas price.' + warnMessage + error)
      }
      try {
        const gasPriceValue = gasPrice
        cb(null, gasPriceValue)
      } catch (e) {
        cb(warnMessage + e.message, null, false)
      }
    })
  }

  getInputs (funABI) {
    if (!funABI.inputs) {
      return ''
    }
    return txHelper.inputParametersDeclarationToString(funABI.inputs)
  }

  fromWei (value, doTypeConversion, unit) {
    if (doTypeConversion) {
      return Web3.utils.fromWei(typeConversion.toInt(value), unit || 'mwei')
    }
    return Web3.utils.fromWei(value.toString(10), unit || 'mwei')
  }

  toWei (value, unit) {
    return Web3.utils.toWei(value, unit || 'mwei')
  }

  calculateFee (gas, gasPrice, unit) {
    return Web3.utils.toBN(gas).mul(Web3.utils.toBN(Web3.utils.toWei(gasPrice.toString(10), unit || 'gwei')))
  }

  determineGasFees (tx) {
    const determineGasFeesCb = (gasPrice, cb) => {
      let txFeeText, priceStatus
      // TODO: this try catch feels like an anti pattern, can/should be
      // removed, but for now keeping the original logic
      try {
        const fee = this.calculateFee(tx.gas, gasPrice)
        txFeeText = ' ' + this.fromWei(fee, false, 'mwei') + ' Trx'
        priceStatus = true
      } catch (e) {
        txFeeText = ' Please fix this issue before sending any transaction. ' + e.message
        priceStatus = false
      }
      cb(txFeeText, priceStatus)
    }

    return determineGasFeesCb
  }

  changeExecutionContext (context, confirmCb, infoCb, cb) {
    return this.executionContext.executionContextChange(context, null, confirmCb, infoCb, cb)
  }

  setProviderFromEndpoint (target, context, cb) {
    return this.executionContext.setProviderFromEndpoint(target, context, cb)
  }

  detectNetwork (cb) {
    return this.executionContext.detectNetwork(cb)
  }

  getProvider () {
    return this.executionContext.getProvider()
  }

  /**
   * return the fork name applied to the current envionment
   * @return {String} - fork name
   */
  getCurrentFork () {
    return this.executionContext.getCurrentFork()
  }

  getCurrentVMProfile () {
    return this.executionContext.getCurrentVMProfile ? this.executionContext.getCurrentVMProfile() : 'fast'
  }

  async createVMSnapshot (label) {
    if (this.getProvider() !== 'vm') throw new Error('VM snapshots are only available in JavaScript VM (Tron).')
    return this.providers.vm.createSnapshot(label)
  }

  async listVMSnapshots () {
    // Saved local state remains readable/deletable while a wallet is selected.
    return this.providers.vm.listSnapshots()
  }

  async getVMSnapshot (id) {
    return this.providers.vm.getSnapshot(id)
  }

  async restoreVMSnapshot (snapshotOrId) {
    if (this.getProvider() !== 'vm') throw new Error('VM snapshots are only available in JavaScript VM (Tron).')
    return this.providers.vm.restoreSnapshot(snapshotOrId)
  }

  async importVMSnapshot (snapshot) {
    if (this.getProvider() !== 'vm') throw new Error('VM snapshots are only available in JavaScript VM (Tron).')
    return this.providers.vm.importSnapshot(snapshot)
  }

  deleteVMSnapshot (id) {
    return this.providers.vm.deleteSnapshot(id)
  }

  isWeb3Provider () {
    const isVM = this.getProvider() === 'vm'
    const isInjected = this.getProvider() === 'injected'
    return (!isVM && !isInjected)
  }

  isInjectedWeb3 () {
    return this.getProvider() === 'injected'
  }

  signMessage (message, account, passphrase, cb) {
    this.getCurrentProvider().signMessage(message, account, passphrase, cb)
  }

  web3 () {
    // @todo(https://github.com/ethereum/remix-project/issues/431)
    const isVM = this.getProvider() === 'vm'
    if (isVM) {
      return this.providers.vm.web3
    }
    return this.executionContext.web3()
  }

  getTxListener (opts) {
    opts.event = {
      // udapp: this.udapp.event
      udapp: this.event
    }
    const txlistener = new Txlistener(opts, this.executionContext)
    return txlistener
  }

  async getTokenBalance (address, tokenId) {
    if (!tokenId || String(tokenId) === '0') return ZERO_BN

    if (this.getProvider() === 'vm') {
      return await new Promise((resolve, reject) => {
        this.getCurrentProvider().getAccount(address, (error, account) => {
          if (error) return reject(error)
          resolve(execution.txIntegerUtils.extractTrc10Balance(account, tokenId))
        })
      })
    }

    const tronWeb = this.executionContext.web3()
    if (!tronWeb?.trx?.getAccount) {
      throw new Error('Current provider does not support TRC10 balance lookup')
    }

    const normalizedAddress = String(address).startsWith('0x') ? util.addressToBase58(address) : address
    // Bound the lookup so a dead/zombie injected bridge can't hang the TRC10
    // balance read forever; on timeout this throws a clear error to the caller.
    const account = await execution.walletProviderAdapter.withWalletTimeout(
      tronWeb.trx.getAccount(normalizedAddress),
      execution.walletProviderAdapter.WALLET_NODE_TIMEOUT_MS,
      execution.walletProviderAdapter.WALLET_ERROR_CODES.WALLET_REQUEST_TIMEOUT
    )
    return execution.txIntegerUtils.extractTrc10Balance(account, tokenId)
  }

  // txMeta (optional): { value, tokenId, tokenValue } — explicit amounts for
  // this call (AI tools). UI flows omit it: value/TRC10 then come from the
  // Deploy & Run panel fields as before.
  runOrCallContractMethod (contractName, contractAbi, funABI, contract, value, address, callType, lookupOnly, logMsg, logCallback, outputCb, confirmationCb, continueCb, promptCb, txMeta, completionCb) {
    logCallback = bindTransactionAttempt(logCallback)
    // contractsDetails is used to resolve libraries
    txFormat.buildData(contractName, contractAbi, {}, false, funABI, callType, (error, data) => {
      if (error) {
        return logCallback(`${logMsg} errored: ${error} `)
      }
      if (!lookupOnly) {
        logCallback(`${logMsg} pending ... `, { phase: 'pending', operation: logMsg })
      } else {
        logCallback(`${logMsg}`)
      }
      if (funABI.type === 'fallback') data.dataHex = value
      // The Recorder must not reconstruct a raw call from an empty argument
      // list. Preserve the bytes, including fallback data or trailing bytes.
      if (funABI.type === 'fallback' || (typeof callType === 'string' && callType.startsWith('raw:0x'))) data.rawCalldata = '0x' + String(data.dataHex || '').replace(/^0x/i, '')

      if (data) {
        data.contractName = contractName
        data.contractABI = contractAbi
        data.contract = contract
      }
      const useCall = funABI.stateMutability === 'view' || funABI.stateMutability === 'pure'
      const runArgs = { to: address, data, useCall, from: txMeta && txMeta.from, value: txMeta && txMeta.value, tokenId: txMeta && txMeta.tokenId, tokenValue: txMeta && txMeta.tokenValue, cancelState: txMeta && txMeta.cancelState, resourceEstimate: txMeta && txMeta.resourceEstimate, environmentFingerprint: txMeta && txMeta.environmentFingerprint }
      inheritExternalPluginTransaction(txMeta, runArgs)
      this.runTx(runArgs, confirmationCb, continueCb, promptCb, (error, txResult, _address, returnValue) => {
        if (error) {
          if (!lookupOnly && typeof completionCb === 'function') {
            try { completionCb(error, txResult, _address, returnValue) } catch (e) { console.warn('[blockchain] completion callback failed after transaction error', e) }
          }
          return logCallback(`${logMsg} errored: ${error} `, { phase: 'error', operation: logMsg, error, txResult })
        }
        if (lookupOnly) {
          outputCb(returnValue)
        } else if (typeof completionCb === 'function') {
          try { completionCb(null, txResult, _address, returnValue) } catch (e) { console.warn('[blockchain] completion callback failed after transaction success', e) }
        }
        if (!lookupOnly) logCallback(`${logMsg} succeeded.`, { phase: 'success', operation: logMsg, txResult })
      })
    },
    (msg) => {
      logCallback(msg)
    },
    (data, runTxCallback) => {
      // called for libraries deployment
      if (data) {
        inheritExternalPluginTransaction(txMeta, data)
        data.cancelState = txMeta && txMeta.cancelState
      }
      this.runTx(data, confirmationCb, runTxCallback, promptCb, () => {})
    })
  }

  context () {
    return (this.executionContext.isVM() ? 'memory' : 'blockchain')
  }

  // NOTE: the config is only needed because exectuionContext.init does
  // if config.get('settings/always-use-vm'), we can simplify this later
  resetAndInit (config, transactionContextAPI) {
    this.transactionContextAPI = transactionContextAPI
    this.executionContext.init(config)
    this.executionContext.stopListenOnLastBlock()
    this.executionContext.listenOnLastBlock()
    this.resetEnvironment()
  }

  addProvider (provider) {
    this.executionContext.addProvider(provider)
  }

  removeProvider (name) {
    this.executionContext.removeProvider(name)
  }

  // TODO : event should be triggered by Udapp instead of TxListener
  /** Listen on New Transaction. (Cannot be done inside constructor because txlistener doesn't exist yet) */
  startListening (txlistener) {
    txlistener.event.register('newTransaction', (tx, receipt) => {
      // Preserve the resolved receipt for downstream consumers such as the
      // TRON transaction journal. Forwarding only the transaction makes every
      // network entry look like an unknown result even after confirmation.
      this.events.emit('newTransaction', tx, receipt)
    })
  }

  resetEnvironment ({ preserveVmState = false } = {}) {
    const currentProvider = this.getCurrentProvider()
    currentProvider.resetEnvironment({
      preserveState: preserveVmState && currentProvider === this.providers.vm
    })
    // TODO: most params here can be refactored away in txRunner
    const web3Runner = new TxRunnerWeb3({
      config: this.config,
      getProviderContextEpoch: () => this.executionContext.getProviderContextEpoch(),
      detectNetwork: (cb) => {
        this.executionContext.detectNetwork(cb)
      },
      isVM: () => { return this.executionContext.isVM() },
      personalMode: () => {
        return this.getProvider() === 'web3' ? this.config.get('settings/personal-mode') : false
      }
    }, _ => this.executionContext.web3(), _ => this.executionContext.currentblockGasLimit())

    this.txRunner = new TxRunner(web3Runner, { runAsync: true })
    web3Runner.event.register('transactionBroadcasted', (txhash, tx) => {
      this.executionContext.detectNetwork((error, network) => {
        if (error || !network) return
        if (network.name === 'TRON') {
          return this.event.trigger('transactionBroadcasted', [txhash, network.id, tx])
        }
        this.event.trigger('transactionBroadcasted', [txhash, network.name, tx])
      })
    })
  }

  /**
   * Create a VM Account
   * @param {{privateKey: string, balance: string}} newAccount The new account to create
   */
  createVMAccount (newAccount) {
    if (this.getProvider() !== 'vm') {
      throw new Error('plugin API does not allow creating a new account through web3 connection. Only vm mode is allowed')
    }
    return this.providers.vm.createVMAccount(newAccount)
  }

  newAccount (_password, passwordPromptCb, cb) {
    return this.getCurrentProvider().newAccount(passwordPromptCb, cb)
  }

  /** Get the balance of an address, and convert wei to ether */
  getBalanceInEther (address, cb) {
    if (this.getProvider() === 'vm') {
      return this.getCurrentProvider().getBalanceInEther(util.addressToHex(address), cb)
    }

    this.getCurrentProvider().getBalanceInEther(address, cb)
  }

  pendingTransactionsCount () {
    if (!this.txRunner || !this.txRunner.pendingTxs) return 0
    return Object.keys(this.txRunner.pendingTxs).length
  }

  /**
   * This function send a tx only to javascript VM or testnet, will return an error for the mainnet
   * SHOULD BE TAKEN CAREFULLY!
   *
   * @param {Object} tx    - transaction.
   */
  sendTransaction (tx) {
    return new Promise((resolve, reject) => {
      const cancelState = this._bindReviewCancellation(tx?.cancelState)
      const transactionWorkspace = this.transactionContextAPI?.getReviewContext?.()?.workspace
      const workspaceOutputId = captureWorkspaceOutputId(transactionWorkspace)
      verifyPluginTransactionNetwork((callback) => this.executionContext.detectNetwork(callback)).then((verifiedNetwork) => {
        // Bind raw plugin transactions to the same freshly verified network
        // used by the allowlist. TxRunnerWeb3 rechecks this snapshot before
        // signing and again before broadcast, so a wallet switch after this
        // probe cannot silently establish a new (possibly mainnet) baseline.
        if (cancelState?.isCancelled?.()) throw new Error('Transaction stopped because Review mode or the workspace changed.')
        const guardedTx = {
          ...tx,
          cancelState,
          pendingTransactionSnapshot: {
            workspace: transactionWorkspace,
            workspaceOutputId,
            account: tx && tx.from,
            network: [verifiedNetwork.name, verifiedNetwork.id].filter(Boolean).join('/')
          }
        }
        this.txRunner.rawRun(
          guardedTx,
          (network, tx, gasEstimation, continueTxExecution, cancelCb) => { continueTxExecution() },
          (error, continueTxExecution, cancelCb) => { if (error) { reject(error) } else { continueTxExecution() } },
          (okCb, cancelCb) => { okCb() },
          async (error, result) => {
            if (error) return reject(error)
            try {
              const execResult = await this.web3().eth.getExecutionResultFromSimulator(result.transactionHash)
              resolve(resultToRemixTx(result, execResult))
            } catch (e) {
              reject(e)
            }
          }
        )
      }).catch(reject)
    })
  }

  _bindReviewCancellation (previous) {
    const read = this.transactionContextAPI?.getReviewContext
    if (typeof read !== 'function') return previous
    const fingerprint = state => JSON.stringify([state?.enabled, state?.provider, state?.workspace, state?.generation])
    const initial = read()
    if (initial?.enabled) throw new Error('Transaction blocked in Review mode. Use an editable copy or disable Review mode first.')
    const approved = fingerprint(initial)
    return {
      isCancelled: () => {
        try { return Boolean(previous?.isCancelled?.()) || fingerprint(read()) !== approved } catch (_) { return true }
      }
    }
  }

  runTx (args, confirmationCb, continueCb, promptCb, cb) {
    let transactionWorkspace
    let workspaceOutputId
    try {
      transactionWorkspace = this.transactionContextAPI?.getReviewContext?.()?.workspace
      workspaceOutputId = captureWorkspaceOutputId(transactionWorkspace)
      if (!args.useCall) args.cancelState = this._bindReviewCancellation(args.cancelState)
    } catch (error) { return cb(error, { preflightRejected: true, broadcastStarted: false, nothingSent: true }) }
    const self = this
    let runnerEntered = false
    // Catch only a stage's own synchronous preflight throw. Once it advances,
    // exceptions belong to downstream stages/callbacks and must not be swallowed.
    const preflightStage = task => (...values) => {
      const next = values.pop()
      let advanced = false
      const advance = (...result) => {
        if (advanced) return
        advanced = true
        return next(...result)
      }
      try { return task(...values, advance) } catch (error) {
        if (advanced) throw error
        return advance(error)
      }
    }
    let transactionIsVM
    let transactionWeb3
    waterfall([
      function validateDeploymentCompatibility (next) {
        if (args.to || args.useCall || !self.transactionContextAPI.validateDeploymentCompatibility) return next()
        // This stage precedes initiatingTransaction and runner/wallet entry.
        // Preserve that proof separately from the error string through both
        // direct deployment and library-link callbacks.
        const checked = error => error ? next(error, { compatibilityRejected: true, broadcastStarted: false, nothingSent: true }) : next()
        try {
          self.transactionContextAPI.validateDeploymentCompatibility(args.data, checked, args.cancelState, args.compatibilityApprovalExpiresAt)
        } catch (error) {
          checked(error)
        }
      },
      function getGasLimit (next) {
        if (args.gasLimit !== undefined && args.gasLimit !== null) {
          return next(null, args.gasLimit)
        }
        if (self.transactionContextAPI.getGasLimit) {
          return self.transactionContextAPI.getGasLimit((err, gasLimit) => {
            next(err, gasLimit)
          })
        }
        next(null, 400000000)
      },
      function queryValue (gasLimit, next) {
        // Zero is a meaningful recorded call value. A truthiness check would
        // silently replace it with the current RunTab setting during replay.
        if (args.value !== undefined && args.value !== null) {
          return next(null, args.value, gasLimit)
        }
        if (args.useCall || !self.transactionContextAPI.getValue) {
          return next(null, 0, gasLimit)
        }
        self.transactionContextAPI.getValue(function (err, value) {
          next(err, value, gasLimit)
        })
      },
      function getAccount (value, gasLimit, next) {
        if (args.from) {
          return next(null, args.from, value, gasLimit)
        }
        if (self.transactionContextAPI.getAddress) {
          return self.transactionContextAPI.getAddress(function (err, address) {
            next(err, address, value, gasLimit)
          })
        }
        self.getAccounts(function (err, accounts) {
          if (err) return next(err)
          const address = accounts[0]
          if (!address) return next('No accounts available')
          if (self.executionContext.isVM() && !self.providers.vm.RemixSimulatorProvider.Accounts.accounts[address]) {
            return next('Invalid account selected')
          }
          next(null, address, value, gasLimit)
        })
      },
      function getExtendValue (address, value, gasLimit, next) {
        if (self.transactionContextAPI.getExtendValue) {
          return self.transactionContextAPI.getExtendValue((err, res) => {
            next(err, address, value, gasLimit, res)
          }, { explicitPayment: args.tokenId !== undefined && args.tokenId !== null && args.tokenValue !== undefined && args.tokenValue !== null })
        }
        next(null, address, value, gasLimit, {})
      },
      function runTransaction (fromAddress, value, gasLimit, extend, next) {
        const tx = { to: args.to, data: args.data.dataHex, useCall: args.useCall, from: fromAddress, value: value, gasLimit: gasLimit, timestamp: args.data.timestamp, cancelState: args.cancelState }
        const payLoad = { compiler: args.data.compiler, funAbi: args.data.funAbi, funArgs: args.data.funArgs, rawCalldata: args.data.rawCalldata, rawConstructorArgs: args.data.rawConstructorArgs, contractBytecode: args.data.contractBytecode, contractName: args.data.contractName, contractABI: args.data.contractABI, linkReferences: args.data.linkReferences, recorderContextGeneration: args.data.recorderContextGeneration }
        payLoad.creationSourceMap = args.data.creationSourceMap
        payLoad.runtimeSourceMap = args.data.runtimeSourceMap
        payLoad.deployedBytecode = args.data.deployedBytecode
        if (!tx.timestamp) tx.timestamp = Date.now()

        Object.assign(tx, extend)
        Object.assign(payLoad, extend)
        // Explicit per-call TRC10 fields (AI tools) beat the panel's Extend
        // Values inputs — `extend` was assigned above, so re-apply the args.
        if (args.tokenId !== undefined && args.tokenId !== null) tx.tokenId = args.tokenId
        if (args.tokenValue !== undefined && args.tokenValue !== null) tx.tokenValue = args.tokenValue
        if (args.cancelState !== undefined && args.cancelState !== null) tx.cancelState = args.cancelState
        // Replay and explicit callers may provide fee/TRC10 metadata that
        // must take precedence over the mutable panel settings returned by
        // getExtendValue(). Keep the same values in the payload so Recorder
        // can reject late events from an old context.
        // Preserve the approved estimate and its context through the original
        // operation object used by the durable transaction-history listener.
        for (const field of ['feeLimit', 'callValue', 'tokenId', 'tokenValue', 'userFeePercentage', 'originEnergyLimit', 'permissionId', 'cancelState', 'resourceEstimate', 'environmentFingerprint']) {
          if (args[field] !== undefined && args[field] !== null) {
            tx[field] = args[field]
            payLoad[field] = args[field]
          }
        }
        const runtimeFacade = createRuntimeFacade({
          kind: 'tvm',
          environment: self.executionContext.isVM() ? 'vm' : 'injected',
          account: fromAddress,
          provider: self.executionContext.web3()
        })
        const runtimeValidation = runtimeFacade.validateTransaction({
          tokenId: tx.tokenId,
          tokenValue: tx.tokenValue,
          feeLimit: tx.feeLimit,
          callValue: tx.callValue || tx.value,
          from: tx.from,
          to: tx.to,
          data: tx.data
        })
        if (!runtimeValidation.ok) return next(runtimeValidation.errors[0])
        const commitTransaction = (verifiedNetwork) => {
          const networkName = (verifiedNetwork && verifiedNetwork.name) || self.networkStatus?.network?.name || self.networkStatus?.name || self.executionContext.getProvider()
          // A restricted plugin transaction uses the fresh commit-time probe as
          // its wallet snapshot baseline. The injected runner validates this
          // again before both signing and broadcast, closing a network-switch
          // race after the allowlist check.
          const snapshotNetworkLabel = verifiedNetwork
            ? [verifiedNetwork.name, verifiedNetwork.id].filter(Boolean).join('/')
            : (self._networkSnapshotFresh === false
              ? undefined // context just switched; the polled status is the OLD provider's
              : (self.networkStatus?.network
                ? [self.networkStatus.network.name, self.networkStatus.network.id].filter(Boolean).join('/')
                : networkName))
          tx.runtimeSummary = runtimeFacade.createTransactionSummary({
            tokenId: tx.tokenId,
            tokenValue: tx.tokenValue,
            feeLimit: tx.feeLimit || tx.gasLimit,
            callValue: tx.callValue || tx.value,
            from: tx.from,
            to: tx.to,
            data: tx.data,
            network: networkName
          })
          tx.pendingTransactionSnapshot = {
            ...runtimeFacade.createTransactionSnapshot({ from: tx.from, network: snapshotNetworkLabel }),
            workspace: transactionWorkspace,
            workspaceOutputId
          }
          tx.funAbi = args.data.funAbi
          tx.funArgs = args.data.funArgs
          tx.contractName = args.data.contractName
          tx.contractABI = args.data.contractABI

          // Completion belongs to the provider that actually submitted this
          // operation, even if the user switches environments before receipt.
          transactionIsVM = self.executionContext.isVM()
          transactionWeb3 = self.web3()
          let runnerCompleted = false
          const timestamp = tx.timestamp
          // Event listeners can be effectful too. From this point onward an
          // exception is uncertain unless the runner provides its own proof.
          runnerEntered = true
          self.event.trigger('initiatingTransaction', [timestamp, tx, payLoad])
          self.txRunner.rawRun(tx, confirmationCb, continueCb, promptCb,
            async (error, result) => {
              if (runnerCompleted) return
              runnerCompleted = true
              if (error) {
                // TRON runners surface on-chain reverts and wallet rejections as
                // ERRORS (txRunnerWeb3 rejects on txn.result === 'FAILED'), so a
                // silent return here starves every 'transactionExecuted' listener
                // of the outcome: the recorder could never stamp record.failed on
                // the injected path (reverted steps exported as live TronBox
                // migration code) and the AI write path waited its full timeout.
                // Announce the failure for transactions; calls keep the old
                // no-event behavior (their listeners never handled errors).
                if (!tx.useCall) {
                  self.event.trigger('transactionExecuted', [error, tx.from, tx.to, tx.data, tx.useCall, result, timestamp, payLoad, tx])
                }
                return next(error, result, tx)
              }

              if (transactionIsVM && tx.useCall) {
                try {
                  result.transactionHash = await transactionWeb3.eth.getHashFromTagBySimulator(timestamp)
                } catch (e) {
                  console.log('unable to retrieve back the "call" hash', e)
                }
              }
              if (result) {
                result.runtime = runtimeFacade.normalizeReceipt(result.receipt ? result.receipt : result)
              }
              const eventName = (tx.useCall ? 'callExecuted' : 'transactionExecuted')
              self.event.trigger(eventName, [error, tx.from, tx.to, tx.data, tx.useCall, result, timestamp, payLoad, tx])

              if (error && (typeof (error) !== 'string')) {
                if (error.message) error = error.message
                else {
                  try { error = 'error: ' + JSON.stringify(error) } catch (e) { error = 'error: [unserializable]' }
                }
              }
              next(error, result, tx)
            }
          )
        }

        guardPluginTransactionCommit(
          args,
          (callback) => self.executionContext.detectNetwork(callback),
          commitTransaction
        ).catch(next)
      }
    ].map(preflightStage),
    async (error, txResult, tx) => {
      if (error) {
        if (!runnerEntered && !args.useCall) {
          // Preserve any contrary receipt/hash/prior-effect evidence. Existing
          // strict consumers reject the proof if such evidence is present.
          txResult = { ...(txResult && typeof txResult === 'object' ? txResult : {}), preflightRejected: true, broadcastStarted: false, nothingSent: true }
        }
        return cb(error, txResult, tx)
      }

      /*
      value of txResult is inconsistent:
          - transact to contract:
            {"receipt": { ... }, "tx":{ ... }, "transactionHash":"0x7ba4c05075210fdbcf4e6660258379db5cc559e15703f9ac6f970a320c2dee09"}
          - call to contract:
            {"result":"0x0000000000000000000000000000000000000000000000000000000000000000","transactionHash":"0x5236a76152054a8aad0c7135bcc151f03bccb773be88fbf4823184e47fc76247"}
      */

      let execResult
      let returnValue = null
      try {
        if (transactionIsVM) {
          execResult = await transactionWeb3.eth.getExecutionResultFromSimulator(txResult.transactionHash)
          if (execResult) {
            returnValue = execResult.returnValue
            const vmError = txExecution.checkVMError(execResult, args.data.contractABI, args.data.contract)
            if (vmError.error) error = vmError.message
          }
        }
        if (!transactionIsVM && tx && tx.useCall) {
          returnValue = toBuffer(addHexPrefix(txResult.result))
        }
      } catch (processingError) {
        // Preserve a known receipt/hash and settle the caller; a rejected
        // simulator lookup must not become an unhandled promise or a retry.
        return cb(processingError, txResult, tx)
      }
      if (error) return cb(error, txResult, tx)

      let address = null
      if (txResult && txResult.receipt) {
        address = txResult.receipt.contractAddress
      }

      cb(error, txResult, address, returnValue)
    })
  }
}

module.exports = Blockchain
