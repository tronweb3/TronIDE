import { test, expect } from '@playwright/test'
import { gotoHome, blockCompilerSources, setEditorText, getEditorText } from './helpers'

test.use({ video: 'off' })
test('quota failure stays actionable, then retry persists edited bytes across reload', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(String(error)))
  await blockCompilerSources(page)
  await gotoHome(page)
  const file = page.locator('[data-id="treeViewLitreeViewItemcontracts/1_Storage.sol"]')
  if (!await file.isVisible()) await page.locator('[data-id="treeViewLitreeViewItemcontracts"]').click()
  await file.click()
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  const source = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\ncontract QuotaRecovery {}'
  await page.evaluate(() => {
    const backend = (window as any).remixFileSystem.getRootFS()._async
    const write = backend.writeFile
    backend.writeFile = function (...args) {
      backend.writeFile = write
      const error = Object.assign(new Error('Synthetic one-shot quota failure'), { name: 'QuotaExceededError', code: 'ENOSPC' })
      args[args.length - 1](error)
    }
  })
  await setEditorText(page, source)
  await page.keyboard.press('Control+S')
  await expect(page.locator('[data-id="workspaceStorageStatusMessage"]')).toHaveText('Browser storage is full. Keep this tab open, free disk space, then retry local save. Unsaved drafts remain in this tab.')
  await expect(page.locator('[data-id="workspaceStorageStatusRetry"]')).toBeVisible()
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  expect(errors).toEqual([])
  await expect(page.locator('#webpack-dev-server-client-overlay')).toHaveCount(0)
  expect(await getEditorText(page)).toBe(source)
  await page.locator('[data-id="workspaceStorageStatusRetry"]').click()
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  await page.reload({ waitUntil: 'domcontentloaded' })
  await expect.poll(() => page.evaluate(() => {
    try { return String((window as any).remixFileSystem.readFileSync('/.workspaces/default_workspace/contracts/1_Storage.sol', 'utf8')) } catch (_) { return '' }
  })).toBe(source)
  expect(errors).toEqual([])
})
