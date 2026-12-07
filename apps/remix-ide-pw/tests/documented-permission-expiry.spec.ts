import { test, expect } from '@playwright/test'
import { gotoHome, blockCompilerSources } from './helpers'
const JSZip = require('jszip')

test.use({ video: 'off' })
test('an expired ZIP permission rejects late approval without an unhandled error or write', async ({ page }) => {
  const errors: string[] = []
  await page.addInitScript(() => { (Error as any).stackTraceLimit = 50 })
  page.on('pageerror', error => errors.push(error.stack || String(error)))
  await blockCompilerSources(page)
  await gotoHome(page)
  await page.clock.install()
  await page.locator('#icon-panel div[plugin="pluginManager"]').click()
  await page.locator('[data-id="pluginManagerComponentSearchInput"]').fill('restorebackupzip')
  await page.locator('[data-id="pluginManagerComponentActivateButtonrestorebackupzip"]').click()
  const frame = page.frameLocator('iframe#plugin-restorebackupzip')
  const archive = new JSZip()
  archive.file('.workspaces/ExpiryFixture/first.txt', 'SYNTHETIC RESTORE')
  await frame.locator('#file-input').setInputFiles({ name: 'permission-expiry.zip', mimeType: 'application/zip', buffer: await archive.generateAsync({ type: 'nodebuffer' }) })
  await frame.locator('.importfile').click()
  const permission = page.locator('[data-id="permissionHandlerMessage"]')
  for (let i = 0; i < 8; i++) {
    await expect(permission).toBeVisible()
    const message = await permission.textContent() || ''
    if (message.includes('"createWorkspace"')) break
    await page.locator('#remember').uncheck()
    await page.locator('#modal-footer-ok').click()
    await expect.poll(() => permission.allTextContents()).not.toContain(message)
  }
  await expect(permission).toContainText('"createWorkspace"')
  await page.locator('#remember').uncheck()
  // Advance the real five-minute approval budget, not the short RPC budget.
  await page.clock.fastForward(5 * 60 * 1000 + 100)
  await expect(frame.locator('#restore-status')).toContainText(/failed|error/i)
  await page.locator('#modal-footer-ok').click()
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 100)))
  expect(errors).toEqual([])
  await expect(page.locator('#webpack-dev-server-client-overlay')).toHaveCount(0)
  expect(await page.evaluate(() => (window as any).remixFileSystem.existsSync('/.workspaces/ExpiryFixture'))).toBe(false)
  await expect(frame.locator('.importfile')).toBeEnabled()
  // A new attempt must ask again and remain usable after the expired request.
  await frame.locator('.importfile').click()
  let newApproval = false
  for (let i = 0; i < 8; i++) {
    await expect.poll(async () => {
      if ((await frame.locator('#restore-status').textContent() || '').includes('Restore completed')) return 'done'
      return await permission.isVisible() ? 'prompt' : 'pending'
    }).not.toBe('pending')
    if ((await frame.locator('#restore-status').textContent() || '').includes('Restore completed')) break
    const message = await permission.textContent() || ''
    if (message.includes('"createWorkspace"')) newApproval = true
    await page.locator('#remember').uncheck()
    await page.locator('#modal-footer-ok').click()
    await expect.poll(() => permission.allTextContents()).not.toContain(message)
  }
  expect(newApproval).toBe(true)
  await expect(frame.locator('#restore-status')).toContainText('Restore completed')
  expect(await page.evaluate(() => String((window as any).remixFileSystem.readFileSync('/.workspaces/ExpiryFixture/first.txt', 'utf8')))).toBe('SYNTHETIC RESTORE')
  expect(errors).toEqual([])
})
