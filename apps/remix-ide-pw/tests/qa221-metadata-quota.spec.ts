import { test, expect, Page } from '@playwright/test'
import { blockCompilerSources, gotoHome } from './helpers'
const STATE_KEY = 'tronide_workspace_storage_state_v1'
const DATABASE = 'tronide-workspace-metadata-v1'

async function seedLegacy (page: Page) {
  await page.goto('/release-notes.html', { waitUntil: 'domcontentloaded' })
  await page.addScriptTag({ url: '/assets/js/browserfs.min.js' })
  return page.evaluate(async () => {
    const b = (window as any).BrowserFS
    const root = await new Promise<any>((resolve, reject) => b.getFileSystem({ fs: 'LocalStorage' }, (e: any, value: any) => e ? reject(e) : resolve(value)))
    b.initialize(root)
    const fs = b.BFSRequire('fs')
    fs.mkdirSync('/.workspaces'); fs.mkdirSync('/.workspaces/qa221-metadata')
    fs.writeFileSync('/.workspaces/qa221-metadata/A.txt', 'previous snapshot bytes')
    fs.writeFileSync('/.workspaces/qa221-metadata/binary.bin', b.BFSRequire('buffer').Buffer.from([0, 128, 255]))
    return Object.entries(localStorage).filter(([key]) => key === '/' || /^[a-f0-9-]{36}$/.test(key))
  })
}
async function rejectStateKey (page: Page) {
  await page.addInitScript(stateKey => {
    const set = Storage.prototype.setItem
    Storage.prototype.setItem = function (key: string, value: string) {
      if (this === localStorage && key === stateKey) throw new DOMException('Synthetic migration pointer quota', 'QuotaExceededError')
      return set.call(this, key, value)
    }
  }, STATE_KEY)
}
async function current (page: Page) {
  return page.evaluate(() => {
    const w = window as any
    return { mode: w.tronideWorkspaceStorage.mode, state: w.tronideWorkspaceStorage.migration, saved: w.remixFileSystem.readFileSync('/.workspaces/qa221-metadata/A.txt', 'utf8'), binary: Array.from(w.remixFileSystem.readFileSync('/.workspaces/qa221-metadata/binary.bin')) }
  })
}
for (const nativeFull of [false, true]) {
  test(`QA221 #8 @gate: ${nativeFull ? 'native LocalStorage full' : 'state-key quota'} activates durable metadata and reloads the same new bytes`, async ({ page }, info) => {
    test.setTimeout(120000)
    const source = await seedLegacy(page)
    if (nativeFull) {
      const quota = await page.evaluate(() => {
        let value = ''; let failure = ''
        for (let size = 262144; size >= 1; size = Math.floor(size / 2)) {
          while (true) {
            try { localStorage.setItem('qa221-owned-capacity-fixture', value + 'x'.repeat(size)); value += 'x'.repeat(size) } catch (error) { failure = (error as Error).name; break }
          }
        }
        let probeRejected = false
        try { localStorage.setItem('qa221-capacity-probe', 'x') } catch (error) { probeRejected = (error as Error).name === 'QuotaExceededError' }
        return { filled: value.length, failure, probeRejected }
      })
      expect(quota.failure).toBe('QuotaExceededError'); expect(quota.probeRejected).toBe(true)
      await info.attach('native-quota', { body: JSON.stringify(quota), contentType: 'application/json' })
    } else await rejectStateKey(page)
    await blockCompilerSources(page); await gotoHome(page)
    const first = await current(page)
    expect(first.mode).toBe('indexeddb-mirror'); expect(first.state.phase).toBe('active')
    expect(first.saved).toBe('previous snapshot bytes'); expect(first.binary).toEqual([0, 128, 255])
    expect(await page.evaluate(key => localStorage.getItem(key), STATE_KEY)).toBeNull()
    await page.evaluate(async () => {
      const w = window as any
      w.remixFileSystem.writeFileSync('/.workspaces/qa221-metadata/A.txt', 'new IndexedDB bytes after activation')
      await w.tronideWorkspaceStorage.whenIdle()
    })
    for (let reload = 0; reload < 2; reload++) {
      await gotoHome(page)
      const after = await current(page)
      expect(after.state.targetStore).toBe(first.state.targetStore)
      expect(after.saved).toBe('new IndexedDB bytes after activation'); expect(after.binary).toEqual(first.binary)
    }
    expect(await page.evaluate(source => source.every(([key, value]) => localStorage.getItem(key) === value), source)).toBe(true)
    if (nativeFull) {
      await page.evaluate(() => localStorage.removeItem('qa221-owned-capacity-fixture'))
      await gotoHome(page)
      expect((await current(page)).saved).toBe('new IndexedDB bytes after activation')
    }
  })
}

