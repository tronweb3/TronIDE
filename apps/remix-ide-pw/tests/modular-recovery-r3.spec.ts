import { test, expect } from '@playwright/test'
import { gotoHome, ensureSidePanel, expandRunModule, activateUml, createFile, setEditorText, saveCurrentFile, blockCompilerSources } from './helpers'

test.beforeEach(async ({ page }) => {
  await blockCompilerSources(page)
  await page.addInitScript(() => localStorage.setItem('usageIntroductionModalOpened', 'true'))
})

test('R3: failed permission persistence retains the draft; keyboard removal can be cancelled', { tag: '@gate' }, async ({ page }) => {
  await gotoHome(page)
  await page.evaluate(() => localStorage.setItem('plugins/permissions', JSON.stringify({ fileManager: { writeFile: { synthetic: { allow: true, hash: 'synthetic' } } } })))
  await ensureSidePanel(page, 'pluginManager', '[data-id="pluginManagerComponentPluginManager"]')
  await page.locator('[data-id="pluginManagerPermissionsButton"]').click()
  const checkbox = page.locator('#permission-checkbox-fileManager-writeFile-synthetic')
  await checkbox.uncheck()
  await page.evaluate(() => {
    const set = Storage.prototype.setItem
    ;(window as any).restorePermissionStorage = () => { Storage.prototype.setItem = set }
    Storage.prototype.setItem = function (key, value) {
      if (key === 'plugins/permissions') throw new DOMException('Synthetic quota failure', 'QuotaExceededError')
      return set.call(this, key, value)
    }
  })
  const errors: string[] = []; page.on('pageerror', e => errors.push(String(e)))
  await page.locator('#modal-footer-ok').click()
  await expect(page.locator('[data-id="pluginManagerPermissionError"]')).toContainText('could not be saved')
  await expect(checkbox).not.toBeChecked()
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('plugins/permissions')!).fileManager.writeFile.synthetic.allow)).toBe(true)
  await page.evaluate(() => (window as any).restorePermissionStorage())
  await page.locator('#modal-footer-ok').click()
  await expect(page.locator('#modal-dialog')).toHaveCount(0)
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('plugins/permissions')!).fileManager.writeFile.synthetic.allow)).toBe(false)
  expect(errors).toEqual([])
  await page.locator('[data-id="pluginManagerPermissionsButton"]').click()
  const remove = page.getByRole('button', { name: 'Remove permission', exact: true })
  await remove.focus(); await remove.press('Enter')
  await expect(checkbox).toHaveCount(0)
  await page.locator('#modal-footer-cancel').click()
  await page.locator('[data-id="pluginManagerPermissionsButton"]').click()
  await expect(checkbox).not.toBeChecked()
  await page.locator('#modal-dialog .modal-content').screenshot({ animations: 'disabled', path: test.info().outputPath('permission-recovery.png') })
})

