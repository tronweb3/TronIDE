import { test, expect, Page } from '@playwright/test'
import { blockCompilerSources, gotoHome } from './helpers'
import fs from 'node:fs'
const JSZip = require('jszip')
const DATABASE = 'tronide-workspace-metadata-v1'

async function seed (page: Page, locale = 'en') {
  await page.goto('/release-notes.html', { waitUntil: 'domcontentloaded' })
  await page.addScriptTag({ url: '/assets/js/browserfs.min.js' })
  return page.evaluate(async locale => {
    const b = (window as any).BrowserFS
    const legacy = await new Promise<any>((resolve, reject) => b.getFileSystem({ fs: 'LocalStorage' }, (error: any, root: any) => error ? reject(error) : resolve(root)))
    b.initialize(legacy); const fs = b.BFSRequire('fs')
    fs.mkdirSync('/.workspaces'); fs.mkdirSync('/.workspaces/qa221-previous'); fs.mkdirSync('/.workspaces/qa221-previous/empty')
    fs.writeFileSync('/.workspaces/qa221-previous/A.txt', '<img src=x onerror=alert(1)> previous snapshot')
    fs.writeFileSync('/.workspaces/qa221-previous/binary.bin', b.BFSRequire('buffer').Buffer.from([0, 128, 255]))
    localStorage.setItem('tronide.locale', locale)
    return Object.entries(localStorage).filter(([key]) => key === '/' || /^[a-f0-9-]{36}$/.test(key))
  }, locale)
}
async function metadata (page: Page) {
  return page.evaluate(database => new Promise<any>((resolve, reject) => {
    const request = indexedDB.open(database)
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result; const tx = db.transaction('state', 'readonly'); const store = tx.objectStore('state')
      const keys = store.getAllKeys(); const values = store.getAll()
      tx.oncomplete = () => { db.close(); resolve(Object.fromEntries(keys.result.map((key, i) => [key, values.result[i]]))) }
      tx.onabort = () => { db.close(); reject(tx.error) }
    }
  }), DATABASE)
}
async function missingActiveMarker (page: Page) {
  await blockCompilerSources(page); await gotoHome(page)
  const original = await page.evaluate(async () => {
    const w = window as any
    w.remixFileSystem.writeFileSync('/.workspaces/qa221-previous/A.txt', 'newer IndexedDB bytes, not in snapshot')
    await w.tronideWorkspaceStorage.whenIdle()
    w.remixFileSystem.unlinkSync('/.tronide-workspace-storage-v1')
    await w.tronideWorkspaceStorage.whenIdle()
    return w.tronideWorkspaceStorage.migration
  })
  await page.reload({ waitUntil: 'domcontentloaded' })
  await expect(page.locator('#tronide-startup-recovery')).toBeVisible()
  expect(await page.evaluate(() => (window as any).tronideWorkspaceStorage)).toBeUndefined()
  return original
}
async function originalBytes (page: Page, targetStore: string) {
  return page.evaluate(async targetStore => {
    const b = (window as any).BrowserFS
    const root = await new Promise<any>((resolve, reject) => b.getFileSystem({ fs: 'IndexedDB', options: { storeName: targetStore } }, (error: any, root: any) => error ? reject(error) : resolve(root)))
    const reader = new (b.BFSRequire('fs').FS)(); reader.initialize(root)
    return new Promise<string>((resolve, reject) => reader.readFile('/.workspaces/qa221-previous/A.txt', 'utf8', (error: any, data: string) => error ? reject(error) : resolve(data)))
  }, targetStore)
}

