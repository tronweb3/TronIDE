/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const history = require('../src/app/lib/tron-transaction-history')
const data = new Map()
global.window = { localStorage: { getItem: key => data.get(key) || null, setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key) } }
const hash = 'a'.repeat(64)
const context = { provider: 'injected', networkId: 'nile', workspace: 'original-workspace' }
const receipt = { status: true, logs: [{ address: 'original-emitter', topics: [], data: '0x01' }] }

for (const [input, decimal] of [
  ['0x17d78400', '400000000'], ['0xf4241', '1000001'], ['0x3e8', '1000'],
  [0, '0'], ['0x0', '0'], ['0XFF', '255'], ['0007', '7'],
  ['9007199254740990', '9007199254740990'], ['9007199254740991', '9007199254740991'], ['9007199254740992', '9007199254740992'],
  ['0x7fffffffffffffff', '9223372036854775807'],
  ['0xffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff', '115792089237316195423570985008687907853269984665640564039457584007913129639935']
]) {
  test(`QA214 history preserves ${String(input)} as decimal without rounding or truncation`, () => {
    const entry = history.createTronTransactionHistoryEntry({ hash, feeLimit: input, tokenId: input, tokenValue: input }, receipt, context)
    assert.deepEqual([entry.feeLimitSun, entry.tokenId, entry.tokenValue], [decimal, decimal, decimal])
  })
}

test('QA214 absent or malformed resource amounts remain unknown, not zero or rounded numbers', () => {
  for (const input of [undefined, null, '', '0x', '1.5', '-1', true, Number.MAX_SAFE_INTEGER + 1]) {
    const entry = history.createTronTransactionHistoryEntry({ hash, feeLimit: input, tokenId: input, tokenValue: input }, receipt, context)
    assert.deepEqual([entry.feeLimitSun, entry.tokenId, entry.tokenValue], [null, null, null], String(input))
  }
})

test('QA214 journal amount length limit rejects overflow instead of truncating a value', () => {
  for (const size of [79, 80, 81]) {
    const value = '9'.repeat(size)
    const entry = history.createTronTransactionHistoryEntry({ hash, feeLimit: value, tokenId: value, tokenValue: value }, receipt, context)
    const expected = size <= 80 ? value : null
    assert.deepEqual([entry.feeLimitSun, entry.tokenId, entry.tokenValue], [expected, expected, expected])
  }
})

test('QA214 status-only refresh preserves original sender, workspace, scope and receipt events', () => {
  data.clear()
  const original = history.createTronTransactionHistoryEntry({ hash, from: 'original-sender', feeLimit: '0x17d78400' }, receipt, context)
  history.upsertTronTransactionHistory(original)
  const refreshed = history.createTronTransactionHistoryEntry({ hash, from: 'new-sender' }, { status: true, blockNumber: 100 }, { ...context, workspace: 'new-workspace' })
  history.upsertTronTransactionHistory(refreshed, { statusOnly: true })
  const row = history.listTronTransactionHistory()[0]
  assert.equal(row.from, original.from)
  assert.equal(row.workspace, original.workspace)
  assert.equal(row.scope, original.scope)
  assert.deepEqual(row.logs, original.logs)
  assert.equal(row.eventCount, 1)
  assert.equal(row.blockNumber, '100')
})

for (const operation of ['call', 'deploy']) {
  for (const result of ['SUCCESS', 'FAILED', undefined]) {
    test(`QA251 #26 status-only ${operation}/${String(result)} preserves deployment-address meaning`, () => {
      data.clear()
      const address = '41' + '1'.repeat(40)
      const original = history.createTronTransactionHistoryEntry({ hash, ...(operation === 'call' ? { to: 'original-call-target' } : {}) }, {}, context)
      history.upsertTronTransactionHistory(original)
      const refreshed = history.createTronTransactionHistoryEntry({ hash }, { ...(result ? { result } : {}), contract_address: address }, context)
      history.upsertTronTransactionHistory(refreshed, { statusOnly: true, receiptEvidence: { contractAddress: address } })
      const row = history.listTronTransactionHistory()[0]
      assert.equal(row.contractAddress ?? null, operation === 'deploy' && result === 'SUCCESS' ? address : null)
      assert.equal(row.to, original.to)
      assert.equal(row.workspace, original.workspace)
    })
  }
}

test('QA251 #26 storage API rejects address evidence on non-success status-only records', () => {
  for (const status of ['pending', 'failed']) {
    data.clear()
    const address = '41' + '2'.repeat(40)
    // Exercise the storage API boundary independently of the receipt producer,
    // which already removes addresses from unsuccessful normalized receipts.
    const entry = { ...history.createTronTransactionHistoryEntry({ hash }, {}, context), status, lifecycleStatus: status, contractAddress: address }
    history.upsertTronTransactionHistory(entry, { statusOnly: true, receiptEvidence: { contractAddress: address } })
    assert.equal(history.listTronTransactionHistory()[0].contractAddress ?? null, null)
  }
})

for (const prefix of ['=', '+', '-', '@', '\t', '\r', 'ordinary']) {
  test(`QA214 CSV neutralizes ${JSON.stringify(prefix)} without changing JSON or stored values`, () => {
    data.clear()
    const marker = prefix + 'qa-marker,"quoted"'
    // Deliberately synthetic untrusted node metadata, not a signed transaction.
    history.upsertTronTransactionHistory(history.createTronTransactionHistoryEntry({ hash, from: marker }, receipt, context))
    const before = history.exportTronTransactionHistory()
    const csv = history.exportTronTransactionHistory({}, { format: 'csv' })
    const safe = (prefix === 'ordinary' ? '' : "'") + marker
    assert.ok(csv.includes('"' + safe.replace(/"/g, '""') + '"'))
    assert.equal(history.exportTronTransactionHistory(), before)
    assert.equal(JSON.parse(before)[0].from, marker)
  })
}
