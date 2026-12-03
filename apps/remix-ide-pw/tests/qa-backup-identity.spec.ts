import { test, expect, Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { gotoHome, ensureFilePanel, expandRunModule, readSavedFile, blockCompilerSources } from './helpers'
import { decryptSyncPayload } from '../../../libs/remix-code-reader/src/services/tron-encrypted-sync.js'
const phrase = 'synthetic-backup-test-phrase'
async function workspace (page: Page, name: string) {
  await ensureFilePanel(page)
  await page.locator('[data-id="workspaceCreate"]').click()
  await page.locator('input[data-id="modalDialogCustomPromptTextCreate"]').fill(name)
  await page.locator('select[data-id="modalDialogCustomSelectTemplate"]').selectOption('empty')
  await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
  await expect(page.locator('select[data-id="workspacesSelect"]')).toHaveValue(name)
}
async function card (page: Page) {
  const panel = page.locator('[data-id="encryptedSyncCard"]')
  if (!await panel.isVisible()) await page.locator('#icon-panel div[plugin="udapp"]').click()
  await expandRunModule(page, 'encryptedSyncCard')
  return panel
}
async function backup (page: Page) {
  const panel = await card(page)
  if (!await panel.locator('[data-id="encryptedSyncQueue"]').isEnabled()) {
    await panel.locator('[data-id="encryptedSyncPassphrase"]').fill(phrase)
    await panel.locator('[data-id="encryptedSyncUnlock"]').click()
    await expect(panel.locator('[data-id="encryptedSyncStatus"]')).toContainText('Unlocked for this tab')
  }
  await panel.locator('[data-id="encryptedSyncQueue"]').click()
  await expect(panel.locator('[data-id="encryptedSyncStatus"]')).toContainText('Latest encrypted backup saved')
  const downloaded = page.waitForEvent('download')
  await panel.locator('[data-id="encryptedSyncDownload"]').click()
  const path = (await (await downloaded).path())!
  return { path, entries: JSON.parse(await readFile(path, 'utf8')) }
}
test('QA218: Unicode workspaces remain separate through encrypted download and independent restore', async ({ page, browser }) => {
  test.setTimeout(150_000)
  await blockCompilerSources(page); await gotoHome(page)
  const names = ['测试一', '测试二']
  let result: Awaited<ReturnType<typeof backup>>
  for (const name of names) {
    await workspace(page, name)
    await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'Source.sol', mimeType: 'text/plain', buffer: Buffer.from('// ' + name) })
    result = await backup(page)
  }
  expect(result!.entries).toHaveLength(2)
  const payloads = await Promise.all(result!.entries.map(entry => decryptSyncPayload(entry.envelope, { passphrase: phrase })))
  expect(payloads.map(p => p.manifest.workspaceName).sort()).toEqual([...names].sort())
  for (let i = 0; i < payloads.length; i++) {
    const context = await browser.newContext({ baseURL: new URL(page.url()).origin })
    try {
      const restored = await context.newPage(); await blockCompilerSources(restored); await gotoHome(restored)
      await workspace(restored, 'restored-' + i)
      const panel = await card(restored)
      const chooser = restored.waitForEvent('filechooser')
      await panel.locator('[data-id="encryptedSyncRestore"]').click()
      await (await chooser).setFiles(result!.path)
      await restored.locator('[data-id="encryptedRestoreEntry"]').selectOption(String(i))
      await restored.locator('#modal-footer-ok').click()
      await restored.locator('[data-id="encryptedRestorePassphrase"]').fill(phrase)
      await restored.locator('#modal-footer-ok').click()
      await expect(restored.locator('[data-id="encryptedRestorePreview"]')).toContainText('Source workspace: ' + payloads[i].manifest.workspaceName)
      await restored.locator('#modal-footer-ok').click()
      await expect(panel.locator('[data-id="encryptedSyncStatus"]')).toContainText('Restored 1 file(s)')
      expect(await readSavedFile(restored, 'Source.sol')).toBe('// ' + payloads[i].manifest.workspaceName)
      await restored.reload()
      await expect.poll(() => readSavedFile(restored, 'Source.sol')).toBe('// ' + payloads[i].manifest.workspaceName)
      expect(await readSavedFile(restored, 'Source.sol')).toBe('// ' + payloads[i].manifest.workspaceName)
    } finally { await context.close() }
  }
})
test('QA218: ordinary Wallet source survives backup while omitted files and directories are visible', async ({ page }) => {
  test.setTimeout(90_000)
  await blockCompilerSources(page); await gotoHome(page); await workspace(page, 'qa-source-backup')
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles(['Wallet.sol', 'wallet.js', '.env'].map(name => ({ name, mimeType: 'text/plain', buffer: Buffer.from('// ordinary source') })))
  // Synthetic binary/generated fixtures in this test's isolated workspace only.
  await page.evaluate(() => {
    const fs = (window as any).remixFileSystem
    const root = '/.workspaces/qa-source-backup/'
    fs.writeFileSync(root + 'logo.png', 'data:image/png;base64,AA==')
    fs.mkdirSync(root + 'build'); fs.writeFileSync(root + 'build/ignored.js', '// generated')
  })
  const panel = await card(page)
  await panel.locator('[data-id="encryptedSyncPassphrase"]').fill(phrase)
  await panel.locator('[data-id="encryptedSyncUnlock"]').click()
  await expect(panel.locator('[data-id="encryptedSyncQueue"]')).toBeEnabled()
  await panel.locator('[data-id="encryptedSyncQueue"]').click()
  await expect(panel.locator('[data-id="encryptedSyncStatus"]')).toContainText('Excluded 3 item(s)')
  const omitted = panel.locator('[data-id="encryptedSyncOmissions"]')
  for (const path of ['.env', 'logo.png', 'build/']) await expect(omitted).toContainText(path)
  const download = page.waitForEvent('download'); await panel.locator('[data-id="encryptedSyncDownload"]').click()
  const backupPath = (await (await download).path())!
  const entries = JSON.parse(await readFile(backupPath, 'utf8'))
  const payload = await decryptSyncPayload(entries[0].envelope, { passphrase: phrase })
  expect(Object.keys(payload.files).sort()).toEqual(['Wallet.sol', 'wallet.js'])
  expect(payload.files['Wallet.sol']).toBe('// ordinary source')
  expect(payload.files['wallet.js']).toBe('// ordinary source')
  await panel.locator('[data-id="encryptedSyncClose"]').click()
  await workspace(page, 'qa-source-restored')
  const target = await card(page)
  const chooser = page.waitForEvent('filechooser')
  await target.locator('[data-id="encryptedSyncRestore"]').click()
  await (await chooser).setFiles(backupPath)
  await page.locator('[data-id="encryptedRestorePassphrase"]').fill(phrase)
  await page.locator('#modal-footer-ok').click()
  await expect(page.locator('[data-id="encryptedRestorePreview"]')).toContainText('Source workspace: qa-source-backup')
  await page.locator('#modal-footer-ok').click()
  await expect(target.locator('[data-id="encryptedSyncStatus"]')).toContainText('Restored 2 file(s)')
  await page.reload()
  for (const path of ['Wallet.sol', 'wallet.js']) await expect.poll(() => readSavedFile(page, path)).toBe('// ordinary source')
  for (const path of ['.env', 'logo.png', 'build/ignored.js']) expect(await readSavedFile(page, path)).toBe('')
})
