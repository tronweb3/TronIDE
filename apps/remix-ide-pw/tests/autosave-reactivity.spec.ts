import { test, expect, Page } from '@playwright/test'
import { gotoHome, treeItem, ensureFilePanel, setEditorText, getEditorText } from './helpers'

// TC-IX-SAVE-001 (v2.3.2): the editor autosaves on an idle debounce (no Ctrl+S).
// This guards that an edit is persisted (survives a full reload) — the shared
// timing contract behind the reactive fileSaved consumers (UML redraw, lint,
// git-panel refresh).
//
// NOT tagged @gate: the idle-debounce + reload makes it timing-sensitive and
// slower than the deterministic gate subset; it belongs in the smoke run.

async function openStorage (page: Page) {
  await ensureFilePanel(page)
  const f = page.locator(treeItem('contracts/1_Storage.sol'))
  if (!await f.isVisible().catch(() => false)) await page.locator(treeItem('contracts')).click()
  await f.click()
  await page.locator('#input').waitFor({ timeout: 10_000 })
}

test.describe('Editor autosave', () => {
  test('TC-IX-SAVE-001: an idle edit autosaves and survives a reload (no Ctrl+S)', async ({ page }) => {
    await gotoHome(page)
    await openStorage(page)

    const marker = 'AUTOSAVE_MARKER_001'
    // Append a unique marker via the editor and DO NOT press Ctrl+S.
    await setEditorText(page, (await getEditorText(page)) + `\n// ${marker}\n`)

    // Wait past the autosave idle debounce (~5s) without any manual save.
    await page.waitForTimeout(7_000)

    // Full re-navigation: only an autosaved change survives it.
    await gotoHome(page)
    await openStorage(page)
    await expect.poll(() => getEditorText(page), { timeout: 15_000 }).toContain(marker)
  })
})

test('emptying a saved file autosaves the empty bytes and survives reload', async ({ page }) => {
  const { blockCompilerSources, readSavedFile } = await import('./helpers')
  await blockCompilerSources(page)
  await gotoHome(page)
  await openStorage(page)
  // First let the initial nonempty document settle, so an earlier debounce
  // cannot accidentally save the later empty buffer on behalf of this edit.
  await page.waitForTimeout(6_000)
  await setEditorText(page, '')
  await expect.poll(() => readSavedFile(page, 'contracts/1_Storage.sol'), { timeout: 10_000 }).toBe('')
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.locator('#workspacesSelect').waitFor({ timeout: 30_000 })
  await openStorage(page)
  await expect.poll(() => getEditorText(page)).toBe('')
})

test('returning to an editor tab does not accumulate change listeners', async ({ page }) => {
  const { blockCompilerSources, createFile, readSavedFile } = await import('./helpers')
  await blockCompilerSources(page)
  await gotoHome(page)
  await createFile(page, 'first.txt')
  await createFile(page, 'second.txt')
  await page.locator(treeItem('first.txt')).click()
  const listeners = () => page.evaluate(() => (document.getElementById('input') as any).editor.session._eventRegistry.change.length)
  const initial = await listeners()
  for (let index = 0; index < 5; index++) {
    await page.locator(treeItem('second.txt')).click()
    await page.locator(treeItem('first.txt')).click()
  }
  expect(await listeners()).toBe(initial)
  await setEditorText(page, 'one active edit')
  await expect.poll(() => readSavedFile(page, 'first.txt'), { timeout: 10_000 }).toBe('one active edit')
  expect(await readSavedFile(page, 'second.txt')).toBe('')
})
