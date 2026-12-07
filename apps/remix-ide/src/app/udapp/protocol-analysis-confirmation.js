/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
const modal = require('../ui/modaldialog')
const { html: yo, i18nText } = require('../../../../../libs/remix-ui/i18n/dom')
const { uiError } = require('../../../../../libs/remix-ui/i18n/messages')
const { uiMessage, registerMessages } = require('../../../../../libs/remix-ui/i18n/runtime')
// Confirmation-only translations load with the opt-in UI, not the cold entry.
registerMessages({
  'zh-CN': {
    'Automatic library deployments': '自动部署库',
    'This attempt will deploy {count} new library contract(s), then the main contract: {total} transactions in total.': '本次将新部署 {count} 个库合约，再部署主合约，共 {total} 笔交易。',
    'Already deployed libraries are not reused automatically. On public networks, each transaction consumes resources and may incur fees.': '不会自动复用已部署的库。在公共网络上，每笔交易都会消耗资源，并可能产生费用。',
    'Deploy libraries and contract': '部署库及主合约',
    'Incomplete compatibility analysis': '兼容性分析未完成',
    'Compatibility could not be fully checked for {contract}.': '无法完整检查 {contract} 的兼容性。',
    'Some Prague/Osaka dependencies may not have been detected. The current environment does not confirm both upgrades are active. Deployment or later calls may fail and spend fees.': '可能尚未检测到部分 Prague/Osaka 依赖，当前环境未确认两项升级均已激活。部署或后续调用可能失败并消耗费用。',
    'Continue only if you have reviewed this contract. This choice applies to this deployment only.': '请仅在审核此合约后继续。本次选择仅适用于此次部署。',
    'Continue anyway': '仍然继续'
  },
  'zh-TW': {
    'Automatic library deployments': '自動部署程式庫',
    'This attempt will deploy {count} new library contract(s), then the main contract: {total} transactions in total.': '本次將新部署 {count} 個程式庫合約，再部署主合約，共 {total} 筆交易。',
    'Already deployed libraries are not reused automatically. On public networks, each transaction consumes resources and may incur fees.': '不會自動重複使用已部署的程式庫。在公共網路上，每筆交易都會消耗資源，並可能產生費用。',
    'Deploy libraries and contract': '部署程式庫及主合約',
    'Incomplete compatibility analysis': '兼容性分析未完成',
    'Compatibility could not be fully checked for {contract}.': '無法完整檢查 {contract} 的兼容性。',
    'Some Prague/Osaka dependencies may not have been detected. The current environment does not confirm both upgrades are active. Deployment or later calls may fail and spend fees.': '可能尚未偵測到部分 Prague/Osaka 依賴，目前環境未確認兩項升級均已啟用。部署或後續呼叫可能失敗並消耗費用。',
    'Continue only if you have reviewed this contract. This choice applies to this deployment only.': '請僅在審核此合約後繼續。本次選擇僅適用於此次部署。',
    'Continue anyway': '仍然繼續'
  }
})

// Per-attempt risk acknowledgement, never a persisted bypass or a claim that
// an incomplete scan proved compatibility. Close, backdrop and Esc cancel.
export async function confirmIncompleteDeployment (contractName, assertCurrent) {
  assertCurrent()
  const accepted = await new Promise(resolve => {
    const body = yo`<div data-id="protocolAnalysisConfirmation">
      <p>${i18nText(uiMessage('Compatibility could not be fully checked for {contract}.', { contract: contractName || 'contract' }))}</p>
      <p>${i18nText('Some Prague/Osaka dependencies may not have been detected. The current environment does not confirm both upgrades are active. Deployment or later calls may fail and spend fees.')}</p>
      <p>${i18nText('Continue only if you have reviewed this contract. This choice applies to this deployment only.')}</p>
    </div>`
    modal('Incomplete compatibility analysis', body,
      { label: 'Continue anyway', fn: () => resolve(true) },
      { label: 'Cancel', fn: () => resolve(false) }, '#modal-footer-cancel')
  })
  assertCurrent()
  if (!accepted) throw uiError('Deployment cancelled. Nothing was sent.')
}

// Separate from protocol uncertainty: disclose all extra library transactions
// once per operation, before the first signature/broadcast. No address cache.
export async function confirmAutomaticLibraryDeployment (plan, assertCurrent) {
  assertCurrent()
  if (!Number.isSafeInteger(plan?.count) || plan.count < 1 || !Array.isArray(plan.libraries) || plan.libraries.length !== plan.count || plan.libraries.some(name => typeof name !== 'string')) throw uiError('Automatic library deployment confirmation is unavailable. Nothing was sent.')
  const accepted = await new Promise(resolve => {
    const body = yo`<div data-id="automaticLibraryDeploymentConfirmation" data-library-count=${plan.count}>
      <p>${i18nText('This attempt will deploy {count} new library contract(s), then the main contract: {total} transactions in total.', { count: plan.count, total: plan.count + 1 })}</p>
      <p>${i18nText('Already deployed libraries are not reused automatically. On public networks, each transaction consumes resources and may incur fees.')}</p>
      <ul>${plan.libraries.map(name => yo`<li><code>${name}</code></li>`)}</ul>
    </div>`
    modal('Automatic library deployments', body,
      { label: 'Deploy libraries and contract', fn: () => resolve(true) },
      { label: 'Cancel', fn: () => resolve(false) }, '#modal-footer-cancel')
  })
  assertCurrent()
  if (!accepted) throw uiError('Deployment cancelled. Nothing was sent.')
}
