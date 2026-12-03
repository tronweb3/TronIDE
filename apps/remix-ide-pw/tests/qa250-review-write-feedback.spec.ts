import { test, expect, Page } from '@playwright/test'
import { gotoHome, ensureFilePanel, getEditorText, readSavedFile } from './helpers'

const filename = 'ReviewWrite.sol'
const source = 'pragma solidity ^0.8.0; contract ReviewWrite {}'
const draft = source + '\n// retained pre-Review draft'
const id = (name: string) => `[data-id="${name}"]`
async function prepare (page: Page, locale: string) {
  await page.addInitScript(locale => localStorage.setItem('tronide.locale', locale), locale)
  await gotoHome(page); await ensureFilePanel(page)
  await page.locator(id('fileExplorerFileUpload')).setInputFiles({ name: filename, mimeType: 'text/plain', buffer: Buffer.from(source) })
  await page.locator(id('treeViewLitreeViewItem' + filename)).click()
  await expect.poll(() => getEditorText(page)).toBe(source)
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  const toggle = page.locator(id('aiReviewModeToggle'))
  if (!await toggle.isVisible()) await page.locator('.ai-topset-wrapper .ant-collapse-header').click()
  await page.evaluate(draft => (document.getElementById('input') as any).editor.session.setValue(draft), draft)
  await toggle.check(); await expect(toggle).toBeChecked()
  expect(await getEditorText(page)).toBe(draft)
  expect(await readSavedFile(page, filename)).toBe(source)
  return toggle
}

for (const locale of ['en', 'zh-CN', 'zh-TW']) {
  test(`QA250 #74 ${locale} Review upload refusal is localized without changing files or drafts`, async ({ page }, info) => {
    const toggle = await prepare(page, locale)
    const upload = page.locator(id('fileExplorerFileUpload'))
    const modal = page.getByRole('dialog')
    const message = locale === 'en' ? 'Cannot import files while Review mode is enabled. Copy the workspace or turn Review mode off first.' : locale === 'zh-CN' ? '只读审查模式下无法导入文件。请先复制工作区或关闭审查模式。' : '唯讀審查模式下無法匯入檔案。請先複製工作區或關閉審查模式。'
    const newFile = 'RefusedReviewUpload.sol'
    await upload.setInputFiles({ name: newFile, mimeType: 'text/plain', buffer: Buffer.from('new rejected source') })
    await expect(modal).toContainText(message)
    await expect(page.locator(id('treeViewLitreeViewItem' + newFile))).toHaveCount(0)
    expect(await page.evaluate(name => (window as any).remixFileSystem.existsSync('.workspaces/default_workspace/' + name), newFile)).toBe(false)
    await modal.getByRole('button', { name: /^(Close|关闭|關閉)$/ }).click()
    await upload.setInputFiles({ name: filename, mimeType: 'text/plain', buffer: Buffer.from('rejected replacement') })
    await modal.getByRole('button', { name: /^(OK|确定|確定)$/ }).click()
    await expect(modal).toContainText(message)
    expect(await getEditorText(page)).toBe(draft)
    expect(await readSavedFile(page, filename)).toBe(source)
    await expect(toggle).toBeChecked()
    await info.attach('refusal', { body: JSON.stringify({ locale, message: await modal.textContent(), draft, saved: source }), contentType: 'application/json' })
    await page.screenshot({ path: info.outputPath(`review-upload-${locale}.png`) })
    await modal.getByRole('button', { name: /^(Close|关闭|關閉)$/ }).click()
    await toggle.click(); await expect(toggle).not.toBeChecked()
    await expect.poll(() => readSavedFile(page, filename)).toBe(draft)
    await upload.setInputFiles({ name: newFile, mimeType: 'text/plain', buffer: Buffer.from('recovered upload') })
    await expect.poll(() => readSavedFile(page, newFile)).toBe('recovered upload')
  })
}
