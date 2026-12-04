import { test, expect, Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { blockCompilerSources, ensureFilePanel, gotoHome, readSavedFile } from './helpers'

const message = 'Cannot import because "{path}" is a file, not a folder. Rename it or choose another workspace. No files were changed.'
const translations = {
  en: { [message]: message },
  'zh-CN': require('../../../libs/remix-ui/i18n/locales/zh-CN.json'),
  'zh-TW': require('../../../libs/remix-ui/i18n/locales/zh-TW.json')
}

async function createWorkspace (page: Page, name: string) {
  await page.locator('[data-id="headerWorkspaceDropdown"]').click()
  await page.locator('[data-id="headerCreateWorkspace"]').click()
  await page.locator('#workspaceCreateName').fill(name)
  await page.locator('#wsTemplateSelect').selectOption('empty')
  await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
  await ensureFilePanel(page)
  await expect(page.locator('#workspacesSelect')).toHaveValue(name)
}

async function homeTools (page: Page) {
  await page.locator('.homeIcon[role="button"]').click()
  const toggle = page.locator('[data-id="landingAdvancedToolsToggle"]')
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
  await expect(page.locator('[data-id="landingWorkspaceBundleExport"]')).toBeVisible()
}

async function importBundle (page: Page, bundle: string, conflict = 'skip') {
  await page.locator('[data-id="landingWorkspaceBundleImport"]').click()
  await page.locator('[data-id="landingWorkspaceBundleFileInput"]').setInputFiles({ name: 'real-export.json', mimeType: 'application/json', buffer: Buffer.from(bundle) })
  await expect(page.locator('[data-id="landingWorkspaceBundlePreview"]')).toBeVisible()
  await page.locator('[data-id="landingWorkspaceBundleConflict"]').selectOption(conflict)
  await page.locator('#modal-footer-ok').click()
}

test('CORE-108: portable import names the blocking parent before writes and recovers after renaming it', { tag: '@gate' }, async ({ page }) => {
  await blockCompilerSources(page)
  await gotoHome(page)
  await createWorkspace(page, 'qa-parent-source')
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'a-good.txt', mimeType: 'text/plain', buffer: Buffer.from('GOOD_SOURCE') })
  await expect(page.locator('[data-id="treeViewLitreeViewItema-good.txt"]')).toBeVisible()
  await page.locator('[data-id="treeViewDivtreeViewItem"] > span > div').click()
  await page.locator('[data-id="fileExplorerNewFilecreateNewFolder"]').click()
  await page.getByRole('textbox', { name: 'Folder name', exact: true }).fill('z-block')
  await page.getByRole('textbox', { name: 'Folder name', exact: true }).press('Enter')
  await page.locator('[data-id="treeViewLitreeViewItemz-block"]').click()
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'child.txt', mimeType: 'text/plain', buffer: Buffer.from('CHILD_SOURCE') })
  await expect(page.locator('[data-id="treeViewLitreeViewItemz-block/child.txt"]')).toBeVisible()
  await homeTools(page)
  const downloadPromise = page.waitForEvent('download')
  await page.locator('[data-id="landingWorkspaceBundleExport"]').click()
  const bundle = readFileSync((await (await downloadPromise).path())!, 'utf8')
  expect(JSON.parse(bundle).files).toEqual({ 'a-good.txt': 'GOOD_SOURCE', 'z-block/child.txt': 'CHILD_SOURCE' })

  await createWorkspace(page, 'qa-parent-target')
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'z-block', mimeType: 'text/plain', buffer: Buffer.from('KEEP_PARENT_FILE') })
  await expect(page.locator('[data-id="treeViewLitreeViewItemz-block"]')).toBeVisible()
  await homeTools(page)
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  await page.evaluate(() => {
    const w = window as any
    const fs = w.remixFileSystem
    const write = fs.writeFileSync
    w.__qaBundleWrites = []
    // Observe real mirror writes without changing their result. A rollback
    // cannot hide an unnecessary accepted file write from this assertion.
    fs.writeFileSync = function (path, ...args) {
      if (String(path).endsWith('/a-good.txt') || String(path).includes('/z-block/')) w.__qaBundleWrites.push(String(path))
      return write.call(this, path, ...args)
    }
  })
  for (const locale of ['en', 'zh-CN', 'zh-TW'] as const) {
    await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
    await importBundle(page, bundle, locale === 'en' ? 'skip' : 'replace')
    const dialog = page.locator('[data-id="modalDialogContainer"]')
    expect(translations[locale][message]).toBeTruthy()
    await expect(dialog).toContainText(translations[locale][message].replace('{path}', 'z-block'))
    expect(await page.evaluate(() => (window as any).__qaBundleWrites)).toEqual([])
    expect(await readSavedFile(page, 'z-block')).toBe('KEEP_PARENT_FILE')
    expect(await readSavedFile(page, 'a-good.txt')).toBe('')
    await dialog.locator('#modal-footer-ok').click()
  }

  await page.locator('[data-id="headerInterfaceLanguage"]').selectOption('en')
  await ensureFilePanel(page)
  await page.locator('[data-id="treeViewLitreeViewItemz-block"] > div').first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Rename', exact: true }).click()
  await page.getByRole('textbox', { name: 'File name', exact: true }).fill('z-block-file')
  await page.getByRole('textbox', { name: 'File name', exact: true }).press('Enter')
  await expect(page.locator('[data-id="treeViewLitreeViewItemz-block-file"]')).toBeVisible()
  await homeTools(page)
  await importBundle(page, bundle)
  await expect(page.locator('[data-id="modalDialogContainer"]')).toHaveCount(0)
  await expect.poll(() => readSavedFile(page, 'z-block/child.txt')).toBe('CHILD_SOURCE')
  expect(await readSavedFile(page, 'a-good.txt')).toBe('GOOD_SOURCE')
  expect(await readSavedFile(page, 'z-block-file')).toBe('KEEP_PARENT_FILE')
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.locator('#workspacesSelect').waitFor()
  expect(await readSavedFile(page, 'z-block/child.txt')).toBe('CHILD_SOURCE')
  expect(await readSavedFile(page, 'a-good.txt')).toBe('GOOD_SOURCE')
  expect(await readSavedFile(page, 'z-block-file')).toBe('KEEP_PARENT_FILE')
})
