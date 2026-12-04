/*
 * Original work Copyright © 2018-2021 Remix Team
 * Licensed under the Apache License, Version 2.0.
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

'use strict'
import { each } from 'async'
import { ethers } from 'ethers'
import { toBuffer, addHexPrefix } from 'ethereumjs-util'
import { EventManager } from '../eventManager'
import * as utils from '../util'
import { decodeResponse } from './txFormat'
import { receiptStatus, isSuccessfulReceipt } from './receipt-status'
import { resolveContract } from './contractResolver'
import { getFunction, getReceiveInterface, getConstructorInterface, tMakeFullTypeDefinition } from './txHelper'

function addExecutionCosts (txResult, tx, execResult) {
  if (txResult) {
    if (execResult) {
      tx.returnValue = execResult.returnValue
      const used = execResult.gasUsed ?? execResult.executionGasUsed
      if (used != null) tx.executionCost = used.toString(10)
    }
    if (txResult.receipt && txResult.receipt.gasUsed != null) tx.transactionCost = txResult.receipt.gasUsed.toString(10)
  }
}

/**
  * poll web3 each 2s if web3
  * listen on transaction executed event if VM
  * attention: blocks returned by the event `newBlock` have slightly different json properties whether web3 or the VM is used
  * trigger 'newBlock'
  *
  */
export class TxListener {
  event
  executionContext
  _resolvedTransactions
  _api
  _resolvedContracts
  _resolvedContractsEpoch
  _resolvedContractsSnapshot
  _transactionContractSnapshots: WeakMap<object, { contract: any; address: any }>
  _isListening: boolean
  _listenOnNetwork:boolean
  _loopId
  blocks
  lastBlock

