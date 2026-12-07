import { test, expect, Page } from '@playwright/test'
import { blockCompilerSources, gotoHome, ensureSidePanel, expandRunModule, readSavedFile } from './helpers'
import { createWorkspaceBundle } from '../../../libs/remix-code-reader/src/services/tron-workspace-bundle.js'
import { createSyncEnvelope } from '../../../libs/remix-code-reader/src/services/tron-encrypted-sync.js'

const language = '[data-id="headerInterfaceLanguage"]'
async function wallet (page: Page, main: boolean) {
  await page.addInitScript(({ main }) => {
    const account = 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb'
    const host = main ? 'https://api.trongrid.io' : 'https://api.shasta.trongrid.io'
    const genesis = main ? '00000000000000001ebf88508a03865c71d452e25f4d51194196a1d22b6653dc' : '0000000000000000de1aa88295e1fcf982742f773e0419c5a9c134c994a9059e'
    ;(window as any).qa213Writes = 0
    const rejectWrite = async () => { (window as any).qa213Writes++; throw new Error('No synthetic signing authorized') }
    const trx = new Proxy({ getBlock: async () => ({ blockID: genesis }), getNodeInfo: async () => ({}), getAccount: async () => ({ balance: 10000000 }), getBalance: async () => 10000000, sign: rejectWrite, sendRawTransaction: rejectWrite }, { get: (target, key) => key in target ? (target as any)[key] : async () => undefined })
    const tronWeb = new Proxy({ ready: true, defaultAddress: { base58: account, hex: '410000000000000000000000000000000000000000' }, fullNode: { host, headers: {}, request: async () => ({}) }, solidityNode: { host }, eventServer: { host }, trx }, { get: (target, key) => key in target ? (target as any)[key] : () => undefined })
    ;(trx as any).tronWeb = tronWeb
    ;(window as any).tronWeb = tronWeb
    ;(window as any).tronLink = { ready: true, tronWeb, request: async () => [account], on () {}, removeListener () {} }
  }, { main })
}

for (const main of [true, false]) {
  test(`QA213 returned readiness: cold Cookbook ${main ? 'Mainnet' : 'Shasta'} notice and persisted notification localize without sending`, { tag: '@gate' }, async ({ page }) => {
    await wallet(page, main); await blockCompilerSources(page); await gotoHome(page)
    const toggle = page.locator('[data-id="landingAdvancedToolsToggle"]')
    if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
    await page.locator(language).selectOption('zh-CN')
    await page.locator('[data-id="landingRecipeNileDeploy"]').click()
    const text = main ? '此任务禁止使用主网。请将 TronLink 切换到 Nile，然后重新检查环境。' : '请将 TronLink 切换到 Nile，或等待基于创世区块的最新网络验证完成，然后重新检查环境。'
    await expect(page.locator('[data-shared="tooltipPopup"]').last()).toContainText(text)
    await page.locator('[data-id="headerNotificationsButton"]').click()
    const panel = page.locator('[data-id="headerNotificationsPanel"]')
    await expect(panel).toContainText(text)
    await page.locator(language).selectOption('zh-TW')
    const traditional = main ? '此任務禁止使用主網。請將 TronLink 切換到 Nile，然後重新檢查環境。' : '請將 TronLink 切換到 Nile，或等待基於創世區塊的最新網路驗證完成，然後重新檢查環境。'
    await expect(panel).toContainText(traditional)
    await expect(panel).not.toContainText('Switch TronLink')
    expect(await page.evaluate(() => (window as any).qa213Writes)).toBe(0)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.locator('[data-id="headerNotificationsButton"]').click()
    await expect(panel).toContainText(traditional)
    await page.locator(language).selectOption('en')
    await expect(panel).toContainText(main ? 'Mainnet is blocked for this task.' : 'Switch TronLink to Nile or wait for a fresh genesis-verified network check')
    expect(await page.evaluate(() => (window as any).qa213Writes)).toBe(0)
  })
}

