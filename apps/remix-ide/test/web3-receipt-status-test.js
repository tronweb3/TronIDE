/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')
const Web3 = require('web3')
require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'CommonJS', target: 'ES2020', esModuleInterop: true } })
const util = require('../../../libs/remix-lib/src/util.ts')
const file = path.resolve(__dirname, '../src/app/tabs/web3-provider.js')
const compiled = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText
const m = new Module(file, module)
m.filename = file
m.paths = Module._nodeModulePaths(path.dirname(file))
const normal = m.require.bind(m)
m.require = name => name === '@remix-project/remix-lib' ? { util } : normal(name)
m._compile(compiled, file)
const { Web3ProviderModule } = m.exports
const hash = 'a'.repeat(64)
const native = require('./fixtures/nile-native-transfer.json')
function consumer (info, transaction = { txID: hash }) {
  const requests = []
  const bridge = Object.create(Web3ProviderModule.prototype)
  bridge.blockchain = {
    web3: () => ({
      fullNode: {
        request: async (endpoint, payload) => {
          requests.push({ endpoint, payload })
          return endpoint === 'wallet/gettransactioninfobyid' ? info : transaction
        }
      }
    })
  }
  const web3 = new Web3({ send: (payload, callback) => bridge.sendAsync(payload).then(result => callback(null, result), callback) })
  return { bridge, web3, requests }
}
function receipt (result, extra = {}) { return { id: hash, blockNumber: 7001, contractResult: [''], fee: 123, receipt: { result }, ...extra } }

test('the real Web3 receipt consumer preserves successful and failed TRON outcomes', async () => {
  for (const result of ['SUCCESS', 'REVERT', 'OUT_OF_ENERGY', 'OUT_OF_TIME', 'BAD_JUMP_DESTINATION', 'TRANSFER_FAILED']) {
    const { bridge, web3, requests } = consumer(receipt(result))
    const raw = await bridge.sendAsync({ jsonrpc: '2.0', id: 1, method: 'eth_getTransactionReceipt', params: ['0x' + hash] })
    assert.equal(raw.result.status, result === 'SUCCESS' ? '0x1' : '0x0', result + ' uses JSON-RPC quantities')
    const formatted = await web3.eth.getTransactionReceipt('0x' + hash)
    assert.equal(formatted.status, result === 'SUCCESS', result + ' survives the installed SDK formatter')
    assert.equal(requests.filter(r => r.endpoint !== 'wallet/gettransactioninfobyid').length, 0, 'explicit outcomes need no secondary lookup')
  }
})

test('top-level failure, partial and mismatched node receipts never become successful receipts', async () => {
  const failed = consumer(receipt(undefined, { result: 'FAILED' }))
  assert.equal((await failed.web3.eth.getTransactionReceipt('0x' + hash)).status, false)
  for (const info of [{}, receipt(undefined), receipt('DEFAULT'), receipt('PENDING'), receipt('SUCCESS', { id: 'b'.repeat(64) }), receipt('SUCCESS', { blockNumber: undefined }), receipt(undefined, { blockNumber: -1 })]) {
    const { web3, requests } = consumer(info)
    assert.equal(await web3.eth.getTransactionReceipt('0x' + hash), null)
    if (info.receipt?.result || info.blockNumber === -1) assert.equal(requests.length, 1, 'explicit unknown outcomes and invalid inclusion evidence need no secondary lookup')
  }
})

test('QA214 INVALID_CODE and top-level FAILED are final across the facade, runner predicate and real Web3 consumer', async () => {
  const { createRuntimeFacade } = require('../../../libs/remix-lib/src/execution/runtimeFacade.ts')
  const { isFinalTronTransactionInfo } = require('../../../libs/remix-lib/src/execution/txRunnerWeb3.ts')
  const facade = createRuntimeFacade({ kind: 'tvm', environment: 'injected' })
  for (const info of [receipt('INVALID_CODE'), receipt('DEFAULT', { result: 'FAILED' }), receipt('SUCCESS', { result: 'FAILED' }), receipt('SUCCESS', { result: 'FAILED', status: true })]) {
    assert.equal(facade.normalizeReceipt(info).status, 'failure')
    assert.equal(isFinalTronTransactionInfo(info, true, hash), true, 'a failed deployment is terminal without a contract address')
    const { bridge, web3 } = consumer(info)
    const raw = await bridge.sendAsync({ jsonrpc: '2.0', id: 1, method: 'eth_getTransactionReceipt', params: ['0x' + hash] })
    assert.equal(raw.result.status, '0x0')
    assert.equal((await web3.eth.getTransactionReceipt('0x' + hash)).status, false)
  }
  for (const info of [receipt('DEFAULT'), receipt(undefined)]) {
    assert.equal(facade.normalizeReceipt(info).status, 'unknown')
    assert.equal(isFinalTronTransactionInfo(info, false, hash), false)
  }
})

