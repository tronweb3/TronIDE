import { test, expect, Page } from '@playwright/test'
import { blockCompilerSources, getEditorText, gotoHome, readSavedFile, ensureFilePanel } from './helpers'

async function upload (page: Page, name: string, content: string) {
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(content) })
  await expect(page.locator(`[data-id="treeViewLitreeViewItem${name}"]`)).toBeVisible()
}
async function openSearch (page: Page) {
  if (!await page.locator('[data-id="globalSearchInput"]').isVisible()) await page.locator('[data-id="verticalIconsKindglobalSearch"]').click()
  await expect(page.locator('[data-id="globalSearchInput"]')).toBeVisible()
}
async function search (page: Page, query: string) {
  await openSearch(page)
  await page.locator('[data-id="globalSearchInput"]').fill(query)
  await expect(page.locator('[data-id="globalSearchResultItem"]').first()).toBeVisible()
}

for (const kind of ['unopened file', 'inactive file', 'inactive folder']) {
  test(`CORE-106: renaming an ${kind} preserves the current selection and unsaved input`, { tag: '@gate' }, async ({ page }) => {
    await blockCompilerSources(page); await gotoHome(page)
    const folder = kind === 'inactive folder'
    if (folder) await page.locator('[data-id="treeViewLitreeViewItemcontracts"]').click()
    const target = folder ? 'contracts/target.txt' : 'target.txt'
    await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'target.txt', mimeType: 'text/plain', buffer: Buffer.from('TARGET') })
    await expect(page.locator(`[data-id="treeViewLitreeViewItem${target}"]`)).toBeVisible()
    if (kind !== 'unopened file') await page.locator(`[data-id="treeViewLitreeViewItem${target}"]`).click()
    if (folder) await page.locator('[data-id="treeViewDivtreeViewItem"] > span > div').click()
    await upload(page, 'active.txt', 'ACTIVE_BASELINE')
    await page.locator('[data-id="treeViewLitreeViewItemactive.txt"]').click()
    await expect.poll(() => getEditorText(page)).toBe('ACTIVE_BASELINE')
    await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
    await page.locator('#input textarea').pressSequentially('UNSAVED_OTHER_')
    const before = await getEditorText(page)
    const savedBefore = await readSavedFile(page, 'active.txt')
    expect(before).not.toBe(savedBefore)
    await page.locator(`[data-id="treeViewLitreeViewItem${folder ? 'contracts' : target}"] > div`).first().click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Rename', exact: true }).click()
    const name = page.getByRole('textbox', { name: folder ? 'Folder name' : 'File name', exact: true })
    await name.fill(folder ? 'renamed-contracts' : 'renamed-target.txt'); await name.press('Enter')
    const renamed = folder ? 'renamed-contracts/target.txt' : 'renamed-target.txt'
    await expect(page.locator(`[data-id="treeViewLitreeViewItem${folder ? 'renamed-contracts' : renamed}"]`)).toBeVisible()
    await expect(page.locator('.ace_text-input')).toHaveAttribute('aria-label', 'Code editor: active.txt')
    expect(await getEditorText(page)).toBe(before)
    expect(await readSavedFile(page, renamed)).toBe('TARGET')
    await expect(page.locator(`remix-tab[id="default_workspace/${renamed}"]`)).toHaveCount(kind === 'unopened file' ? 0 : 1)
    await expect(page.locator(`remix-tab[id="default_workspace/${target}"]`)).toHaveCount(0)
    await page.locator('[data-id="treeViewLitreeViewItemactive.txt"]').click()
    await expect.poll(() => getEditorText(page)).toBe(before)
    await expect.poll(() => readSavedFile(page, 'active.txt')).toBe(before)
    await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.locator('#workspacesSelect').waitFor()
    expect(await readSavedFile(page, 'active.txt')).toBe(before)
  })
}

test('CORE-107: a stale search result offers refresh recovery instead of a silent click', { tag: '@gate' }, async ({ page }) => {
  const pageErrors: string[] = []; page.on('pageerror', error => pageErrors.push(error.message))
  await blockCompilerSources(page); await gotoHome(page)
  await upload(page, 'deleted.txt', 'QA_STALE_SEARCH_RESULT')
  await upload(page, 'other.txt', 'OTHER_REMAINS')
  await page.locator('[data-id="treeViewLitreeViewItemother.txt"]').click()
  await search(page, 'QA_STALE_SEARCH_RESULT')
  await ensureFilePanel(page)
  await page.locator('[data-id="treeViewLitreeViewItemdeleted.txt"] > div').first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Delete', exact: true }).click()
  await page.getByRole('dialog').filter({ hasText: 'Are you sure you want to delete this item?' }).getByRole('button', { name: 'OK', exact: true }).click()
  await expect(page.locator('[data-id="treeViewLitreeViewItemdeleted.txt"]')).toHaveCount(0)
  await openSearch(page)
  await page.locator('[data-id="globalSearchResultItem"]').first().click()
  await expect(page.locator('[data-id="globalSearchPanel"]')).toContainText('Could not open deleted.txt. Refresh the search results and try again.')
  expect(pageErrors).toEqual([])
  expect(await getEditorText(page)).toBe('OTHER_REMAINS')
  await page.locator('[data-id="globalSearchRetry"]').click()
  await expect(page.locator('[data-id="globalSearchResultItem"]')).toHaveCount(0)
  await expect(page.locator('[data-id="globalSearchPanel"]')).toContainText('No results matched')
  await search(page, 'OTHER_REMAINS')
  await page.locator('[data-id="globalSearchResultItem"]').first().click()
  await expect(page.locator('.ace_text-input')).toHaveAttribute('aria-label', 'Code editor: other.txt')
  expect(await getEditorText(page)).toBe('OTHER_REMAINS')
})

test('CORE-107 control: replacement Undo still preserves later keyboard edits', { tag: '@gate' }, async ({ page }) => {
  await blockCompilerSources(page); await gotoHome(page)
  await upload(page, 'undo.txt', 'QA_ORIGINAL_TOKEN')
  await page.locator('[data-id="treeViewLitreeViewItemundo.txt"]').click()
  await search(page, 'QA_ORIGINAL_TOKEN')
  await page.locator('[data-id="globalSearchToggleReplace"]').click()
  await page.locator('[data-id="globalSearchReplaceInput"]').fill('QA_REPLACED_TOKEN')
  page.on('dialog', dialog => dialog.accept())
  await expect(page.locator('[data-id="globalSearchApplyReplace"]')).toBeEnabled()
  await page.locator('[data-id="globalSearchApplyReplace"]').click()
  await expect.poll(() => getEditorText(page)).toBe('QA_REPLACED_TOKEN')
  await page.locator('#input textarea').pressSequentially('NEWER_MANUAL_')
  const newer = await getEditorText(page)
  await page.locator('[data-id="globalSearchUndoReplace"]').click()
  await expect(page.locator('[data-id="globalSearchPanel"]')).toContainText('Undo did not overwrite your later edits.')
  expect(await getEditorText(page)).toBe(newer)
})
