'use strict'
import tape from 'tape'
import { TxRunner } from '../src/execution/txRunner'
import { isFinalTronTransactionInfo, tronReceiptFee, TxRunnerWeb3, withTxLookupTimeout } from '../src/execution/txRunnerWeb3'
import { buildTronDeploymentOptions, validateTronDeploymentMetadata } from '../src/execution/tron-deployment-validation'
import { WALLET_ERROR_CODES, withWalletTimeout } from '../src/execution/walletProviderAdapter'
import { CALLDATA_ACCOUNT, CALLDATA_CONTRACT, createCalldataFixture } from './fixtures/tron-calldata'
const FakeTimers = require('@sinonjs/fake-timers')

type TronRunResult = {
  error: any
  result: any
}

function createTronRunnerWithStub (tronWebOverrides, argsOverrides = {}, apiOverrides = {}, runnerOverrides = {}) {
  // Destructure first so overrides for top-level keys (defaultAddress, etc.) win without
  // clobbering the merged transactionBuilder/trx defaults below.
  const {
    transactionBuilder: tbOverride = {},
    trx: trxOverride = {},
    defaultAddress: defaultAddressOverride,
    ...restOverrides
  } = tronWebOverrides

  const tronWeb = {
    ...restOverrides,
    transactionBuilder: {
      triggerSmartContract: async () => ({
        result: { result: true }
      }),
      createSmartContract: async () => ({
        result: true,
        transaction: {}
      }),
      ...tbOverride
    },
    trx: {
      sign: async () => ({}),
      sendRawTransaction: async () => ({
        result: true,
        transaction: { txID: '0x123' }
      }),
      getUnconfirmedTransactionInfo: async () => ({
        id: '0x123',
        result: 'SUCCESS',
        blockNumber: 1,
        fee: 1,
        contract_address: '41' + '0'.repeat(40)
      }),
      ...trxOverride
    },
    fullNode: { host: 'https://nile.trongrid.io' },
    defaultAddress: defaultAddressOverride !== undefined
      ? defaultAddressOverride
      : { base58: 'TFromAddress' }
  }
  tronWeb.trx.tronWeb = tronWeb

  const api = {
    isVM: () => false,
    detectNetwork: (callback) => callback(null, { name: 'TRON', id: 'nile' }),
    ...apiOverrides
  }
  const getTronWeb = (runnerOverrides as any).getTronWeb
    ? () => (runnerOverrides as any).getTronWeb(tronWeb)
    : () => tronWeb as any
  const runner = new TxRunnerWeb3(api, getTronWeb, () => 0)
  const args = {
    from: 'TFromAddress',
    to: 'TContractAddress',
    data: '0x',
    value: '0',
    tokenId: '0x0',
    tokenValue: '0x0',
    gasLimit: '0x1',
    useCall: false,
    pendingTransactionSnapshot: { account: 'TFromAddress', network: 'TRON/nile' },
    ...argsOverrides
  }

  return { runner, args, tronWeb }
}

function runInTronWithStub (tronWebOverrides, argsOverrides = {}, apiOverrides = {}, runnerOverrides = {}): Promise<TronRunResult> {
  const { runner, args } = createTronRunnerWithStub(tronWebOverrides, argsOverrides, apiOverrides, runnerOverrides)

  return new Promise<TronRunResult>((resolve) => {
    runner.runInTron(
      args,
      null,
      (_err, continueCb) => continueCb(),
      null,
      (error, result) => resolve({ error, result })
    )
  })
}

tape('txRunnerWeb3 preserves calldata through the installed TronWeb SDK', function (t) {
  const { utils } = require('ethers')
  const typedCases = [
    { name: 'set', type: 'function', stateMutability: 'nonpayable', inputs: [{ name: 'x', type: 'uint256' }] },
    { name: 'set', type: 'function', stateMutability: 'nonpayable', inputs: [{ name: 'x', type: 'uint256' }, { name: 'y', type: 'bool' }] },
    { name: 'setTuple', type: 'function', stateMutability: 'nonpayable', inputs: [{ name: 'x', type: 'tuple', components: [{ name: 'n', type: 'uint256' }, { name: 'ok', type: 'bool' }] }] }
  ]
  const cases = [
    ...['0x11223344aabbccdd', 'aabbccdd00112233', '0xaabb', '0x', ''].map(data => ({
      name: `fallback ${data || '(empty)'}`, data, funAbi: { type: 'fallback', stateMutability: 'payable' }
    })),
    { name: 'receive', data: '0x', funAbi: { type: 'receive', stateMutability: 'payable' } },
    { name: 'without ABI', data: '0x11223344aabbccdd', funAbi: undefined },
    ...typedCases.map((funAbi, index) => {
      const iface = new utils.Interface([funAbi])
      const values = index === 0 ? [73] : index === 1 ? [73, true] : [[73, true]]
      return { name: `typed ${index}`, funAbi, data: iface.encodeFunctionData(funAbi.name, values) }
    })
  ]
  for (const useCall of [false, true]) {
    for (const scenario of cases) {
      t.test(`${useCall ? 'constant' : 'signed'} ${scenario.name}`, async function (st) {
        const fixture = createCalldataFixture()
        const funAbi = scenario.funAbi && JSON.parse(JSON.stringify(scenario.funAbi))
        const originalAbi = JSON.stringify(funAbi)
        const expected = scenario.data.replace(/^0x/, '')
        const { error, result } = await runInTronWithStub({}, {
          from: CALLDATA_ACCOUNT,
          to: CALLDATA_CONTRACT,
          data: scenario.data,
          funAbi,
          useCall,
          gasLimit: '0x5f5e100',
          pendingTransactionSnapshot: { account: CALLDATA_ACCOUNT, network: 'TRON/nile' }
        }, {}, { getTronWeb: () => fixture.tronWeb })
        st.error(error, 'SDK accepts the transaction and runner completes')
        st.equal(fixture.requests.length, 1, 'one node request')
        st.equal(fixture.requests[0]?.data, expected, 'node receives every original calldata byte')
        st.equal(JSON.stringify(funAbi), originalAbi, 'caller ABI is not mutated')
        if (useCall) {
          st.equal(result?.result, expected, 'constant execution uses the same bytes')
          st.equal(fixture.signed.length, 0, 'constant execution never signs')
          st.equal(fixture.broadcasts.length, 0, 'constant execution never broadcasts')
        } else {
          st.equal(fixture.signed.length, 1, 'wallet receives one unsigned transaction')
          st.equal(fixture.signed[0]?.raw_data.contract[0].parameter.value.data, expected, 'signing payload matches user input')
          st.equal(fixture.broadcasts.length, 1, 'one synthetic submission')
          st.equal(fixture.broadcasts[0]?.raw_data_hex, fixture.signed[0]?.raw_data_hex, 'signed protobuf payload remains unchanged')
          st.equal(result?.tx.input, '0x' + expected, 'reported transaction input matches submitted bytes')
        }
        st.end()
      })
    }
  }
  t.end()
})