  constructor (opt, executionContext) {
    this.event = new EventManager()
    // has a default for now for backwards compatability
    this.executionContext = executionContext
    this._api = opt.api
    this._resolvedTransactions = {}
    this._resolvedContracts = {}
    this._transactionContractSnapshots = new WeakMap()
    this._isListening = false
    this._listenOnNetwork = false
    this._loopId = null
    this.init()
    let contextGeneration = 0
    const operationContexts = new WeakMap()
    const contextEpoch = () => this.executionContext.getProviderContextEpoch?.()
    opt.event.udapp.register('initiatingTransaction', (_timestamp, transaction) => {
      if (transaction) {
        // A workspace transition clears the current compiler registry while
        // this transaction may still be waiting for its original receipt.
        let contracts = null
        try { contracts = this._api.contracts?.() || null } catch (_) {}
        operationContexts.set(transaction, {
          generation: contextGeneration,
          epoch: contextEpoch(),
          provider: this.executionContext.getProvider(),
          contracts,
          pendingTransactionSnapshot: transaction.pendingTransactionSnapshot && { ...transaction.pendingTransactionSnapshot }
        })
      }
    })
    const takeContext = transaction => {
      const context = transaction && operationContexts.get(transaction)
      if (transaction) operationContexts.delete(transaction)
      return context && {
        ...context,
        get stale () { return context.generation !== contextGeneration || context.epoch !== contextEpoch() }
      }
    }
    const emitKnownTransaction = (context, result, transaction = result?.tx) => {
      if (!transaction || !result?.receipt) return
      const tx = { ...transaction, pendingTransactionSnapshot: context?.pendingTransactionSnapshot || transaction.pendingTransactionSnapshot, envMode: context?.provider || this.executionContext.getProvider(), status: result.receipt.status }
      addExecutionCosts(result, tx, null)
      this.event.trigger('newTransaction', [tx, result.receipt, context?.contracts])
    }
    this.executionContext.event.register('contextChanged', (context) => {
      contextGeneration++
      this._resolvedContracts = {}
      if (this._isListening) {
        this.stopListening()
        this.startListening()
      }
    })

    opt.event.udapp.register('callExecuted', async (error, from, to, data, lookupOnly, txResult, _timestamp, _payload, transaction) => {
      const context = takeContext(transaction)
      if (context?.stale) return
      if (error) return
      // we go for that case if
      // in VM mode
      // in web3 mode && listen remix txs only
      if (!this._isListening) return // we don't listen
      if (this._loopId && this.executionContext.getProvider() !== 'vm') return // we seems to already listen on a "web3" network

      let returnValue
      let execResult
      if (this.executionContext.isVM()) {
        try {
          execResult = await this.executionContext.web3().eth.getExecutionResultFromSimulator(txResult.transactionHash)
        } catch (error) { return console.log(error) }
        if (context?.stale) return
        returnValue = execResult.returnValue
      } else {
        returnValue = toBuffer(addHexPrefix(txResult.result))
      }
      const call = {
        from: from,
        to: to,
        input: data,
        hash: txResult.transactionHash ? txResult.transactionHash : 'call' + (from || '') + to + data,
        isCall: true,
        pendingTransactionSnapshot: context?.pendingTransactionSnapshot,
        returnValue,
        envMode: this.executionContext.getProvider()
      }

      addExecutionCosts(txResult, call, execResult)
      // A read-only call need not have a mined receipt. The simulator may
      // return revert data without raising an RPC error.
      const receipt = execResult?.exceptionError ? { status: false } : txResult.receipt
      this._resolveTx(call, receipt, (error, resolvedData) => {
        if (!error) {
          this.event.trigger('newCall', [call, context?.contracts])
        }
      }, context?.contracts)
    })

    opt.event.udapp.register('transactionExecuted', (error, from, to, data, lookupOnly, txResult, _timestamp, _payload, transaction) => {
      const context = takeContext(transaction)
      // A mined TRON transaction can fail on-chain while still carrying the
      // exact tx and receipt needed by the terminal. Ignore pre-broadcast
      // failures, but retain mined failures so users can inspect them instead
      // of seeing the transaction disappear after signing.
      if (error && (!txResult || !txResult.tx || !txResult.receipt)) return
      if (lookupOnly) return
      // we go for that case if
      // in VM mode
      // in web3 mode && listen remix txs only
      if (!this._isListening) return // we don't listen
      if (context?.stale) {
        // Keep mined evidence without resolving it against a new environment.
        emitKnownTransaction(context, txResult)
        return
      }
      if (this._loopId && this.executionContext.getProvider() !== 'vm') return // we seems to already listen on a "web3" network
      if (!this.executionContext.isVM()) {
        const { tx } = txResult
        tx.pendingTransactionSnapshot = context?.pendingTransactionSnapshot || tx.pendingTransactionSnapshot
        addExecutionCosts(txResult, tx, null)
        tx.envMode = this.executionContext.getProvider()
        tx.status = txResult.receipt.status // 0x0 or 0x1
        this._resolve([tx], () => {
        }, context?.contracts)
        return
      }

      const transactionWeb3 = this.executionContext.web3()
      transactionWeb3.eth.getTransaction(txResult.transactionHash, async (error, tx) => {
        if (error) return console.log(error)
        tx.pendingTransactionSnapshot = context?.pendingTransactionSnapshot || tx.pendingTransactionSnapshot
        if (context?.stale) return emitKnownTransaction(context, txResult, tx)

        let execResult
        try {
          execResult = await transactionWeb3.eth.getExecutionResultFromSimulator(txResult.transactionHash)
        } catch (error) {
          console.log(error)
          return emitKnownTransaction(context, txResult, tx)
        }
        if (context?.stale) return emitKnownTransaction(context, txResult, tx)

        addExecutionCosts(txResult, tx, execResult)
        tx.envMode = this.executionContext.getProvider()
        tx.status = txResult.receipt.status // 0x0 or 0x1
        this._resolve([tx], () => {
        }, context?.contracts)
      })
    })
  }

  /**
    * define if txlistener should listen on the network or if only tx created from remix are managed
    *
    * @param {Bool} type - true if listen on the network
    */
  setListenOnNetwork (listenOnNetwork) {
    this._listenOnNetwork = listenOnNetwork
    if (this._loopId) {
      clearInterval(this._loopId)
    }
    if (this._listenOnNetwork) {
      this._startListenOnNetwork()
    }
  }

  /**
    * reset recorded transactions
    */
  init () {
    this.blocks = []
    this.lastBlock = null
  }

  /**
    * start listening for incoming transactions
    *
    * @param {String} type - type/name of the provider to add
    * @param {Object} obj  - provider
    */
  startListening () {
    this.init()
    this._isListening = true
    if (this._listenOnNetwork && this.executionContext.getProvider() !== 'vm') {
      this._startListenOnNetwork()
    }
  }

  /**
    * stop listening for incoming transactions. do not reset the recorded pool.
    *
    * @param {String} type - type/name of the provider to add
    * @param {Object} obj  - provider
    */
  stopListening () {
    if (this._loopId) {
      clearInterval(this._loopId)
    }
    this._loopId = null
    this._isListening = false
  }

