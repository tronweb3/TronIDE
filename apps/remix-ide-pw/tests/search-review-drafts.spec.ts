import { test, expect, Page } from '@playwright/test'
import { blockCompilerSources, gotoHome, getEditorText, readSavedFile, ensureFilePanel } from './helpers'

const id = (value: string) => `[data-id="${value}"]`
const marker = 'UNSAVED_REVIEW_SEARCH_'

async function search (page: Page, query: string) {
  if (!await page.locator(id('globalSearchInput')).isVisible()) await page.locator(id('verticalIconsKindglobalSearch')).click()
  const input = page.locator(id('globalSearchInput'))
  await input.fill('')
  await expect(page.locator(id('globalSearchResultItem'))).toHaveCount(0)
  await input.fill(query)
  await expect(page.locator(id('globalSearchResultItem'))).toHaveCount(1)
  await expect(page.locator(id('globalSearchMeta'))).toContainText('1 results in 1 files')
}

async function open (page: Page, path: string) {
  await ensureFilePanel(page)
  await page.locator(id('treeViewLitreeViewItem' + path)).click()
  await expect(page.locator('#input textarea')).toHaveAttribute('aria-label', 'Code editor: ' + path)
}

async function prepare (page: Page) {
  await blockCompilerSources(page)
  await gotoHome(page)
  await ensureFilePanel(page)
  await page.locator(id('fileExplorerFileUpload')).setInputFiles([
    { name: 'draft.txt', mimeType: 'text/plain', buffer: Buffer.from('SAVED_BASELINE') },
    { name: 'other.txt', mimeType: 'text/plain', buffer: Buffer.from('OTHER_CONTROL') }
  ])
  await expect(page.locator(id('treeViewLitreeViewItemother.txt'))).toBeVisible()
  await open(page, 'other.txt')
  // Normal saved-file control: the file need not be the active editor.
  await search(page, 'SAVED_BASELINE')
  await open(page, 'draft.txt')
  await expect.poll(() => getEditorText(page)).toBe('SAVED_BASELINE')
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  const review = page.locator(id('aiReviewModeToggle'))
  if (!await review.isVisible()) {
    const heading = page.locator('.ai-topset-wrapper .ant-collapse-header')
    if (await heading.getAttribute('aria-expanded') === 'false') await heading.click()
  }
  await page.locator('#input textarea').pressSequentially(marker)
  const expected = await getEditorText(page)
  await review.check()
  await expect(review).toBeChecked()
  expect(await readSavedFile(page, 'draft.txt')).toBe('SAVED_BASELINE')
  return expected
}

test('Search includes active and inactive Review drafts without saving them', { tag: '@gate' }, async ({ page }) => {
  const expected = await prepare(page)
  await search(page, marker)
  await open(page, 'other.txt')
  await search(page, marker)
  await expect(page.locator(id('globalSearchResultItem'))).toContainText(marker)
  expect(await readSavedFile(page, 'draft.txt')).toBe('SAVED_BASELINE')
  await page.locator(id('globalSearchResultItem')).click()
  await expect(page.locator('#input textarea')).toHaveAttribute('aria-label', 'Code editor: draft.txt')
  expect(await getEditorText(page)).toBe(expected)
  expect(await readSavedFile(page, 'draft.txt')).toBe('SAVED_BASELINE')
})

test('A hidden Review draft search preview cannot overwrite protected bytes', { tag: '@gate' }, async ({ page }) => {
  const expected = await prepare(page)
  await open(page, 'other.txt')
  await search(page, marker)
  await page.locator(id('globalSearchToggleReplace')).click()
  await page.locator(id('globalSearchReplaceInput')).fill('MUST_NOT_WRITE_')
  await expect(page.locator(id('globalSearchApplyReplace'))).toBeEnabled()
  page.once('dialog', dialog => dialog.accept())
  await page.locator(id('globalSearchApplyReplace')).click()
  await expect(page.locator(id('globalSearchPanel'))).toContainText('Replacement stopped. No files changed.')
  expect(await readSavedFile(page, 'draft.txt')).toBe('SAVED_BASELINE')
  await open(page, 'draft.txt')
  expect(await getEditorText(page)).toBe(expected)
  // Explicitly leaving Review saves the draft normally; it remains searchable
  // from an unrelated active file and survives a durable reload.
  await page.locator(id('aiReviewModeToggle')).click()
  await expect(page.locator(id('aiReviewModeToggle'))).not.toBeChecked()
  await expect.poll(() => readSavedFile(page, 'draft.txt')).toBe(expected)
  await open(page, 'other.txt')
  await search(page, marker)
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.locator('#workspacesSelect').waitFor()
  expect(await readSavedFile(page, 'draft.txt')).toBe(expected)
})