tape('txRunnerWeb3 completes the public transaction lifecycle after receipt polling expires', function (t) {
  for (const mode of ['hung-rpc', 'rejected-rpc', 'partial-receipt']) {
    t.test(mode, async function (st) {
      const clock = FakeTimers.install({ now: Date.now(), toFake: ['Date', 'setTimeout', 'clearTimeout'] })
      const originalWarn = console.warn
      const unhandled = []
      const completions = []
      const lateReceipts = []
      const onUnhandled = error => unhandled.push(error)
      let broadcasts = 0
      let lookups = 0
      process.on('unhandledRejection', onUnhandled)
      console.warn = () => {}
      try {
        const { runner: internalRunner, args } = createTronRunnerWithStub({
          trx: {
            sendRawTransaction: async () => {
              broadcasts++
              return { result: true, transaction: { txID: '123' } }
            },
            getUnconfirmedTransactionInfo: async () => {
              lookups++
              if (mode === 'hung-rpc') return new Promise(resolve => lateReceipts.push(resolve))
              if (mode === 'rejected-rpc') throw new Error('Node unavailable')
              return { id: '123', blockNumber: 1, receipt: {} }
            }
          }
        })
        // Exercise the real outer runner: only its completion callback releases
        // pendingTxs, so a helper-only timeout test cannot catch a swallowed rejection.
        const runner = new TxRunner(internalRunner, { runAsync: true })
        const startedAt = Date.now()
        runner.rawRun(args, null, (_error, next) => next(), null, (error, result) => {
          completions.push({ error, result, elapsed: Date.now() - startedAt })
        })

        await clock.tickAsync(180_000)
        st.equal(completions.length, 1, 'deadline reaches the public completion callback exactly once')
        st.equal(Object.keys(runner.pendingTxs).length, 0, 'deadline releases the outer pending transaction')
        st.equal(unhandled.length, 0, 'deadline does not escape as an unhandled rejection')
        st.equal(broadcasts, 1, 'receipt retries never resubmit the transaction')
        st.ok(lookups > 1, 'transient lookup failures are retried before the deadline')
        const completion = completions[0]
        st.ok(completion && /Transaction 123.*120s/.test(completion.error?.message), 'timeout retains the broadcast hash for follow-up')
        st.ok(completion && completion.elapsed >= 120_000 && completion.elapsed <= 122_000, 'polling ends within the budget plus one bounded backoff')
        st.deepEqual(completion && completion.result, { receiptPending: true, transactionHash: '0x123' }, 'unknown outcome retains identity without inventing a mined receipt')
        if (mode === 'partial-receipt') {
          st.ok(completion && /execution result remained unavailable/.test(completion.error?.message), 'partial receipt reports the missing execution outcome')
        }

        // A node may reply after its per-call timeout and the overall deadline.
        // Those promises must not publish success or invoke completion again.
        for (const resolve of lateReceipts) resolve({ id: '123', blockNumber: 1, receipt: { result: 'SUCCESS' } })
        await clock.tickAsync(1000)
        st.equal(completions.length, 1, 'late RPC success cannot complete the transaction twice')
        st.equal(clock.countTimers(), 0, 'no receipt-polling timer remains after completion')
      } finally {
        clock.uninstall()
        console.warn = originalWarn
        process.removeListener('unhandledRejection', onUnhandled)
      }
      st.end()
    })
  }
  t.end()
})

