import { test, expect } from '@playwright/test'
import { gotoHome, blockCompilerSources, readSavedFile } from './helpers'

test.beforeEach(async ({ page }) => { await blockCompilerSources(page); await gotoHome(page) })

for (const event of ['error', 'abort']) {
  test(`file reader ${event} is visible and the file can be selected again`, async ({ page }) => {
    await page.evaluate(event => {
      const original = FileReader.prototype.readAsArrayBuffer
      FileReader.prototype.readAsArrayBuffer = function (blob) {
        FileReader.prototype.readAsArrayBuffer = original
        queueMicrotask(() => this.dispatchEvent(new ProgressEvent(event)))
      }
    }, event)
    const input = page.locator('[data-id="fileExplorerFileUpload"]')
    const file = { name: 'retry.txt', mimeType: 'text/plain', buffer: Buffer.from('RETRY-EXACT-BYTES') }
    await input.setInputFiles(file)
    const dialog = page.locator('.modal-dialog').filter({ hasText: 'File Upload Failed' })
    await expect(dialog).toContainText('Select the file again and retry')
    expect(await readSavedFile(page, file.name)).toBe('')
    await dialog.locator('.modal-ok').click()
    await input.setInputFiles(file)
    await expect.poll(() => readSavedFile(page, file.name)).toBe('RETRY-EXACT-BYTES')
  })
}

for (const overwrite of [false, true]) {
  test(`same-name batch upload awaits overwrite ${overwrite ? 'approval' : 'cancellation'}`, async ({ page }) => {
    await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles([
      { name: 'duplicate.txt', mimeType: 'text/plain', buffer: Buffer.from('FIRST') },
      { name: 'duplicate.txt', mimeType: 'text/plain', buffer: Buffer.from('SECOND') },
      { name: 'normal.txt', mimeType: 'text/plain', buffer: Buffer.from('NORMAL') }
    ])
    const dialog = page.locator('.modal-dialog').filter({ hasText: 'Confirm overwrite' })
    await expect(dialog).toBeVisible()
    expect(await readSavedFile(page, 'duplicate.txt')).toBe('FIRST')
    await dialog.locator(overwrite ? '.modal-ok' : '.modal-cancel').click()
    await expect.poll(() => readSavedFile(page, 'normal.txt')).toBe('NORMAL')
    expect(await readSavedFile(page, 'duplicate.txt')).toBe(overwrite ? 'SECOND' : 'FIRST')
  })
}
