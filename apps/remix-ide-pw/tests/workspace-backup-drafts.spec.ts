import { test, expect, Page, TestInfo, Browser } from '@playwright/test'
import fs from 'node:fs'
import { blockCompilerSources, gotoHome, ensureFilePanel, getEditorText } from './helpers'
const JSZip = require('jszip')
const id = (value: string) => `[data-id="${value}"]`
const FILE = 'backup-dirty.txt'
const WORKSPACE = 'default_workspace'
const BASELINE = 'BASELINE\n'
const OTHER = 'backup-clean.txt'
const BINARY = 'backup-bytes.bin'
const BINARY_DATA = 'data:application/octet-stream;base64,AP8B'
const records = new Map<string, any>()
test.setTimeout(150000)

async function version (page: Page, baseURL: string) {
  try {
    const response = await page.request.get(new URL('/ver.txt', baseURL).href)
    return { status: response.status(), body: (await response.text()).slice(0, 2000) }
  } catch (error) { return { error: String(error) } }
}

test.beforeEach(async ({ page, baseURL }, info) => {
  const origin = new URL(baseURL!).origin
  const record = { versionBefore: await version(page, baseURL!), resources: [] as any[], pageErrors: [] as string[], dialogs: [] as any[] }
  records.set(info.testId, record)
  page.on('response', response => {
    if (response.url().startsWith(origin) && /\.js(?:\?|$)/.test(response.url())) {
      record.resources.push({ url: response.url(), status: response.status(), etag: response.headers().etag })
    }
  })
  page.on('pageerror', error => record.pageErrors.push(String(error)))
  page.on('dialog', async dialog => {
    record.dialogs.push({ type: dialog.type(), message: dialog.message() })
    await dialog.accept()
  })
  await blockCompilerSources(page)
  await gotoHome(page)
})

test.afterEach(async ({ page, baseURL }, info) => {
  const record = records.get(info.testId) || {}
  record.versionAfter = await version(page, baseURL!)
  record.scripts = await page.locator('script[src]').evaluateAll(items => items.map(item => (item as HTMLScriptElement).src)).catch(() => [])
  fs.writeFileSync(info.outputPath('identity.json'), JSON.stringify(record, null, 2))
  await page.screenshot({ path: info.outputPath('last-source-state.png'), fullPage: true }).catch(() => {})
})

async function bytes (page: Page, workspace = WORKSPACE, file = FILE) {
  return page.evaluate(({ workspace, file }) => {
    try { return String((window as any).remixFileSystem.readFileSync('/.workspaces/' + workspace + '/' + file, 'utf8')) } catch { return null }
  }, { workspace, file })
}

async function nativeBytes (page: Page, workspace = WORKSPACE, file = FILE) {
  return page.evaluate(async ({ workspace, file }) => {
    const w = window as any
    const backend = w.remixFileSystem.getRootFS()._async
    const full = '/.workspaces/' + workspace + '/' + file
    const path = w.BrowserFS.BFSRequire('path')
    return new Promise<string | null>((resolve, reject) => {
      const tx = backend.store.beginTransaction('readonly')
      backend._findINode(tx, path.dirname(full), path.basename(full), (error, key) => {
        if (error) return resolve(null)
        backend.getINode(tx, full, key, (error, inode) => {
          if (error) return reject(error)
          tx.get(inode.id, (error, data) => error ? reject(error) : resolve(String(data)))
        })
      })
    })
  }, { workspace, file })
}

async function openFile (page: Page, file = FILE) {
  await ensureFilePanel(page)
  await page.locator(id('treeViewLitreeViewItem' + file)).click()
  await expect(page.locator('#input textarea')).toHaveAttribute('aria-label', 'Code editor: ' + file)
}

async function prepare (page: Page) {
  await ensureFilePanel(page)
  await expect(page.locator('#workspacesSelect')).toHaveValue(WORKSPACE)
  await page.locator(id('fileExplorerFileUpload')).setInputFiles({ name: FILE, mimeType: 'text/plain', buffer: Buffer.from(BASELINE) })
  await page.locator(id('fileExplorerFileUpload')).setInputFiles([
    { name: OTHER, mimeType: 'text/plain', buffer: Buffer.from('CLEAN\n') },
    { name: BINARY, mimeType: 'application/octet-stream', buffer: Buffer.from([0, 255, 1]) }
  ])
  await expect(page.locator(id('treeViewLitreeViewItem' + BINARY))).toBeVisible()
  await openFile(page)
  await expect.poll(() => getEditorText(page)).toBe(BASELINE)
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  expect(await nativeBytes(page)).toBe(BASELINE)
  expect(await bytes(page, WORKSPACE, BINARY)).toBe(BINARY_DATA)
}