test('QA221 #8 @gate: missing LS pointer never permits stale fallback when authoritative metadata cannot open', async ({ page }) => {
  test.setTimeout(120000)
  await seedLegacy(page); await rejectStateKey(page); await blockCompilerSources(page); await gotoHome(page)
  await page.evaluate(async () => {
    const w = window as any
    w.remixFileSystem.writeFileSync('/.workspaces/qa221-metadata/A.txt', 'new authoritative bytes')
    await w.tronideWorkspaceStorage.whenIdle()
    sessionStorage.setItem('qa221-metadata-open-failure', 'yes')
  })
  await page.addInitScript(database => {
    const open = indexedDB.open
    indexedDB.open = function (name: string, version?: number) {
      if (name === database && sessionStorage.getItem('qa221-metadata-open-failure') === 'yes') throw new DOMException('Synthetic metadata access failure', 'UnknownError')
      return version === undefined ? open.call(this, name) : open.call(this, name, version)
    }
  }, DATABASE)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await expect(page.locator('#tronide-initial-status')).toContainText('could not open its local workspace safely')
  expect(await page.evaluate(() => (window as any).tronideWorkspaceStorage)).toBeUndefined()
  await page.evaluate(() => sessionStorage.removeItem('qa221-metadata-open-failure'))
  await page.locator('[data-id="workspaceStorageRetry"]').click()
  await page.locator('[data-id="landingWorkspaceStatus"]').waitFor()
  expect((await current(page)).saved).toBe('new authoritative bytes')
})

test('QA221 #8 @gate: abort after the native activation put never opens a writable IDE; retry resumes the same store', async ({ page }) => {
  test.setTimeout(120000)
  const source = await seedLegacy(page); await rejectStateKey(page); await blockCompilerSources(page)
  await page.addInitScript(database => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (value: any, key?: IDBValidKey) {
      const request = put.call(this, value, key)
      if (this.transaction.db.name === database && key === 'workspace' && value?.phase === 'active' && sessionStorage.getItem('qa221-activation-aborted') !== 'yes') {
        const transaction = this.transaction
        request.addEventListener('success', () => {
          sessionStorage.setItem('qa221-activation-aborted', 'yes')
          transaction.abort()
        })
      }
      return request
    }
  }, DATABASE)
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await expect(page.locator('#tronide-initial-status')).toContainText('could not open its local workspace safely')
  expect(await page.evaluate(() => (window as any).tronideWorkspaceStorage)).toBeUndefined()
  const failed = await page.evaluate(database => new Promise<any>((resolve, reject) => {
    const request = indexedDB.open(database)
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result; const transaction = db.transaction('state', 'readonly')
      const get = transaction.objectStore('state').get('workspace')
      transaction.oncomplete = () => { const record = get.result; db.close(); resolve(record) }
      transaction.onabort = () => { db.close(); reject(transaction.error) }
    }
  }), DATABASE)
  expect(failed.phase).toBe('failed')
  expect(await page.evaluate(key => localStorage.getItem(key), STATE_KEY)).toBeNull()
  expect(await page.evaluate(source => source.every(([key, value]) => localStorage.getItem(key) === value), source)).toBe(true)
  await page.locator('[data-id="workspaceStorageRetry"]').click()
  await page.locator('[data-id="landingWorkspaceStatus"]').waitFor()
  const after = await current(page)
  expect(after.mode).toBe('indexeddb-mirror'); expect(after.state.phase).toBe('active')
  expect(after.state.targetStore).toBe(failed.targetStore)
  expect(after.saved).toBe('previous snapshot bytes'); expect(after.binary).toEqual([0, 128, 255])
})

test('QA221 #8 @gate: conflicting active pointer written by an older tab is not silently ignored', async ({ page, context }) => {
  test.setTimeout(120000)
  await seedLegacy(page); await rejectStateKey(page); await blockCompilerSources(page); await gotoHome(page)
  const original = (await current(page)).state
  const oldTab = await context.newPage()
  await oldTab.goto('/release-notes.html', { waitUntil: 'domcontentloaded' })
  await oldTab.evaluate(({ state, key }) => localStorage.setItem(key, JSON.stringify({ ...state, targetStore: state.targetStore + '-other', updatedAt: state.updatedAt + 1 })), { state: original, key: STATE_KEY })
  const errors: string[] = []
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
  await page.reload({ waitUntil: 'domcontentloaded' })
  await expect(page.locator('#tronide-initial-status')).toContainText('could not open its local workspace safely')
  expect(await page.evaluate(() => (window as any).tronideWorkspaceStorage)).toBeUndefined()
  expect(errors.some(message => message.includes('Conflicting workspace pointers'))).toBe(true)
  await oldTab.evaluate(key => localStorage.removeItem(key), STATE_KEY)
  await page.locator('[data-id="workspaceStorageRetry"]').click()
  await page.locator('[data-id="landingWorkspaceStatus"]').waitFor()
  expect((await current(page)).state.targetStore).toBe(original.targetStore)
  expect((await current(page)).saved).toBe('previous snapshot bytes')
})
