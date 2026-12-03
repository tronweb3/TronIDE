/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test'); const assert = require('node:assert/strict')
// Core catalog only: cold Home must not depend on activation of the AI plugin.
const i18n = require('../../../libs/remix-ui/i18n')
const { getNileEnvironmentReadinessIssue: nile, getAITaskNetworkIssue: task } = require('../../../libs/remix-code-reader/src/services/aiTaskEntries.js')
const injected = { provider: 'injected', walletState: 'connected', selectedAccount: 'synthetic-address' }
const cases = [
  ['unavailable', () => nile(null)],
  ['transition', () => nile({ providerTransition: { pending: true } })],
  ['VM', () => nile({ provider: 'vm' })],
  ['non-injected', () => nile({ provider: 'http' })],
  ['wallet', () => nile({ provider: 'injected' })],
  ['Mainnet', () => nile({ ...injected, network: { id: 'main', known: true } })],
  ['Shasta', () => nile({ ...injected, network: { id: 'shasta', known: true } })],
  ['stale Nile', () => nile({ ...injected, network: { id: 'nile', known: true, stale: true } })],
  ['missing deployment', () => task('deployment', {})],
  ...['main', 'nile', 'shasta', 'vm'].map(network => ['task ' + network, () => task(network, {})])
]
for (const [name, issue] of cases) {
  test('QA213 cold Cookbook readiness localizes owned action: ' + name, () => {
    const action = issue().userAction
    assert.ok(action)
    try {
      for (const locale of ['zh-CN', 'zh-TW']) {
        i18n.setLocale(locale)
        const rendered = i18n.t(i18n.uiMessage(action))
        assert.notEqual(rendered, action)
        assert.match(rendered, /[\u3400-\u9fff]/)
      }
      i18n.setLocale('en'); assert.equal(i18n.t(i18n.uiMessage(action)), action)
    } finally { i18n.setLocale('en') }
  })
}
test('QA213 readiness localization retains safe network distinctions and no-op success', () => {
  assert.equal(nile({ ...injected, network: { id: 'nile', known: true } }), null)
  assert.equal(task('any', {}), null)
  assert.equal(task('nile', { ...injected, network: { id: 'nile', known: true } }), null)
  assert.equal(nile({ provider: 'vm' }).kind, 'provider')
  assert.match(nile({ provider: 'vm' }).userAction, /does not justify asking to unlock, reconnect, or change TronLink networks/)
})

// Approved network-specific action copy: do not derive the oracle from a
// production dictionary or accept arbitrary Chinese as a successful translation.
const networkActions = {
  en: [
    'Mainnet is blocked for this task. Switch TronLink to Nile, then check the environment again.',
    'Switch TronLink to Nile or wait for a fresh genesis-verified network check, then check the environment again.'
  ],
  'zh-CN': [
    '此任务禁止使用主网。请将 TronLink 切换到 Nile，然后重新检查环境。',
    '请将 TronLink 切换到 Nile，或等待基于创世区块的最新网络验证完成，然后重新检查环境。'
  ],
  'zh-TW': [
    '此任務禁止使用主網。請將 TronLink 切換到 Nile，然後重新檢查環境。',
    '請將 TronLink 切換到 Nile，或等待基於創世區塊的最新網路驗證完成，然後重新檢查環境。'
  ]
}
const networkCases = [
  ['Mainnet', { id: 'main', known: true }, 'MAINNET_BLOCKED', 0],
  ['Shasta', { id: 'shasta', known: true }, 'NILE_NETWORK_REQUIRED', 1],
  ['stale Nile', { id: 'nile', known: true, stale: true }, 'NETWORK_STALE', 1]
]
for (const locale of ['en', 'zh-CN', 'zh-TW']) {
  for (const [label, network, code, actionIndex] of networkCases) {
    test('QA251 #62 exact cold Cookbook network action ' + locale + ' ' + label, () => {
      const issue = nile({ ...injected, network })
      assert.equal(issue.code, code); assert.equal(issue.kind, 'network')
      assert.equal(issue.userAction, networkActions.en[actionIndex])
      try {
        i18n.setLocale(locale)
        assert.equal(i18n.t(i18n.uiMessage(issue.userAction)), networkActions[locale][actionIndex])
      } finally { i18n.setLocale('en') }
    })
  }
}
test('QA251 #62 actual Traditional actions differ from Simplified after repeated locale switches', () => {
  try {
    for (const [, network, , actionIndex] of networkCases) {
      const action = i18n.uiMessage(nile({ ...injected, network }).userAction)
      i18n.setLocale('zh-CN'); const simplified = i18n.t(action)
      i18n.setLocale('zh-TW'); const traditional = i18n.t(action)
      assert.equal(simplified, networkActions['zh-CN'][actionIndex])
      assert.equal(traditional, networkActions['zh-TW'][actionIndex])
      assert.notEqual(traditional, simplified)
      i18n.setLocale('en'); assert.equal(i18n.t(action), networkActions.en[actionIndex])
    }
  } finally { i18n.setLocale('en') }
})