test('R3: failed theme fetch keeps the working stylesheet and a retry updates UML', { tag: '@gate' }, async ({ page }) => {
  await gotoHome(page)
  const source = 'pragma solidity ^0.8.20; contract ThemeDiagram { uint public value; }'
  await createFile(page, 'ThemeDiagram.sol'); await setEditorText(page, source); await saveCurrentFile(page, 'ThemeDiagram.sol', source)
  await activateUml(page)
  await expect(page.locator('[data-id="umlDiagram"] svg')).toBeVisible()
  const dark = await page.locator('[data-id="umlDiagram"]').innerHTML()
  await ensureSidePanel(page, 'settings', '[data-id="settingsTabThemePanel"]')
  const previous = await page.locator('#theme-link').getAttribute('href')
  let release = () => {}; const held = new Promise<void>(resolve => { release = resolve })
  await page.route('**/remix-light_*.css', async route => { await held; await route.continue().catch(() => {}) })
  await page.route('**/remix-black_*.css', route => route.abort())
  try {
    await page.locator('[data-id="settingsTabThemeLabelLight"]').click()
    await page.locator('[data-id="settingsTabThemeLabelBlack"]').click()
    await expect(page.locator('[data-shared="tooltipPopup"]')).toContainText('previous theme was kept')
    await expect(page.locator('#theme-link')).toHaveAttribute('href', previous!)
    await expect(page.locator('[data-id="settingsTabThemeDark"]')).toBeChecked()
    expect(await page.evaluate(() => Boolean((document.getElementById('theme-link') as HTMLLinkElement).sheet))).toBe(true)
  } finally {
    release()
    await page.unroute('**/remix-light_*.css')
    await page.unroute('**/remix-black_*.css')
  }
  await page.locator('[data-id="settingsTabThemeLabelLight"]').click()
  await expect(page.locator('#theme-link')).toHaveAttribute('href', /remix-light_/)
  await ensureSidePanel(page, 'solidityUml', '[data-id="solidityUmlPanel"]')
  await expect.poll(() => page.locator('[data-id="umlDiagram"]').innerHTML()).not.toBe(dark)
  await page.locator('[data-id="solidityUmlPanel"]').screenshot({ path: test.info().outputPath('light-uml.png') })
})

test('R3: loading an execution tool retains the focused toggle', { tag: '@gate' }, async ({ page }) => {
  let release = () => {}; const held = new Promise<void>(resolve => { release = resolve })
  await page.route(/execution-tools-ui.*\.js/, async route => { await held; await route.continue() })
  await gotoHome(page); await ensureSidePanel(page, 'udapp', '#runTabView')
  const toggle = page.locator('[data-id="vmSnapshotsCardToggle"]')
  try {
    await toggle.focus(); await toggle.press('Enter')
    await expect(toggle).toBeFocused()
    release()
    await expect(page.locator('[data-id="vmSnapshotLabel"]')).toBeVisible()
    await expect(toggle).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(page.locator('[data-id="vmSnapshotRefresh"]')).toBeFocused()
  } finally { release() }
})

test('R3: encrypted unlock is single-flight with localized error feedback', { tag: '@gate' }, async ({ page }) => {
  await gotoHome(page); await ensureSidePanel(page, 'udapp', '#runTabView'); await expandRunModule(page, 'encryptedSyncCard')
  await page.locator('#headerInterfaceLanguage').selectOption('zh-CN')
  const card = page.locator('[data-id="encryptedSyncCard"]')
  await card.locator('[data-id="encryptedSyncPassphrase"]').fill('short')
  await card.locator('[data-id="encryptedSyncUnlock"]').click()
  await expect(card.locator('[data-id="encryptedSyncStatus"]')).toContainText('恢复口令')
  await expect(card.locator('[data-id="encryptedSyncStatus"]')).not.toContainText('passphrase')
  await page.locator('#headerInterfaceLanguage').selectOption('en')
  await card.locator('[data-id="encryptedSyncPassphrase"]').fill('synthetic-recovery-phrase')
  await page.evaluate(() => {
    const w = window as any; w.pendingDerivations = []
    const derive = crypto.subtle.deriveKey.bind(crypto.subtle)
    crypto.subtle.deriveKey = (...args: any[]) => new Promise<CryptoKey>((resolve, reject) => { w.pendingDerivations.push(() => derive(...args).then(resolve, reject)) })
  })
  await card.locator('[data-id="encryptedSyncUnlock"]').click()
  await expect(card.locator('[data-id="encryptedSyncUnlock"]')).toBeDisabled()
  await expect(card.locator('[data-id="encryptedSyncStatus"]')).toContainText('Unlocking')
  expect(await page.evaluate(() => (window as any).pendingDerivations.length)).toBe(1)
  await page.evaluate(() => (window as any).pendingDerivations.forEach((finish: any) => finish()))
  await expect(card).toContainText('Unlocked for this tab')
  await expect(card.locator('[data-id="encryptedSyncUnlock"]')).toBeEnabled()
})

