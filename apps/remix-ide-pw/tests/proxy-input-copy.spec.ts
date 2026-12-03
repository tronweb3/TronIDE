import { test, expect } from '@playwright/test'
import { dismissWelcomeModal, createFile, setEditorText, ensureSidePanel, useBuiltinCompiler } from './helpers'
const noCode = { en: 'The proxy address has no contract code. No transaction was sent.', 'zh-CN': '代理地址没有合约代码，未发送任何交易。', 'zh-TW': '代理位址沒有合約程式碼，未傳送任何交易。' }
const messages = { en: 'Enter a valid proxy contract address (T… or hex).', 'zh-CN': '请输入有效的代理合约地址（T… 或十六进制）。', 'zh-TW': '請輸入有效的代理合約地址（T… 或十六進位）。' }
for (const locale of ['en', 'zh-CN', 'zh-TW']) {
  test('QA250 existing proxy input fails before deployment with accurate copy ' + locale, { tag: '@gate' }, async ({ page }, info) => {
    test.setTimeout(90000)
    await page.addInitScript(locale => localStorage.setItem('tronide.locale', locale), locale)
    await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
    await page.route(/trongrid\.io/, route => route.abort())
    await page.goto('/#upgradeProxy=true', { waitUntil: 'domcontentloaded' }); await dismissWelcomeModal(page)
    await createFile(page, 'ProxyInput240.sol')
    await setEditorText(page, 'pragma solidity ^0.8.0; abstract contract UUPSUpgradeable {} contract ProxyInput240 is UUPSUpgradeable {}')
    await ensureSidePanel(page, 'solidity', '#versionSelector'); await useBuiltinCompiler(page)
    await page.locator('[data-id="compilerContainerCompileBtn"]').click()
    await expect(page.locator('[data-id="compiledContracts"]')).toContainText('ProxyInput240', { timeout: 30000 })
    await ensureSidePanel(page, 'udapp', '#runTabView'); await page.locator('#selectExEnvOptions').selectOption('vm-tron')
    await page.locator('#runTabView select[class^="contractNames"]').selectOption('ProxyInput240')
    await page.locator('[data-id="uupsUpgradeProxyToggle"]').check()
    const panel = page.locator('[data-id="uupsProxyUpgradePanel"]'); const address = panel.locator('[data-id="uupsProxyAddress"]')
    const submit = panel.locator('button[data-id="Upgrade Proxy - transact (not payable)"]:visible')
    // A syntactically valid but undeployed target has a distinct semantic refusal.
    await address.fill('TVm22VuHmhxAuxN9f1LfpmrJTWS8aAYG9R'); await submit.click()
    await expect(page.locator('#modal-body-id')).toHaveText(noCode[locale])
    await expect(page.locator('#modal-body-id')).not.toContainText('invalid TRON address')
    await page.locator('#modal-footer-ok').click(); await expect(page.locator('#modal-dialog')).toBeHidden()
    await expect(page.locator('[data-id="transactionAttemptGroup"]')).toHaveCount(0); await expect(page.locator('.instance')).toHaveCount(0)
    for (const value of ['', '   ', 'not-an-address', '0x' + 'a'.repeat(39), '0x' + 'a'.repeat(41), '<img src=x onerror=qa240()>']) {
      await address.fill(value); await submit.click()
      await expect(page.locator('#modal-body-id')).toHaveText(messages[locale])
      await expect(page.locator('#modal-body-id img, #modal-body-id script')).toHaveCount(0)
      await expect(page.locator('[data-id="transactionAttemptGroup"]')).toHaveCount(0); await expect(page.locator('.instance')).toHaveCount(0)
      await page.locator('#modal-footer-ok').click(); await expect(page.locator('#modal-dialog')).toBeHidden(); await expect(address).toHaveValue(value)
    }
    // Correct an invalid input in this same panel, then change empty targets.
    // Format and semantic refusals must stay distinct without poisoning retry.
    for (const target of ['0x' + '12'.repeat(20), '0x' + 'ab'.repeat(20)]) {
      await address.fill(target); await submit.click()
      await expect(page.locator('#modal-body-id')).toHaveText(noCode[locale])
      await expect(page.locator('#modal-body-id')).not.toContainText(messages[locale])
      await expect(page.locator('[data-id="transactionAttemptGroup"]')).toHaveCount(0)
      await page.locator('#modal-footer-ok').click(); await expect(page.locator('#modal-dialog')).toBeHidden()
      await expect(address).toHaveValue(target)
      await expect(page.locator('.instance')).toHaveCount(0)
    }
    await info.attach('proxy-input-only', { body: JSON.stringify({ locale, invalidInputs: 6, samePanelRecoveredEmptyTargets: 2, layer: 'actual builtin compiler and public UUPS UI; undeployed target refused; actual code read, no transaction or wallet invocation' }), contentType: 'application/json' })
  })
}
