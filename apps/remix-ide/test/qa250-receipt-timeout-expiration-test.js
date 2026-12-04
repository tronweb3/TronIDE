/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const FakeTimers = require('node:module').createRequire(require.resolve('../../../libs/remix-lib/package.json'))('@sinonjs/fake-timers')
require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'CommonJS', target: 'ES2020', esModuleInterop: true } })
const { TxRunnerWeb3 } = require('../../../libs/remix-lib/src/execution/txRunnerWeb3.ts')
const { TxRunner } = require('../../../libs/remix-lib/src/execution/txRunner.ts')
const intelligence = import('../src/app/udapp/ai-transaction-intelligence.js')
const hash = 'a'.repeat(64)
const now = 2000000

async function execute (mode, expiration, deploy = false) {
  const clock = FakeTimers.install({ now, toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  const warn = console.warn; const completions = []; const late = []
  let signs = 0; let sends = 0; let lookups = 0
  console.warn = () => {}
  try {
    const unsigned = { raw_data: { expiration: now + 60000 } }
    const tronWeb = {
      fullNode: { host: 'https://nile.trongrid.io' },
      defaultAddress: { base58: 'TFromAddress' },
      transactionBuilder: {
        triggerSmartContract: async () => ({ result: { result: true }, transaction: unsigned }),
        createSmartContract: async () => unsigned
      },
      trx: {
        sign: async () => { signs++; return { txID: hash, raw_data: { expiration }, signature: ['synthetic'] } },
        sendRawTransaction: async transaction => {
          sends++
          if (mode === 'broadcast-uncertain') throw new Error('Network Error')
          return { result: true, transaction }
        },
        getUnconfirmedTransactionInfo: async () => {
          lookups++
          if (mode === 'hung') return new Promise(resolve => late.push(resolve))
          if (mode === 'rejected') throw new Error('Node unavailable')
          if (mode === 'partial') return { id: hash, blockNumber: 1, receipt: {} }
          if (mode === 'empty') return {}
          return { id: hash, blockNumber: 1, receipt: { result: mode }, contract_address: '41' + '1'.repeat(40) }
        }
      }
    }
    tronWeb.trx.tronWeb = tronWeb
    const internal = new TxRunnerWeb3({ isVM: () => false, detectNetwork: cb => cb(null, { name: 'TRON', id: 'nile' }) }, () => tronWeb, () => 0)
    const runner = new TxRunner(internal, { runAsync: true })
    const args = { from: 'TFromAddress', ...(deploy ? {} : { to: 'TContractAddress' }), data: '0x', value: '0', tokenId: '0x0', tokenValue: '0x0', gasLimit: '0x1', useCall: false, pendingTransactionSnapshot: { account: 'TFromAddress', network: 'TRON/nile' } }
    runner.rawRun(args, null, (_, next) => next(), null, (error, result) => completions.push({ error, result, elapsed: Date.now() - now }))
    await clock.tickAsync(180000)
    assert.equal(completions.length, 1)
    assert.equal(Object.keys(runner.pendingTxs).length, 0)
    for (const resolve of late) resolve({ id: hash, blockNumber: 1, receipt: { result: 'SUCCESS' } })
    await clock.tickAsync(1000)
    assert.equal(completions.length, 1, 'late provider results cannot complete again')
    assert.equal(clock.countTimers(), 0)
    assert.equal(signs, 1); assert.equal(sends, 1)
    return { ...completions[0], lookups }
  } finally {
    clock.uninstall(); console.warn = warn
  }
}

for (const mode of ['hung', 'rejected', 'empty', 'partial']) {
  test('QA250 #67 accepted broadcast preserves signed expiry after receipt timeout: ' + mode, async () => {
    const expiration = now + 300000
    const { error, result, elapsed, lookups } = await execute(mode, expiration, mode === 'empty')
    assert.match(error.message, /120s/)
    assert.ok(elapsed >= 120000 && elapsed <= 122000)
    assert.ok(lookups > 1)
    assert.deepEqual(result, { receiptPending: true, transactionHash: '0x' + hash, transactionExpiration: expiration })
    const normalize = (await intelligence).normalizeAITransactionStatus
    for (const offset of [-1, 0, 1]) assert.equal(normalize({ txHash: hash, transactionExpiration: result.transactionExpiration, now: expiration + offset }).status, offset < 0 ? 'not_found' : 'expired')
    assert.equal(normalize({ txHash: hash, transactionExpiration: result.transactionExpiration, now: expiration, error: new Error('offline') }).status, 'unknown')
    assert.equal(normalize({ txHash: hash, transactionExpiration: result.transactionExpiration, now: expiration, receipt: { id: hash, blockNumber: 1, receipt: { result: 'SUCCESS' } } }).status, 'success')
  })
}

test('QA250 #67 only positive safe signed expiration values survive a receipt timeout', async () => {
  const values = [-1, 0, 1, Number.MAX_SAFE_INTEGER - 1, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER + 1, 1.5, NaN, Infinity, '3000000', null, undefined]
  for (const value of values) {
    const { result } = await execute('empty', value)
    const valid = [1, Number.MAX_SAFE_INTEGER - 1, Number.MAX_SAFE_INTEGER].includes(value)
    assert.equal(Object.hasOwn(result, 'transactionExpiration'), valid, String(value))
    if (valid) assert.equal(result.transactionExpiration, value)
    assert.equal(result.receiptPending, true)
    assert.equal(result.transactionHash, '0x' + hash)
  }
})

test('QA250 #67 uncertain broadcast and actual mined receipts retain their distinct outcomes', async () => {
  const expiration = now + 300000
  const uncertain = await execute('broadcast-uncertain', expiration)
  assert.deepEqual(uncertain.result, { broadcastUncertain: true, transactionHash: '0x' + hash, transactionExpiration: expiration })
  assert.equal(uncertain.lookups, 0)
  for (const outcome of ['SUCCESS', 'OUT_OF_ENERGY']) {
    const final = await execute(outcome, expiration)
    assert.equal(Boolean(final.error), outcome !== 'SUCCESS')
    assert.equal(final.result.receiptPending, undefined)
    assert.equal(final.result.receipt.status, outcome === 'SUCCESS')
    assert.equal(final.result.transactionHash, '0x' + hash)
  }
})
