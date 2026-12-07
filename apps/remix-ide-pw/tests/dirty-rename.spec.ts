import { test, expect, Page } from '@playwright/test'
import { gotoHome, ensureFilePanel, getEditorText, blockCompilerSources } from './helpers'

// Deliberately use .txt: auto-compilation must not flush away the dirty window.
async function fixture (page: Page, folder = false) {
  await blockCompilerSources(page)
  await gotoHome(page)
  await ensureFilePanel(page)
  if (folder) await page.locator('[data-path="contracts"]').click()
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'rename-dirty.txt', mimeType: 'text/plain', buffer: Buffer.from('BASELINE\n') })
  const row = page.locator('[data-id^="treeViewLitreeViewItem"][data-id$="rename-dirty.txt"]')
  await expect(row).toBeVisible()
  await row.click()
  await expect.poll(() => getEditorText(page)).toBe('BASELINE\n')
  const path = (await row.getAttribute('data-id'))!.replace('treeViewLitreeViewItem', '')
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  return path
}
async function edit (page: Page) {
  await page.locator('#input textarea').pressSequentially('UNSAVED_SENTINEL_')
  const edited = await getEditorText(page)
  expect(edited).toContain('UNSAVED_SENTINEL_')
  return edited
}
async function read (page: Page, workspace: string, path: string) {
  return page.evaluate(({ workspace, path }) => {
    try { return String((window as any).remixFileSystem.readFileSync(`/.workspaces/${workspace}/${path}`, 'utf8')) } catch (_) { return null }
  }, { workspace, path })
}
async function rename (page: Page, kind: string, cancel = false) {
  if (kind === 'workspace') {
    await page.locator('[data-id="workspaceRename"]').click()
    await page.locator('#workspaceRenameName').fill('renamed-core-workspace')
    await page.locator(`[data-id="workspacesModalDialog-modal-footer-${cancel ? 'cancel' : 'ok'}-react"]`).click()
  } else {
    const row = kind === 'file'
      ? page.locator('[data-id^="treeViewLitreeViewItem"][data-id$="rename-dirty.txt"]')
      : page.locator('[data-path="contracts"]')
    await row.click({ button: 'right' })
    await page.locator('#menuitemrename').click()
    const editable = page.locator('div.remixui_items[contenteditable="true"]')
    await expect(editable).toBeFocused()
    await editable.fill(kind === 'file' ? 'renamed-dirty.txt' : 'renamed-contracts')
    await editable.press(cancel ? 'Escape' : 'Enter')
  }
}
for (const kind of ['file', 'folder', 'workspace']) {
  test(`dirty ${kind} rename preserves editor bytes and never recreates the old path`, { tag: '@gate' }, async ({ page }) => {
    const path = await fixture(page, kind === 'folder')
    const edited = await edit(page)
    expect(await read(page, 'default_workspace', path)).not.toBe(edited)
    await rename(page, kind)
    const workspace = kind === 'workspace' ? 'renamed-core-workspace' : 'default_workspace'
    const renamed = kind === 'file' ? path.replace('rename-dirty.txt', 'renamed-dirty.txt') : kind === 'folder' ? path.replace('contracts/', 'renamed-contracts/') : path
    await expect.poll(() => read(page, workspace, renamed)).toBe(edited)
    await expect.poll(() => getEditorText(page)).toBe(edited)
    await expect(page.locator('.ace_text-input')).toHaveAttribute('aria-label', `Code editor: ${renamed}`)
    // Keep typing in the same editor, without reopening the renamed file or
    // forcing a save: the original folder regression lost this entire tail.
    await page.locator('#input textarea').pressSequentially('AFTER_RENAME_AUTOSAVE_')
    const continued = await getEditorText(page)
    expect(continued).toContain('AFTER_RENAME_AUTOSAVE_')
    expect(continued).toContain('UNSAVED_SENTINEL_')
    expect(await read(page, workspace, renamed)).not.toBe(continued)
    await expect.poll(() => read(page, workspace, renamed)).toBe(continued)
    if (kind === 'workspace') await expect(page.locator('#workspacesSelect option[value="default_workspace"]')).toHaveCount(0)
    await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.locator('#workspacesSelect').waitFor()
    expect(await read(page, workspace, renamed)).toBe(continued)
    expect(await read(page, 'default_workspace', path)).toBeNull()
    if (kind === 'workspace') {
      await expect(page.locator('#workspacesSelect option[value="default_workspace"]')).toHaveCount(0)
      expect(await page.evaluate(() => (window as any).remixFileSystem.existsSync('/.workspaces/default_workspace'))).toBe(false)
    }
  })

  test(`cancelling dirty ${kind} rename leaves the active editor and original path intact`, { tag: '@gate' }, async ({ page }) => {
    const path = await fixture(page, kind === 'folder')
    const edited = await edit(page)
    await rename(page, kind, true)
    expect(await getEditorText(page)).toBe(edited)
    await page.keyboard.press('Control+S')
    await expect.poll(() => read(page, 'default_workspace', path)).toBe(edited)
    expect(await page.locator('#workspacesSelect').inputValue()).toBe('default_workspace')
  })

  test(`failed save prevents ${kind} rename and retry retains dirty bytes`, { tag: '@gate' }, async ({ page }) => {
    const path = await fixture(page, kind === 'folder')
    await page.evaluate(() => {
      const backend = (window as any).remixFileSystem.getRootFS()._async
      const begin = backend.store.beginTransaction
      backend.store.beginTransaction = function (mode) {
        const transaction = begin.call(this, mode)
        if (mode === 'readwrite') {
          backend.store.beginTransaction = begin
          const commit = transaction.commit
          transaction.commit = callback => { transaction.tx.abort(); commit(callback) }
        }
        return transaction
      }
    })
    const edited = await edit(page)
    await rename(page, kind)
    await expect(page.locator('[data-id="workspaceStorageStatusMessage"]')).toContainText('Local save failed')
    expect(await getEditorText(page)).toBe(edited)
    expect(await read(page, 'default_workspace', path)).not.toBeNull()
    const renamed = kind === 'file' ? path.replace('rename-dirty.txt', 'renamed-dirty.txt') : kind === 'folder' ? path.replace('contracts/', 'renamed-contracts/') : path
    expect(await read(page, kind === 'workspace' ? 'renamed-core-workspace' : 'default_workspace', renamed)).toBeNull()
    if (kind !== 'workspace') {
      const modal = page.locator('[data-id="default_workspaceModalDialogContainer-react"]')
      await modal.getByRole('button', { name: /^(OK|Close)$/i }).click()
      await expect(modal).toBeHidden()
    }
    await page.locator('[data-id="workspaceStorageStatusRetry"]').click()
    await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.locator('#workspacesSelect').waitFor()
    expect(await read(page, 'default_workspace', path)).toBe(edited)
  })
}

test('ordinary workspace creation still flushes unsaved source bytes before switching', { tag: '@gate' }, async ({ page }) => {
  const path = await fixture(page)
  const edited = await edit(page)
  await page.locator('[data-id="workspaceCreate"]').click()
  await page.locator('#workspaceCreateName').fill('normal-destination')
  await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
  await expect(page.locator('#workspacesSelect')).toHaveValue('normal-destination')
  await page.locator('#workspacesSelect').selectOption('default_workspace')
  await expect.poll(() => getEditorText(page)).toBe(edited)
  expect(await read(page, 'default_workspace', path)).toBe(edited)
})
