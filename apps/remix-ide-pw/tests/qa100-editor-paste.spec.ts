import { test, expect, Page } from '@playwright/test'
import { blockCompilerSources, getEditorText, gotoHome, readSavedFile } from './helpers'

const original = 'ORIGINAL\nKEEP THIS NEW SELECTION'
const selectAll = process.platform === 'darwin' ? 'Meta+A' : 'Control+A'
const editor = (page: Page) => page.getByRole('textbox', { name: 'Code editor: paste-note.txt', exact: true })

async function pasteMenu (page: Page) {
  await page.locator('#input .ace_content').click({ button: 'right' })
  await page.locator('[data-id="editorContextMenuPaste"]').click()
}

test.use({ permissions: ['clipboard-read', 'clipboard-write'] })
test.beforeEach(async ({ page }) => {
  test.setTimeout(150_000)
  // Prepared editor workflow. First-use onboarding and native permission
  // prompts are separate coverage, not silently cleared by these cases.
  await page.addInitScript(() => localStorage.setItem('usageIntroductionModalOpened', 'true'))
  await blockCompilerSources(page)
  await gotoHome(page)
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'paste-note.txt', mimeType: 'text/plain', buffer: Buffer.from(original) })
  await page.locator('[data-id="treeViewLitreeViewItempaste-note.txt"]').click()
  await expect(editor(page)).toBeVisible()
})

test('CORE-13 control: unchanged editor receives native clipboard bytes and saves them', { tag: '@gate' }, async ({ page }) => {
  await page.evaluate(() => navigator.clipboard.writeText('NATIVE CLIPBOARD BYTES'))
  await editor(page).press(selectAll)
  await pasteMenu(page)
  await expect.poll(() => getEditorText(page)).toBe('NATIVE CLIPBOARD BYTES')
  await expect.poll(() => readSavedFile(page, 'paste-note.txt')).toBe('NATIVE CLIPBOARD BYTES')
})

test('CORE-12: denied menu Paste keeps source text and explains keyboard recovery', { tag: '@gate' }, async ({ page }) => {
  // Deterministic rejection at the browser boundary; not an OS permission test.
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      readText: async () => { throw new DOMException('Synthetic permission denial', 'NotAllowedError') }
    } })
  })
  await pasteMenu(page)
  await expect(page.locator('[data-shared="tooltipPopup"]').filter({ hasText: 'Paste failed. Use Ctrl/Cmd+V to paste manually.' })).toBeVisible()
  expect(await getEditorText(page)).toBe(original)
  expect(await readSavedFile(page, 'paste-note.txt')).toBe(original)
})

for (const newerAction of ['selection', 'edit']) {
  test(`CORE-13: late menu Paste does not replace a newer ${newerAction}`, { tag: '@gate' }, async ({ page }) => {
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
        readText: () => new Promise(resolve => { (window as any).__finishPasteRead = resolve })
      } })
    })
    await pasteMenu(page)
    await expect.poll(() => page.evaluate(() => typeof (window as any).__finishPasteRead)).toBe('function')
    if (newerAction === 'selection') await editor(page).press(selectAll)
    else await editor(page).pressSequentially('NEWER USER EDIT')
    const newerContent = await getEditorText(page)
    if (newerAction === 'selection') {
      expect(await page.evaluate(() => (document.getElementById('input') as any).editor.getSelectedText())).toBe(newerContent)
    } else expect(newerContent).toContain('NEWER USER EDIT')
    await page.evaluate(() => (window as any).__finishPasteRead('CLIPBOARD FROM EARLIER INTENT'))
    await expect(page.locator('[data-shared="tooltipPopup"]').filter({ hasText: 'The editor changed. Nothing was pasted.' })).toBeVisible()
    expect(await getEditorText(page)).toBe(newerContent)
    await expect.poll(() => readSavedFile(page, 'paste-note.txt')).toBe(newerContent)
  })
}