async function reviewControl (page: Page) {
  const toggle = page.locator(id('aiReviewModeToggle'))
  if (!await toggle.isVisible()) {
    const heading = page.locator('.ai-topset-wrapper .ant-collapse-header')
    if (await heading.getAttribute('aria-expanded') === 'false') await heading.click()
  }
  await expect(toggle).toBeVisible()
  return toggle
}

async function selectHome (page: Page) {
  await page.locator('remix-tab[id="home"] .title').click()
  await expect(page.locator(id('landingWorkspaceStatus'))).toBeVisible()
}

async function backup (page: Page, info: TestInfo, entry: 'header' | 'home-export') {
  const downloading = page.waitForEvent('download', { timeout: 30000 })
  if (entry === 'header') {
    const menu = page.locator(id('headerWorkspaceDropdown'))
    if (await menu.getAttribute('aria-expanded') !== 'true') await menu.click()
    await page.locator(id('headerBackupWorkspace')).click()
  } else {
    const tools = page.locator(id('landingAdvancedToolsToggle'))
    if (await tools.getAttribute('aria-expanded') !== 'true') await tools.click()
    await expect(page.locator(id('landingGitPrepare'))).toBeVisible()
    await page.locator(id('landingGitPrepare')).click()
  }
  const downloaded = await downloading
  const path = info.outputPath('actual-workspace-backup.zip')
  await downloaded.saveAs(path)
  const archive = await JSZip.loadAsync(fs.readFileSync(path), { checkCRC32: true })
  const member = archive.file('.workspaces/' + WORKSPACE + '/' + FILE)
  return { path, suggestedFilename: downloaded.suggestedFilename(), entries: Object.keys(archive.files), content: member ? await member.async('string') : null, clean: await archive.file('.workspaces/' + WORKSPACE + '/' + OTHER).async('string'), binary: [...await archive.file('.workspaces/' + WORKSPACE + '/' + BINARY).async('uint8array')] }
}

// This is the real Restore Backup plugin consumer from dirty-backup.spec.ts,
// not private import helpers or a reconstructed/mocked archive. The context has
// separate synthetic storage and receives no user Chrome/session credentials.
async function consume (browser: Browser, baseURL: string, archivePath: string, info: TestInfo) {
  const origin = new URL(baseURL).origin
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 1440, height: 1000 },
    storageState: { cookies: [], origins: [{ origin, localStorage: [{ name: 'tronide.analytics.test.consent.v1', value: 'denied' }] }] }
  })
  const page = await context.newPage()
  const result: any = { versionBefore: await version(page, baseURL), errors: [], dialogs: [] }
  page.on('pageerror', error => result.errors.push(String(error)))
  page.on('dialog', async dialog => {
    result.dialogs.push({ type: dialog.type(), message: dialog.message() })
    await dialog.accept()
  })
  try {
    await blockCompilerSources(page)
    await gotoHome(page)
    await page.locator(id('headerWorkspaceDropdown')).click()
    await page.locator(id('headerRestoreWorkspace')).click()
    const frame = page.frameLocator('#plugin-restorebackupzip')
    await frame.locator('#file-input').setInputFiles(archivePath)
    await expect(frame.locator('#restore-status')).toContainText('workspace(s) ready')
    const restoring = { active: true }
    const grant = (async () => {
      while (restoring.active) {
        const remember = page.locator('#remember')
        if (await remember.isVisible() && !await remember.isChecked()) await remember.check()
        const allow = page.locator('#modal-footer-ok')
        if (await allow.isVisible()) await allow.click()
        await page.waitForTimeout(150)
      }
    })()
    try {
      await frame.locator('.importfile').click()
      await expect(frame.locator('#restore-status')).toContainText(/Restore completed|Restore incomplete|Restore failed/, { timeout: 30000 })
      result.restoreStatus = await frame.locator('#restore-status').textContent()
    } finally { restoring.active = false; await grant }
    await expect(frame.locator('#restore-status')).toContainText('Restore completed')
    await ensureFilePanel(page)
    await expect(page.locator('#workspacesSelect')).toHaveValue(WORKSPACE + '1')
    await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
    result.saved = await bytes(page, WORKSPACE + '1')
    result.native = await nativeBytes(page, WORKSPACE + '1')
    result.binary = { saved: await bytes(page, WORKSPACE + '1', BINARY), native: await nativeBytes(page, WORKSPACE + '1', BINARY) }
    result.clean = await bytes(page, WORKSPACE + '1', OTHER)
    await openFile(page)
    result.openedEditor = await getEditorText(page)
    await page.screenshot({ path: info.outputPath('restored-editor.png') })
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.locator(id('headerWorkspaceDropdown')).waitFor({ timeout: 30000 })
    await ensureFilePanel(page)
    await expect(page.locator('#workspacesSelect')).toHaveValue(WORKSPACE + '1')
    result.reloadedDisk = await bytes(page, WORKSPACE + '1')
    result.binary.reloaded = await bytes(page, WORKSPACE + '1', BINARY)
    await openFile(page)
    result.reloadedEditor = await getEditorText(page)
    return result
  } finally {
    result.versionAfter = await version(page, baseURL)
    fs.writeFileSync(info.outputPath('consumer.json'), JSON.stringify(result, null, 2))
    await page.screenshot({ path: info.outputPath('last-consumer-state.png') }).catch(() => {})
    await context.close()
  }
}