  _startListenOnNetwork () {
    this._loopId = setInterval(() => {
      const currentLoopId = this._loopId
      this.executionContext.web3().eth.getBlockNumber((error, blockNumber) => {
        if (this._loopId === null) return
        if (error) return console.log(error)
        if (currentLoopId === this._loopId && (!this.lastBlock || blockNumber > this.lastBlock)) {
          if (!this.lastBlock) this.lastBlock = blockNumber - 1
          let current = this.lastBlock + 1
          this.lastBlock = blockNumber
          while (blockNumber >= current) {
            try {
              this._manageBlock(current)
            } catch (e) {
              console.log(e)
            }
            current++
          }
        }
      })
    }, 2000)
  }

  _manageBlock (blockNumber) {
    this.executionContext.web3().eth.getBlock(blockNumber, true, (error, result) => {
      if (!error) {
        this._newBlock(Object.assign({ type: 'web3' }, result))
      }
    })
  }

  /**
    * try to resolve the contract name from the given @arg address
    *
    * @param {String} address - contract address to resolve
    * @return {String} - contract name
    */
  resolvedContract (address) {
    try {
      const key = utils.addressToHex(address)
      const contract = key && this._contractCache()[key]
      if (contract) return contract.name
    } catch (_) { /* An unknown address has no resolved contract. */ }
    return null
  }

  _contractCache () {
    const epoch = this.executionContext?.getProviderContextEpoch?.()
    const snapshot = this.executionContext?.isVM?.() ? this.executionContext.web3().currentProvider?.snapshotRevision : undefined
    if (epoch !== this._resolvedContractsEpoch || snapshot !== this._resolvedContractsSnapshot) {
      this._resolvedContracts = {}
      this._resolvedContractsEpoch = epoch
      this._resolvedContractsSnapshot = snapshot
    }
    return this._resolvedContracts
  }

  /**
    * try to resolve the transaction from the given @arg txHash
    *
    * @param {String} txHash - contract address to resolve
    * @return {String} - contract name
    */
  resolvedTransaction (txHash) {
    return this._resolvedTransactions[txHash]
  }

  // Bind emitter identity to the original transaction, not the address cache
  // of whichever provider happens to be current when a late receipt arrives.
  resolvedTransactionContract (tx, address) {
    try {
      const snapshot = this._transactionContractSnapshots?.get(tx)
      const key = utils.addressToHex(address)
      if (key && snapshot && key === utils.addressToHex(snapshot.address)) return snapshot.contract
    } catch (_) { /* Unknown/invalid emitters remain raw unless unambiguous. */ }
    return null
  }

  _newBlock (block) {
    this.blocks.push(block)
    this._resolve(block.transactions, () => {
      this.event.trigger('newBlock', [block])
    })
  }

  _resolve (transactions, callback, compilerContracts?) {
    each(transactions, (tx, cb) => {
      this._api.resolveReceipt(tx, (error, receipt) => {
        if (error) return cb(error)
        this._resolveTx(tx, receipt, (error, resolvedData) => {
          if (error) cb(error)
          if (resolvedData) {
            this.event.trigger('txResolved', [tx, receipt, resolvedData])
          }
          this.event.trigger('newTransaction', [tx, receipt, compilerContracts])
          cb()
        }, compilerContracts)
      })
    }, () => {
      callback()
    })
  }

  _resolveTx (tx, receipt, cb, compilerContracts?) {
    const contracts = compilerContracts === undefined ? this._api.contracts() : compilerContracts
    if (!contracts) return cb()
    // Capture the table for this operation. A late RPC can still decode its
    // original transaction, but must not populate a replacement context's cache.
    const resolvedContracts = this._contractCache()
    let fun
    let contract
    if (!tx.to || tx.to === '0x0') { // testrpc returns 0x0 in that case
      // contract creation / resolve using the creation bytes code
      // if web3: we have to call getTransactionReceipt to get the created address
      // if VM: created address already included
      const code = tx.input
      contract = this._tryResolveContract(code, contracts, true)
      if (contract) {
        const address = receipt?.contractAddress
        // Failed/partial creation receipts may have no valid created address.
        // Still decode their input, but do not manufacture an address cache hit.
        try {
          const key = utils.addressToHex(address)
          if (key) resolvedContracts[key] = contract
        } catch (_) {}
        fun = this._resolveFunction(contract, tx, true, receipt)
        if (this._resolvedTransactions[tx.hash]) {
          this._resolvedTransactions[tx.hash].contractAddress = address
        }
        this._transactionContractSnapshots.set(tx, { contract, address })
        return cb(null, { to: null, contractName: contract.name, function: fun, creationAddress: address })
      }
      return cb()
    } else {
      // first check known contract, resolve against the `runtimeBytecode` if not known
      const to = utils.addressToHex(tx.to)
      contract = resolvedContracts[to]
      if (!contract) {
        if (!this.executionContext.isVM()) {
          return this.executionContext
            .web3()
            .fullNode.request('wallet/getcontractinfo', {
              value: to.replace(/^0x/, '41')
            })
            .then(result => {
              if (result.runtimecode) {
                const contract = this._tryResolveContract(
                  result.runtimecode,
                  contracts,
                  false
                )
                if (contract) {
                  resolvedContracts[to] = contract
                  const fun = this._resolveFunction(contract, tx, false, receipt)
                  return cb(null, {
                    to: tx.to,
                    contractName: contract.name,
                    function: fun
                  })
                }
              }
              return cb()
            })
            .catch(err => cb(err))
        }

        this.executionContext.web3().eth.getCode(tx.to, (error, code) => {
          if (error) return cb(error)
          if (code) {
            const contract = this._tryResolveContract(code, contracts, false)
            if (contract) {
              resolvedContracts[to] = contract
              const fun = this._resolveFunction(contract, tx, false, receipt)
              return cb(null, { to: tx.to, contractName: contract.name, function: fun })
            }
          }
          return cb()
        })
        return
      }
      if (contract) {
        fun = this._resolveFunction(contract, tx, false, receipt)
        return cb(null, { to: tx.to, contractName: contract.name, function: fun })
      }
      return cb()
    }
  }