for (const [locale, label] of [['en', 'View previous snapshot (read-only)'], ['zh-CN', '只读查看旧快照'], ['zh-TW', '唯讀檢視舊快照']]) {
  test(`QA221 #5 @gate: ${locale} safely inspects, exports and explicitly opens fresh storage without deleting prior work`, async ({ page, browser }, info) => {
    test.setTimeout(150000)
    const source = await seed(page, locale); const original = await missingActiveMarker(page)
    const before = await metadata(page)
    await expect(page.locator('[data-id="workspaceRecoveryInspect"]')).toHaveText(label)
    await page.locator('[data-id="workspaceRecoveryInspect"]').click()
    await expect(page.locator('[data-id="workspaceRecoveryText"]')).toContainText('<img src=x onerror=alert(1)> previous snapshot')
    expect(await page.locator('#tronide-startup-recovery img').count()).toBe(0)
    expect(await page.locator('#tronide-startup-recovery input, #tronide-startup-recovery textarea').count()).toBe(0)
    await page.locator('[data-id="workspaceRecoveryFiles"]').selectOption({ label: '.workspaces/qa221-previous/binary.bin' })
    await expect(page.locator('[data-id="workspaceRecoveryHex"]')).toHaveText('00 80 ff')
    await page.locator('[data-id="workspaceRecoveryFresh"]').click()
    await page.locator('[data-id="workspaceRecoveryCancel"]').click()
    expect(await metadata(page)).toEqual(before)
    expect(await originalBytes(page, original.targetStore)).toBe('newer IndexedDB bytes, not in snapshot')
    await page.screenshot({ path: info.outputPath('startup-recovery-' + locale + '.png'), fullPage: true })
    if (locale === 'en') {
      const downloading = page.waitForEvent('download')
      await page.locator('[data-id="workspaceRecoveryExport"]').click()
      const downloaded = await downloading; const zipPath = info.outputPath('previous-snapshot.zip'); await downloaded.saveAs(zipPath)
      const zip = await JSZip.loadAsync(fs.readFileSync(zipPath), { checkCRC32: true })
      expect(await zip.file('.workspaces/qa221-previous/A.txt').async('string')).toContain('previous snapshot')
      expect(Array.from(await zip.file('.workspaces/qa221-previous/binary.bin').async('uint8array'))).toEqual([0, 128, 255])
      expect(zip.files['.workspaces/qa221-previous/empty/'].dir).toBe(true)
      const context = await browser.newContext({ baseURL: info.project.use.baseURL })
      try {
        const consumer = await context.newPage(); await blockCompilerSources(consumer); await gotoHome(consumer)
        await consumer.locator('[data-id="headerWorkspaceDropdown"]').click(); await consumer.locator('[data-id="headerRestoreWorkspace"]').click()
        const restore = consumer.frameLocator('#plugin-restorebackupzip'); await restore.locator('#file-input').setInputFiles(zipPath)
        const state = { active: true }
        const permissions = (async () => {
          while (state.active) {
            const remember = consumer.locator('#remember'); if (await remember.isVisible() && !await remember.isChecked()) await remember.check()
            const allow = consumer.locator('#modal-footer-ok'); if (await allow.isVisible()) await allow.click()
            await consumer.waitForTimeout(150)
          }
        })()
        try {
          await restore.locator('.importfile').click(); await expect(restore.locator('#restore-status')).toContainText('Restore completed', { timeout: 30000 })
        } finally { state.active = false; await permissions }
        await consumer.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
        await consumer.reload({ waitUntil: 'domcontentloaded' }); await consumer.locator('[data-id="headerWorkspaceDropdown"]').waitFor()
        expect(await consumer.evaluate(() => (window as any).remixFileSystem.readFileSync('/.workspaces/qa221-previous/A.txt', 'utf8'))).toContain('previous snapshot')
        expect(await consumer.evaluate(() => (window as any).remixFileSystem.readdirSync('/.workspaces/qa221-previous/empty'))).toEqual([])
        const exportAgain = consumer.waitForEvent('download')
        await consumer.locator('[data-id="headerWorkspaceDropdown"]').click(); await consumer.locator('[data-id="headerBackupWorkspace"]').click()
        const restoredPath = info.outputPath('restored-snapshot.zip'); await (await exportAgain).saveAs(restoredPath)
        const restored = await JSZip.loadAsync(fs.readFileSync(restoredPath), { checkCRC32: true })
        expect(Array.from(await restored.file('.workspaces/qa221-previous/binary.bin').async('uint8array'))).toEqual([0, 128, 255])
      } finally { await context.close() }
    }
    await page.locator('[data-id="workspaceRecoveryFresh"]').click(); await page.locator('[data-id="workspaceRecoveryConfirm"]').click()
    await expect(page.locator('[data-id="workspaceRecoveryReload"]')).toBeVisible()
    const after = await metadata(page)
    expect(after.workspace.targetStore).not.toBe(original.targetStore)
    expect(after['recovery:' + after.workspace.targetStore].previous).toEqual(before.workspace)
    expect(await originalBytes(page, original.targetStore)).toBe('newer IndexedDB bytes, not in snapshot')
    expect(await page.evaluate(source => source.every(([key, value]) => localStorage.getItem(key) === value), source)).toBe(true)
    await page.locator('[data-id="workspaceRecoveryReload"]').click()
    await page.locator('[data-id="landingWorkspaceStatus"]').waitFor()
    expect(await page.evaluate(() => (window as any).tronideWorkspaceStorage.migration.targetStore)).toBe(after.workspace.targetStore)
    expect(await page.evaluate(() => (window as any).remixFileSystem.readdirSync('/.workspaces'))).toEqual(['recovered_empty'])
    // QA250 #141/#142: the native database is reachable after leaving the
    // startup screen; do not confuse its newer bytes with the old LS snapshot.
    const archive = page.locator('#tronide-archived-recovery')
    await expect(archive).toBeVisible()
    await expect(archive.locator('details')).not.toHaveAttribute('open')
    await archive.locator('summary').click()
    await expect(archive.locator('p').first()).toContainText(locale === 'en' ? 'Empty storage was created.' : locale === 'zh-CN' ? '已创建空存储' : '已建立空儲存')
    await expect(page.locator('#tronide-legacy-recovery')).not.toContainText(locale === 'en' ? 'An older TRON IDE tab may have saved' : locale === 'zh-CN' ? '旧版 TRON IDE 标签页可能' : '舊版 TRON IDE 分頁可能')
    await page.locator('[data-id="archivedWorkspaceStores"]').selectOption(original.targetStore)
    if (locale === 'en') {
      const downloading = page.waitForEvent('download')
      await page.locator('[data-id="archivedWorkspaceExport"]').click()
      const zipPath = info.outputPath('previous-native-store.zip'); await (await downloading).saveAs(zipPath)
      const zip = await JSZip.loadAsync(fs.readFileSync(zipPath), { checkCRC32: true })
      expect(await zip.file('.workspaces/qa221-previous/A.txt').async('string')).toBe('newer IndexedDB bytes, not in snapshot')
      expect(Array.from(await zip.file('.workspaces/qa221-previous/binary.bin').async('uint8array'))).toEqual([0, 128, 255])
      expect(zip.files['.workspaces/qa221-previous/empty/'].dir).toBe(true)
      expect(zip.files['.tronide-workspace-storage-v1']).toBeUndefined()
      expect(await metadata(page)).toEqual(after)
      expect(await originalBytes(page, original.targetStore)).toBe('newer IndexedDB bytes, not in snapshot')
      expect(await page.evaluate(() => (window as any).remixFileSystem.readdirSync('/.workspaces'))).toEqual(['recovered_empty'])
    }
  })
}

