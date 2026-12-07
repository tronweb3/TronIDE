import { test, expect, Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { blockCompilerSources, gotoHome, readSavedFile } from './helpers'

const key = 'tronide.workspace-operation-journal.v1'
async function tools (page: Page) {
  const toggle = page.locator('[data-id="landingAdvancedToolsToggle"]')
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
}
for (const [locale, message, late] of [
  ['en', 'A workspace with this name already exists.', false],
  ['en', 'A workspace with this name already exists.', true],
  ['zh-CN', '已存在同名工作区。', false],
  ['zh-TW', '已存在同名工作區。', false]
] as const) {
  test(`QA269 ${locale} late=${late} existing project destination leaves files and recovery unchanged after reload @gate`, async ({ page }, info) => {
    await blockCompilerSources(page); await gotoHome(page); await tools(page)
    const current = await page.locator('#workspacesSelect').inputValue()
    const download = page.waitForEvent('download')
    await page.locator('[data-id="landingProjectBundleExport"]').click(); await page.locator('#modal-footer-ok').click()
    const bytes = readFileSync((await (await download).path())!)
    const files = JSON.parse(bytes.toString()).source.files
    const before = await page.evaluate(key => localStorage.getItem(key), key)
    await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
    const upload = async (name: string) => {
      const chooser = page.waitForEvent('filechooser')
      await page.locator('[data-id="landingProjectBundleImport"]').click()
      await (await chooser).setFiles({ name: 'collision.json', mimeType: 'application/json', buffer: bytes })
      await expect(page.locator('[data-id="landingProjectBundleDestination"]')).toHaveValue('new-workspace')
      await page.locator('[data-id="landingProjectBundleWorkspaceName"]').fill(name)
      await page.locator('#modal-footer-ok').click()
    }
    if (late) {
      await page.evaluate(current => {
        const fs = (window as any).remixFileSystem; const exists = fs.existsSync.bind(fs)
      ;(window as any).qa269CollisionReads = 0
        fs.existsSync = (path: any) => {
          if (String(path).replace(/^\/+/, '') === `.workspaces/${current}`) {
            ;(window as any).qa269CollisionReads++
            if ((window as any).qa269CollisionReads === 1) return false
          }
          return exists(path)
        }
      }, current)
    }
    await upload(current)
    const failure = page.locator('[data-id="modalDialogContainer"]')
    await expect(failure).toBeVisible()
    const error = await failure.textContent()
    if (late) expect(await page.evaluate(() => (window as any).qa269CollisionReads)).toBeGreaterThanOrEqual(2)
    await failure.locator('#modal-footer-ok').click()
    await page.reload({ waitUntil: 'domcontentloaded' }); await gotoHome(page); await tools(page)
    await expect(page.locator('#workspacesSelect')).toHaveValue(current)
    for (const path of Object.keys(files)) expect(await readSavedFile(page, path)).toBe(files[path])
    const after = await page.evaluate(key => localStorage.getItem(key), key)
    await info.attach('collision-evidence', { body: JSON.stringify({ current, error, before, after, sourcePaths: Object.keys(files), home: await page.locator('[data-id="landingWorkspaceStatus"]').textContent() }), contentType: 'application/json' })
    // Removing an empty reservation can serialize absent storage as []. Existing entries must be identical.
    if (late) expect(JSON.parse(after || '[]')).toEqual(JSON.parse(before || '[]'))
    else expect(after).toBe(before)
    expect(error).toContain(message)
    await expect(page.locator('[data-id="landingWorkspaceRecoveryReview"]')).not.toBeVisible()
    // A rejected duplicate must not poison the mutation lock or the next preview.
    const fresh = 'qa269-new-' + locale
    await upload(fresh)
    await expect(page.locator('#workspacesSelect')).toHaveValue(fresh)
    await expect.poll(() => page.evaluate(({ key, fresh }) => JSON.parse(localStorage.getItem(key) || '[]').find((e: any) => e.workspace === fresh)?.state, { key, fresh })).toBe('completed')
    for (const path of Object.keys(files)) expect(await readSavedFile(page, path)).toBe(files[path])
  })
}

async function exportProjectForCollision (page: Page) {
  await blockCompilerSources(page); await gotoHome(page); await tools(page)
  const current = await page.locator('#workspacesSelect').inputValue()
  const download = page.waitForEvent('download')
  await page.locator('[data-id="landingProjectBundleExport"]').click()
  await page.locator('#modal-footer-ok').click()
  const bytes = readFileSync((await (await download).path())!)
  return { current, bytes, files: JSON.parse(bytes.toString()).source.files }
}

async function uploadCollisionProject (page: Page, bytes: Buffer, name: string) {
  const chooser = page.waitForEvent('filechooser')
  await page.locator('[data-id="landingProjectBundleImport"]').click()
  await (await chooser).setFiles({ name: 'qa251-collision.json', mimeType: 'application/json', buffer: bytes })
  await expect(page.locator('[data-id="landingProjectBundleDestination"]')).toHaveValue('new-workspace')
  await page.locator('[data-id="landingProjectBundleWorkspaceName"]').fill(name)
  await page.locator('#modal-footer-ok').click()
}

for (const arrival of ['mkdir', 'rename'] as const) {
  test(`QA251 #70 actual ${arrival} after preflight keeps the raced-in workspace intact @gate`, async ({ page }, info) => {
    const { current, bytes, files } = await exportProjectForCollision(page)
    const destination = 'qa251-late-' + arrival
    const before = await page.evaluate(key => localStorage.getItem(key), key)
    await page.evaluate(async ({ key, destination, arrival }) => {
      const w = window as any; const fs = w.remixFileSystem
      const target = '/.workspaces/' + destination; const staging = target + '-staging'
      const nativeExists = fs.existsSync.bind(fs)
      if (nativeExists(target) || nativeExists(staging)) throw new Error('Fresh isolated collision paths required')
      if (arrival === 'rename') {
        fs.mkdirSync(staging); fs.writeFileSync(staging + '/Keep.txt', 'raced-in original bytes')
        await w.tronideWorkspaceStorage.whenIdle()
      }
      const trace: any[] = w.qa251CollisionTrace = []
      // Observe genuine results; unlike the older synthetic late test, never
      // alter an exists answer. The destination is created only after reserve.
      fs.existsSync = (path: any) => {
        const result = nativeExists(path)
        if (String(path).replace(/^\/+/, '') === target.slice(1)) trace.push({ event: 'exists', result })
        return result
      }
      const set = Storage.prototype.setItem
      Storage.prototype.setItem = function (name: string, value: string) {
        set.call(this, name, value)
        if (this !== localStorage || name !== key) return
        const entry = JSON.parse(value).find((entry: any) => entry.workspace === destination && entry.state === 'pending')
        if (!entry) return
        Storage.prototype.setItem = set
        if (nativeExists(target)) throw new Error('Destination must still be absent after preflight')
        trace.push({ event: 'reserved', id: entry.id })
        if (arrival === 'rename') fs.renameSync(staging, target)
        else { fs.mkdirSync(target); fs.writeFileSync(target + '/Keep.txt', 'raced-in original bytes') }
        trace.push({ event: arrival, exists: nativeExists(target) })
      }
    }, { key, destination, arrival })
    await uploadCollisionProject(page, bytes, destination)
    const failure = page.locator('[data-id="modalDialogContainer"]')
    await expect(failure).toContainText('A workspace with this name already exists.')
    await failure.locator('#modal-footer-ok').click()
    const evidence = await page.evaluate(async ({ key, destination }) => {
      const w = window as any; await w.tronideWorkspaceStorage.whenIdle()
      return { trace: w.qa251CollisionTrace, journal: localStorage.getItem(key), entries: w.remixFileSystem.readdirSync('/.workspaces/' + destination), content: w.remixFileSystem.readFileSync('/.workspaces/' + destination + '/Keep.txt', 'utf8') }
    }, { key, destination })
    expect(evidence.trace[0]).toEqual({ event: 'exists', result: false })
    expect(evidence.trace.find((entry: any) => entry.event === arrival)).toEqual({ event: arrival, exists: true })
    expect(evidence.trace.at(-1)).toEqual({ event: 'exists', result: true })
    expect(evidence.entries).toEqual(['Keep.txt']); expect(evidence.content).toBe('raced-in original bytes')
    expect(JSON.parse(evidence.journal || '[]')).toEqual(JSON.parse(before || '[]'))
    await info.attach('real-directory-arrival', { body: JSON.stringify({ arrival, destination, before, evidence }), contentType: 'application/json' })
    await page.reload({ waitUntil: 'domcontentloaded' }); await gotoHome(page); await tools(page)
    await expect(page.locator('#workspacesSelect')).toHaveValue(current)
    for (const path of Object.keys(files)) expect(await readSavedFile(page, path)).toBe(files[path])
    const afterReload = await page.evaluate(async ({ key, destination }) => {
      const w = window as any; await w.tronideWorkspaceStorage.prepareWorkspace(destination)
      return { journal: localStorage.getItem(key), entries: w.remixFileSystem.readdirSync('/.workspaces/' + destination), content: w.remixFileSystem.readFileSync('/.workspaces/' + destination + '/Keep.txt', 'utf8') }
    }, { key, destination })
    expect(afterReload.entries).toEqual(['Keep.txt']); expect(afterReload.content).toBe('raced-in original bytes')
    expect(JSON.parse(afterReload.journal || '[]')).toEqual(JSON.parse(before || '[]'))
    const retry = destination + '-retry'
    await uploadCollisionProject(page, bytes, retry)
    await expect(page.locator('#workspacesSelect')).toHaveValue(retry)
    await expect.poll(() => page.evaluate(({ key, retry }) => JSON.parse(localStorage.getItem(key) || '[]').find((entry: any) => entry.workspace === retry)?.state, { key, retry })).toBe('completed')
    for (const path of Object.keys(files)) expect(await readSavedFile(page, path)).toBe(files[path])
  })
}

test('QA251 #71 existing noncurrent lazy workspace rejects duplicate import without loading or changing it @gate', async ({ page }, info) => {
  const { current, bytes, files } = await exportProjectForCollision(page)
  const destination = 'qa251-cold-sibling'
  await page.evaluate(async destination => {
    const w = window as any; const root = '/.workspaces/' + destination
    if (w.remixFileSystem.existsSync(root)) throw new Error('Fresh isolated lazy workspace required')
    w.remixFileSystem.mkdirSync(root)
    w.remixFileSystem.writeFileSync(root + '/Keep.txt', 'cold sibling bytes')
    await w.tronideWorkspaceStorage.whenIdle()
  }, destination)
  await page.reload({ waitUntil: 'domcontentloaded' }); await gotoHome(page); await tools(page)
  await expect(page.locator('#workspacesSelect')).toHaveValue(current)
  const coldState = () => page.evaluate(({ key, destination }) => {
    const w = window as any; const loader = w.remixFileSystem.getRootFS().workspaceLoader
    return { ready: loader.isWorkspaceReady(destination), exists: w.remixFileSystem.existsSync('/.workspaces/' + destination), journal: localStorage.getItem(key) }
  }, { key, destination })
  const before = await coldState()
  expect(before.ready).toBe(false); expect(before.exists).toBe(true)
  await uploadCollisionProject(page, bytes, destination)
  const failure = page.locator('[data-id="modalDialogContainer"]')
  await expect(failure).toContainText('A workspace with this name already exists.')
  await failure.locator('#modal-footer-ok').click()
  const after = await coldState()
  expect(after).toEqual(before)
  await expect(page.locator('#workspacesSelect')).toHaveValue(current)
  for (const path of Object.keys(files)) expect(await readSavedFile(page, path)).toBe(files[path])
  await page.reload({ waitUntil: 'domcontentloaded' }); await gotoHome(page)
  expect(await coldState()).toEqual(before)
  const saved = await page.evaluate(async destination => {
    const w = window as any; await w.tronideWorkspaceStorage.prepareWorkspace(destination)
    return { files: w.remixFileSystem.readdirSync('/.workspaces/' + destination), content: w.remixFileSystem.readFileSync('/.workspaces/' + destination + '/Keep.txt', 'utf8') }
  }, destination)
  expect(saved).toEqual({ files: ['Keep.txt'], content: 'cold sibling bytes' })
  await info.attach('cold-workspace-collision', { body: JSON.stringify({ current, destination, before, after, saved }), contentType: 'application/json' })
})