tape('txRunnerWeb3 preserves mined transaction data on success and execution failure', function (t) {
  const revertReason = 'denied'
  const encodedReason = '08c379a0' + '20'.padStart(64, '0') + revertReason.length.toString(16).padStart(64, '0') + Buffer.from(revertReason).toString('hex').padEnd(64, '0')
  for (const scenario of [
    { outcome: 'SUCCESS', contractResult: [], expectedError: null },
    { outcome: 'OUT_OF_ENERGY', contractResult: [], expectedError: 'OUT_OF_ENERGY' },
    { outcome: 'REVERT', contractResult: [encodedReason], expectedError: revertReason },
    { outcome: 'REVERT', contractResult: ['malformed'], expectedError: undefined }
  ]) {
    t.test(`${scenario.outcome}: ${scenario.contractResult[0] || 'no reason'}`, async function (st) {
      const { error, result } = await runInTronWithStub({
        trx: {
          sendRawTransaction: async () => ({ result: true, transaction: { txID: '123' } }),
          getUnconfirmedTransactionInfo: async () => ({
            id: '123',
            blockNumber: 1,
            fee: 1,
            receipt: { result: scenario.outcome },
            contractResult: scenario.contractResult
          })
        }
      })
      if (scenario.expectedError === undefined) st.ok(error, 'malformed revert reason still returns the mined failure')
      else st.equal(error, scenario.expectedError, 'execution outcome/revert reason reaches the callback unchanged')
      st.equal(result.receipt.status, scenario.outcome === 'SUCCESS', 'mined receipt retains its explicit status')
      st.equal(result.transactionHash, '0x123', 'mined failure and success both preserve the broadcast hash')
      st.end()
    })
  }
  t.end()
})

