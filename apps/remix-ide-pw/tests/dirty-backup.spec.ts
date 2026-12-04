import { test, expect, Page, TestInfo } from '@playwright/test'
import { gotoHome, getEditorText, blockCompilerSources } from './helpers'
import fs from 'node:fs'
const JSZip = require('jszip')

async function fixture (page: Page) {
  await blockCompilerSources(page)
  await gotoHome(page)
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'backup-dirty.txt', mimeType: 'text/plain', buffer: Buffer.from('BASELINE\n') })
  await page.locator('[data-id="treeViewLitreeViewItembackup-dirty.txt"]').click()
  await expect.poll(() => getEditorText(page)).toBe('BASELINE\n')
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
}
async function backup (page: Page, testInfo: TestInfo) {
  const menu = page.locator('[data-id="headerWorkspaceDropdown"]')
  if (await menu.getAttribute('aria-expanded') !== 'true') await menu.click()
  const downloading = page.waitForEvent('download')
  await page.locator('[data-id="headerBackupWorkspace"]').click()
  const download = await downloading
  const path = testInfo.outputPath('workspace-backup.zip')
  await download.saveAs(path)
  const archive = await JSZip.loadAsync(fs.readFileSync(path))
  return { path, content: await archive.file('.workspaces/default_workspace/backup-dirty.txt').async('string') }
}

test('header backup includes unsaved editor text and restores it in a fresh browser context', { tag: '@gate' }, async ({ page, browser }, testInfo) => {
  await fixture(page)
  await page.locator('#input textarea').pressSequentially('UNSAVED_')
  const edited = await getEditorText(page)
  const archive = await backup(page, testInfo)
  expect(archive.content).toBe(edited)
  // Follow the real producer output through the public Restore Backup plugin.
  const context = await browser.newContext({ baseURL: testInfo.project.use.baseURL })
  try {
    const consumer = await context.newPage()
    await blockCompilerSources(consumer)
    await gotoHome(consumer)
    await consumer.locator('[data-id="headerWorkspaceDropdown"]').click()
    await consumer.locator('[data-id="headerRestoreWorkspace"]').click()
    const restore = consumer.frameLocator('#plugin-restorebackupzip')
    await restore.locator('#file-input').setInputFiles(archive.path)
    let restoring = true
    const grant = (async () => {
      while (restoring) {
        const remember = consumer.locator('#remember')
        if (await remember.isVisible()) {
          if (!await remember.isChecked()) await remember.check()
        }
        const allow = consumer.locator('#modal-footer-ok')
        if (await allow.isVisible()) await allow.click()
        await consumer.waitForTimeout(200)
      }
    })()
    try {
      await restore.locator('.importfile').click()
      await expect(restore.locator('#restore-status')).toContainText('Restore completed', { timeout: 30000 })
    } finally {
      restoring = false
      await grant
    }
    // A fresh IDE already contains default_workspace; Restore must create a
    // non-clashing destination rather than overwrite the consumer's source.
    await expect(consumer.locator('#workspacesSelect')).toHaveValue('default_workspace1')
    await consumer.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
    await consumer.reload({ waitUntil: 'domcontentloaded' })
    await consumer.locator('#workspacesSelect').waitFor()
    const restored = await consumer.evaluate(() => String((window as any).remixFileSystem.readFileSync('/.workspaces/default_workspace1/backup-dirty.txt', 'utf8')))
    expect(restored).toBe(edited)
    await consumer.locator('[data-id="treeViewLitreeViewItembackup-dirty.txt"]').click()
    await expect.poll(() => getEditorText(consumer)).toBe(edited)
  } finally { await context.close() }
})

test('header backup stops on an actual failed save and succeeds after storage retry', { tag: '@gate' }, async ({ page }, testInfo) => {
  await fixture(page)
  const alerts: string[] = []
  const downloads: string[] = []
  page.on('dialog', async dialog => { alerts.push(dialog.message()); await dialog.accept() })
  page.on('download', download => downloads.push(download.suggestedFilename()))
  await page.evaluate(() => {
    const backend = (window as any).remixFileSystem.getRootFS()._async
    const begin = backend.store.beginTransaction
    backend.store.beginTransaction = function (mode) {
      const transaction = begin.call(this, mode)
      if (mode === 'readwrite') {
        backend.store.beginTransaction = begin
        const commit = transaction.commit
        transaction.commit = callback => { transaction.tx.abort(); commit(callback) }
      }
      return transaction
    }
  })
  await page.locator('#input textarea').pressSequentially('UNSAVED_')
  const edited = await getEditorText(page)
  await page.locator('[data-id="headerWorkspaceDropdown"]').click()
  await page.locator('[data-id="headerBackupWorkspace"]').click()
  await expect.poll(() => alerts.length).toBe(1)
  await expect(page.locator('[data-id="workspaceStorageStatusMessage"]')).toContainText('Local save failed')
  expect(downloads).toEqual([])
  expect(await getEditorText(page)).toBe(edited)
  await page.locator('[data-id="workspaceStorageStatusRetry"]').click()
  await expect.poll(() => page.evaluate(() => (window as any).tronideWorkspaceStorage.getStatus().state)).toBe('idle')
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  await expect.poll(() => getEditorText(page)).toBe(edited)
  const archive = await backup(page, testInfo)
  expect(archive.content).toBe(edited)
})

test('header backup in Review includes the visible buffer without saving to the reviewed workspace', { tag: '@gate' }, async ({ page }, testInfo) => {
  await fixture(page)
  const review = page.locator('[data-id="aiReviewModeToggle"]')
  if (!await review.isVisible()) {
    const settings = page.locator('.ai-topset-wrapper .ant-collapse-header')
    if (await settings.getAttribute('aria-expanded') === 'false') await settings.click()
  }
  await expect(review).toBeVisible()
  await page.locator('#input textarea').pressSequentially('REVIEW_UNSAVED_')
  const edited = await getEditorText(page)
  await review.check()
  await expect(page.locator('[data-id="aiReviewModeStatus"]')).toContainText('Enabled:')
  const read = () => page.evaluate(() => String((window as any).remixFileSystem.readFileSync('/.workspaces/default_workspace/backup-dirty.txt', 'utf8')))
  expect(await read()).toBe('BASELINE\n')
  const archive = await backup(page, testInfo)
  expect(archive.content).toBe(edited)
  expect(await read()).toBe('BASELINE\n')
  expect(await getEditorText(page)).toBe(edited)
  await expect(review).toBeChecked()
})
