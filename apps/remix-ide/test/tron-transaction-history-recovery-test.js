/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const assert = require('assert')
const fs = require('fs')
const path = require('path')
const history = require('../src/app/lib/tron-transaction-history')
const hashA = 'ab'.repeat(32)
const hashB = 'cd'.repeat(32)
const vm = { provider: 'vm', networkId: 'vm', networkName: 'JavaScript VM (Tron)' }
const nile = { provider: 'injected', networkId: 'nile', networkName: 'Nile' }
let values
const start = (context = vm) => {
  const attempt = history.createTronTransactionAttempt({ ...context, lifecycleStatus: context.provider === 'vm' ? 'created' : 'awaiting_signature' })
  history.upsertTronTransactionHistory(attempt)
  return attempt
}
const finish = (attempt, hash = hashA, context = vm, status = '0x1') => history.completeTronTransactionAttempt(attempt.id, { from: 'sender', funAbi: { name: 'store' } }, { transactionHash: hash, receipt: { status, fee: 321 } }, context)

describe('transaction attempt recovery', () => {
  beforeEach(() => {
    values = new Map()
    global.window = { localStorage: { getItem: k => values.get(k) || null, setItem: (k, v) => values.set(k, v), removeItem: k => values.delete(k) } }
  })
  afterEach(() => { delete global.window })

  it('enriches status-only recovery with explicit receipt fields without replacing original ownership', () => {
    const context = { ...nile, workspace: 'original', from: 'original-sender' }
    const attempt = start(context)
    history.completeTronTransactionAttempt(attempt.id, {}, { broadcastUncertain: true, transactionHash: hashA }, context, 'unconfirmed')
    const receipt = { result: 'SUCCESS', contract_address: '41' + '1'.repeat(40), log: [{ address: '1'.repeat(40), topics: ['2'.repeat(64)], data: '0'.repeat(64) }] }
    const entry = history.createTronTransactionHistoryEntry({ hash: hashA }, receipt, { ...nile, workspace: 'different', from: 'different-sender' })
    history.upsertTronTransactionHistory(entry, { statusOnly: true, receiptEvidence: { logs: entry.logs, contractAddress: receipt.contract_address } })
    const recovered = history.listTronTransactionHistory()[0]
    assert.equal(recovered.workspace, 'original')
    assert.equal(recovered.from, 'original-sender')
    assert.equal(recovered.eventCount, 1)
    assert.equal(recovered.logs.length, 1)
    assert.equal(recovered.contractAddress, receipt.contract_address)
    const statusOnly = history.createTronTransactionHistoryEntry({ hash: hashA }, { result: 'SUCCESS' }, nile)
    history.upsertTronTransactionHistory(statusOnly, { statusOnly: true })
    assert.equal(history.listTronTransactionHistory()[0].eventCount, 1, 'a status-only reply still cannot erase known events')
  })

  it('stores one successful record with the original attempt id across a reload', () => {
    const attempt = start()
    assert(finish(attempt))
    let entries = history.listTronTransactionHistory()
    assert.equal(entries.length, 1)
    assert.equal(entries[0].status, 'success')
    assert.equal(entries[0].attemptId, attempt.id)
    assert.equal(entries[0].actualFeeSun, '321')
    delete require.cache[require.resolve('../src/app/lib/tron-transaction-history')]
    entries = require('../src/app/lib/tron-transaction-history').listTronTransactionHistory()
    assert.equal(entries.length, 1)
    assert.equal(entries[0].lifecycleStatus, 'success')
  })

  it('reconciles out-of-order concurrent attempts without FIFO guessing', () => {
    const a = start(nile); const b = start(nile)
    history.bindTronTransactionAttempt(b.id, hashB)
    history.bindTronTransactionAttempt(a.id, hashA)
    assert(finish(b, hashB, nile))
    assert(finish(a, hashA, nile, '0x0'))
    const rows = history.listTronTransactionHistory()
    assert.equal(rows.length, 2)
    assert.equal(rows.find(row => row.hash === hashA).status, 'failed')
    assert.equal(rows.find(row => row.hash === hashB).status, 'success')
  })

  it('coalesces a receipt that arrived before its attempt binding', () => {
    const attempt = start(nile)
    history.upsertTronTransactionHistory(history.createTronTransactionHistoryEntry({ hash: hashA }, { result: 'SUCCESS', fee: 321 }, nile))
    history.bindTronTransactionAttempt(attempt.id, hashA, 'broadcast')
    const rows = history.listTronTransactionHistory()
    assert.equal(rows.length, 1)
    assert.equal(rows[0].status, 'success')
    assert.equal(rows[0].actualFeeSun, '321')
    assert.equal(rows[0].attemptId, attempt.id)
  })

  it('does not regress terminal receipts on a late unknown callback', () => {
    const attempt = start(nile)
    finish(attempt, hashA, nile)
    history.completeTronTransactionAttempt(attempt.id, {}, {}, nile)
    const rows = history.listTronTransactionHistory()
    assert.equal(rows.length, 1)
    assert.equal(rows[0].status, 'success')
    assert.equal(rows[0].actualFeeSun, '321')
  })

  it('keeps missing-receipt outcomes unknown and retains a broadcast hash', () => {
    const attempt = start(nile)
    history.bindTronTransactionAttempt(attempt.id, hashA)
    history.completeTronTransactionAttempt(attempt.id, {}, null, nile)
    const row = history.listTronTransactionHistory()[0]
    assert.equal(row.hash, hashA)
    assert.equal(row.status, 'unknown')
    assert.equal(row.actualFeeSun, null)
    const cancelled = start()
    history.completeTronTransactionAttempt(cancelled.id, {}, null, vm)
    assert.equal(history.listTronTransactionHistory()[0].status, 'unknown')
  })

  it('never merges across networks or attributes completion to a changed network', () => {
    const attempt = start(nile)
    assert.equal(finish(attempt, hashA, { ...nile, networkId: 'main' }), false)
    finish(attempt, hashA, nile)
    history.upsertTronTransactionHistory(history.createTronTransactionHistoryEntry({ hash: hashA }, { result: 'FAILED' }, { ...nile, networkId: 'main' }))
    assert.equal(history.listTronTransactionHistory().length, 2)
    assert.equal(history.listTronTransactionHistory({ networkId: 'nile' })[0].status, 'success')
  })

  it('marks legacy hashless VM signing attempts unknown without inventing receipts', () => {
    const old = history.createTronTransactionAttempt(vm)
    history.upsertTronTransactionHistory(old)
    const row = history.listTronTransactionHistory()[0]
    assert.equal(row.status, 'unknown')
    assert.equal(row.hash, null)
    assert.equal(row.id, old.id)
    const active = start(nile)
    assert.equal(history.listTronTransactionHistory()[0].lifecycleStatus, 'awaiting_signature')
    assert.equal(history.listTronTransactionHistory()[0].id, active.id)
  })

  it('uses the production handlers with original operation identity and captured scope', () => {
    const source = fs.readFileSync(path.join(__dirname, '../src/app/udapp/run-tab.js'), 'utf8')
    const code = source.slice(source.indexOf('    this._onTransactionInitiating ='), source.indexOf('    this._onNewTransaction ='))
    const handlers = {}
    let current = nile
    const host = { blockchain: { event: {} }, _transactionAttempts: new WeakMap(), _transactionHistoryContext: () => current, _registerExternalListener: (_event, name, fn) => { handlers[name] = fn } }
    // Execute the actual small event-registration section without booting the IDE.
    // eslint-disable-next-line no-new-func
    new Function(...Object.keys(history), code).call(host, ...Object.values(history))
    const a = { from: 'A' }; const b = { from: 'B' }
    handlers.initiatingTransaction(1, a, {})
    handlers.initiatingTransaction(1, b, {})
    handlers.transactionBroadcasted(hashB, 'nile', b)
    handlers.transactionBroadcasted(hashA, 'nile', a)
    current = { ...nile, networkId: 'main' }
    handlers.transactionExecuted(null, 'B', null, null, false, { transactionHash: hashB, receipt: { status: '0x1' } }, 1, {}, b)
    handlers.transactionExecuted(new Error('revert'), 'A', null, null, false, { transactionHash: hashA, receipt: { status: '0x0' } }, 1, {}, a)
    assert.equal(history.listTronTransactionHistory({ networkId: 'main' }).length, 0)
    const rows = history.listTronTransactionHistory({ networkId: 'nile' })
    assert.equal(rows.length, 2)
    assert.equal(rows.find(r => r.from === 'A').status, 'failed')
    assert.equal(rows.find(r => r.from === 'B').status, 'success')
  })
})