test('R3: recovery retries the same downloaded file after a wrong phrase', { tag: '@gate' }, async ({ page }) => {
  await gotoHome(page); await ensureSidePanel(page, 'udapp', '#runTabView'); await expandRunModule(page, 'encryptedSyncCard')
  const card = page.locator('[data-id="encryptedSyncCard"]')
  await card.locator('[data-id="encryptedSyncPassphrase"]').fill('synthetic-right-phrase')
  await card.locator('[data-id="encryptedSyncUnlock"]').click()
  await expect(card).toContainText('Unlocked for this tab')
  await card.locator('[data-id="encryptedSyncQueue"]').click()
  await expect(card).toContainText('Latest encrypted backup saved')
  const downloading = page.waitForEvent('download'); await card.locator('[data-id="encryptedSyncDownload"]').click()
  const path = (await (await downloading).path())!
  await card.locator('[data-id="encryptedSyncClose"]').click()
  const choosing = page.waitForEvent('filechooser'); await card.locator('[data-id="encryptedSyncRestore"]').click(); await (await choosing).setFiles(path)
  const phrase = page.locator('[data-id="encryptedRestorePassphrase"]')
  await phrase.fill('synthetic-wrong-phrase'); await page.locator('#modal-footer-ok').click()
  await expect(page.locator('[data-id="encryptedRestoreError"]')).toContainText('invalid')
  await expect(phrase).toHaveValue(''); await expect(phrase).toBeFocused()
  await phrase.fill('synthetic-right-phrase'); await page.locator('#modal-footer-ok').click()
  await expect(page.locator('[data-id="encryptedRestorePreview"]')).toBeVisible()
  await expect(phrase).toHaveCount(0)
  await page.locator('#modal-dialog .modal-content').screenshot({ animations: 'disabled', path: test.info().outputPath('backup-retry-preview.png') })
  await page.locator('#modal-footer-ok').click()
})

test('R3: chat quota failure warns, retains an export and saves on the next successful reply', { tag: '@gate' }, async ({ page }) => {
  let replies = 0
  await page.route('https://r3-storage.invalid/**', route => route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }, contentType: 'application/json', body: JSON.stringify({ id: 'r3', type: 'message', role: 'assistant', model: 'synthetic', content: [{ type: 'text', text: 'STORAGE-ANSWER-' + (++replies) }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }) }))
  await gotoHome(page)
  await page.locator('[data-id="aiWorkspaceActionsToggle"]').setChecked(false, { force: true })
  await page.locator('[data-id="aiStreamingToggle"]').setChecked(false, { force: true })
  await page.locator('[data-id="aiBaseUrlInput"]').fill('https://r3-storage.invalid')
  await page.locator('[data-id="aiApiKeyInput"]').fill('synthetic')
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put
    ;(window as any).restoreChatStorage = () => { IDBObjectStore.prototype.put = put }
    IDBObjectStore.prototype.put = function (value, key) {
      if (key === 'chatList') throw new DOMException('Synthetic storage quota exceeded', 'QuotaExceededError')
      return put.call(this, value, key)
    }
  })
  const input = page.locator('.textarea-wrapper textarea')
  await input.fill('Check chat history persistence'); await input.press('Enter')
  await expect(page.getByText('STORAGE-ANSWER-1', { exact: true })).toBeVisible()
  await expect(page.locator('[data-id="aiChatSaveError"]')).toContainText('Download it')
  await page.getByTestId('chat-history-oper-trigger').click()
  const downloading = page.waitForEvent('download')
  await page.getByRole('menuitem', { name: 'Download chat history' }).click()
  const file = (await (await downloading).path())!
  expect(await (await import('node:fs/promises')).readFile(file, 'utf8')).toContain('STORAGE-ANSWER-1')
  await page.evaluate(() => (window as any).restoreChatStorage())
  await input.fill('Storage is available again'); await input.press('Enter')
  await expect(page.getByText('STORAGE-ANSWER-2', { exact: true })).toBeVisible()
  await expect(page.locator('[data-id="aiChatSaveError"]')).toHaveCount(0)
  await page.reload({ waitUntil: 'domcontentloaded' })
  const settingsHeader = page.locator('.ai-topset-wrapper .ant-collapse-header')
  if (await settingsHeader.getAttribute('aria-expanded') === 'true') await settingsHeader.click()
  await page.locator('[data-id="aiToggleEarlierConversations"]').click()
  await expect(page.getByText('STORAGE-ANSWER-1', { exact: true })).toBeVisible()
  await expect(page.getByText('STORAGE-ANSWER-2', { exact: true })).toBeVisible()
})