async function probe (page: Page, browser: Browser, baseURL: string, info: TestInfo, options: { dirty: boolean, home: boolean, entry: 'header' | 'home-export' }) {
  await prepare(page)
  let expected = BASELINE
  let toggle: ReturnType<Page['locator']> | undefined
  if (options.dirty) {
    toggle = await reviewControl(page)
    await page.locator('#input textarea').pressSequentially('DRAFT_BEFORE_REVIEW_')
    expected = await getEditorText(page)
    expect(expected).toContain('DRAFT_BEFORE_REVIEW_')
    await toggle.check()
    await expect(toggle).toBeChecked()
  }
  const evidence: any = {
    options,
    expected,
    sourceBefore: { editor: await getEditorText(page), saved: await bytes(page), native: await nativeBytes(page) },
    note: 'No fault injection. Assertions use actual ZIP plus fresh Restore/native/reload. Hidden Ace value is read-only supplemental evidence, never the failure oracle. Reopen is only a post-export control; ZIP and fresh Restore are the backup oracle.'
  }
  expect(evidence.sourceBefore.saved).toBe(BASELINE)
  expect(evidence.sourceBefore.native).toBe(BASELINE)
  if (options.home) {
    // A remains an opened but inactive Review session; B is an ordinary clean
    // session, and the binary was never opened in the text editor.
    if (options.dirty) await openFile(page, OTHER)
    await selectHome(page)
  }
  evidence.sourceAtDownload = { hiddenOrVisibleAce: await getEditorText(page), saved: await bytes(page), native: await nativeBytes(page) }
  await page.screenshot({ path: info.outputPath('source-before-download.png') })
  const archive = await backup(page, info, options.entry)
  evidence.archive = archive
  evidence.sourceAfterDownload = { hiddenOrVisibleAce: await getEditorText(page), saved: await bytes(page), native: await nativeBytes(page), reviewChecked: toggle ? await toggle.isChecked() : false }
  fs.writeFileSync(info.outputPath('boundary.json'), JSON.stringify(evidence, null, 2))
  // Keep going even when the archive is wrong: reproduce through the actual
  // consumer before asserting, rather than stopping at a ZIP-only oracle.
  evidence.consumer = await consume(browser, baseURL, archive.path, info)
  if (options.dirty && options.home) {
    await openFile(page)
    evidence.sourceReopened = await getEditorText(page)
  }
  fs.writeFileSync(info.outputPath('boundary.json'), JSON.stringify(evidence, null, 2))
  await info.attach('backup-producer-consumer', { body: JSON.stringify(evidence, null, 2), contentType: 'application/json' })
  expect({ archive: archive.content, saved: evidence.consumer.saved, native: evidence.consumer.native, opened: evidence.consumer.openedEditor, reloaded: evidence.consumer.reloadedDisk, reloadedEditor: evidence.consumer.reloadedEditor }).toEqual({ archive: expected, saved: expected, native: expected, opened: expected, reloaded: expected, reloadedEditor: expected })
  expect(evidence.sourceAfterDownload.saved).toBe(BASELINE)
  expect(evidence.sourceAfterDownload.native).toBe(BASELINE)
  if (toggle) expect(evidence.sourceAfterDownload.reviewChecked).toBe(true)
  if ('sourceReopened' in evidence) expect(evidence.sourceReopened).toBe(expected)
  expect(archive.clean).toBe('CLEAN\n')
  expect(archive.binary).toEqual([0, 255, 1])
  expect(evidence.consumer.clean).toBe('CLEAN\n')
  expect(evidence.consumer.binary).toEqual({ saved: BINARY_DATA, native: BINARY_DATA, reloaded: BINARY_DATA })
  expect(await bytes(page, WORKSPACE, BINARY)).toBe(BINARY_DATA)
}

