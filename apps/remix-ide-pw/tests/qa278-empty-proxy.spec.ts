import { test, expect, Page } from '@playwright/test'
import { gotoHome, ensureFilePanel, ensureSidePanel, useBuiltinCompiler } from './helpers'
const messages = { en: 'The proxy address has no contract code. No transaction was sent.', 'zh-CN': '代理地址没有合约代码，未发送任何交易。', 'zh-TW': '代理位址沒有合約程式碼，未傳送任何交易。' }
async function setup (page: Page, locale: string) {
  await page.addInitScript(locale => localStorage.setItem('tronide.locale', locale), locale)
  await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
  await gotoHome(page); await ensureFilePanel(page)
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'NoCodeTarget.sol', mimeType: 'text/plain', buffer: Buffer.from('pragma solidity ^0.8.0; abstract contract UUPSUpgradeable {} contract NoCodeTarget is UUPSUpgradeable { uint public value=278; }') })
  await page.locator('[data-id="treeViewLitreeViewItemNoCodeTarget.sol"]').click()
  await ensureSidePanel(page, 'solidity', '#versionSelector'); await useBuiltinCompiler(page)
  if (await page.locator('#autoCompile').isChecked()) await page.locator('label[for="autoCompile"]').click()
  await page.locator('[data-id="compilerContainerCompileBtn"]').click(); await expect(page.locator('[data-id="compiledContracts"]')).toContainText('NoCodeTarget', { timeout: 45000 })
  await ensureSidePanel(page, 'udapp', '#runTabView'); await expect(page.locator('#selectExEnvOptions')).toHaveValue('vm-tron')
  await page.locator('#runTabView select[class^="contractNames"]').selectOption('NoCodeTarget'); await page.locator('[data-id="uupsUpgradeProxyToggle"]').check()
}
for (const locale of ['en', 'zh-CN', 'zh-TW']) {
  for (const target of ['empty', 'account']) {
    test(`QA278 ${locale} ${target} proxy target refuses before confirmation or deployment @gate`, async ({ page }, info) => {
      await setup(page, locale)
      const address = target === 'empty' ? '0x' + '12'.repeat(20) : await page.locator('#txorigin').inputValue()
      const panel = page.locator('[data-id="uupsProxyUpgradePanel"]'); await panel.locator('[data-id="uupsProxyAddress"]').fill(address)
      await panel.locator('button[data-id="Upgrade Proxy - transact (not payable)"]:visible').click()
      await expect(page.locator('#modal-body-id')).toBeVisible()
      await info.attach('target-refusal', { body: JSON.stringify({ address, body: await page.locator('#modal-body-id').innerText(), attempts: await page.locator('[data-id="transactionAttemptGroup"]').count(), instances: await page.locator('.instance').count() }), contentType: 'application/json' })
      await expect(page.locator('#modal-body-id')).toHaveText(messages[locale])
      await expect(page.locator('[data-id="transactionAttemptGroup"]')).toHaveCount(0); await expect(page.locator('.instance')).toHaveCount(0)
    })
  }
}
test('QA278 actual VM must never register an upgraded instance at an empty address @gate', async ({ page }, info) => {
  await setup(page, 'en')
  const panel = page.locator('[data-id="uupsProxyUpgradePanel"]'); await panel.locator('[data-id="uupsProxyAddress"]').fill('0x' + '12'.repeat(20))
  await panel.locator('button[data-id="Upgrade Proxy - transact (not payable)"]:visible').click(); await expect(page.locator('#modal-body-id')).toBeVisible()
  const proceed = page.locator('#modal-dialog').getByRole('button', { name: 'Proceed', exact: true })
  if (await proceed.isVisible()) {
    // Reproduce the old product's phantom-success path only in this newVM;
    // a correctly refused request never reaches a confirmation or a send.
    await proceed.click(); await expect(page.locator('.instance').filter({ hasText: 'Upgraded ERC1967Proxy' })).toHaveCount(1, { timeout: 30000 })
  } else await expect(page.locator('#modal-body-id')).toHaveText(messages.en)
  const attempts = page.locator('[data-id="transactionAttemptGroup"]')
  await info.attach('phantom-upgrade-proof', { body: JSON.stringify({ count: await attempts.count(), states: await attempts.evaluateAll(es => es.map(e => e.getAttribute('data-status'))), instances: await page.locator('.instance').allInnerTexts(), journal: await page.locator('[data-id="terminalJournal"]').innerText() }), contentType: 'application/json' })
  await expect(attempts).toHaveCount(0); await expect(page.locator('.instance')).toHaveCount(0)
})
for (const locale of ['en', 'zh-CN', 'zh-TW']) {
  test(`QA278 ${locale} ordinary deployed contract is not a proxy @gate`, async ({ page }, info) => {
    await setup(page, locale)
    await page.locator('[data-id="uupsUpgradeProxyToggle"]').uncheck()
    await page.locator('[data-id="Deploy - transact (not payable)"]:visible').click()
    const attempts = page.locator('[data-id="transactionAttemptGroup"]'); await expect(attempts).toHaveCount(1); await expect(attempts).toHaveAttribute('data-status', 'success')
    const instance = page.locator('.instance'); await expect(instance).toHaveCount(1)
    const address = String(await instance.getAttribute('id')).replace(/^instance/, '')
    await page.locator('[data-id="uupsUpgradeProxyToggle"]').check()
    const panel = page.locator('[data-id="uupsProxyUpgradePanel"]'); await panel.locator('[data-id="uupsProxyAddress"]').fill(address)
    await panel.locator('button[data-id="Upgrade Proxy - transact (not payable)"]:visible').click()
    const message = { en: 'The address is not an ERC1967 proxy with a deployed implementation. No transaction was sent.', 'zh-CN': '该地址不是具有已部署实现合约的 ERC1967 代理，未发送任何交易。', 'zh-TW': '該位址不是具有已部署實作合約的 ERC1967 代理，未傳送任何交易。' }[locale]
    await expect(page.locator('#modal-body-id')).toHaveText(message)
    await expect(attempts).toHaveCount(1); await expect(instance).toHaveCount(1)
    await info.attach('nonproxy-no-additional-transaction', { body: JSON.stringify({ address, locale, existingLegitimateDeployment: 1, additionalTransactions: 0, message }), contentType: 'application/json' })
  })
}
