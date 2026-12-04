/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'CommonJS', target: 'ES2020', esModuleInterop: true } })
const { TxRunnerWeb3 } = require('../../../libs/remix-lib/src/execution/txRunnerWeb3.ts')
const history = require('../src/app/lib/tron-transaction-history')
const hash = 'a'.repeat(64)
const context = { provider: 'injected', networkId: 'nile', from: 'TFromAddress' }
const codes = ['SIGERROR', 'CONTRACT_VALIDATE_ERROR', 'CONTRACT_EXE_ERROR', 'BANDWITH_ERROR', 'TOO_BIG_TRANSACTION_ERROR', 'TRANSACTION_EXPIRATION_ERROR', 'TAPOS_ERROR']

function withHistory (action) {
  const previous = global.window; const values = new Map()
  global.window = { localStorage: { getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) } }
  try { return action() } finally { if (previous === undefined) delete global.window; else global.window = previous }
}

async function execute (code, deploy = false, phase = 'response', token = false) {
  let signs = 0; let sends = 0; let lookups = 0
  const tronWeb = {
    fullNode: { host: 'https://nile.trongrid.io' },
    defaultAddress: { base58: 'TFromAddress' },
    transactionBuilder: {
      triggerSmartContract: async () => { if (phase === 'builder') throw new Error(code); return { result: { result: true } } },
      createSmartContract: async () => { if (phase === 'builder') throw new Error(code); return {} }
    },
    trx: {
      sign: async () => {
        signs++
        if (phase === 'signature') throw Object.assign(new Error('User rejected the request.'), { code: 'USER_REJECTED' })
        return { txID: hash, signature: ['synthetic'] }
      },
      sendRawTransaction: async transaction => {
        sends++
        if (phase === 'transport') throw new Error(code)
        return phase === 'mined' ? { result: true, transaction, code: 'SIGERROR' } : { result: false, code, message: token ? 'invalid argument' : 'provider-private-detail' }
      },
      getUnconfirmedTransactionInfo: async () => {
        lookups++
        return { id: hash, blockNumber: 7, fee: 8, receipt: { result: code }, contract_address: '41' + '1'.repeat(40) }
      }
    }
  }
  tronWeb.trx.tronWeb = tronWeb
  const runner = new TxRunnerWeb3({ isVM: () => false, detectNetwork: cb => cb(null, { name: 'TRON', id: 'nile' }) }, () => tronWeb, () => 0)
  const args = { from: context.from, ...(deploy ? {} : { to: 'TContractAddress' }), data: '0x', value: '0', tokenId: token ? '0xf4241' : '0x0', tokenValue: token ? '0x1' : '0x0', gasLimit: '0x1', useCall: false, pendingTransactionSnapshot: { account: context.from, network: 'TRON/nile' } }
  const completion = await new Promise(resolve => runner.runInTron(args, null, (_, next) => next(), null, (error, result) => resolve({ error, result })))
  const row = withHistory(() => {
    const attempt = history.createTronTransactionAttempt({ ...context, operation: deploy ? 'deploy' : 'write' })
    assert.equal(history.upsertTronTransactionHistory(attempt), true)
    assert.equal(history.completeTronTransactionAttempt(attempt.id, args, completion.result, context, completion.error), true)
    const rows = history.listTronTransactionHistory(context)
    assert.equal(rows.length, 1)
    assert.equal(rows[0].attemptId, attempt.id)
    return rows[0]
  })
  return { ...completion, row, signs, sends, lookups }
}

for (const deploy of [false, true]) {
  test('QA250 #68 explicit node rejection produces a failed history attempt: ' + (deploy ? 'deploy' : 'write'), async () => {
    for (const code of [...codes, 'sigerror']) {
      const outcome = await execute(code, deploy)
      assert.ok(outcome.error)
      assert.deepEqual(outcome.result, { broadcastRejected: true, code: code.toUpperCase() })
      assert.equal(outcome.row.status, 'failed'); assert.equal(outcome.row.lifecycleStatus, 'failed')
      assert.equal(outcome.row.evidence.source, 'broadcast-rejected')
      assert.equal(outcome.row.evidence.receiptResult, code.toUpperCase())
      assert.equal(outcome.row.error, code.toUpperCase())
      assert.equal(outcome.row.hash, null)
      assert.equal(outcome.row.blockNumber, undefined); assert.equal(outcome.row.actualFeeSun, undefined)
      assert.equal(JSON.stringify(outcome.row).includes('provider-private-detail'), false)
      assert.equal(outcome.signs, 1); assert.equal(outcome.sends, 1); assert.equal(outcome.lookups, 0)
    }
  })
}

