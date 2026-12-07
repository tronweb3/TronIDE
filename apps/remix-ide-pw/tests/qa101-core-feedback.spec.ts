import { test, expect } from '@playwright/test'
import { blockCompilerSources, getEditorText, gotoHome } from './helpers'

test('CORE-102: real backup restore keeps permission controls above file-write notices', { tag: '@gate' }, async ({ page, browser }, info) => {
  test.setTimeout(120000)
  await blockCompilerSources(page)
  await gotoHome(page)
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'restore-sentinel.txt', mimeType: 'text/plain', buffer: Buffer.from('RESTORE SENTINEL') })
  await expect(page.locator('[data-id="treeViewLitreeViewItemrestore-sentinel.txt"]')).toBeVisible()
  await page.locator('[data-id="headerWorkspaceDropdown"]').click()
  const downloading = page.waitForEvent('download')
  await page.locator('[data-id="headerBackupWorkspace"]').click()
  const downloaded = await downloading
  const archive = info.outputPath('actual-workspace-backup.zip')
  await downloaded.saveAs(archive)
  const consumerContext = await browser.newContext({ baseURL: info.project.use.baseURL, viewport: { width: 1280, height: 720 } })
  try {
    const consumer = await consumerContext.newPage()
    await blockCompilerSources(consumer)
    await gotoHome(consumer)
    await consumer.locator('[data-id="headerWorkspaceDropdown"]').click()
    await consumer.locator('[data-id="headerRestoreWorkspace"]').click()
    const restore = consumer.frameLocator('#plugin-restorebackupzip')
    await restore.locator('#file-input').setInputFiles(archive)
    await restore.locator('.importfile').click()
    let completed = false
    for (let step = 0; step < 40; step++) {
      if ((await restore.locator('#restore-status').innerText()).includes('Restore completed')) { completed = true; break }
      const remember = consumer.locator('#remember')
      if (await remember.isVisible() && !await remember.isChecked()) await remember.check({ timeout: 5000 })
      const allow = consumer.locator('#modal-footer-ok')
      if (await allow.isVisible()) await allow.click({ timeout: 5000 })
      expect(await consumer.locator('.ant-notification-notice').count()).toBeLessThanOrEqual(1)
      await consumer.waitForTimeout(200)
    }
    expect(completed).toBe(true)
    await expect(consumer.locator('#workspacesSelect')).toHaveValue('default_workspace1')
    await consumer.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
    await consumer.reload({ waitUntil: 'domcontentloaded' })
    await consumer.locator('#workspacesSelect').waitFor()
    await consumer.locator('[data-id="treeViewLitreeViewItemrestore-sentinel.txt"]').click()
    await expect.poll(() => getEditorText(consumer)).toBe('RESTORE SENTINEL')
  } finally { await consumerContext.close() }
})

test('CORE-103: dark editor line numbers remain legible on normal and active backgrounds', { tag: '@gate' }, async ({ page }) => {
  await blockCompilerSources(page)
  await gotoHome(page)
  const file = page.locator('[data-id="treeViewLitreeViewItemcontracts/1_Storage.sol"]')
  if (!await file.isVisible()) await page.locator('[data-id="treeViewLitreeViewItemcontracts"]').click()
  await file.click()
  await expect(page.locator('#input')).toHaveClass(/ace-remixDark/)
  const ratios = await page.locator('.ace_gutter-cell').first().evaluate(element => {
    function luminance (color: string) {
      const values = color.match(/\d+/g)!.slice(0, 3).map(Number).map(value => {
        value /= 255
        return value <= 0.04045 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4)
      })
      return 0.2126 * values[0] + 0.7152 * values[1] + 0.0722 * values[2]
    }
    const gutter = element.closest('.ace_gutter')!
    const foreground = luminance(getComputedStyle(element).color)
    return [gutter, gutter.querySelector('.ace_gutter-active-line')!].map(background => {
      const value = luminance(getComputedStyle(background).backgroundColor)
      return (Math.max(foreground, value) + 0.05) / (Math.min(foreground, value) + 0.05)
    })
  })
  for (const ratio of ratios) expect(ratio).toBeGreaterThanOrEqual(4.5)
})
