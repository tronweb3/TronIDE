import { test, expect, Page } from '@playwright/test'
import { blockCompilerSources, ensureFilePanel, getEditorText, gotoHome, readSavedFile } from './helpers'

async function upload (page: Page, name: string, content: string, path = name) {
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(content) })
  await expect(page.locator(`[data-id="treeViewLitreeViewItem${path}"]`)).toBeVisible()
}

async function selectOwned (page: Page) {
  const root = page.locator('[data-id="treeViewDivtreeViewItem"] > span > div')
  await root.click()
  if (!await page.locator('[data-id="treeViewLitreeViewItemowned/child.txt"]').isVisible()) {
    await page.locator('[data-id="treeViewLitreeViewItemowned"] > div').first().click()
    await root.click()
  }
  for (const path of ['owned', 'owned/child.txt', 'other.txt']) {
    await page.locator(`[data-id="treeViewLitreeViewItem${path}"] > div`).first().click({ modifiers: ['Shift'] })
  }
  await page.locator('[data-id="treeViewLitreeViewItemowned"] > div').first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Delete All', exact: true }).click()
  const dialog = page.getByRole('dialog').filter({ hasText: 'Are you sure you want to delete these items?' })
  await expect(dialog).toBeVisible()
  await expect(dialog.locator('li')).toHaveText(['owned', 'other.txt'])
  return dialog
}

test('CORE-109: overlapping Delete All confirms each root once and preserves cancelled and unrelated edits', { tag: '@gate' }, async ({ page }) => {
  await blockCompilerSources(page)
  await gotoHome(page)
  await page.locator('[data-id="headerWorkspaceDropdown"]').click()
  await page.locator('[data-id="headerCreateWorkspace"]').click()
  await page.locator('#workspaceCreateName').fill('qa-delete-overlap')
  await page.locator('#wsTemplateSelect').selectOption('empty')
  await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
  await ensureFilePanel(page)
  await expect(page.locator('#workspacesSelect')).toHaveValue('qa-delete-overlap')
  await page.locator('[data-id="fileExplorerNewFilecreateNewFolder"]').click()
  const folderName = page.getByRole('textbox', { name: 'Folder name', exact: true })
  await folderName.fill('owned')
  await folderName.press('Enter')
  await page.locator('[data-id="treeViewLitreeViewItemowned"]').click()
  await upload(page, 'child.txt', 'CHILD_TO_DELETE', 'owned/child.txt')
  await page.locator('[data-id="treeViewDivtreeViewItem"] > span > div').click()
  await upload(page, 'other.txt', 'OTHER_TO_DELETE')
  await upload(page, 'active.txt', 'KEEP_ACTIVE')
  await page.locator('[data-id="treeViewLitreeViewItemactive.txt"]').click()
  await expect.poll(() => getEditorText(page)).toBe('KEEP_ACTIVE')
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  await page.locator('#input textarea').pressSequentially('UNSAVED_')
  const active = await getEditorText(page)

  let dialog = await selectOwned(page)
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(dialog).toBeHidden()
  expect(await readSavedFile(page, 'owned/child.txt')).toBe('CHILD_TO_DELETE')
  expect(await readSavedFile(page, 'other.txt')).toBe('OTHER_TO_DELETE')
  expect(await getEditorText(page)).toBe(active)
  // Modal cancellation can clear the selection; explicitly reselect the
  // intended roots and descendant for the independent confirmed operation.
  dialog = await selectOwned(page)
  await dialog.getByRole('button', { name: 'OK', exact: true }).click()
  await expect(page.locator('[data-id="treeViewLitreeViewItemowned"]')).toHaveCount(0)
  await expect(page.locator('[data-id="treeViewLitreeViewItemother.txt"]')).toHaveCount(0)
  expect(await getEditorText(page)).toBe(active)
  await expect.poll(() => readSavedFile(page, 'active.txt')).toBe(active)
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  expect((await page.locator('[data-shared="tooltipPopup"]').allTextContents()).join('\n')).not.toContain('Failed to remove')
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.locator('#workspacesSelect').waitFor()
  expect(await readSavedFile(page, 'active.txt')).toBe(active)
  expect(await readSavedFile(page, 'owned/child.txt')).toBe('')
  expect(await readSavedFile(page, 'other.txt')).toBe('')
})