tape('txRunnerWeb3 normalizes tron trc10 validation messages', function (t) {
  t.test('rejects unsafe injected call values before TronWeb builders run', async function (st) {
    st.plan(2)

    let builderCalled = false
    const { error } = await runInTronWithStub({
      transactionBuilder: {
        triggerSmartContract: async () => {
          builderCalled = true
          return { result: { result: true } }
        }
      }
    }, { value: '9007199254740993' })

    st.ok(error && /Transaction value exceeds safe integer range/.test(error.message || String(error)), 'unsafe value is rejected with an actionable precision error')
    st.equal(builderCalled, false, 'unsafe value never reaches the injected TronWeb builder')
  })

  t.test('explains the missing Token ID consistently before calling either provider', async function (st) {
    st.plan(1)

    const { error } = await runInTronWithStub({
      transactionBuilder: {
        triggerSmartContract: async () => {
          throw new Error('CONTRACT_VALIDATE_ERROR')
        }
      }
    }, {
      tokenId: '0x0',
      tokenValue: '0x1'
    })

    st.equal(error, 'Enter a valid Token ID when Token value is greater than 0.')
  })

  t.test('returns VM invalid argument wording when tokenId is below the TRC10 minimum', async function (st) {
    st.plan(1)

    const { error } = await runInTronWithStub({
      transactionBuilder: {
        triggerSmartContract: async () => ({
          result: {
            result: false,
            code: 'CONTRACT_VALIDATE_ERROR',
            message: 'contract validate error : invalid token id'
          }
        })
      }
    }, {
      tokenId: '0xf4240',
      tokenValue: '0x0'
    })

    st.equal(error, 'invalid argument')
  })

  t.test('returns VM no asset wording when tron validation exposes missing asset details', async function (st) {
    st.plan(1)

    const { error } = await runInTronWithStub({
      transactionBuilder: {
        triggerSmartContract: async () => ({
          result: {
            result: false,
            code: 'CONTRACT_VALIDATE_ERROR',
            message: 'assetBalance must be greater than 0.'
          }
        })
      }
    }, {
      tokenId: '0xf4241',
      tokenValue: '0x64'
    })

    st.equal(error, 'No asset')
  })

  t.test('keeps injected provider wording for non-trc10 provider errors', async function (st) {
    st.plan(1)

    const { error } = await runInTronWithStub({
      transactionBuilder: {
        triggerSmartContract: async () => {
          throw new Error('User rejected the request.')
        }
      }
    })

    st.equal(
      error,
      'Transaction cancelled: declined in wallet. Nothing was broadcast.'
    )
  })

  t.test('returns WALLET_DISCONNECTED before signing when injected wallet has disconnected', async function (st) {
    st.plan(2)

    let signCalled = false
    const { error } = await runInTronWithStub({
      defaultAddress: {},
      trx: {
        sign: async () => {
          signCalled = true
          return {}
        }
      }
    })

    st.equal(error.message, 'TronLink disconnected. Reconnect to continue.')
    st.equal(signCalled, false)
  })

  t.test('stub preserves trx defaults when only trx.sign is overridden', async function (st) {
    st.plan(2)

    // Regression: an earlier stub spread `...tronWebOverrides` after the merged
    // trx defaults, which silently dropped sendRawTransaction / getUnconfirmedTransactionInfo
    // when a test overrode any single trx method. The deploy then crashed before
    // returning. Lock that in.
    let signCalled = false
    const { error } = await runInTronWithStub({
      trx: {
        sign: async (transaction) => {
          signCalled = true
          return { ...transaction, signed: true }
        }
      }
    })

    st.equal(signCalled, true, 'overridden trx.sign was called')
    st.equal(error, null, 'default sendRawTransaction / getUnconfirmedTransactionInfo survived alongside the trx.sign override')
  })

  t.test('normalizes rejected wallet signatures before broadcasting', async function (st) {
    st.plan(2)

    let broadcastCalled = false
    const { error } = await runInTronWithStub({
      trx: {
        sign: async () => {
          throw new Error('sign transaction rejected by user')
        },
        sendRawTransaction: async () => {
          broadcastCalled = true
          return { result: true }
        }
      }
    })

    st.equal(
      error,
      'Transaction cancelled: declined in wallet. Nothing was broadcast.'
    )
    st.equal(broadcastCalled, false)
  })

  t.test('does not mistake a lost broadcast response for a rejected transaction', async function (st) {
    st.plan(2)

    const { error, result } = await runInTronWithStub({
      trx: {
        sendRawTransaction: async () => {
          throw new Error('sendRawTransaction broadcast failed')
        }
      }
    })

    st.equal(
      error,
      'Transaction submission is unconfirmed. Check its status before submitting again.'
    )
    st.equal(result.broadcastUncertain, true, 'submission without a usable hash remains explicitly uncertain')
  })

  t.test('blocks stale pending signatures when account changes before signing', async function (st) {
    st.plan(2)

    let signCalled = false
    const { error } = await runInTronWithStub({
      defaultAddress: { base58: 'TOtherAccount' },
      trx: {
        sign: async () => {
          signCalled = true
          return {}
        }
      }
    })

    st.equal(
      error,
      'Send transaction failed: TronLink account changed. Reconnect to continue.'
    )
    st.equal(signCalled, false)
  })

  t.test('fails closed before building when network detection returns stale Nile cache', async function (st) {
    st.plan(3)

    let builderCalled = false
    const { error } = await runInTronWithStub({
      transactionBuilder: {
        triggerSmartContract: async () => {
          builderCalled = true
          return { result: { result: true }, transaction: {} }
        }
      }
    }, {}, {
      // Equivalent to Nile being cached during detector backoff after the
      // wallet has switched nodes: a stale allowlisted label is not proof that
      // the transaction will still land on Nile.
      detectNetwork: (callback) => callback(null, { name: 'TRON', id: 'nile', stale: true })
    })

    st.ok(error && /Wallet network could not be verified/.test(error), 'stale cache reports a clear verification error')
    st.equal(builderCalled, false, 'no transaction is built from stale network evidence')
    st.notOk(/Wallet network changed/.test(error), 'the message distinguishes an unverifiable network from a verified switch')
  })

  t.test('fails closed when the wallet account changes during network detection', async function (st) {
    st.plan(2)

    const defaultAddress = { base58: 'TFromAddress' }
    let builderCalled = false
    const { error } = await runInTronWithStub({
      defaultAddress,
      transactionBuilder: {
        triggerSmartContract: async () => {
          builderCalled = true
          return { result: { result: true }, transaction: {} }
        }
      }
    }, {}, {
      detectNetwork: (callback) => {
        defaultAddress.base58 = 'TOtherAccount'
        callback(null, { name: 'TRON', id: 'nile' })
      }
    })

    st.ok(error && /TronLink account changed/.test(error), 'account drift during the async probe is rejected')
    st.equal(builderCalled, false, 'account drift is rejected before a transaction is built')
  })

  t.test('accepts a confirmed contract call receipt without contract_address', async function (st) {
    st.plan(2)

    let observed = null
    const { error, result } = await runInTronWithStub({
      trx: {
        getUnconfirmedTransactionInfo: async () => ({
          id: '0x123',
          blockNumber: 12,
          receipt: { result: 'SUCCESS' }
        })
      }
    })

    observed = result
    st.equal(error, null, 'a normal contract call does not require contract_address')
    st.equal(observed.receipt.contractAddress, null, 'missing contract_address remains explicit for a call')
  })

  t.test('rejects a nested TRON failed receipt instead of reporting success', async function (st) {
    st.plan(2)

    const { error, result } = await runInTronWithStub({
      trx: {
        getUnconfirmedTransactionInfo: async () => ({
          id: '0x123',
          blockNumber: 12,
          receipt: { result: 'FAILED' }
        })
      }
    })

    st.equal(error, 'FAILED', 'receipt.result drives the final transaction error')
    st.equal(result.receipt.status, false, 'the failed receipt is retained for transaction logging')
  })

  t.test('keeps fresh custom-network transactions available to the native UI', async function (st) {
    st.plan(1)

    const { error } = await runInTronWithStub({}, {
      pendingTransactionSnapshot: { account: 'TFromAddress', network: 'Custom/Unknown' }
    }, {
      detectNetwork: (callback) => callback(null, { name: 'Custom', id: 'Unknown' })
    })

    st.equal(error, null, 'a fresh custom network uses its full-node endpoint as the stable fingerprint')
  })

  t.test('fails closed before signing when the builder outlives a switch to an unknown network', async function (st) {
    st.plan(4)

    let probes = 0
    let builderCalled = false
    let signCalled = false
    const { error } = await runInTronWithStub({
      transactionBuilder: {
        triggerSmartContract: async () => {
          builderCalled = true
          return { result: { result: true }, transaction: {} }
        }
      },
      trx: {
        sign: async () => {
          signCalled = true
          return {}
        }
      }
    }, {}, {
      detectNetwork: (callback) => {
        probes++
        callback(null, probes === 1
          ? { name: 'TRON', id: 'nile' }
          : { name: 'Unknown', id: 'Unknown' })
      }
    })

    st.equal(builderCalled, true, 'the builder ran under the verified initial network')
    st.equal(probes, 2, 'network is checked again after the async builder')
    st.ok(error && /Wallet network could not be verified/.test(error), 'unknown network is reported as unverifiable')
    st.equal(signCalled, false, 'an unknown post-build network never opens a signing request')
  })

  t.test('fails closed when TronLink replaces the injected provider during the builder request', async function (st) {
    st.plan(2)

    let providerReads = 0
    let signCalled = false
    const { error } = await runInTronWithStub({
      trx: {
        sign: async () => {
          signCalled = true
          return {}
        }
      }
    }, {}, {}, {
      getTronWeb: (original) => {
        providerReads++
        return providerReads < 3 ? original : { ...original }
      }
    })

    st.ok(error && /Wallet provider changed/.test(error), 'provider identity drift has an actionable error')
    st.equal(signCalled, false, 'a transaction built by the replaced provider is never signed')
  })

  t.test('fails closed before broadcast when the post-sign network probe errors', async function (st) {
    st.plan(4)

    let probes = 0
    let signCalled = false
    let broadcastCalled = false
    const { error } = await runInTronWithStub({
      trx: {
        sign: async (transaction) => {
          signCalled = true
          return { ...transaction, signature: ['0xsignature'] }
        },
        sendRawTransaction: async () => {
          broadcastCalled = true
          return { result: true }
        }
      }
    }, {}, {
      detectNetwork: (callback) => {
        probes++
        if (probes < 3) callback(null, { name: 'TRON', id: 'nile' })
        else callback(new Error('genesis probe failed'), { name: 'TRON', id: 'nile', stale: true })
      }
    })

    st.equal(signCalled, true, 'the transaction was signed only after two fresh checks')
    st.equal(probes, 3, 'network is checked again after signing')
    st.ok(error && /Wallet network could not be verified/.test(error), 'the callback probe error is preserved as a verification failure')
    st.equal(broadcastCalled, false, 'a signed transaction is not broadcast without fresh network proof')
  })

  t.test('does not sign a contract call when the account changes while triggerSmartContract is pending', async function (st) {
    st.plan(2)

    const defaultAddress = { base58: 'TFromAddress' }
    let signCalled = false
    const { error } = await runInTronWithStub({
      defaultAddress,
      transactionBuilder: {
        triggerSmartContract: async () => {
          await Promise.resolve()
          defaultAddress.base58 = 'TOtherAccount'
          return { result: { result: true }, transaction: {} }
        }
      },
      trx: {
        sign: async () => {
          signCalled = true
          return {}
        }
      }
    })

    st.equal(
      error,
      'Send transaction failed: TronLink account changed. Reconnect to continue.'
    )
    st.equal(signCalled, false, 'stale builder result never opens a signature request')
  })

  t.test('does not sign a deployment when the account changes while createSmartContract is pending', async function (st) {
    st.plan(2)

    const defaultAddress = { base58: 'TFromAddress' }
    let signCalled = false
    const { error } = await runInTronWithStub({
      defaultAddress,
      transactionBuilder: {
        createSmartContract: async () => {
          await Promise.resolve()
          defaultAddress.base58 = 'TOtherAccount'
          return { result: true, transaction: {} }
        }
      },
      trx: {
        sign: async () => {
          signCalled = true
          return {}
        }
      }
    }, {
      to: null
    })

    st.equal(
      error,
      'Send transaction failed: TronLink account changed. Reconnect to continue.'
    )
    st.equal(signCalled, false, 'stale deployment builder result never opens a signature request')
  })

  t.test('blocks broadcast when account changes while wallet signature is pending', async function (st) {
    st.plan(2)

    let broadcastCalled = false
    const { error } = await runInTronWithStub({
      trx: {
        sign: async function (transaction) {
          this.tronWeb.defaultAddress.base58 = 'TOtherAccount'
          return { ...transaction, signature: ['0xsignature'] }
        },
        sendRawTransaction: async () => {
          broadcastCalled = true
          return { result: true }
        }
      }
    })

    st.equal(
      error,
      'Send transaction failed: TronLink account changed. Reconnect to continue.'
    )
    st.equal(broadcastCalled, false)
  })

  t.test('fails closed before building when an AI transaction is cancelled', async function (st) {
    st.plan(3)

    let builderCalled = false
    let signCalled = false
    const { error } = await runInTronWithStub({
      transactionBuilder: {
        triggerSmartContract: async () => {
          builderCalled = true
          return { result: { result: true }, transaction: {} }
        }
      },
      trx: {
        sign: async () => {
          signCalled = true
          return {}
        }
      }
    }, {
      cancelState: { isCancelled: () => true }
    })

    st.equal(error && error.message, 'Transaction stopped before signing or broadcast.')
    st.equal(builderCalled, false, 'cancelled work does not call the transaction builder')
    st.equal(signCalled, false, 'cancelled work does not open the wallet signature prompt')
  })

  t.test('does not broadcast a signed AI transaction after cancellation', async function (st) {
    st.plan(3)

    const cancelState = { cancelled: false, isCancelled () { return this.cancelled } }
    let broadcastCalled = false
    const { error } = await runInTronWithStub({
      trx: {
        sign: async (transaction) => {
          cancelState.cancelled = true
          return { ...transaction, signature: ['0xsignature'] }
        },
        sendRawTransaction: async () => {
          broadcastCalled = true
          return { result: true }
        }
      }
    }, { cancelState })

    st.equal(error, 'Transaction cancelled: Transaction stopped before signing or broadcast.')
    st.equal(broadcastCalled, false, 'cancellation after signing prevents broadcast')
    st.equal(cancelState.cancelled, true, 'the test models cancellation while sign is pending')
  })
})

