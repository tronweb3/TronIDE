/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { JSDOM } = require(require.resolve('jsdom', { paths: [path.dirname(require.resolve('nightwatch/package.json'))] }))
const dom = new JSDOM('<html><body></body></html>'); global.window = dom.window; global.document = dom.window.document
Object.defineProperty(global, 'navigator', { configurable: true, value: dom.window.navigator })
const { TransactionAttemptLogger } = require('../src/app/udapp/transaction-attempt-logger')
const { captureRetryContext } = require('../src/app/udapp/transaction-retry-context')
const i18n = require('../../../libs/remix-ui/i18n')
function fixture () {
  const context = { provider: 'injected', contextEpoch: 1, network: { id: 'nile' }, vmProfile: null, workspace: 'qa214' }
  let account = 'account-one'; let wallet = { defaultAddress: { base58: account }, fullNode: { host: 'https://nile.invalid' } }
  const host = { _deploymentExecutionContext: () => context, settingsUI: { getSelectedAccount: () => account }, blockchain: { web3: () => wallet } }
  return { context, host, wallet, setAccount: value => { account = value }, replaceWallet: () => { wallet = { ...wallet } } }
}
for (const change of ['none', 'network', 'epoch', 'workspace', 'account', 'wallet-account', 'provider', 'endpoint', 'wallet-object', 'unknown-network', 'missing-account', 'missing-epoch', 'away-back']) {
  test('QA214 retry uses immutable original context: ' + change, () => {
    const f = fixture(); let calls = 0
    const logger = new TransactionAttemptLogger(node => document.body.append(node), () => {}, { captureRetry: () => captureRetryContext(f.host) })
    const attempt = logger.log('creation of Storage pending...', { retry: () => calls++ })
    logger.log('creation of Storage errored: Transaction signature timed out.')
    if (change === 'network') f.context.network.id = 'shasta'
    if (change === 'epoch') f.context.contextEpoch++
    if (change === 'workspace') f.context.workspace = 'other'
    if (change === 'account') f.setAccount('account-two')
    if (change === 'wallet-account') f.wallet.defaultAddress.base58 = 'account-two'
    if (change === 'provider') f.context.provider = 'web3'
    if (change === 'endpoint') f.wallet.fullNode.host += '/different-route'
    if (change === 'wallet-object') f.replaceWallet()
    if (change === 'unknown-network') f.context.network.id = null
    if (change === 'missing-account') f.setAccount(null)
    if (change === 'missing-epoch') f.context.contextEpoch = null
    if (change === 'away-back') f.context.contextEpoch += 2
    attempt.root.querySelector('[data-id="transactionAttemptRetry"]').click()
    assert.equal(calls, change === 'none' ? 1 : 0)
    if (change !== 'none') assert.match(attempt.root.textContent, /Start a new transaction/)
  })
}
test('QA214 original missing context cannot become permission later; known VM context remains retryable', () => {
  const f = fixture(); f.context.network.id = null
  const unknown = captureRetryContext(f.host); f.context.network.id = 'nile'; assert.equal(unknown(), false)
  f.context.provider = 'vm'; f.context.network = null; f.context.vmProfile = 'tron'; const vm = captureRetryContext(f.host)
  assert.equal(vm(), true); f.context.vmProfile = 'other'; assert.equal(vm(), false)
})
test('QA214 stale retry refusal is authored localized copy, not an upstream-error rewrite', () => {
  for (const [locale, text] of [['zh-CN', '请核对当前网络'], ['zh-TW', '請確認目前網路']]) {
    i18n.setLocale(locale); const f = fixture(); let calls = 0
    const logger = new TransactionAttemptLogger(node => document.body.append(node), () => {}, { captureRetry: () => captureRetryContext(f.host) })
    const attempt = logger.log('creation of Storage pending...', { retry: () => calls++ })
    logger.log('creation of Storage errored: Transaction signature timed out. RAW_PROVIDER_DETAIL')
    f.context.contextEpoch++; attempt.root.querySelector('[data-id="transactionAttemptRetry"]').click()
    assert.equal(calls, 0); assert.ok(attempt.root.textContent.includes(text)); assert.ok(attempt.root.textContent.includes('RAW_PROVIDER_DETAIL'))
  }
  i18n.setLocale('en')
})
