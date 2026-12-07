const assert = require('assert')
const {
  createTronTransactionHistoryEntry,
  createTronTransactionAttempt,
  transitionTronTransactionHistoryEntry,
  bindTronTransactionAttempt,
  upsertTronTransactionHistory,
  listTronTransactionHistory,
  exportTronTransactionHistory,
  clearTronTransactionHistory,
  historyScope
} = require('../src/app/lib/tron-transaction-history')

describe('TRON transaction history normalization', () => {
  it('keeps network/account scope and actual resource data', () => {
    const entry = createTronTransactionHistoryEntry({
      hash: '0x' + 'ab'.repeat(32),
      from: 'TFrom',
      to: 'TTo',
      contractName: 'Token',
      funAbi: { name: 'transfer' },
      input: '0x1234',
      value: '1000000'
    }, {
      result: 'SUCCESS',
      blockNumber: 123,
      fee: 321,
      receipt: { energy_usage_total: 99, net_usage: 7, energy_fee: 300 },
      logs: [{ address: '0x' + '11'.repeat(20), topics: ['0x' + '22'.repeat(32)], data: '0x' }]
    }, { provider: 'injected', networkId: 'nile', networkName: 'Nile', timestamp: 42 })

    assert.equal(entry.status, 'success')
    assert.equal(entry.networkId, 'nile')
    assert.equal(entry.functionName, 'transfer')
    assert.equal(entry.resourceUsage.energyUsageTotal, '99')
    assert.equal(entry.resourceUsage.netUsage, '7')
    assert.equal(entry.actualFeeSun, '321')
    assert.equal(entry.eventCount, 1)
    assert.equal(entry.explorerUrl, 'https://nile.tronscan.org/#/transaction/' + 'ab'.repeat(32))
    assert.equal(entry.scope, historyScope({ provider: 'injected', networkId: 'nile', from: 'TFrom' }))
  })

  it('does not turn absent receipt fields into zero and classifies failures', () => {
    const entry = createTronTransactionHistoryEntry({ hash: 'cd'.repeat(32), from: 'TFrom' }, { result: 'FAILED' }, { provider: 'vm', networkId: 'vm' })
    assert.equal(entry.status, 'failed')
    assert.equal(entry.resourceUsage.energyUsageTotal, null)
    assert.equal(entry.actualFeeSun, null)
    assert.equal(entry.explorerUrl, null)
  })

  it('separates identical VM hashes across sessions and merges updates within a session', () => {
    const values = new Map()
    global.window = { localStorage: { getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) } }
    try {
      const hash = 'ef'.repeat(32)
      for (const sessionId of ['page1:1', 'page2:1']) {
        const context = { provider: 'vm', networkId: 'vm', sessionId, workspace: 'qa' }
        const attempt = createTronTransactionAttempt(context)
        upsertTronTransactionHistory(attempt)
        bindTronTransactionAttempt(attempt.id, hash, 'broadcast')
        upsertTronTransactionHistory(createTronTransactionHistoryEntry({ hash }, { status: true }, context))
      }
      const entries = listTronTransactionHistory({ provider: 'vm', networkId: 'vm' })
      assert.equal(entries.length, 2)
      assert.deepEqual(new Set(entries.map(row => row.sessionId)), new Set(['page1:1', 'page2:1']))
      assert.ok(entries.every(row => row.workspace === 'qa' && row.status === 'success'))
    } finally {
      clearTronTransactionHistory()
      delete global.window
    }
  })

  it('persists attempt lifecycle, same-hash binding, bounded events and filters', () => {
    const values = new Map()
    global.window = { localStorage: { getItem: (key) => values.get(key) || null, setItem: (key, value) => values.set(key, value), removeItem: (key) => values.delete(key) } }
    try {
      const attempt = createTronTransactionAttempt({ provider: 'injected', networkId: 'nile', from: 'TFrom', operation: 'transfer', timestamp: 100 })
      assert.equal(upsertTronTransactionHistory(attempt), true)
      assert.equal(bindTronTransactionAttempt(attempt.id, 'ab'.repeat(32), 'broadcast', { source: 'wallet', observedAt: 110 }), true)
      let row = listTronTransactionHistory({ provider: 'injected', networkId: 'nile', lifecycleStatus: 'broadcast' })[0]
      assert.equal(row.hash, 'ab'.repeat(32))
      assert.equal(row.status, 'pending')
      assert.equal(row.explorerUrl, 'https://nile.tronscan.org/#/transaction/' + 'ab'.repeat(32))

      const receipt = { result: 'SUCCESS', blockNumber: 123, logs: Array.from({ length: 70 }, (_, index) => ({ address: `0x${index}`, topics: Array.from({ length: 10 }, () => '0x' + 'a'.repeat(200)), data: 'x'.repeat(3000) })) }
      const entry = createTronTransactionHistoryEntry({ hash: 'ab'.repeat(32), from: 'TFrom', functionName: 'transfer' }, receipt, { provider: 'injected', networkId: 'nile', timestamp: 120 })
      assert.equal(entry.eventCount, 64)
      assert.equal(entry.eventLogCount, 70)
      assert.equal(entry.eventsTruncated, true)
      assert.equal(upsertTronTransactionHistory(entry), true)
      assert.equal(listTronTransactionHistory({ provider: 'injected', networkId: 'nile', lifecycleStatus: 'success' }).length, 1)
      row = listTronTransactionHistory({ provider: 'injected', networkId: 'nile' })[0]
      const terminal = transitionTronTransactionHistoryEntry(row, 'success', { source: 'node', observedAt: 130, blockNumber: 123 })
      const regressed = transitionTronTransactionHistoryEntry(terminal, 'pending', { source: 'late-node', observedAt: 140 })
      assert.equal(regressed.lifecycleStatus, 'success', 'late pending evidence cannot regress a terminal state')
      assert.match(exportTronTransactionHistory({ provider: 'injected', networkId: 'nile' }, { format: 'csv' }), /lifecycleStatus/)
    } finally {
      clearTronTransactionHistory()
      delete global.window
    }
  })
})

// Keep recovery regressions in the existing history validation entry point.
require('./tron-transaction-history-recovery-test')