  _resolveFunction (contract, tx, isCtor, receipt) {
    if (!contract) {
      console.log('txListener: cannot resolve contract - contract is null')
      return
    }
    if (!this._transactionContractSnapshots) this._transactionContractSnapshots = new WeakMap()
    this._transactionContractSnapshots.set(tx, { contract, address: isCtor ? null : tx.to })
    const abi = contract.object.abi
    const inputData = tx.input.replace('0x', '')
    if (!isCtor) {
      const methodIdentifiers = contract.object.evm.methodIdentifiers
      for (const fn in methodIdentifiers) {
        if (methodIdentifiers[fn] === inputData.substring(0, 8)) {
          const fnabi = getFunction(abi, fn)
          this._resolvedTransactions[tx.hash] = {
            contractName: contract.name,
            to: tx.to,
            fn: fn,
            params: this._decodeInputParams(inputData.substring(8), fnabi)
          }
          // Revert bytes are diagnostics, not ABI return values. Keep the raw
          // buffer and decoded input; never infer the outcome from a selector.
          const status = receiptStatus(receipt)
          if (tx.returnValue && (isSuccessfulReceipt(status) || (tx.isCall && status == null))) {
            this._resolvedTransactions[tx.hash].decodedReturnValue = decodeResponse(tx.returnValue, fnabi)
          }
          return this._resolvedTransactions[tx.hash]
        }
      }
      // receive function
      if (!inputData && getReceiveInterface(abi)) {
        this._resolvedTransactions[tx.hash] = {
          contractName: contract.name,
          to: tx.to,
          fn: '(receive)',
          params: null
        }
      } else {
        // fallback function
        this._resolvedTransactions[tx.hash] = {
          contractName: contract.name,
          to: tx.to,
          fn: '(fallback)',
          params: null
        }
      }
    } else {
      const bytecode = contract.object.evm.bytecode.object
      let params = null
      if (bytecode && bytecode.length) {
        params = this._decodeInputParams(inputData.substring(bytecode.length), getConstructorInterface(abi))
      }
      this._resolvedTransactions[tx.hash] = {
        contractName: contract.name,
        to: null,
        fn: '(constructor)',
        params: params
      }
    }
    return this._resolvedTransactions[tx.hash]
  }

  _tryResolveContract (codeToResolve, compiledContracts, isCreation) {
    return resolveContract(codeToResolve, compiledContracts, isCreation)
  }

  _decodeInputParams (data, abi) {
    data = toBuffer(addHexPrefix(data))
    if (!data.length) data = new Uint8Array(32 * abi.inputs.length) // ensuring the data is at least filled by 0 cause `AbiCoder` throws if there's not engouh data

    const inputTypes = []
    for (let i = 0; i < abi.inputs.length; i++) {
      const type = abi.inputs[i].type
      inputTypes.push(type.indexOf('tuple') === 0 ? tMakeFullTypeDefinition(abi.inputs[i]) : type)
    }

    utils.tConvertTypes(inputTypes)

    const abiCoder = new ethers.utils.AbiCoder()
    const decoded = abiCoder.decode(inputTypes, data)
    const ret = {}
    for (var k in abi.inputs) {
      ret[abi.inputs[k].type + ' ' + abi.inputs[k].name] = abi.inputs[k].type == 'address' ? utils?.addressToBase58(decoded[k]) : decoded[k]
    }
    return ret
  }
}
