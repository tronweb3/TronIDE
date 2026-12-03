import { test, expect, Page } from '@playwright/test'
import { blockCompilerSources, getEditorText, gotoHome, readSavedFile } from './helpers'

async function rename (page: Page, path: string, folder: boolean) {
  await page.locator(`[data-id="treeViewLitreeViewItem${path}"] > div`).first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Rename', exact: true }).click()
  const name = page.getByRole('textbox', { name: folder ? 'Folder name' : 'File name', exact: true })
  await name.fill(folder ? 'renamed-contracts' : 'renamed-source.txt')
  await name.press('Enter')
}

for (const folder of [false, true]) {
  test(`CORE-104: ${folder ? 'folder' : 'file'} rename rejects edits made during the save ACK and can retry`, { tag: '@gate' }, async ({ page }) => {
    await blockCompilerSources(page)
    await gotoHome(page)
    if (folder) await page.locator('[data-id="treeViewLitreeViewItemcontracts"]').click()
    const original = folder ? 'contracts/rename-source.txt' : 'rename-source.txt'
    const renamed = folder ? 'renamed-contracts/rename-source.txt' : 'renamed-source.txt'
    await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'rename-source.txt', mimeType: 'text/plain', buffer: Buffer.from('BASELINE\n') })
    await page.locator(`[data-id="treeViewLitreeViewItem${original}"]`).click()
    await expect.poll(() => getEditorText(page)).toBe('BASELINE\n')
    await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
    await page.locator('#input textarea').pressSequentially('BEFORE_RENAME_')
    await page.evaluate(() => {
      const backend = (window as any).remixFileSystem.getRootFS()._async
      const begin = backend.store.beginTransaction
      backend.store.beginTransaction = function (mode) {
        const transaction = begin.call(this, mode)
        if (mode === 'readwrite') {
          backend.store.beginTransaction = begin
          const commit = transaction.commit
          // The real transaction completes; delay only its durability ACK so
          // actual keyboard input can arrive during the public Rename action.
          transaction.commit = done => commit(error => {
            ;(window as any).__finishRenameSave = () => done(error)
          })
        }
        return transaction
      }
    })
    await rename(page, folder ? 'contracts' : original, folder)
    await expect.poll(() => page.evaluate(() => typeof (window as any).__finishRenameSave)).toBe('function')
    await page.locator('#input .ace_scroller').click({ position: { x: 70, y: 15 } })
    await page.locator('#input textarea').pressSequentially('AFTER_SAVE_ACK_DELAY_')
    const newer = await getEditorText(page)
    expect(newer).toContain('AFTER_SAVE_ACK_DELAY_')
    await page.evaluate(() => (window as any).__finishRenameSave())
    const error = page.getByRole('dialog').filter({ hasText: 'The file changed while saving. Retry the rename.' })
    await expect(error).toBeVisible()
    expect(await getEditorText(page)).toBe(newer)
    expect(await readSavedFile(page, renamed)).toBe('')
    await error.getByRole('button', { name: /^(Close|OK)$/ }).click()
    await rename(page, folder ? 'contracts' : original, folder)
    await expect(page.locator('.ace_text-input')).toHaveAttribute('aria-label', `Code editor: ${renamed}`)
    await expect.poll(() => getEditorText(page)).toBe(newer)
    await expect.poll(() => readSavedFile(page, renamed)).toBe(newer)
    await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.locator('#workspacesSelect').waitFor()
    expect(await readSavedFile(page, renamed)).toBe(newer)
    expect(await readSavedFile(page, original)).toBe('')
  })
}