test('QA221 #5 @gate: native archive transaction abort keeps the old pointer and permits explicit retry', async ({ page }) => {
  test.setTimeout(90000)
  await seed(page); const original = await missingActiveMarker(page); const before = await metadata(page)
  await page.evaluate(database => {
    const put = IDBObjectStore.prototype.put; let aborted = false
    IDBObjectStore.prototype.put = function (value: any, key?: IDBValidKey) {
      const request = put.call(this, value, key)
      if (!aborted && this.transaction.db.name === database && key === 'workspace' && value?.phase === 'active') {
        const tx = this.transaction
        request.addEventListener('success', () => { aborted = true; tx.abort() })
      }
      return request
    }
  }, DATABASE)
  await page.locator('[data-id="workspaceRecoveryFresh"]').click(); await page.locator('[data-id="workspaceRecoveryConfirm"]').click()
  await expect(page.locator('[data-id="workspaceRecoveryStatus"]')).toContainText('Recovery failed')
  expect(await metadata(page)).toEqual(before)
  expect(await originalBytes(page, original.targetStore)).toBe('newer IndexedDB bytes, not in snapshot')
  await expect(page.locator('[data-id="workspaceRecoveryReload"]')).toBeHidden()
  await page.locator('[data-id="workspaceRecoveryConfirm"]').click()
  await expect(page.locator('[data-id="workspaceRecoveryReload"]')).toBeVisible()
  const after = await metadata(page)
  expect(Object.keys(after).filter(key => key.startsWith('recovery:'))).toHaveLength(1)
  expect(after['recovery:' + after.workspace.targetStore].previous).toEqual(before.workspace)
})

