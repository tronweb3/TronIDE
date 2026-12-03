import { test, expect } from '@playwright/test'
import { gotoHome, blockCompilerSources, setEditorText, getEditorText } from './helpers'

test.use({ video: 'off' })
for (const quota of [false, true]) test(`transaction commit failure (${quota ? 'quota' : 'abort'}) pauses editing, then retry persists edited bytes across reload`, { tag: '@gate' }, async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(String(error)))
  await blockCompilerSources(page)
  await gotoHome(page)
  const file = page.locator('[data-id="treeViewLitreeViewItemcontracts/1_Storage.sol"]')
  if (!await file.isVisible()) await page.locator('[data-id="treeViewLitreeViewItemcontracts"]').click()
  await file.click()
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  const source = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\ncontract QuotaRecovery {}'
  await page.evaluate(quota => {
    const backend = (window as any).remixFileSystem.getRootFS()._async
    const begin = backend.store.beginTransaction
    backend.store.beginTransaction = function (mode) {
      const transaction = begin.call(this, mode)
      if (mode === 'readwrite') {
        backend.store.beginTransaction = begin
        const commit = transaction.commit
        // All native IndexedDB puts have succeeded. Abort only at commit, the
        // window where the old BrowserFS callback incorrectly reported saved.
        transaction.commit = callback => {
          if (quota) Object.defineProperty(transaction.tx, 'error', { value: new DOMException('Synthetic storage limit', 'QuotaExceededError') })
          transaction.tx.abort(); commit(callback)
        }
      }
      return transaction
    }
  }, quota)
  await setEditorText(page, source)
  await page.keyboard.press('Control+S')
  await expect(page.locator('[data-id="workspaceStorageStatusMessage"]')).toContainText(quota ? 'Browser storage is full' : 'Local save failed')
  await expect(page.locator('[data-id="workspaceStorageStatusRetry"]')).toBeVisible()
  expect(await page.evaluate(() => (window as any).tronideWorkspaceStorage.shouldWarnBeforeUnload())).toBe(true)
  expect(await page.evaluate(() => (document.getElementById('input') as any).editor.getReadOnly())).toBe(true)
  await page.locator('#input').click()
  await page.keyboard.type('// must not be accepted while storage is paused')
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  expect(errors).toEqual([])
  await expect(page.locator('#webpack-dev-server-client-overlay')).toHaveCount(0)
  expect(await getEditorText(page)).toBe(source)
  await page.locator('[data-id="workspaceStorageStatusRetry"]').click()
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  expect(await page.evaluate(() => (document.getElementById('input') as any).editor.getReadOnly())).toBe(false)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await expect.poll(() => page.evaluate(() => {
    try { return String((window as any).remixFileSystem.readFileSync('/.workspaces/default_workspace/contracts/1_Storage.sol', 'utf8')) } catch (_) { return '' }
  })).toBe(source)
  expect(errors).toEqual([])
})

test('QA217 another file failure preserves an inactive draft after its save debounce expires', { tag: '@gate' }, async ({ page }) => {
  await blockCompilerSources(page); await gotoHome(page)
  const file = page.locator('[data-id="treeViewLitreeViewItemcontracts/1_Storage.sol"]')
  if (!await file.isVisible()) await page.locator('[data-id="treeViewLitreeViewItemcontracts"]').click()
  await page.locator('[data-id="treeViewLitreeViewItemcontracts/2_Owner.sol"]').click()
  await file.click()
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  const draft = (await getEditorText(page)) + '\n// QA217-inactive-draft-must-survive\n'
  await setEditorText(page, draft)
  // Fail an unrelated file commit before this editor's autosave timer fires.
  await page.evaluate(() => {
    const fs = (window as any).remixFileSystem
    const backend = fs.getRootFS()._async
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
    fs.writeFileSync('/.workspaces/default_workspace/unrelated.txt', 'QA217-other-file')
  })
  await expect(page.locator('[data-id="workspaceStorageStatusMessage"]')).toContainText('Local save failed')
  await page.waitForTimeout(6000) // Product save debounce is 5 seconds; it must expire while paused.
  await page.locator('[data-id="treeViewLitreeViewItemcontracts/2_Owner.sol"]').click()
  await file.click()
  expect(await getEditorText(page)).toBe(draft)
  await page.locator('[data-id="workspaceStorageStatusRetry"]').click()
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  await page.reload({ waitUntil: 'domcontentloaded' })
  await expect.poll(() => page.evaluate(() => {
    try { return String((window as any).remixFileSystem.readFileSync('/.workspaces/default_workspace/contracts/1_Storage.sol', 'utf8')) } catch (_) { return '' }
  })).toBe(draft)
})
