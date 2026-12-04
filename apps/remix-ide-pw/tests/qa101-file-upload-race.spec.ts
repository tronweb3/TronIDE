import { test, expect, Page } from '@playwright/test'
import { blockCompilerSources, getEditorText, gotoHome, readSavedFile } from './helpers'

async function upload (page: Page, name: string, content: string) {
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(content) })
  await expect(page.locator(`[data-id="treeViewLitreeViewItem${name}"]`)).toBeVisible()
}

async function delayFileRead (page: Page) {
  await page.evaluate(() => {
    const NativeReader = window.FileReader
    window.FileReader = class extends NativeReader {
      readAsArrayBuffer (file: Blob) {
        ;(window as any).__finishUploadRead = () => super.readAsArrayBuffer(file)
      }
    } as typeof FileReader
  })
}

async function overwrite (page: Page, content: string) {
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'upload-race.txt', mimeType: 'text/plain', buffer: Buffer.from(content) })
  await page.getByRole('dialog').getByRole('button', { name: 'OK', exact: true }).click()
  await expect.poll(() => page.evaluate(() => typeof (window as any).__finishUploadRead)).toBe('function')
}

test.beforeEach(async ({ page }) => {
  await blockCompilerSources(page)
  await gotoHome(page)
  await upload(page, 'upload-race.txt', 'BASELINE')
  await page.locator('[data-id="treeViewLitreeViewItemupload-race.txt"]').click()
  await expect.poll(() => getEditorText(page)).toBe('BASELINE')
})

test('CORE-101: delayed overwrite keeps newer keyboard input and can retry', { tag: '@gate' }, async ({ page }) => {
  await delayFileRead(page)
  await overwrite(page, 'UPLOADED REPLACEMENT')
  await page.locator('#input textarea').press('End')
  await page.locator('#input textarea').pressSequentially(' NEWER_USER_EDIT')
  const newer = await getEditorText(page)
  await page.evaluate(() => (window as any).__finishUploadRead())
  await expect(page.getByRole('dialog')).toContainText('The file changed. Select the file again and retry.')
  expect(await getEditorText(page)).toBe(newer)
  await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click()
  await expect.poll(() => readSavedFile(page, 'upload-race.txt')).toBe(newer)
  await overwrite(page, 'RETRIED REPLACEMENT')
  await page.evaluate(() => (window as any).__finishUploadRead())
  await expect.poll(() => getEditorText(page)).toBe('RETRIED REPLACEMENT')
  await expect.poll(() => readSavedFile(page, 'upload-race.txt')).toBe('RETRIED REPLACEMENT')
})

test('CORE-101 control: an unchanged approved unsaved buffer may autosave while reading', { tag: '@gate' }, async ({ page }) => {
  await page.locator('#input textarea').pressSequentially('APPROVED_DIRTY_')
  const approved = await getEditorText(page)
  await delayFileRead(page)
  await overwrite(page, 'APPROVED REPLACEMENT')
  await expect.poll(() => readSavedFile(page, 'upload-race.txt'), { timeout: 15000 }).toBe(approved)
  await page.evaluate(() => (window as any).__finishUploadRead())
  await expect.poll(() => getEditorText(page)).toBe('APPROVED REPLACEMENT')
  await expect.poll(() => readSavedFile(page, 'upload-race.txt')).toBe('APPROVED REPLACEMENT')
})

test('CORE-101: opening a second file during an approved upload leaves both sessions current', { tag: '@gate' }, async ({ page }) => {
  await upload(page, 'other.txt', 'OTHER FILE')
  await delayFileRead(page)
  await overwrite(page, 'HIDDEN REPLACEMENT')
  await page.locator('[data-id="treeViewLitreeViewItemother.txt"]').click()
  await expect.poll(() => getEditorText(page)).toBe('OTHER FILE')
  await page.evaluate(() => (window as any).__finishUploadRead())
  await expect.poll(() => readSavedFile(page, 'upload-race.txt')).toBe('HIDDEN REPLACEMENT')
  expect(await getEditorText(page)).toBe('OTHER FILE')
  await page.locator('[data-id="treeViewLitreeViewItemupload-race.txt"]').click()
  await expect.poll(() => getEditorText(page)).toBe('HIDDEN REPLACEMENT')
})