test('native TRX and TRC10 omitted receipt outcomes use only matching included transaction evidence', async () => {
  for (const type of ['TransferContract', 'TransferAssetContract']) {
    const transaction = { ...native.transaction, raw_data: { contract: [{ type }] } }
    const { web3, requests } = consumer(native.receipt, transaction)
    assert.equal((await web3.eth.getTransactionReceipt('0x' + native.txHash)).status, true)
    assert.deepEqual(requests.map(r => r.endpoint), ['wallet/gettransactioninfobyid', 'wallet/gettransactionbyid'])
  }
  for (const transaction of [
    { ...native.transaction, txID: 'b'.repeat(64) },
    { ...native.transaction, raw_data: { contract: [{ type: 'TriggerSmartContract' }] } },
    { ...native.transaction, ret: [] },
    { ...native.transaction, ret: [{ contractRet: 'DEFAULT' }] }
  ]) assert.equal(await consumer(native.receipt, transaction).web3.eth.getTransactionReceipt('0x' + native.txHash), null)
  const failed = { ...native.transaction, ret: [{ contractRet: 'TRANSFER_FAILED' }] }
  assert.equal((await consumer(native.receipt, failed).web3.eth.getTransactionReceipt('0x' + native.txHash)).status, false)
  const zeroBlockReceipt = { id: native.txHash, blockNumber: 0 }
  const formatted = await consumer(zeroBlockReceipt, native.transaction).web3.eth.getTransactionReceipt('0x' + native.txHash)
  assert.equal(formatted.status, true)
  assert.equal(formatted.blockNumber, 0)
  assert.equal(formatted.gasUsed, 0)
  assert.equal(formatted.energyUsageTotal, null)
})

test('QA214 injected runner settles INVALID_CODE and top-level failure on the first receipt without polling for a later outcome', async () => {
  const { TxRunnerWeb3 } = require('../../../libs/remix-lib/src/execution/txRunnerWeb3.ts')
  for (const info of [receipt('INVALID_CODE'), receipt('DEFAULT', { result: 'FAILED' })]) {
    let polls = 0
    const tronWeb = {
      fullNode: { host: 'https://nile.trongrid.io' },
      defaultAddress: { base58: 'TFromAddress' },
      transactionBuilder: { triggerSmartContract: async () => ({ result: { result: true } }) },
      trx: {
        sign: async () => ({}),
        sendRawTransaction: async () => ({ result: true, transaction: { txID: hash } }),
        // A broken classifier would poll again and incorrectly consume the
        // synthetic later success. No real node or wallet is contacted.
        getUnconfirmedTransactionInfo: async () => ++polls === 1 ? info : receipt('SUCCESS')
      }
    }
    tronWeb.trx.tronWeb = tronWeb
    const runner = new TxRunnerWeb3({ isVM: () => false, detectNetwork: done => done(null, { name: 'TRON', id: 'nile' }) }, () => tronWeb, () => 0)
    const args = { from: 'TFromAddress', to: 'TContractAddress', data: '0x', value: '0', tokenId: '0x0', tokenValue: '0x0', gasLimit: '0x1', useCall: false, pendingTransactionSnapshot: { account: 'TFromAddress', network: 'TRON/nile' } }
    const outcome = await new Promise(resolve => runner.runInTron(args, null, (_error, proceed) => proceed(), null, (error, result) => resolve({ error, result })))
    assert.equal(polls, 1)
    assert.ok(outcome.error)
    assert.equal(outcome.result.receipt.status, false)
    assert.equal(outcome.result.transactionHash, '0x' + hash)
  }
})