test('QA221 #5 @gate: unavailable IndexedDB permits read-only inspection without offering impossible fresh storage', async ({ page }) => {
  await seed(page)
  await page.addInitScript(() => Object.defineProperty(window, 'indexedDB', { configurable: true, value: undefined }))
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await page.locator('[data-id="workspaceRecoveryInspect"]').click()
  await expect(page.locator('[data-id="workspaceRecoveryText"]')).toContainText('previous snapshot')
  expect(await page.evaluate(() => (window as any).tronideWorkspaceStorage)).toBeUndefined()
  await expect(page.locator('[data-id="workspaceRecoveryFresh"]')).toBeDisabled()
  await expect(page.locator('[data-id="workspaceRecoveryConfirm"]')).toBeDisabled()
  await expect(page.locator('[data-id="workspaceRecoveryUnavailable"]')).toHaveText('IndexedDB is unavailable. Restore browser storage access or use a previous snapshot.')
  await expect(page.locator('[data-id="workspaceRecoveryReload"]')).toBeHidden()
  expect(await page.evaluate(() => (window as any).tronideWorkspaceStorage)).toBeUndefined()
})

test('QA221 #5 @gate: a colliding native database is never cleared; narrow-screen confirmation is cancellable', async ({ page }, info) => {
  await seed(page, 'zh-TW'); await missingActiveMarker(page)
  await page.setViewportSize({ width: 390, height: 844 })
  const before = await metadata(page)
  const name = await page.evaluate(async () => {
    const name = 'tronide-workspaces-v1-' + '09'.repeat(12)
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open(name, 1)
      request.onupgradeneeded = () => request.result.createObjectStore(name).put('keep existing database', 'owned-test-entry')
      request.onerror = () => reject(request.error)
      request.onsuccess = () => { request.result.close(); resolve() }
    })
    const random = crypto.getRandomValues.bind(crypto)
    ;(window as any).__qaRestoreRandom = () => { crypto.getRandomValues = random }
    crypto.getRandomValues = ((bytes: Uint8Array) => bytes.fill(9)) as any
    return name
  })
  await page.locator('[data-id="workspaceRecoveryFresh"]').click()
  await expect(page.locator('[data-id="workspaceRecoveryCancel"]')).toBeFocused()
  await page.locator('[data-id="workspaceRecoveryConfirm"]').scrollIntoViewIfNeeded()
  await page.screenshot({ path: info.outputPath('startup-recovery-narrow-confirm.png') })
  expect(await page.locator('#tronide-initial-splash').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
  await page.locator('[data-id="workspaceRecoveryCancel"]').click()
  expect(await metadata(page)).toEqual(before)
  await page.locator('[data-id="workspaceRecoveryFresh"]').click(); await page.locator('[data-id="workspaceRecoveryConfirm"]').click()
  await expect(page.locator('[data-id="workspaceRecoveryStatus"]')).toContainText('復原失敗')
  expect(await metadata(page)).toEqual(before)
  expect(await page.evaluate(name => new Promise((resolve, reject) => {
    const request = indexedDB.open(name)
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result; const tx = db.transaction(name, 'readonly'); const get = tx.objectStore(name).get('owned-test-entry')
      tx.oncomplete = () => { db.close(); resolve(get.result) }
    }
  }), name)).toBe('keep existing database')
  await page.evaluate(() => (window as any).__qaRestoreRandom())
  await page.locator('[data-id="workspaceRecoveryConfirm"]').click()
  await expect(page.locator('[data-id="workspaceRecoveryReload"]')).toBeVisible()
})

test('QA221 #8 @gate: an older build active pointer is adopted without remigrating stale legacy bytes', async ({ page }) => {
  await seed(page); await blockCompilerSources(page); await gotoHome(page)
  const original = await page.evaluate(async () => {
    const w = window as any
    w.remixFileSystem.writeFileSync('/.workspaces/qa221-previous/A.txt', 'latest active bytes from older build')
    await w.tronideWorkspaceStorage.whenIdle()
    return w.tronideWorkspaceStorage.migration
  })
  // This dedicated context owns both databases. Removing only its new
  // metadata fixture reconstructs the pre-upgrade, LS-pointer-only layout.
  await page.goto('/release-notes.html', { waitUntil: 'domcontentloaded' })
  await page.evaluate(database => new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(database)
    request.onerror = () => reject(request.error); request.onblocked = () => reject(new Error('owned metadata fixture still open')); request.onsuccess = () => resolve()
  }), DATABASE)
  await gotoHome(page)
  expect((await metadata(page)).workspace.targetStore).toBe(original.targetStore)
  expect(await page.evaluate(() => (window as any).remixFileSystem.readFileSync('/.workspaces/qa221-previous/A.txt', 'utf8'))).toBe('latest active bytes from older build')
})