tape('txRunnerWeb3 applies the 4.8.2.2 deployment metadata boundary', async function (t) {
  t.test('counts UTF-8 bytes and rejects an overlong contract name before the node builder', async function (st) {
    st.plan(2)
    let builderCalled = false
    const { error } = await runInTronWithStub({
      transactionBuilder: {
        createSmartContract: async () => {
          builderCalled = true
          return { result: true, transaction: {} }
        }
      }
    }, { to: '', contractName: '😀'.repeat(9) })
    st.ok(error && /32-byte deployment limit/.test(error.message || String(error)), 'the UTF-8 byte limit is reported before signing')
    st.equal(builderCalled, false, 'an invalid deployment never reaches createSmartContract')
  })

  t.test('accepts the exact 32-byte boundary and allow-lists builder fields', function (st) {
    const valid = validateTronDeploymentMetadata('😀'.repeat(8))
    st.equal(valid.nameByteLength, 32, 'the exact UTF-8 boundary is accepted')
    st.throws(() => buildTronDeploymentOptions({
      abi: [],
      bytecode: '0x00',
      name: 'Storage',
      callValue: 0,
      code_hash: 'should-not-forward',
      trx_hash: 'should-not-forward'
    }), /code_hash.*trx_hash/, 'non-empty 4.8.2.2 hash fields are rejected')
    const options = buildTronDeploymentOptions({
      abi: [], bytecode: '0x00', name: 'Storage', callValue: 0
    })
    st.equal(Object.prototype.hasOwnProperty.call(options, 'code_hash'), false, 'code_hash is never forwarded')
    st.equal(Object.prototype.hasOwnProperty.call(options, 'trx_hash'), false, 'trx_hash is never forwarded')
    st.equal(options.rawParameter, '0x', 'deployment input keeps the explicit empty raw parameter')
    st.end()
  })
  t.end()
})