test('included staking, voting and resource delegation use explicit single-system-contract results', async () => {
  for (const type of ['FreezeBalanceContract', 'UnfreezeBalanceContract', 'WithdrawBalanceContract', 'FreezeBalanceV2Contract', 'UnfreezeBalanceV2Contract', 'WithdrawExpireUnfreezeContract', 'DelegateResourceContract', 'UnDelegateResourceContract', 'CancelAllUnfreezeV2Contract', 'VoteWitnessContract']) {
    for (const outcome of ['SUCCESS', 'FAILED', 'DEFAULT']) {
      const tx = { ...native.transaction, raw_data: { contract: [{ type }] }, ret: [{ contractRet: outcome }] }
      const result = await consumer(native.receipt, tx).web3.eth.getTransactionReceipt('0x' + native.txHash)
      if (outcome === 'DEFAULT') assert.equal(result, null, type + ' unknown outcome stays unknown')
      else assert.equal(result.status, outcome === 'SUCCESS', type + ' ' + outcome)
    }
  }
  for (const types of [['CreateSmartContract'], ['TriggerSmartContract'], ['FutureContract'], ['FreezeBalanceV2Contract', 'VoteWitnessContract']]) {
    const tx = { ...native.transaction, raw_data: { contract: types.map(type => ({ type })) } }
    assert.equal(await consumer(native.receipt, tx).web3.eth.getTransactionReceipt('0x' + native.txHash), null, types.join(',') + ' cannot borrow native success evidence')
  }
})

// Cross-layer producer/consumer coverage belongs to the application, not the
// library: a reverse library -> IDE import creates a circular Nx build graph.
test('QA203 actual injected runner logs survive history and JSON/CSV export', async () => {
  const { TxRunnerWeb3 } = require('../../../libs/remix-lib/src/execution/txRunnerWeb3.ts')
  const history = require('../src/app/lib/tron-transaction-history')
  const log = { address: '11'.repeat(20), data: '00'.repeat(32), topics: ['22'.repeat(32)] }
  const nodeResponse = { id: hash, blockNumber: 1, receipt: { result: 'SUCCESS' }, log: [log] }
  const originalResponse = JSON.stringify(nodeResponse)
  const tronWeb = {
    fullNode: { host: 'https://nile.trongrid.io' },
    defaultAddress: { base58: 'TFromAddress' },
    transactionBuilder: { triggerSmartContract: async () => ({ result: { result: true } }) },
    trx: {
      sign: async () => ({}),
      sendRawTransaction: async () => ({ result: true, transaction: { txID: hash } }),
      getUnconfirmedTransactionInfo: async () => nodeResponse
    }
  }
  tronWeb.trx.tronWeb = tronWeb
  const api = { isVM: () => false, detectNetwork: callback => callback(null, { name: 'TRON', id: 'nile' }) }
  const runner = new TxRunnerWeb3(api, () => tronWeb, () => 0)
  const args = {
    from: 'TFromAddress',
    to: 'TContractAddress',
    data: '0x',
    value: '0',
    tokenId: '0x0',
    tokenValue: '0x0',
    gasLimit: '0x1',
    useCall: false,
    pendingTransactionSnapshot: { account: 'TFromAddress', network: 'TRON/nile' }
  }
  const { error, result } = await new Promise(resolve => runner.runInTron(
    args, null, (_error, proceed) => proceed(), null, (error, result) => resolve({ error, result })
  ))
  assert.ifError(error)
  const expectedLogs = [{ address: '0x' + log.address, data: '0x' + log.data, topics: ['0x' + log.topics[0]] }]
  assert.deepEqual(result.receipt.logs, expectedLogs)
  assert.equal(JSON.stringify(nodeResponse), originalResponse)
  const originalWindow = global.window
  const values = new Map()
  global.window = { localStorage: { getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, value) } }
  try {
    const context = { provider: 'injected', networkId: 'nile', from: args.from }
    const attempt = history.createTronTransactionAttempt(context)
    history.upsertTronTransactionHistory(attempt)
    history.completeTronTransactionAttempt(attempt.id, result.tx, result, context)
    const downloaded = JSON.parse(history.exportTronTransactionHistory())
    assert.equal(downloaded[0].eventCount, 1)
    assert.deepEqual(downloaded[0].logs, expectedLogs.map((log, index) => ({ ...log, index, eventName: null, truncated: false })))
    const rows = history.exportTronTransactionHistory({}, { format: 'csv' }).split('\n')
    assert.equal(rows[1].split(',')[rows[0].split(',').indexOf('eventCount')], '"1"')
  } finally { global.window = originalWindow }
})
