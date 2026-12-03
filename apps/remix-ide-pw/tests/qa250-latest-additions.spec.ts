import { test, expect } from '@playwright/test'
import { gotoHome, ensureFilePanel, ensureSidePanel, blockCompilerSources, setEditorText, getEditorText, readSavedFile } from './helpers'
import { MOCK_FULLNODE } from './fixtures/qa100-pending-wallet'
const language = '[data-id=headerInterfaceLanguage]'

test('QA250-91 Foundry source remains searchable before a large dependency tree', { tag: '@gate' }, async ({ page }) => {
  await blockCompilerSources(page); await gotoHome(page)
  const workspace = await page.locator('#workspacesSelect').inputValue()
  await page.evaluate(workspace => {
    const fs = (window as any).remixFileSystem
    const root = '.workspaces/' + workspace
    for (const dir of ['lib', 'lib/dependency', 'lib/dependency/contracts', 'src', 'library']) if (!fs.existsSync(root + '/' + dir)) fs.mkdirSync(root + '/' + dir)
    for (let n = 0; n < 250; n++) fs.writeFileSync(root + '/lib/dependency/contracts/' + n + '.sol', '// QA250_FOUNDRY dependency')
    fs.writeFileSync(root + '/src/Token.sol', '// QA250_FOUNDRY real source')
    fs.writeFileSync(root + '/library/Own.sol', '// QA250_FOUNDRY owned library')
  }, workspace)
  await ensureSidePanel(page, 'globalSearch', '[data-id=globalSearchInput]')
  await page.locator('[data-id=globalSearchInput]').fill('QA250_FOUNDRY')
  await expect(page.locator('[data-id=globalSearchMeta]')).toContainText('2 results')
  await expect(page.locator('[data-id=globalSearchPanel]')).toContainText('src/Token.sol')
  await expect(page.locator('[data-id=globalSearchPanel]')).not.toContainText('lib/dependency')
  await page.locator('[data-id=globalSearchExclude]').fill('')
  await expect(page.locator('[data-id=globalSearchPanel]')).toContainText('lib/dependency')
  await expect(page.locator('[data-id=globalSearchPanel]')).toContainText('src/Token.sol')
})

test('QA250-92 inactive wallet zero resources differ from unavailable RPC data', { tag: '@gate' }, async ({ page }) => {
  await page.addInitScript({ content: MOCK_FULLNODE + `
    window.__qa250ResourceFailure = false;
    window.tronWeb.trx.getAccountResources = async () => { if(window.__qa250ResourceFailure) throw new Error('synthetic transport failure'); return {} };
    window.tronWeb.trx.getAccount = async () => ({});
  ` })
  await blockCompilerSources(page); await gotoHome(page)
  await ensureSidePanel(page, 'udapp', '#selectExEnvOptions')
  await page.locator('#selectExEnvOptions').selectOption('injected')
  await expect(page.locator('[data-id=walletResources]')).toContainText('0 Energy · 0 Bandwidth')
  await expect(page.locator('[data-id=walletAccountInactive]')).toHaveText('Account not activated.')
  await page.locator(language).selectOption('zh-CN')
  await expect(page.locator('[data-id=walletAccountInactive]')).toHaveText('账户未激活。')
  await page.evaluate(() => { (window as any).__qa250ResourceFailure = true })
  await page.locator('#txorigin').dispatchEvent('change')
  await expect(page.locator('[data-id=walletResources]')).toContainText('—')
  await expect(page.locator('[data-id=walletAccountInactive]')).toHaveCount(0)
})

test('QA250-94 Home lazy-load failure is localized and a fresh click recovers', { tag: '@gate' }, async ({ page }) => {
  await blockCompilerSources(page); await gotoHome(page)
  await page.locator(language).selectOption('zh-CN')
  const toggle = page.locator('[data-id=landingAdvancedToolsToggle]')
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
  let failures = 0
  await page.route(/\/(?:\d+|tron-project-bundle)[.][^/]*\.js(?:\?.*)?$/, route => failures++ === 0 ? route.abort('failed') : route.continue())
  await page.locator('[data-id=landingProjectBundleExport]').click()
  await page.locator('#modal-footer-ok').click()
  const toast = page.locator('[data-shared=tooltipPopup]').filter({ hasText: '此功能未能加载' })
  await expect(toast).toBeVisible()
  expect(failures).toBeGreaterThan(0)
  await expect(toast).not.toContainText('Loading chunk')
  await page.locator(language).selectOption('zh-TW')
  await expect(page.locator('[data-shared=tooltipPopup]').filter({ hasText: '此功能未能載入' })).toBeVisible()
  await page.locator('[data-id=landingProjectBundleExport]').click()
  const download = page.waitForEvent('download')
  await page.locator('#modal-footer-ok').click()
  expect((await download).suggestedFilename()).toMatch(/^tronide-project-.*\.json$/)
})

test('QA251-32 Apply with an unsaved later file changes neither the earlier file nor the draft', { tag: '@gate' }, async ({ page }) => {
  await blockCompilerSources(page); await gotoHome(page); await ensureFilePanel(page)
  await page.locator('[data-id=workspaceCreate]').click()
  await page.locator('[data-id=modalDialogCustomPromptTextCreate]').fill('qa251-unsaved')
  await page.locator('[data-id=modalDialogCustomSelectTemplate]').selectOption('empty')
  await page.locator('[data-id=workspacesModalDialog-modal-footer-ok-react]').click()
  await expect(page.locator('#workspacesSelect')).toHaveValue('qa251-unsaved')
  await page.locator('[data-id=fileExplorerFileUpload]').setInputFiles(['A.sol', 'B.sol'].map(name => ({ name, mimeType: 'text/plain', buffer: Buffer.from('// needle') })))
  await page.locator('[data-id="treeViewLitreeViewItemB.sol"]').click()
  await page.clock.install(); await page.clock.pauseAt(new Date(Date.now() + 1000))
  await setEditorText(page, '// needle UNSAVED')
  expect(await readSavedFile(page, 'B.sol')).toBe('// needle')
  await ensureSidePanel(page, 'globalSearch', '[data-id=globalSearchInput]')
  await page.locator('[data-id=globalSearchInput]').fill('needle')
  await page.clock.runFor(500)
  await expect(page.locator('[data-id=globalSearchMeta]')).toContainText('2 results')
  await page.locator('[data-id=globalSearchToggleReplace]').click()
  await page.locator('[data-id=globalSearchReplaceInput]').fill('changed')
  await page.clock.runFor(500)
  page.on('dialog', dialog => dialog.accept())
  await page.locator('[data-id=globalSearchApplyReplace]').click()
  await expect(page.locator('[data-id=globalSearchPanel]')).toContainText('No files changed')
  expect(await readSavedFile(page, 'A.sol')).toBe('// needle')
  expect(await readSavedFile(page, 'B.sol')).toBe('// needle')
  expect(await getEditorText(page)).toBe('// needle UNSAVED')
})