// Regression for the injected sign/broadcast hang: an injected TronLink call that
// never settles (a zombie bridge — extension disabled/removed but window.tronWeb
// lingers) must be bounded so it rejects with a timeout — which clears the stuck
// "pending…" and lets the user retry — while a normal, fast call is untouched.
tape('txRunnerWeb3.withWalletTimeout', function (t) {
  t.test('a fast operation resolves with its own value (no false timeout)', async function (st) {
    st.plan(1)
    const value = await withWalletTimeout(Promise.resolve('signed-tx'), 10_000, WALLET_ERROR_CODES.WALLET_SIGN_TIMEOUT)
    st.equal(value, 'signed-tx')
  })

  t.test('a never-settling operation rejects with the given timeout code', async function (st) {
    st.plan(1)
    try {
      await withWalletTimeout(new Promise(() => { /* never settles */ }), 10, WALLET_ERROR_CODES.WALLET_SIGN_TIMEOUT)
      st.fail('a wedged operation should reject, not hang')
    } catch (error) {
      st.equal((error as any).code, WALLET_ERROR_CODES.WALLET_SIGN_TIMEOUT)
    }
  })

  t.test('a rejecting operation propagates its own error (the timeout never masks it)', async function (st) {
    st.plan(1)
    try {
      await withWalletTimeout(Promise.reject(new Error('node says no')), 10_000, WALLET_ERROR_CODES.WALLET_BROADCAST_FAILED)
      st.fail('should have rejected with the operation error')
    } catch (error) {
      st.equal((error as any).message, 'node says no')
    }
  })
})

tape('txRunnerWeb3 receipt polling timeout', function (t) {
  t.test('a never-settling lookup is bounded by the remaining polling budget', async function (st) {
    st.plan(2)
    const startedAt = Date.now()
    try {
      await withTxLookupTimeout(new Promise(() => { /* never settles */ }), startedAt, 15, 1000)
      st.fail('a wedged receipt lookup should reject')
    } catch (error) {
      st.equal((error as any).code, WALLET_ERROR_CODES.WALLET_REQUEST_TIMEOUT)
      st.ok(Date.now() - startedAt < 1000, 'the global lookup budget wins over the per-attempt timeout')
    }
  })

  t.test('a normal receipt lookup keeps its value', async function (st) {
    st.plan(1)
    const receipt = { id: '0x123', blockNumber: 1, receipt: { result: 'SUCCESS' } }
    st.deepEqual(
      await withTxLookupTimeout(Promise.resolve(receipt), Date.now(), 1000, 100),
      receipt,
      'fast RPC results are not changed'
    )
  })
})

tape('txRunnerWeb3 waits for a definitive TRON execution outcome', function (t) {
  const partial = { id: '0x123', blockNumber: 12, receipt: {} }
  const success = { id: '0x123', blockNumber: 12, receipt: { result: 'SUCCESS' } }
  const exhausted = { id: '0x123', blockNumber: 12, receipt: { result: 'OUT_OF_ENERGY' } }
  const failedDeployment = { id: '0x123', blockNumber: 12, receipt: { result: 'REVERT' } }
  const deployed = { ...success, contract_address: '41' + '0'.repeat(40) }

  t.equal(isFinalTronTransactionInfo(partial), false, 'an included transaction without an outcome keeps polling')
  t.equal(isFinalTronTransactionInfo(success), true, 'explicit success is final')
  t.equal(isFinalTronTransactionInfo(exhausted), true, 'explicit TRON execution failure is final')
  t.equal(isFinalTronTransactionInfo(success, true), false, 'deployment also waits for its contract address')
  t.equal(isFinalTronTransactionInfo(failedDeployment, true), true, 'failed deployment does not wait for a contract address')
  t.equal(isFinalTronTransactionInfo(deployed, true), true, 'complete deployment receipt is final')
  t.end()
})

