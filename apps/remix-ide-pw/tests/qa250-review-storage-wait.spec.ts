import { test, expect, Page } from '@playwright/test'
import { blockCompilerSources, gotoHome, ensureFilePanel, getEditorText } from './helpers'
const id = (name: string) => `[data-id="${name}"]`
async function workspace (page: Page, name: string, text: string) {
  await ensureFilePanel(page)
  await page.locator(id('workspaceCreate')).click()
  await page.locator('#workspaceCreateName').fill(name)
  await page.locator('#wsTemplateSelect').selectOption('empty')
  await page.locator(id('workspacesModalDialog-modal-footer-ok-react')).click()
  await expect(page.locator('#workspacesSelect')).toHaveValue(name)
  await page.locator(id('fileExplorerFileUpload')).setInputFiles({ name: 'only.txt', mimeType: 'text/plain', buffer: Buffer.from(text) })
  await page.locator(id('treeViewLitreeViewItemonly.txt')).click()
  await expect.poll(() => getEditorText(page)).toBe(text)
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
}
for (const [locale, mode] of [['en', 'timeout'], ['zh-CN', 'failure'], ['zh-TW', 'timeout']]) {
  test(`QA250 #52 ${locale} Review navigation ${mode} preserves the workspace and allows explicit recovery`, { tag: '@gate' }, async ({ page }, info) => {
    test.setTimeout(120000)
    await page.addInitScript(locale => localStorage.setItem('tronide.locale', locale), locale)
    await blockCompilerSources(page); await gotoHome(page)
    await workspace(page, 'qa250-destination', 'DESTINATION')
    await workspace(page, 'qa250-source', 'SOURCE')
    let expected = 'SOURCE'
    if (mode === 'failure') {
      // Abort the next real IndexedDB transaction after its put operations.
      // Storage Retry remains the real controller recovery, not a fake success.
      await page.evaluate(() => {
        const w = window as any
        const backend = w.remixFileSystem.getRootFS()._async
        const begin = backend.store.beginTransaction
        w.__qa250Aborts = 0
        backend.store.beginTransaction = function (mode) {
          const transaction = begin.call(this, mode)
          if (mode === 'readwrite') {
            backend.store.beginTransaction = begin
            const commit = transaction.commit
            transaction.commit = callback => { w.__qa250Aborts++; transaction.tx.abort(); commit(callback) }
          }
          return transaction
        }
      })
      await page.locator('#input textarea').pressSequentially('DRAFT_')
      expected = await getEditorText(page)
      await page.keyboard.press('Control+S')
      await expect(page.locator(id('workspaceStorageStatusRetry'))).toBeVisible()
      expect(await page.evaluate(() => (window as any).__qa250Aborts)).toBe(1)
    }
    const review = page.locator(id('aiReviewModeToggle'))
    if (!await review.isVisible()) await page.locator('.ai-topset-wrapper .ant-collapse-header').click()
    await review.check()
    if (mode === 'timeout') {
      await page.clock.install()
      // Hold only the read-side durability ACK. No storage operation is canceled
      // or fabricated, and the underlying native bytes are already durable.
      await page.evaluate(() => {
        const w = window as any; const original = w.tronideWorkspaceStorage
        w.__qa250WaitCalls = 0
        const pending = new Promise(resolve => { w.__qa250FinishWait = resolve })
        w.tronideWorkspaceStorage = { ...original, whenIdle: () => { w.__qa250WaitCalls++; return pending } }
        w.__qa250RestoreWait = () => { w.tronideWorkspaceStorage = original; w.__qa250FinishWait() }
      })
    }
    await page.locator('#workspacesSelect').selectOption('qa250-destination')
    if (mode === 'timeout') {
      await expect.poll(() => page.evaluate(() => (window as any).__qa250WaitCalls)).toBe(1)
      await expect(page.locator('#workspacesSelect')).toBeDisabled()
      await page.clock.fastForward(30000)
      await page.clock.runFor(201)
    }
    const dialog = page.locator(id('workspacesModalDialogModalDialogModalBody-react'))
    await expect(dialog).toContainText(locale === 'en' ? 'Workspace storage is still saving' : locale === 'zh-CN' ? '工作区保存失败' : '工作區仍在儲存')
    if (locale !== 'en') await expect(dialog).not.toContainText('Workspace storage')
    await expect(page.locator('#workspacesSelect')).toHaveValue('qa250-source')
    await expect(page.locator('#workspacesSelect')).toBeEnabled()
    await expect(review).toBeChecked()
    expect(await getEditorText(page)).toBe(expected)
    await expect(page.locator('remix-tab[id="qa250-source/only.txt"]')).toBeVisible()
    await info.attach('blocked-navigation', { body: JSON.stringify({ locale, mode, editor: expected, message: await dialog.textContent() }), contentType: 'application/json' })
    if (mode === 'timeout') {
      await page.evaluate(() => (window as any).__qa250RestoreWait())
      await page.clock.runFor(1)
      await expect(page.locator('#workspacesSelect')).toHaveValue('qa250-source')
    }
    await page.locator(id('workspacesModalDialog-modal-footer-ok-react')).click()
    if (mode === 'failure') await page.locator(id('workspaceStorageStatusRetry')).click()
    await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
    await page.locator('#workspacesSelect').selectOption('qa250-destination')
    await expect(page.locator('#workspacesSelect')).toHaveValue('qa250-destination')
    await page.locator(id('treeViewLitreeViewItemonly.txt')).click()
    expect(await getEditorText(page)).toBe('DESTINATION')
    await page.locator('#workspacesSelect').selectOption('qa250-source')
    await page.locator(id('treeViewLitreeViewItemonly.txt')).click()
    expect(await getEditorText(page)).toBe(expected)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect.poll(() => getEditorText(page)).toBe(expected)
  })
}