test('QA250 #68 node rejection retains its evidence through TRC10 message normalization', async () => {
  const outcome = await execute('CONTRACT_VALIDATE_ERROR', false, 'response', true)
  assert.equal(outcome.signs, 1); assert.equal(outcome.sends, 1)
  assert.equal(outcome.error, 'invalid argument')
  assert.equal(outcome.result.broadcastRejected, true)
  assert.equal(outcome.row.status, 'failed')
})

test('QA250 #68 a builder error with rejection-like text is not a node broadcast rejection', async () => {
  for (const deploy of [false, true]) {
    const outcome = await execute('SIGERROR', deploy, 'builder')
    assert.equal(outcome.result, undefined)
    assert.equal(outcome.row.status, 'unknown')
    assert.equal(outcome.signs, 0); assert.equal(outcome.sends, 0)
  }
})

test('QA250 #68 uncertain node and transport results stay unknown even when text resembles rejection', async () => {
  for (const [code, phase] of [['SIGERROR', 'transport'], ['DUP_TRANSACTION_ERROR', 'response'], ['SERVER_BUSY', 'response'], ['NO_CONNECTION', 'response'], ['OTHER_ERROR', 'response']]) {
    const outcome = await execute(code, false, phase)
    assert.equal(outcome.result.broadcastUncertain, true)
    assert.equal(outcome.result.broadcastRejected, undefined)
    assert.equal(outcome.row.status, 'unknown')
    assert.equal(outcome.row.hash, hash)
    assert.equal(outcome.signs, 1); assert.equal(outcome.sends, 1); assert.equal(outcome.lookups, 0)
  }
})

test('QA250 #68 no-hash errors need explicit unambiguous rejection proof and the original context', () => withHistory(() => {
  for (const result of [{}, { broadcastRejected: false }, { broadcastRejected: 'true' }, { broadcastRejected: true, broadcastUncertain: true }, { broadcastRejected: true, receiptPending: true }]) {
    const attempt = history.createTronTransactionAttempt(context)
    history.upsertTronTransactionHistory(attempt)
    history.completeTronTransactionAttempt(attempt.id, {}, result, context, 'Send transaction failed: SIGERROR')
    assert.equal(history.listTronTransactionHistory(context).find(row => row.id === attempt.id).status, 'unknown')
  }
  const attempt = history.createTronTransactionAttempt(context)
  history.upsertTronTransactionHistory(attempt)
  assert.equal(history.completeTronTransactionAttempt(attempt.id, {}, { broadcastRejected: true, code: 'SIGERROR' }, { ...context, networkId: 'main' }, 'SIGERROR'), false)
  assert.equal(history.listTronTransactionHistory(context).find(row => row.id === attempt.id).status, 'pending')
}))

test('QA250 #68 wallet cancellation and mined success or failure keep their existing semantics', async () => {
  const cancelled = await execute('USER_REJECTED', false, 'signature')
  assert.equal(cancelled.row.lifecycleStatus, 'cancelled'); assert.equal(cancelled.sends, 0)
  for (const code of ['SUCCESS', 'OUT_OF_ENERGY']) {
    const outcome = await execute(code, false, 'mined')
    assert.equal(outcome.result.broadcastRejected, undefined)
    assert.equal(outcome.row.status, code === 'SUCCESS' ? 'success' : 'failed')
    assert.equal(outcome.row.hash, hash); assert.equal(outcome.row.blockNumber, '7')
    assert.equal(outcome.signs, 1); assert.equal(outcome.sends, 1); assert.equal(outcome.lookups, 1)
  }
})