tape('wallet cancellation wording is limited to pre-broadcast rejection', async function (t) {
  for (const args of [{}, { to: null, contractName: 'WalletQa' }]) {
    let broadcasts = 0
    const declined = await runInTronWithStub({
      trx: {
      // eslint-disable-next-line no-throw-literal -- Wallet providers can reject with plain objects; keep that boundary covered.
        sign: async () => { throw { code: 4001, message: 'User rejected signature' } },
        sendRawTransaction: async () => { broadcasts++; return {} }
      }
    }, args)
    t.equal(declined.error, 'Transaction cancelled: declined in wallet. Nothing was broadcast.')
    t.equal(broadcasts, 0, 'rejection never broadcasts')
    const uncertain = await runInTronWithStub({
      trx: {
        sign: async () => ({}),
        // eslint-disable-next-line no-throw-literal -- A post-broadcast plain-object rejection must not be mistaken for a safe cancellation.
        sendRawTransaction: async () => { throw { code: 4001, message: 'request cancelled' } }
      }
    }, args)
    t.ok(String(uncertain.error).startsWith('Transaction submission is unconfirmed.'), 'post-broadcast response must not claim cancellation')
    t.notOk(String(uncertain.error).includes('Nothing was broadcast'), 'no false safety assurance after broadcast starts')
    t.notOk(String(uncertain.error).includes('unlocked'), 'unknown failures do not blame wallet locking')
  }
  t.end()
})

tape('omitted fee defaults only for the matching complete successful TRON receipt', t => {
  const hash = 'ab'.repeat(32)
  const info = { id: hash, blockNumber: 71757050, contractResult: [''], receipt: { result: 'SUCCESS', energy_usage: 64710, net_usage: 712 } }
  t.equal(tronReceiptFee(info, hash), 0)
  t.equal(tronReceiptFee(info, '0x' + hash), 0)
  t.equal(tronReceiptFee(info, 'cd'.repeat(32)), undefined, 'wrong transaction cannot gain a zero fee')
  t.equal(tronReceiptFee({ ...info, fee: 123 }, hash), 123)
  t.equal(tronReceiptFee({ ...info, fee: null }, hash), null, 'explicit unknown fee stays unknown')
  for (const invalid of [{}, { ...info, blockNumber: null }, { ...info, contractResult: [] }, { ...info, receipt: { result: 'FAILED' } }, { ...info, receipt: { result: 'SUCCESS', net_fee: 50 } }]) t.equal(tronReceiptFee(invalid, hash), undefined)
  t.end()
})

tape('injected receipt polling ignores a different transaction without resubmitting', async t => {
  const hash = 'ab'.repeat(32)
  const foreignHash = 'cd'.repeat(32)
  for (const foreignStatus of ['SUCCESS', 'REVERT']) {
    let lookups = 0
    let broadcasts = 0
    const result = await runInTronWithStub({
      trx: {
        sendRawTransaction: async () => { broadcasts++; return { result: true, transaction: { txID: hash } } },
        getUnconfirmedTransactionInfo: async () => {
          const foreign = ++lookups === 1
          return { id: foreign ? foreignHash : '0x' + hash.toUpperCase(), blockNumber: 12, fee: 1, contract_address: '41' + (foreign ? '1' : '2').repeat(40), receipt: { result: foreign ? foreignStatus : 'SUCCESS' } }
        }
      }
    }, { to: null, contractName: 'ReceiptOwnership' })
    t.equal(result.error, null, foreignStatus + ' from another hash cannot settle this transaction')
    t.equal(result.result?.receipt?.contractAddress, '0x' + '2'.repeat(40), 'only the matching receipt supplies the deployed address')
    t.equal(lookups, 2, 'polls again for the already-broadcast transaction')
    t.equal(broadcasts, 1, 'no second write during receipt recovery')
  }
  t.end()
})

tape('submission uncertainty retains signed identity without resending or inventing a receipt', function (t) {
  for (const deploy of [false, true]) {
    for (const hash of ['a'.repeat(64), '0x' + 'B'.repeat(64), 'invalid-sensitive-value']) {
      t.test(`${deploy ? 'deploy' : 'call'} with ${hash.length} character identity`, async function (st) {
        let sends = 0
        let lookups = 0
        const { error, result } = await runInTronWithStub({
          trx: {
            sign: async () => ({ txID: hash, signature: ['synthetic'] }),
            sendRawTransaction: async () => { sends++; throw new TypeError('Failed to fetch private-endpoint') },
            getUnconfirmedTransactionInfo: async () => { lookups++; return {} }
          }
        }, deploy ? { to: null } : {})
        const expectedHash = /^0x/.test(hash) ? hash.toLowerCase() : '0x' + hash
        st.ok(/submission is unconfirmed/.test(error), 'transport failure does not assert chain failure')
        st.notOk(/private-endpoint|invalid-sensitive-value/.test(error), 'raw endpoint and invalid identity are not exposed')
        st.equal(result.broadcastUncertain, true, 'callback carries explicit uncertain semantics')
        st.equal(result.transactionHash, hash === 'invalid-sensitive-value' ? undefined : expectedHash, 'only a valid signed identity is retained')
        st.equal(result.receipt, undefined, 'no invented receipt')
        st.equal(sends, 1, 'no implicit resubmission')
        st.equal(lookups, 0, 'explicit status lookup remains separate')
        st.end()
      })
    }
    t.test(`${deploy ? 'deploy' : 'call'} explicit rejection is not transport uncertainty`, async function (st) {
      const { error, result } = await runInTronWithStub({
        trx: {
          sign: async () => ({ txID: 'c'.repeat(64), signature: ['synthetic'] }),
          sendRawTransaction: async () => ({ result: false, code: 'SIGERROR' })
        }
      }, deploy ? { to: null } : {})
      st.ok(error, 'explicit rejection fails')
      st.notOk(result?.broadcastUncertain, 'does not claim an uncertain broadcast')
      st.end()
    })
  }
  t.end()
})