test('QA213 returned encrypted restore: empty and oversized files translate in place without modifying workspace', { tag: '@gate' }, async ({ page }) => {
  await blockCompilerSources(page); await gotoHome(page)
  await ensureSidePanel(page, 'udapp', '#runTabView'); await expandRunModule(page, 'encryptedSyncCard')
  const card = page.locator('[data-id="encryptedSyncCard"]')
  for (const large of [false, true]) {
    const chooser = page.waitForEvent('filechooser'); await card.locator('[data-id="encryptedSyncRestore"]').click()
    await (await chooser).setFiles({ name: 'synthetic-restore.json', mimeType: 'application/json', buffer: large ? Buffer.alloc(18 * 1024 * 1024 + 1, ' ') : Buffer.from('[]') })
    const messages = large
      ? [['en', 'Encrypted outbox file is too large.'], ['zh-CN', '备份文件太大，请选择不超过 18 MiB 的备份。'], ['zh-TW', '備份檔案太大，請選擇不超過 18 MiB 的備份。']]
      : [['en', 'No valid encrypted workspace backup was found.'], ['zh-CN', '未找到有效的加密工作区备份。'], ['zh-TW', '未找到有效的加密工作區備份。']]
    for (const [locale, expected] of messages) {
      await page.locator(language).selectOption(locale)
      await expect(card.locator('[data-id="encryptedSyncStatus"]')).toHaveText(expected)
    }
    expect(await readSavedFile(page, 'Restored213.sol')).toBe('')
  }
})

test('QA213 returned encrypted restore: wrong key feedback localizes and correct explicit retry restores exact bytes', { tag: '@gate' }, async ({ page }) => {
  test.setTimeout(90000)
  const source = 'pragma solidity ^0.8.0; contract Restored213 {}\n'
  const passphrase = 'synthetic recovery phrase for QA213'
  const bundle = createWorkspaceBundle({ workspaceName: 'synthetic-backup', files: { 'Restored213.sol': source } })
  const envelope = await createSyncEnvelope(bundle, { passphrase })
  await blockCompilerSources(page); await gotoHome(page)
  await ensureSidePanel(page, 'udapp', '#runTabView'); await expandRunModule(page, 'encryptedSyncCard')
  const card = page.locator('[data-id="encryptedSyncCard"]')
  await page.locator(language).selectOption('zh-CN')
  const chooser = page.waitForEvent('filechooser'); await card.locator('[data-id="encryptedSyncRestore"]').click()
  await (await chooser).setFiles({ name: 'synthetic-encrypted.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify([{ envelope }])) })
  const phrase = page.locator('[data-id="encryptedRestorePassphrase"]')
  await phrase.fill('wrong synthetic recovery phrase'); await page.locator('#modal-footer-ok').click()
  const error = page.locator('[data-id="encryptedRestoreError"]')
  await expect(error).toContainText('口令不正确或备份已损坏，请检查口令后重试。')
  await page.locator(language).selectOption('zh-TW', { force: true })
  await expect(error).toContainText('密語不正確或備份已損壞，請檢查密語後重試。')
  await page.locator(language).selectOption('en', { force: true })
  await expect(error).toContainText('The recovery key is invalid or the encrypted sync payload was modified.')
  expect(await readSavedFile(page, 'Restored213.sol')).toBe('')
  await expect(phrase).toHaveValue('')
  await phrase.fill(passphrase); await page.locator('#modal-footer-ok').click()
  await expect(page.locator('[data-id="encryptedRestorePreview"]')).toBeVisible()
  expect(await readSavedFile(page, 'Restored213.sol')).toBe('')
  await page.locator('#modal-footer-ok').click()
  await expect.poll(() => readSavedFile(page, 'Restored213.sol')).toBe(source)
  await expect(card.locator('[data-id="encryptedSyncPassphrase"]')).toHaveValue('')
})