test('R3: common text fields keep associated names after values are filled', { tag: '@gate' }, async ({ page }) => {
  await gotoHome(page)
  const composer = page.getByRole('textbox', { name: 'Message to AI assistant', exact: true })
  await composer.fill('Unsent disposable draft')
  await expect(composer).toHaveValue('Unsent disposable draft')
  const search = page.getByRole('textbox', { name: 'Search with transaction hash or address', exact: true })
  await search.fill('disposable-search')
  await expect(search).toHaveValue('disposable-search')
  if (!await page.locator('#icon-panel [plugin="solidityUnitTesting"]').count()) {
    await ensureSidePanel(page, 'pluginManager', '[data-id="pluginManagerComponentPluginManager"]')
    await page.locator('[data-id="pluginManagerComponentActivateButtonsolidityUnitTesting"]').click()
  }
  await ensureSidePanel(page, 'solidityUnitTesting', '#testView')
  await expect(page.locator('label[for="utPath"]')).not.toHaveText('')
  await expect(page.locator('#utPath')).toBeVisible()
  await page.locator('#headerInterfaceLanguage').selectOption('zh-CN')
  await expect(composer).toHaveCount(0)
  await expect(page.locator('.textarea-wrapper textarea')).toHaveAttribute('aria-label', '发送给 AI 助手的消息')
  await expect(page.locator('.textarea-wrapper textarea')).toHaveValue('Unsent disposable draft')
})

test('R3: a stalled ZK download times out and the same button can deliver a real ZIP', { tag: '@gate' }, async ({ page }) => {
  test.setTimeout(120_000)
  await gotoHome(page); await ensureSidePanel(page, 'udapp', '#runTabView'); await expandRunModule(page, 'zkTeachingCard')
  let release = () => {}; const held = new Promise<void>(resolve => { release = resolve })
  await page.route('**/assets/zk-teaching/groth16/tronide-groth16-package.json', async route => { await held; await route.continue().catch(() => {}) })
  const button = page.locator('[data-id="zkTeachingDownload"]')
  try {
    await button.click(); await expect(button).toBeDisabled()
    await expect(page.locator('[data-id="zkTeachingStatus"]')).toContainText('could not be exported', { timeout: 40_000 })
    await expect(button).toBeEnabled()
    await expect(page.locator('[data-shared="tooltipPopup"]')).toContainText('timed out')
  } finally { release(); await page.unroute('**/assets/zk-teaching/groth16/tronide-groth16-package.json') }
  const downloading = page.waitForEvent('download')
  await button.click()
  const download = await downloading
  expect(download.suggestedFilename()).toBe('tronide-groth16-teaching-package.zip')
  const zip = await (await import('jszip')).default.loadAsync(await (await import('node:fs/promises')).readFile((await download.path())!))
  expect(zip.file('public/valid-proof.json')).not.toBeNull()
  expect(zip.file('tests/verify.mjs')).not.toBeNull()
  await expect(page.locator('[data-id="zkTeachingStatus"]')).toContainText('Download ready')
  await expect(button).toBeEnabled()
})