test('P1-C03: clean Home header backup survives actual restore and reload', { tag: '@gate' }, async ({ page, browser, baseURL }, info) => {
  await probe(page, browser, baseURL!, info, { dirty: false, home: true, entry: 'header' })
})

test('P1-C03: active dirty Review buffer survives backup restore without saving source', { tag: '@gate' }, async ({ page, browser, baseURL }, info) => {
  await probe(page, browser, baseURL!, info, { dirty: true, home: false, entry: 'header' })
})

for (const entry of ['header', 'home-export'] as const) {
  test(`P1-C03: ${entry} on Home preserves inactive Review input through actual ZIP restore`, { tag: '@gate' }, async ({ page, browser, baseURL }, info) => {
    await probe(page, browser, baseURL!, info, { dirty: true, home: true, entry })
  })
}

test('P1-C03: workspace change during the first backup-handler download stops export and allows retry', { tag: '@gate' }, async ({ page, browser, baseURL }, info) => {
  await prepare(page)
  await page.locator(id('headerWorkspaceDropdown')).click()
  await page.locator(id('headerCreateWorkspace')).click()
  await page.locator('#workspaceCreateName').fill('backup-other')
  await page.locator('#wsTemplateSelect').selectOption('empty')
  await page.locator(id('workspacesModalDialog-modal-footer-ok-react')).click()
  await ensureFilePanel(page)
  await expect(page.locator('#workspacesSelect')).toHaveValue('backup-other')
  await page.locator('#workspacesSelect').selectOption(WORKSPACE)
  await expect(page.locator(id('headerWorkspaceDropdown'))).toContainText(WORKSPACE)
  await selectHome(page)
  const downloads: string[] = []
  page.on('download', download => downloads.push(download.suggestedFilename()))
  let release: (() => void) | undefined
  let requested = ''
  await page.route('**/*workspace-backup*.js*', async route => {
    requested = route.request().url()
    await new Promise<void>(resolve => { release = resolve })
    await route.continue()
  })
  try {
    await page.locator(id('headerWorkspaceDropdown')).click()
    await page.locator(id('headerBackupWorkspace')).click()
    await expect.poll(() => Boolean(release)).toBe(true)
    await page.locator('#workspacesSelect').selectOption('backup-other')
    await expect(page.locator(id('headerWorkspaceDropdown'))).toContainText('backup-other')
    release!()
    await expect.poll(() => records.get(info.testId).dialogs.some((dialog: any) => /changed.*backup/.test(dialog.message))).toBe(true)
    expect(downloads).toEqual([])
    await page.unroute('**/*workspace-backup*.js*')
    await page.locator('#workspacesSelect').selectOption(WORKSPACE)
    await expect(page.locator(id('headerWorkspaceDropdown'))).toContainText(WORKSPACE)
    const archive = await backup(page, info, 'header')
    const restored = await consume(browser, baseURL!, archive.path, info)
    const evidence = { requested, downloads, archive, restored, source: await bytes(page), fault: 'Only the first real lazy-handler response is held; public workspace selector changes the source. No provider or exporter stubs.' }
    fs.writeFileSync(info.outputPath('scope-retry.json'), JSON.stringify(evidence, null, 2))
    expect(archive.content).toBe(BASELINE)
    expect(restored.reloadedEditor).toBe(BASELINE)
    expect(await bytes(page)).toBe(BASELINE)
    expect(downloads).toHaveLength(1)
  } finally { release?.() }
})
