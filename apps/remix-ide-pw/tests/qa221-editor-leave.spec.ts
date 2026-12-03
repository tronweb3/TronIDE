import { test, expect, Page } from '@playwright/test'
import { blockCompilerSources, gotoHome, ensureFilePanel, getEditorText, readSavedFile } from './helpers'

test.setTimeout(90000)
const file = 'qa221-leave.txt'
async function warning (page: Page) {
  return page.evaluate(() => (window as any).tronideWorkspaceStorage.shouldWarnBeforeUnload())
}
async function setup (page: Page) {
  await blockCompilerSources(page)
  await gotoHome(page)
  await ensureFilePanel(page)
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: file, mimeType: 'text/plain', buffer: Buffer.from('BASELINE\n') })
  await page.locator(`[data-id="treeViewLitreeViewItem${file}"]`).click()
  await expect.poll(() => getEditorText(page)).toBe('BASELINE\n')
  await expect.poll(() => warning(page)).toBe(false)
}
async function edit (page: Page) {
  await page.locator('#input textarea').pressSequentially('LAST_SECONDS_中文_')
  const bytes = await getEditorText(page)
  expect(bytes).toContain('LAST_SECONDS_中文_')
  expect(await readSavedFile(page, file)).not.toBe(bytes)
  expect(await warning(page)).toBe(true)
  return bytes
}
async function lifecycle (page: Page, event: string) {
  await page.evaluate(event => {
    if (event === 'hidden') {
      // Deterministic lifecycle injection, not an OS suspension/crash claim.
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
      document.dispatchEvent(new Event('visibilitychange'))
      delete (document as any).visibilityState
    } else window.dispatchEvent(new Event('pagehide'))
  }, event)
}
async function unloadCancelled (page: Page) {
  return page.evaluate(() => {
    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)
    return event.defaultPrevented
  })
}
async function reloadAndRead (page: Page, bytes: string) {
  let prompts = 0
  page.on('dialog', async dialog => { prompts++; await dialog.accept() })
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.locator('[data-id="headerWorkspaceDropdown"]').waitFor({ timeout: 30000 })
  expect(await readSavedFile(page, file)).toBe(bytes)
  expect(prompts).toBe(0)
}
for (const event of ['hidden', 'pagehide']) {
  test(`QA221 #6 @gate: ${event} saves pre-debounce keyboard edits and durable reload has no unconditional prompt`, async ({ page }) => {
    await setup(page)
    expect(await unloadCancelled(page)).toBe(false)
    const bytes = await edit(page)
    expect(await unloadCancelled(page)).toBe(true)
    await lifecycle(page, event)
    await expect.poll(() => warning(page)).toBe(false)
    expect(await readSavedFile(page, file)).toBe(bytes)
    expect(await unloadCancelled(page)).toBe(false)
    await reloadAndRead(page, bytes)
  })
}
for (const mode of ['ack', 'abort']) {
  test(`QA221 #6 @gate: ${mode} persistence boundary keeps leave protection until recovery`, async ({ page }) => {
    await setup(page)
    await page.evaluate(mode => {
      const w = window as any
      const backend = w.remixFileSystem.getRootFS()._async
      const begin = backend.store.beginTransaction
      backend.store.beginTransaction = function (kind) {
        const tx = begin.call(this, kind)
        if (kind === 'readwrite') {
          backend.store.beginTransaction = begin
          const commit = tx.commit
          tx.commit = done => {
            if (mode === 'abort') { tx.tx.abort(); commit(done) } else commit(error => { w.qa221FinishLeaveSave = () => done(error) })
          }
        }
        return tx
      }
    }, mode)
    const bytes = await edit(page)
    await lifecycle(page, 'hidden')
    if (mode === 'ack') {
      await expect.poll(() => page.evaluate(() => typeof (window as any).qa221FinishLeaveSave)).toBe('function')
      expect(await warning(page)).toBe(true)
      expect(await unloadCancelled(page)).toBe(true)
      await page.evaluate(() => (window as any).qa221FinishLeaveSave())
    } else {
      await expect(page.locator('[data-id="workspaceStorageStatusMessage"]')).toContainText('Local save failed')
      expect(await warning(page)).toBe(true)
      expect(await unloadCancelled(page)).toBe(true)
      expect(await getEditorText(page)).toBe(bytes)
      await page.locator('[data-id="workspaceStorageStatusRetry"]').click()
    }
    await expect.poll(() => warning(page)).toBe(false)
    expect(await readSavedFile(page, file)).toBe(bytes)
    await reloadAndRead(page, bytes)
  })
}

test('QA221 #6 @gate: actual reload prompts for a dirty draft, cancellation preserves it, and saving removes the prompt', async ({ page }) => {
  await setup(page)
  const bytes = await edit(page)
  const prompted = page.waitForEvent('dialog')
  // Cancelling beforeunload intentionally produces no new DOMContentLoaded.
  // Request a real reload without waiting for a navigation that must not occur.
  const requested = page.evaluate(() => window.location.reload())
  const dialog = await prompted
  expect(dialog.type()).toBe('beforeunload')
  await dialog.dismiss()
  await requested
  expect(await getEditorText(page)).toBe(bytes)
  expect(await readSavedFile(page, file)).not.toBe(bytes)
  expect(await warning(page)).toBe(true)
  await lifecycle(page, 'hidden')
  await expect.poll(() => warning(page)).toBe(false)
  await reloadAndRead(page, bytes)
})
