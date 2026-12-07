import { test, expect } from '@playwright/test'
import { blockCompilerSources, gotoHome, ensureFilePanel, readSavedFile } from './helpers'

test('QA250 #89 incomplete project warning updates in the same preview across all interface languages', async ({ page }) => {
  await blockCompilerSources(page); await gotoHome(page); await ensureFilePanel(page)
  await page.locator('[data-id="workspaceCreate"]').click()
  await page.locator('#workspaceCreateName').fill('qa250-warning-preview')
  await page.locator('#wsTemplateSelect').selectOption('empty')
  await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
  await expect(page.locator('#workspacesSelect')).toHaveValue('qa250-warning-preview')
  const source = '// No compiler output: this hand-off is intentionally incomplete.'
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'Anchor.sol', mimeType: 'text/plain', buffer: Buffer.from(source) })
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  await page.locator('.homeIcon[role="button"]').click()
  const advanced = page.locator('[data-id="landingAdvancedToolsToggle"]')
  if (await advanced.getAttribute('aria-expanded') === 'false') await advanced.click()
  const downloading = page.waitForEvent('download')
  await page.locator('[data-id="landingProjectBundleExport"]').click()
  await page.locator('#modal-footer-ok').click()
  const path = await (await downloading).path()
  const chooser = page.waitForEvent('filechooser')
  await page.locator('[data-id="landingProjectBundleImport"]').click()
  await (await chooser).setFiles(path!)
  const warnings = page.locator('[data-id="landingProjectBundleWarnings"]')
  const translations = [
    ['en', 'This project bundle is incomplete; inspect missing and reproduction fields before attempting a local build.'],
    ['zh-CN', '此项目包不完整；尝试本地构建前，请检查缺少项和复现说明。'],
    ['zh-TW', '此專案套件不完整；嘗試本機建置前，請檢查缺少項目和重現說明。'],
    ['en', 'This project bundle is incomplete; inspect missing and reproduction fields before attempting a local build.']
  ]
  for (const [locale, text] of translations) {
    await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
    await expect(warnings).toContainText(text)
    if (locale !== 'en') await expect(warnings).not.toContainText('This project bundle is incomplete;')
  }
  await page.locator('#modal-footer-cancel').click()
  await ensureFilePanel(page)
  await expect(page.locator('#workspacesSelect')).toHaveValue('qa250-warning-preview')
  expect(await readSavedFile(page, 'Anchor.sol')).toBe(source)
})
