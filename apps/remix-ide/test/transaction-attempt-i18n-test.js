'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { JSDOM } = require(require.resolve('jsdom', { paths: [path.dirname(require.resolve('nightwatch/package.json'))] }))
const dom = new JSDOM('<html><body></body></html>', { url: 'https://qa.invalid/' })
global.window = dom.window; global.document = dom.window.document; Object.defineProperty(global, 'navigator', { configurable: true, writable: true, value: dom.window.navigator })
const i18n = require('../../../libs/remix-ui/i18n')
const { TransactionAttemptLogger } = require('../src/app/udapp/transaction-attempt-logger')
// Load the actual lazy CJS consumer through the same source hook as CI mutations.
require('../src/app/udapp/transaction-attempt-status')
test('transaction state switches languages without changing identifiers or upstream errors', () => {
  const logger = new TransactionAttemptLogger(node => document.body.append(node))
  const group = logger.log('creation of Storage pending...')
  logger.log('creation of Storage succeeded.', { txResult: { transactionHash: 'a'.repeat(64) } })
  for (const [locale, label] of [['zh-CN', '第 1 次尝试'], ['zh-TW', '第 1 次嘗試']]) {
    i18n.setLocale(locale)
    assert.match(group.root.textContent, new RegExp(label))
    assert.match(group.root.textContent, /成功/)
    assert.match(group.root.textContent, /Storage/)
    assert.match(group.root.textContent, new RegExp('a'.repeat(64)))
    assert.doesNotMatch(group.root.textContent, /Succeeded|Attempt|pending/)
  }
  const error = logger.log('call to Storage errored: raw RPC error: INVALID_CONSTANT_CALL')
  assert.match(error.root.textContent, /raw RPC error: INVALID_CONSTANT_CALL/)
  i18n.setLocale('en')
  assert.match(group.root.textContent, /Attempt 1/)
  assert.match(group.root.textContent, /Succeeded/)
})

test('uncertain submission keeps its hash and never offers an unsafe retry', () => {
  i18n.setLocale('en')
  const logger = new TransactionAttemptLogger(node => document.body.append(node))
  let retries = 0
  const operation = 'creation of SubmissionProbe'
  const group = logger.log(`${operation} pending...`, { retry: () => { retries++ } })
  const hash = 'a'.repeat(64)
  logger.log(`${operation} errored: transport failure`, { txResult: { broadcastUncertain: true, transactionHash: hash } })
  assert.equal(group.root.dataset.status, 'unknown')
  assert.match(group.root.textContent, /Unknown/)
  assert.match(group.root.textContent, /Do not resubmit/)
  assert.match(group.root.textContent, new RegExp(hash))
  assert.equal(group.root.querySelector('[data-id="transactionAttemptRetry"]'), null)
  assert.equal(retries, 0)

  const history = require('../src/app/lib/tron-transaction-history')
  const context = { provider: 'injected', networkId: 'nile', from: 'synthetic-account' }
  const attempt = history.createTronTransactionAttempt(context)
  history.upsertTronTransactionHistory(attempt)
  history.completeTronTransactionAttempt(attempt.id, {}, { broadcastUncertain: true, transactionHash: hash }, context, 'submission is unconfirmed')
  const [entry] = history.listTronTransactionHistory()
  assert.equal(entry.hash, hash)
  assert.equal(entry.status, 'unknown')
  assert.equal(entry.lifecycleStatus, 'unknown')
  assert.equal(entry.explorerUrl, 'https://nile.tronscan.org/#/transaction/' + hash)
  assert.ok(!entry.events.some(event => event.status === 'broadcast'))
})


test('QA203 receipt exhaustion preserves a queryable unknown transaction, not Failed', () => {
  i18n.setLocale('en')
  const logger = new TransactionAttemptLogger(node => document.body.append(node))
  const operation = 'call to ReceiptProbe'
  const hash = 'b'.repeat(64)
  const group = logger.log(`${operation} pending...`)
  logger.log(`${operation} errored: Transaction ${hash} not visible after 120s`, { txResult: { receiptPending: true, transactionHash: hash } })
  assert.equal(group.root.dataset.status, 'unknown')
  assert.match(group.root.textContent, /Unknown/)
  assert.match(group.root.textContent, new RegExp(hash))
  assert.doesNotMatch(group.root.textContent, /Failed|try again/i)
  assert.equal(group.root.querySelector('[data-id="transactionAttemptRetry"]'), null)
})

test('QA203 unknown attempt status checks are read-only, hash-bound and context-bound', async () => {
  const hash = 'c'.repeat(64)
  for (const mode of ['success', 'reverted', 'not_found', 'pending', 'wrong-hash', 'context-before', 'context-during', 'error']) {
    let context = 'nile'; const queries = []
    const logger = new TransactionAttemptLogger(node => document.body.append(node), () => {}, {
      capture: () => context,
      query: async value => {
        queries.push(value)
        if (mode === 'context-during') context = 'shasta'
        if (mode === 'error') throw new Error('offline')
        return { ok: true, status: ['wrong-hash', 'context-during'].includes(mode) ? 'success' : mode, txHash: mode === 'wrong-hash' ? 'd'.repeat(64) : hash }
      }
    })
    const group = logger.log('creation of CheckProbe pending...')
    logger.log('creation of CheckProbe errored: unconfirmed', { txResult: { broadcastUncertain: true, transactionHash: hash } })
    const button = group.root.querySelector('[data-id="transactionAttemptCheckStatus"]')
    assert.ok(button)
    if (mode === 'context-before') context = 'shasta'
    await button.onclick()
    assert.deepEqual(queries, mode === 'context-before' ? [] : [hash], mode)
    assert.equal(group.root.dataset.status, mode === 'success' ? 'success' : mode === 'reverted' ? 'error' : 'unknown', mode)
    assert.equal(group.root.querySelector('[data-id="transactionAttemptRetry"]'), null)
    assert.equal(button.disabled, false)
    assert.equal(button.isConnected, !['success', 'reverted'].includes(mode), mode)
  }
})

test('QA203 absent and expired lookups are distinct without offering a blind resend', async () => {
  i18n.setLocale('en')
  const hash = 'e'.repeat(64)
  for (const status of ['not_found', 'expired']) {
    const expiration = Date.now() - 1000
    const logger = new TransactionAttemptLogger(node => document.body.append(node), () => {}, {
      capture: () => 'nile',
      query: async (value, context) => {
        assert.equal(value, hash)
        assert.equal(context.transactionExpiration, expiration)
        return { ok: true, status, txHash: hash }
      }
    })
    const group = logger.log('creation of ExpiryProbe pending...')
    logger.log('creation of ExpiryProbe errored: unconfirmed', { txResult: { broadcastUncertain: true, transactionHash: hash, transactionExpiration: expiration } })
    await group.root.querySelector('[data-id="transactionAttemptCheckStatus"]').onclick()
    assert.match(group.root.textContent, status === 'expired' ? /expired/i : /not found/i)
    assert.equal(group.root.querySelector('[data-id="transactionAttemptRetry"]'), null)
  }
})