tape('non-final node broadcast responses preserve the original signed identity and expiry', function (t) {
  for (const deploy of [false, true]) {
    for (const code of ['DUP_TRANSACTION_ERROR', 'SERVER_BUSY', 'NO_CONNECTION', 'OTHER_ERROR']) {
      t.test(`${deploy ? 'deploy' : 'call'} ${code}`, async function (st) {
        let sends = 0
        const hash = 'd'.repeat(64)
        const expiration = Date.now() + 60000
        const { error, result } = await runInTronWithStub({
          trx: {
            sign: async () => ({ txID: hash, raw_data: { expiration }, signature: ['synthetic'] }),
            sendRawTransaction: async () => { sends++; return { result: false, code, txid: 'e'.repeat(64) } }
          }
        }, deploy ? { to: null } : {})
        st.match(String(error), /submission is unconfirmed/)
        st.notOk(/try again/i.test(String(error)))
        st.equal(result?.transactionHash, '0x' + hash, 'node response cannot replace the signed hash')
        st.equal(result?.transactionExpiration, expiration, 'only a public expiration timestamp is retained')
        st.equal(result?.broadcastUncertain, true)
        st.notOk(result?.receipt)
        st.equal(sends, 1, 'never automatically resends')
        st.deepEqual(Object.keys(result || {}).sort(), ['broadcastUncertain', 'transactionExpiration', 'transactionHash'])
        st.end()
      })
    }
  }
  t.end()
})

tape('each awaited network validation retains provider and node ownership', function (t) {
  for (const deploy of [false, true]) {
    for (const phase of [1, 2, 3]) {
      for (const mutation of ['provider', 'epoch', 'account', 'fullNode', 'host', 'solidityNode', 'cancel']) {
        t.test(`${deploy ? 'deploy' : 'call'} phase ${phase} ${mutation}`, async function (st) {
          let checks = 0
          let signs = 0
          let sends = 0
          let epoch = 1
          let cancelled = false
          let provider
          const { runner, args, tronWeb } = createTronRunnerWithStub({
            solidityNode: { host: 'https://nile.trongrid.io' },
            trx: {
              sign: async () => { signs++; return {} },
              sendRawTransaction: async () => { sends++; return { result: true } }
            }
          }, { ...(deploy ? { to: null } : {}), cancelState: { isCancelled: () => cancelled } }, {
            getProviderContextEpoch: () => epoch,
            detectNetwork: callback => {
              checks++
              return Promise.resolve().then(() => {
                if (checks === phase) {
                  if (mutation === 'provider') provider = { ...tronWeb }
                  if (mutation === 'epoch') epoch++
                  if (mutation === 'account') tronWeb.defaultAddress.base58 = 'TChangedAccount'
                  if (mutation === 'fullNode') tronWeb.fullNode = { host: tronWeb.fullNode.host }
                  if (mutation === 'host') tronWeb.fullNode.host = 'https://other-nile.example'
                  if (mutation === 'solidityNode') (tronWeb as any).solidityNode = { host: 'https://nile.trongrid.io' }
                  if (mutation === 'cancel') cancelled = true
                }
                callback(null, { name: 'TRON', id: 'nile' })
              })
            }
          }, { getTronWeb: original => provider || original })
          const outcome = await new Promise<any>(resolve => runner.runInTron(args, null, (_error, proceed) => proceed(), null, (error, result) => resolve({ error, result })))
          const expectedError = mutation === 'cancel' ? /Transaction stopped/ : mutation === 'account' ? /TronLink account changed/ : /Wallet provider changed/
          st.ok(expectedError.test(String(outcome.error)), 'stale validation is rejected')
          st.equal(sends, 0, 'never broadcasts after an awaited binding change')
          st.equal(signs, phase === 3 ? 1 : 0, 'earlier stages stop before signing')
          st.notOk(outcome.result?.broadcastUncertain, 'pre-broadcast ownership refusal is not uncertain submission')
          st.end()
        })
      }
    }
  }
  t.end()
})

tape('QA203 actual injected runner normalizes node logs without mutating the response', async function (t) {
  const log = { address: '11'.repeat(20), data: '00'.repeat(32), topics: ['22'.repeat(32)] }
  const snapshot = JSON.stringify(log)
  const hash = '33'.repeat(32)
  const { error, result } = await runInTronWithStub({
    trx: {
      sendRawTransaction: async () => ({ result: true, transaction: { txID: hash } }),
      getUnconfirmedTransactionInfo: async () => ({ id: hash, blockNumber: 1, receipt: { result: 'SUCCESS' }, log: [log] })
    }
  })
  t.error(error)
  t.deepEqual(result.receipt.logs, [{ address: '0x' + log.address, data: '0x' + log.data, topics: ['0x' + log.topics[0]] }])
  t.equal(JSON.stringify(log), snapshot, 'normalization never mutates the node response')
  t.end()
})

for (const creation of [false, true]) {
  tape(`QA258 ${creation ? 'deploy' : 'write'} pre-sign wallet refusal includes explicit no-broadcast evidence`, async function (t) {
    let broadcasts = 0
    const { error, result } = await runInTronWithStub({
      trx: {
        sign: async () => { throw Object.assign(new Error('User rejected the request.'), { code: 'USER_REJECTED' }) },
        sendRawTransaction: async () => { broadcasts++; throw new Error('must not broadcast') }
      }
    }, { ...(creation ? { to: undefined } : {}) })
    t.equal(broadcasts, 0)
    t.equal(error, 'Transaction cancelled: declined in wallet. Nothing was broadcast.')
    t.deepEqual(result, { walletRejected: true, broadcastStarted: false, nothingSent: true })
    t.end()
  })
}
