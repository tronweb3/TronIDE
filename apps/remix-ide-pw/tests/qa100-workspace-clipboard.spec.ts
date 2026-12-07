import { test, expect, Page } from '@playwright/test'
import { blockCompilerSources, gotoHome, readSavedFile, setEditorText } from './helpers'

async function createWorkspace (page: Page, name: string) {
  await page.locator('[data-id="workspaceCreate"]').click()
  await page.locator('[data-id="modalDialogCustomPromptTextCreate"]').fill(name)
  await page.locator('[data-id="modalDialogCustomSelectTemplate"]').selectOption('empty')
  await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
  await expect(page.locator('[data-id="workspacesSelect"]')).toHaveValue(name)
}

async function upload (page: Page, name: string, content: string) {
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(content) })
  await expect(page.locator(`[data-id="treeViewLitreeViewItem${name}"]`)).toBeVisible()
}

async function menu (page: Page, path: string) {
  await page.locator(`[data-id="treeViewLitreeViewItem${path}"] > div`).first().click({ button: 'right' })
}

test.beforeEach(async ({ page }) => {
  test.setTimeout(150_000)
  // This covers the prepared file workflow, not first-use AI onboarding.
  await page.addInitScript(() => localStorage.setItem('usageIntroductionModalOpened', 'true'))
  await blockCompilerSources(page)
  await gotoHome(page)
})

test('CORE-10: changing workspace expires a copied relative path instead of copying the new same-name file', { tag: '@gate' }, async ({ page }) => {
  await createWorkspace(page, 'clipboard-source')
  await upload(page, 'same.txt', 'SOURCE A')
  await createWorkspace(page, 'clipboard-target')
  await upload(page, 'same.txt', 'TARGET B')
  await page.locator('[data-id="workspacesSelect"]').selectOption('clipboard-source')
  await menu(page, 'same.txt'); await page.locator('#menuitemcopy').click()
  await page.locator('[data-id="workspacesSelect"]').selectOption('clipboard-target')
  await menu(page, 'same.txt')
  await expect(page.locator('#menuitempaste')).toHaveCount(0)
  expect(await readSavedFile(page, 'Copy_same.txt')).toBe('')
  expect(await readSavedFile(page, 'same.txt')).toBe('TARGET B')
  // A new copy in B works normally; returning to A expires that new intent too.
  await page.locator('#menuitemcopy').click(); await menu(page, 'same.txt')
  await page.locator('#menuitempaste').click()
  await expect.poll(() => readSavedFile(page, 'Copy_same.txt')).toBe('TARGET B')
  await page.locator('[data-id="workspacesSelect"]').selectOption('clipboard-source')
  await menu(page, 'same.txt')
  await expect(page.locator('#menuitempaste')).toHaveCount(0)
  expect(await readSavedFile(page, 'same.txt')).toBe('SOURCE A')
})

test('CORE-10 control: same-workspace file copy keeps unsaved source text', { tag: '@gate' }, async ({ page }) => {
  await createWorkspace(page, 'clipboard-dirty')
  await upload(page, 'note.txt', 'SAVED')
  await page.locator('[data-id="treeViewLitreeViewItemnote.txt"]').click()
  await expect(page.locator('.ace_text-input')).toHaveAttribute('aria-label', 'Code editor: note.txt')
  await setEditorText(page, 'NEWER UNSAVED SOURCE')
  await menu(page, 'note.txt'); await page.locator('#menuitemcopy').click()
  await menu(page, 'note.txt'); await page.locator('#menuitempaste').click()
  await expect.poll(() => readSavedFile(page, 'Copy_note.txt')).toBe('NEWER UNSAVED SOURCE')
  expect(await readSavedFile(page, 'note.txt')).toBe('NEWER UNSAVED SOURCE')
})

test('CORE-10 control: same-workspace folder copy retains the complete source file', { tag: '@gate' }, async ({ page }) => {
  const before = await readSavedFile(page, 'contracts/1_Storage.sol')
  expect(before).toContain('contract Storage')
  // Do not assume the default workspace includes an unrelated scripts folder.
  await page.locator('[data-id="treeViewDivtreeViewItem"] > span > div').click()
  await page.locator('[data-id="fileExplorerNewFilecreateNewFolder"]').click()
  await page.getByRole('textbox', { name: 'Folder name', exact: true }).fill('copies')
  await page.getByRole('textbox', { name: 'Folder name', exact: true }).press('Enter')
  await expect(page.locator('[data-id="treeViewLitreeViewItemcopies"]')).toBeVisible()
  await menu(page, 'contracts'); await page.locator('#menuitemcopy').click()
  await menu(page, 'copies'); await page.locator('#menuitempaste').click()
  await expect.poll(() => readSavedFile(page, 'copies/Copy_contracts/1_Storage.sol')).toBe(before)
  expect(await readSavedFile(page, 'contracts/1_Storage.sol')).toBe(before)
})

test('CORE-11: duplicate folder creation identifies the failed action and preserves the first folder', { tag: '@gate' }, async ({ page }) => {
  await createWorkspace(page, 'folder-feedback')
  const addFolder = page.locator('[data-id="fileExplorerNewFilecreateNewFolder"]')
  await addFolder.click()
  await page.getByRole('textbox', { name: 'Folder name', exact: true }).fill('notes')
  await page.getByRole('textbox', { name: 'Folder name', exact: true }).press('Enter')
  await expect(page.locator('[data-id="treeViewLitreeViewItemnotes"]')).toBeVisible()
  await page.locator('[data-id="treeViewDivtreeViewItem"] > span > div').click()
  await addFolder.click()
  await page.getByRole('textbox', { name: 'Folder name', exact: true }).fill('notes')
  await page.getByRole('textbox', { name: 'Folder name', exact: true }).press('Enter')
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('Folder Creation Failed')
  await expect(dialog).toContainText('already exists')
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(page.locator('[data-id="treeViewLitreeViewItemnotes"]')).toHaveCount(1)
})
