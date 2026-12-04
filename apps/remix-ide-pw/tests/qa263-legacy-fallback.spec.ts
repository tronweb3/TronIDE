import { test, expect, Page } from '@playwright/test'
import { blockCompilerSources, dismissAnalyticsConsent, createFile, setEditorText, saveCurrentFile, readSavedFile, getEditorText } from './helpers'

const stateKey = 'tronide_workspace_storage_state_v1'
const file = 'QA263.txt'
const legacyBytes = 'QA263 exact saved legacy bytes\n'

async function unavailable (page: Page, mode: 'absent' | 'throws') {
  await page.addInitScript(({ mode, stateKey }) => {
    if (sessionStorage.getItem('qa263-native-enabled') !== 'yes') {
      if (mode === 'absent') Object.defineProperty(window, 'indexedDB', { configurable: true, value: undefined })
      else indexedDB.open = () => { throw new DOMException('Synthetic IDB unavailable', 'SecurityError') }
    }
    const set = Storage.prototype.setItem
    const remove = Storage.prototype.removeItem
    Storage.prototype.setItem = function (key: string, value: string) {
      if (this === localStorage && key === stateKey && sessionStorage.getItem('qa263-reject-mirror') === 'yes') throw new DOMException('Synthetic pointer quota', 'QuotaExceededError')
      return set.call(this, key, value)
    }
    Storage.prototype.removeItem = function (key: string) {
      if (this === localStorage && key === stateKey && sessionStorage.getItem('qa263-reject-revocation') === 'yes') throw new DOMException('Synthetic revocation denial', 'SecurityError')
      return remove.call(this, key)
    }
  }, { mode, stateKey })
}

async function ready (page: Page) {
  await page.locator('.ai-topset-wrapper').waitFor({ timeout: 20000 })
  const intro = page.locator('.usage-introduction-modal .btns-wrapper button')
  if (await intro.waitFor({ state: 'visible', timeout: 1500 }).then(() => true, () => false)) await intro.press('Enter')
  await dismissAnalyticsConsent(page)
  // If storage had to fall back, acknowledge its real warning, not a forced click.
  const warning = page.locator('[data-id="modalDialogContainer"]')
  if (await warning.isVisible() && /LocalStorage|local storage/i.test(await warning.innerText())) await warning.getByRole('button', { name: /^(OK|Ok)$/ }).click()
}

async function saveLegacy (page: Page) {
  await blockCompilerSources(page)
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await ready(page)
  expect(await page.evaluate(() => (window as any).tronideWorkspaceStorage.mode)).toBe('legacy-localstorage')
  await createFile(page, file)
  await setEditorText(page, legacyBytes)
  await saveCurrentFile(page, file, legacyBytes)
  expect(await getEditorText(page)).toBe(legacyBytes)
  expect(await readSavedFile(page, file)).toBe(legacyBytes)
}

for (const mode of ['absent', 'throws'] as const) {
  test(`QA263 fresh ${mode} IndexedDB edits and reloads durable legacy bytes @gate`, async ({ page }) => {
    await unavailable(page, mode)
    await saveLegacy(page)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await ready(page)
    expect(await page.evaluate(() => (window as any).tronideWorkspaceStorage.mode)).toBe('legacy-localstorage')
    expect(await readSavedFile(page, file)).toBe(legacyBytes)
    expect(await getEditorText(page)).toBe(legacyBytes)
  })
}

for (const rejectMirror of [false, true]) {
  test(`QA263 legacy migration revokes fallback proof before native activation, mirror quota=${rejectMirror} @gate`, async ({ page }) => {
    await unavailable(page, 'absent')
    await saveLegacy(page)
    await page.evaluate(reject => {
      sessionStorage.setItem('qa263-native-enabled', 'yes')
      if (reject) sessionStorage.setItem('qa263-reject-mirror', 'yes')
    }, rejectMirror)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await ready(page)
    expect(await page.evaluate(() => (window as any).tronideWorkspaceStorage.mode)).toBe('indexeddb-mirror')
    expect(await readSavedFile(page, file)).toBe(legacyBytes)
    const nativeBytes = 'QA263 newer native bytes; do not show the old snapshot\n'
    await setEditorText(page, nativeBytes)
    await saveCurrentFile(page, file, nativeBytes)
    await page.evaluate(async () => {
      await (window as any).tronideWorkspaceStorage.whenIdle()
      sessionStorage.removeItem('qa263-native-enabled')
    })
    const pointer = await page.evaluate(key => localStorage.getItem(key), stateKey)
    if (rejectMirror) expect(pointer).toBeNull()
    else expect(JSON.parse(pointer!).phase).toBe('active')
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(page.locator('#tronide-initial-status')).toContainText('could not open its local workspace safely')
    expect(await page.evaluate(() => (window as any).tronideWorkspaceStorage)).toBeUndefined()
    await page.evaluate(() => sessionStorage.setItem('qa263-native-enabled', 'yes'))
    await page.locator('[data-id="workspaceStorageRetry"]').click()
    await ready(page)
    expect(await readSavedFile(page, file)).toBe(nativeBytes)
  })
}

test('QA263 failed fallback-proof revocation does not migrate; retry preserves legacy bytes @gate', async ({ page }) => {
  await unavailable(page, 'absent'); await saveLegacy(page)
  await page.evaluate(() => {
    sessionStorage.setItem('qa263-native-enabled', 'yes')
    sessionStorage.setItem('qa263-reject-revocation', 'yes')
  })
  await page.reload({ waitUntil: 'domcontentloaded' })
  await expect(page.locator('#tronide-initial-status')).toContainText('could not open its local workspace safely')
  expect(await page.evaluate(() => (window as any).tronideWorkspaceStorage)).toBeUndefined()
  expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key)!).backend, stateKey)).toBe('legacy-localstorage')
  const names = await page.evaluate(async () => (await indexedDB.databases()).map(item => item.name))
  expect(names.filter(name => name?.startsWith('tronide-workspaces-v1-'))).toEqual([])
  await page.evaluate(() => sessionStorage.removeItem('qa263-reject-revocation'))
  await page.locator('[data-id="workspaceStorageRetry"]').click()
  await ready(page)
  expect(await readSavedFile(page, file)).toBe(legacyBytes)
  expect(await page.evaluate(() => (window as any).tronideWorkspaceStorage.mode)).toBe('indexeddb-mirror')
})

test('QA263 fallback helper load failure stays closed and public retry opens editable legacy @gate', async ({ page }) => {
  await unavailable(page, 'absent'); await blockCompilerSources(page)
  await page.route('**/workspace-legacy-fallback*.js*', route => route.abort())
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await expect(page.locator('#tronide-initial-status')).toContainText('could not open its local workspace safely')
  expect(await page.evaluate(() => (window as any).tronideWorkspaceStorage)).toBeUndefined()
  expect(await page.evaluate(key => localStorage.getItem(key), stateKey)).toBeNull()
  await page.unroute('**/workspace-legacy-fallback*.js*')
  await page.locator('[data-id="workspaceStorageRetry"]').click()
  await ready(page)
  await createFile(page, file); await setEditorText(page, legacyBytes); await saveCurrentFile(page, file, legacyBytes)
  await page.reload({ waitUntil: 'domcontentloaded' }); await ready(page)
  expect(await readSavedFile(page, file)).toBe(legacyBytes)
})
