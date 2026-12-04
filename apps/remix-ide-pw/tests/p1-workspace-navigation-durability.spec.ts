import { test, expect, Page, TestInfo } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { blockCompilerSources, gotoHome, ensureFilePanel, getEditorText } from './helpers'
const id = (name: string) => `[data-id="${name}"]`
const records = new Map<string, any>()

test.beforeEach(async ({ page, baseURL }, info) => {
  const origin = new URL(baseURL!).origin
  const record = { versionBefore: await (await page.request.get(origin + '/ver.txt')).text(), resources: [] as any[], errors: [] as string[] }
  records.set(info.testId, record)
  page.on('response', response => { if (response.url().startsWith(origin) && /\.js(?:\?|$)/.test(response.url())) record.resources.push({ url: response.url(), status: response.status(), etag: response.headers().etag }) })
  page.on('pageerror', error => record.errors.push(String(error)))
  await blockCompilerSources(page)
  await gotoHome(page)
})
test.afterEach(async ({ page, baseURL }, info) => {
  const record = records.get(info.testId)
  record.versionAfter = await (await page.request.get(new URL('/ver.txt', baseURL!).href)).text().catch(() => 'unavailable')
  record.scripts = await page.locator('script[src]').evaluateAll(items => items.map(item => (item as HTMLScriptElement).src)).catch(() => [])
  record.userAgent = await page.evaluate(() => navigator.userAgent).catch(() => '')
  writeFileSync(info.outputPath('identity.json'), JSON.stringify(record, null, 2))
  await page.screenshot({ path: info.outputPath('last-state.png'), fullPage: true }).catch(() => {})
})
async function record (page: Page, info: TestInfo, data: any) {
  writeFileSync(info.outputPath('boundary.json'), JSON.stringify(data, null, 2))
  await info.attach('boundary', { body: JSON.stringify(data, null, 2), contentType: 'application/json' })
  await page.screenshot({ path: info.outputPath('boundary.png') })
}
async function create (page: Page, name: string) {
  await page.locator(id('headerWorkspaceDropdown')).click()
  await page.locator(id('headerCreateWorkspace')).click()
  await page.locator('#workspaceCreateName').fill(name)
  await page.locator('#wsTemplateSelect').selectOption('empty')
  await page.locator(id('workspacesModalDialog-modal-footer-ok-react')).click()
  await ensureFilePanel(page)
  await expect(page.locator('#workspacesSelect')).toHaveValue(name)
}
async function upload (page: Page, name: string, text: string) {
  await page.locator(id('fileExplorerFileUpload')).setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(text) })
  await expect(page.locator(id('treeViewLitreeViewItem' + name))).toBeVisible()
}
async function open (page: Page, name = 'only.txt') {
  await ensureFilePanel(page)
  await page.locator(id('treeViewLitreeViewItem' + name)).click()
  await expect(page.locator('#input textarea')).toHaveAttribute('aria-label', 'Code editor: ' + name)
}
async function bytes (page: Page, workspace: string, path = 'only.txt') {
  return page.evaluate(({ workspace, path }) => { try { return String((window as any).remixFileSystem.readFileSync('/.workspaces/' + workspace + '/' + path, 'utf8')) } catch { return null } }, { workspace, path })
}
async function idle (page: Page) { await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle()) }
async function native (page: Page, workspace: string) {
  return page.evaluate(async workspace => {
    const w = window as any; const backend = w.remixFileSystem.getRootFS()._async
    const full = '/.workspaces/' + workspace + '/only.txt'; const path = w.BrowserFS.BFSRequire('path')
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
  }, workspace)
}
async function switchTo (page: Page, name: string) {
  await page.locator('#workspacesSelect').selectOption(name)
  await expect(page.locator(id('headerWorkspaceDropdown'))).toContainText(name)
}
async function prepare (page: Page, second = false) {
  await create(page, 'p1-source')
  await upload(page, 'only.txt', 'BASELINE')
  await upload(page, 'other.txt', 'OTHER')
  await open(page)
  await expect.poll(() => getEditorText(page)).toBe('BASELINE')
  await idle(page)
  if (second) {
    await create(page, 'p1-destination')
    await upload(page, 'only.txt', 'DESTINATION')
    await open(page)
    await idle(page)
    await switchTo(page, 'p1-source')
    await open(page)
  }
}
async function delayAck (page: Page) {
  await page.evaluate(() => {
    const w = window as any; const backend = w.remixFileSystem.getRootFS()._async; const begin = backend.store.beginTransaction
    backend.store.beginTransaction = function (mode) {
      const tx = begin.call(this, mode)
      if (mode === 'readwrite') {
        backend.store.beginTransaction = begin
        const commit = tx.commit
        tx.commit = callback => commit(error => { w.__releaseAck = () => callback(error) })
      }
      return tx
    }
  })
}
async function armRenameCheckedSaveAck (page: Page, savedInput: string) {
  await page.evaluate(savedInput => {
    const w = window as any
    const original = w.tronideWorkspaceStorage
    if (original?.mode !== 'indexeddb-mirror') throw new Error('Checked-save ACK fixture requires real IndexedDB storage.')
    const expected = { workspace: 'p1-source', path: 'p1-source/only.txt', input: savedInput }
    const evidence: any = w.__renameCheckedSaveAck = { phase: 'armed', expected, hits: 0 }
    let claimed = false
    let restored = false
    let release: (() => void) | undefined
    w.__restoreRenameCheckedSaveAck = () => {
      restored = true
      w.tronideWorkspaceStorage = original
      release?.()
      delete w.__releaseAck
      evidence.restored = w.tronideWorkspaceStorage === original
    }
    // Forward the real frozen service; never replace a checkpoint/status/result.
    w.tronideWorkspaceStorage = {
      ...original,
      whenDurable (checkpoint) {
        const caller = new Error('Checked-save ACK caller').stack || ''
        const resource = performance.getEntriesByType('resource').map(entry => entry.name).find(url =>
          url.startsWith(location.origin + '/') && /\/workspace-editor-transition\.[^/?]+\.js(?:[?#]|$)/.test(url) && caller.includes(url))
        if (claimed || !resource) return original.whenDurable(checkpoint)
        const actual = {
          workspace: (document.querySelector('#workspacesSelect') as HTMLSelectElement)?.value,
          path: document.querySelector('remix-tab[active]')?.id,
          input: (document.querySelector('#input') as any)?.editor?.session.getValue()
        }
        claimed = true
        evidence.hits++
        w.tronideWorkspaceStorage = original
        Object.assign(evidence, { actual, resource, caller, checkpoint, statusAtCall: original.getStatus() })
        if (actual.workspace !== expected.workspace || actual.path !== expected.path || actual.input !== expected.input) {
          evidence.phase = 'target-mismatch'
          return original.whenDurable(checkpoint)
        }
        evidence.phase = 'awaiting-real-durability'
        // The production checked-save/provider stack has already captured input.
        // Let native durability succeed before delaying only Promise ACK delivery.
        return original.whenDurable(checkpoint).then(result => {
          if (restored) return result
          return new Promise(resolve => {
            Object.assign(evidence, { phase: 'durable-ack-held', result, statusAfterDurable: original.getStatus() })
            let delivered = false
            release = w.__releaseAck = () => {
              if (delivered) return
              delivered = true
              evidence.phase = 'released'
              resolve(result)
            }
          })
        }, error => {
          evidence.phase = 'real-durability-failed'
          evidence.error = String(error)
          throw error
        })
      }
    }
  }, savedInput)
}
async function delayRenameAck (page: Page) {
  await page.evaluate(() => {
    const w = window as any
    const backend = w.remixFileSystem.getRootFS()._async
    const rename = backend.rename
    backend.rename = function (from, to, callback) {
      if (from.replace(/^\//, '') !== '.workspaces/p1-source' || to.replace(/^\//, '') !== '.workspaces/p1-renamed') return rename.call(this, from, to, callback)
      w.__renameBoundary = { from, to, transactions: 0 }
      backend.rename = rename
      const begin = backend.store.beginTransaction
      // Scope injection to the native root rename's own transaction, not a
      // guessed transaction ordinal (one save may use multiple transactions).
      backend.store.beginTransaction = function (mode) {
        const transaction = begin.call(this, mode)
        if (mode === 'readwrite') {
          w.__renameBoundary.transactions++
          const commit = transaction.commit
          transaction.commit = done => commit(error => { w.__releaseAck = () => done(error) })
        }
        return transaction
      }
      try { return rename.call(this, from, to, callback) } finally { backend.store.beginTransaction = begin }
    }
  })
}
async function coldReload (page: Page) {
  await page.reload({ waitUntil: 'domcontentloaded' })
  // Wait for startup's restored workspace UI before invoking the normal
  // visibility-aware helper. Clicking during splash can toggle it closed.
  await expect(page.locator('#workspacesSelect')).toBeVisible()
  await ensureFilePanel(page)
  await open(page)
}
async function laterTyping (page: Page) {
  await expect.poll(() => page.evaluate(() => typeof (window as any).__releaseAck)).toBe('function')
  await page.locator('#input .ace_scroller').click({ position: { x: 70, y: 15 } })
  await page.locator('#input textarea').pressSequentially('LATER_UNSAVED_')
  const newer = await getEditorText(page)
  expect(newer).toContain('LATER_UNSAVED_')
  await page.evaluate(() => (window as any).__releaseAck())
  return newer
}
async function review (page: Page) {
  const control = page.locator(id('aiReviewModeToggle'))
  if (!await control.isVisible()) {
    const heading = page.locator('.ai-topset-wrapper .ant-collapse-header')
    if (await heading.getAttribute('aria-expanded') === 'false') await heading.click()
  }
  await expect(control).toBeVisible()
  return control
}
async function persistAndReload (page: Page, workspace: string) {
  await page.keyboard.press('Control+s')
  await idle(page)
  const nativeBytes = await native(page, workspace)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.locator('#workspacesSelect').waitFor()
  return { nativeBytes, reloaded: await bytes(page, workspace) }
}

async function dismissChanged (page: Page) {
  await expect(page.getByText('The file changed while saving. Retry the workspace change.', { exact: true })).toBeVisible()
  await page.locator(id('workspacesModalDialog-modal-footer-ok-react')).click()
  await expect(page.locator('#workspacesSelect')).toBeEnabled()
}
async function rename (page: Page) {
  await page.locator(id('workspaceRename')).click()
  await page.locator('#workspaceRenameName').fill('p1-renamed')
  await page.locator(id('workspacesModalDialog-modal-footer-ok-react')).click()
}

test('P1-C01: workspace switch keeps later input and a fresh retry persists it', { tag: '@gate' }, async ({ page }, info) => {
  await prepare(page, true)
  await page.locator('#input textarea').pressSequentially('NORMAL_')
  const control = await getEditorText(page)
  await switchTo(page, 'p1-destination')
  await switchTo(page, 'p1-source')
  await open(page)
  expect(await getEditorText(page)).toBe(control)
  expect(await bytes(page, 'p1-source')).toBe(control)
  await idle(page)
  await page.locator('#input textarea').pressSequentially('BEFORE_ACK_')
  const savedInput = await getEditorText(page)
  await delayAck(page)
  await page.locator('#workspacesSelect').selectOption('p1-destination')
  const newer = await laterTyping(page)
  await dismissChanged(page)
  await expect(page.locator('#workspacesSelect')).toHaveValue('p1-source')
  expect(await getEditorText(page)).toBe(newer)
  await switchTo(page, 'p1-destination')
  await switchTo(page, 'p1-source')
  await open(page)
  const reopened = await getEditorText(page)
  const final = await persistAndReload(page, 'p1-source')
  const destination = await page.evaluate(() => new Promise<string>((resolve, reject) => (window as any).remixFileSystem.readFile('/.workspaces/p1-destination/only.txt', 'utf8', (error: Error | null, value: string) => error ? reject(error) : resolve(value))))
  await record(page, info, { control, savedInput, newer, reopened, destination, ...final, fault: 'Real native commit completes; only ACK delivery held before later actual keyboard input' })
  expect({ reopened, ...final, destination }).toEqual({ reopened: newer, nativeBytes: newer, reloaded: newer, destination: 'DESTINATION' })
})

test('P1-C01: workspace rename keeps later input and retries without recreating the old root', { tag: '@gate' }, async ({ page }, info) => {
  await prepare(page)
  await page.locator('#input textarea').pressSequentially('BEFORE_RENAME_')
  const savedInput = await getEditorText(page)
  await armRenameCheckedSaveAck(page, savedInput)
  let newer: string
  let boundary: any
  try {
    await rename(page)
    await expect.poll(() => page.evaluate(() => (window as any).__renameCheckedSaveAck?.phase), {
      message: 'Require the real checked-save caller and successful durable checkpoint before later typing'
    }).toBe('durable-ack-held')
    boundary = await page.evaluate(() => (window as any).__renameCheckedSaveAck)
    expect(boundary.hits).toBe(1)
    expect(boundary.actual).toEqual({ workspace: 'p1-source', path: 'p1-source/only.txt', input: savedInput })
    expect(boundary.caller).toContain(boundary.resource)
    expect(boundary.result).toBe(boundary.checkpoint)
    expect(await native(page, 'p1-source')).toBe(savedInput)
    newer = await laterTyping(page)
  } finally {
    boundary = await page.evaluate(() => {
      const w = window as any
      w.__restoreRenameCheckedSaveAck?.()
      const result = w.__renameCheckedSaveAck
      delete w.__renameCheckedSaveAck
      delete w.__restoreRenameCheckedSaveAck
      return result
    })
    await info.attach('rename-checked-save-ack', { body: JSON.stringify(boundary), contentType: 'application/json' })
  }
  expect(boundary.restored).toBe(true)
  await dismissChanged(page)
  await expect(page.locator('#workspacesSelect')).toHaveValue('p1-source')
  expect(await getEditorText(page)).toBe(newer)
  expect(await bytes(page, 'p1-renamed')).toBeNull()
  await rename(page)
  await expect(page.locator('#workspacesSelect')).toHaveValue('p1-renamed')
  await open(page)
  const reopened = await getEditorText(page)
  const final = await persistAndReload(page, 'p1-renamed')
  const oldPath = await bytes(page, 'p1-source')
  await record(page, info, { savedInput, newer, reopened, oldPath, ...final, boundary, fault: 'Real checked-save durable Promise ACK delivery held after successful native durability; not a native callback delay' })
  expect({ reopened, ...final, oldPath }).toEqual({ reopened: newer, nativeBytes: newer, reloaded: newer, oldPath: null })
})

for (const navigation of ['file', 'workspace', 'home-workspace']) {
  test(`P1-C02: Review ${navigation} navigation retains dirty source without writing it`, { tag: '@gate' }, async ({ page }, info) => {
    await prepare(page, navigation !== 'file')
    const toggle = await review(page)
    await toggle.check()
    await open(page, 'other.txt')
    await open(page)
    if (navigation !== 'file') {
      await switchTo(page, 'p1-destination')
      await open(page)
      expect(await getEditorText(page)).toBe('DESTINATION')
      await toggle.check()
      await toggle.click()
      await expect(toggle).not.toBeChecked()
      await switchTo(page, 'p1-source')
      await expect(toggle).toBeChecked()
      await open(page)
    }
    expect(await getEditorText(page)).toBe('BASELINE')
    expect(await bytes(page, 'p1-source')).toBe('BASELINE')
    await toggle.click()
    await expect(toggle).not.toBeChecked()
    await page.locator('#input textarea').pressSequentially('PRE_REVIEW_UNSAVED_')
    const newer = await getEditorText(page)
    await toggle.check()
    expect(await bytes(page, 'p1-source')).toBe('BASELINE')
    if (navigation === 'file') {
      await open(page, 'other.txt')
      await open(page)
    } else {
      if (navigation === 'home-workspace') await page.locator('remix-tab[id="home"] .title').click()
      await page.locator('#workspacesSelect').selectOption('p1-destination')
      await expect(page.getByText('Turn Review mode off and save your edits before switching workspaces.', { exact: true })).toBeVisible()
      await page.locator(id('workspacesModalDialog-modal-footer-ok-react')).click()
      await expect(page.locator('#workspacesSelect')).toHaveValue('p1-source')
      await open(page)
    }
    const reopened = await getEditorText(page)
    const protectedBytes = await bytes(page, 'p1-source')
    const nativeProtected = await native(page, 'p1-source')
    expect(reopened).toBe(newer)
    await toggle.click()
    await expect(toggle).not.toBeChecked()
    await page.keyboard.press('Control+s')
    await expect.poll(() => bytes(page, 'p1-source')).toBe(newer)
    await idle(page)
    if (navigation !== 'file') {
      await switchTo(page, 'p1-destination')
      await open(page)
      expect(await getEditorText(page)).toBe('DESTINATION')
      await switchTo(page, 'p1-source')
      await open(page)
      expect(await getEditorText(page)).toBe(newer)
    }
    const final = await persistAndReload(page, 'p1-source')
    await record(page, info, { newer, reopened, protectedBytes, nativeProtected, ...final, fixture: 'No fault injection; real keyboard, Review, public navigation (dirty cross-workspace safely stops), explicit disable/save, native durable read and reload' })
    expect({ reopened, ...final, protectedBytes, nativeProtected }).toEqual({ reopened: newer, nativeBytes: newer, reloaded: newer, protectedBytes: 'BASELINE', nativeProtected: 'BASELINE' })
  })
}

test('P1-C01: final root mutation is briefly read-only after the save, then editing resumes', { tag: '@gate' }, async ({ page }, info) => {
  await prepare(page)
  await page.locator('#input textarea').pressSequentially('BEFORE_MOVE_')
  const typed = await getEditorText(page)
  await delayRenameAck(page)
  await rename(page)
  await expect.poll(() => page.evaluate(() => typeof (window as any).__releaseAck)).toBe('function')
  const mutation = await page.evaluate(() => ({ ...(window as any).__renameBoundary, readOnly: (window as any).ace.edit(document.querySelector('#input')).getReadOnly() }))
  writeFileSync(info.outputPath('native-rename-boundary.json'), JSON.stringify(mutation, null, 2))
  expect(mutation.transactions).toBe(1)
  expect(mutation.readOnly).toBe(true)
  await page.locator('#input .ace_scroller').click({ position: { x: 70, y: 15 } })
  await page.locator('#input textarea').pressSequentially('NOT_ACCEPTED_')
  expect(await getEditorText(page)).toBe(typed)
  await page.keyboard.press('Control+s')
  await page.evaluate(() => (window as any).__releaseAck())
  await expect(page.locator('#workspacesSelect')).toHaveValue('p1-renamed')
  await open(page)
  await page.locator('#input textarea').pressSequentially('AFTER_MOVE_')
  const newer = await getEditorText(page)
  expect(newer).toContain('AFTER_MOVE_')
  const final = await persistAndReload(page, 'p1-renamed')
  await record(page, info, { typed, newer, ...final, oldPath: await bytes(page, 'p1-source') })
  expect(final).toEqual({ nativeBytes: newer, reloaded: newer })
  expect(await bytes(page, 'p1-source')).toBeNull()
})

for (const change of ['typing', 'workspace']) {
  test(`P1-C01: first checked-save chunk delay cannot discard later ${change}`, { tag: '@gate' }, async ({ page }, info) => {
    await prepare(page, change === 'workspace')
    await coldReload(page)
    await idle(page)
    let release: (() => void) | undefined
    let requested = ''
    await page.route('**/*workspace-editor-transition*.js*', async route => {
      requested = route.request().url()
      await new Promise<void>(resolve => { release = resolve })
      await route.continue()
    })
    await page.locator('#input textarea').pressSequentially('BEFORE_CHUNK_')
    await page.locator('remix-tab[id="p1-source/only.txt"] .close').click()
    await expect.poll(() => Boolean(release)).toBe(true)
    await page.locator('#input .ace_scroller').click({ position: { x: 70, y: 15 } })
    await page.locator('#input textarea').pressSequentially('AFTER_CHUNK_')
    const newer = await getEditorText(page)
    if (change === 'workspace') await page.locator('#workspacesSelect').selectOption('p1-destination')
    release!()
    const dialog = page.getByRole('dialog', { name: 'File kept open', exact: true })
    await expect(dialog).toBeVisible()
    await dialog.getByRole('button', { name: 'OK', exact: true }).click()
    if (change === 'workspace') {
      await expect(page.locator('#workspacesSelect')).toHaveValue('p1-destination')
      await open(page)
      expect(await getEditorText(page)).toBe('DESTINATION')
      await switchTo(page, 'p1-source')
      await open(page)
    } else await expect(page.locator('remix-tab[id="p1-source/only.txt"]')).toBeVisible()
    expect(await getEditorText(page)).toBe(newer)
    const final = await persistAndReload(page, 'p1-source')
    await record(page, info, { requested, newer, ...final, fault: 'Actual first lazy save-handler network response held; no FileManager or provider stubs' })
    expect(final).toEqual({ nativeBytes: newer, reloaded: newer })
  })
}

test('P1-C01: a first save-handler download failure keeps input and close can retry', { tag: '@gate' }, async ({ page }, info) => {
  await prepare(page)
  await coldReload(page)
  let aborted = false
  await page.route('**/*workspace-editor-transition*.js*', async route => {
    if (aborted) return route.continue()
    aborted = true
    await route.abort('failed')
  })
  await page.locator('#input textarea').pressSequentially('RETRY_CHUNK_')
  const newer = await getEditorText(page)
  await page.locator('remix-tab[id="p1-source/only.txt"] .close').click()
  const dialog = page.getByRole('dialog', { name: 'File kept open', exact: true })
  await expect(dialog).toContainText('Could not load the save handler. Retry saving the file.')
  await dialog.getByRole('button', { name: 'OK', exact: true }).click()
  expect(await getEditorText(page)).toBe(newer)
  expect(aborted).toBe(true)
  await page.locator('remix-tab[id="p1-source/only.txt"] .close').click()
  await expect(page.locator('remix-tab[id="p1-source/only.txt"]')).toHaveCount(0)
  await open(page)
  const final = await persistAndReload(page, 'p1-source')
  await record(page, info, { aborted, newer, ...final })
  expect(final).toEqual({ nativeBytes: newer, reloaded: newer })
})

test('P1-C02 adjacent: disabling Review on clean B must not discard existing dirty A when reopened', { tag: '@gate' }, async ({ page }, info) => {
  await prepare(page)
  const toggle = await review(page)
  await toggle.check()
  await open(page, 'other.txt')
  await toggle.click()
  await expect(toggle).not.toBeChecked()
  await open(page)
  const normal = { editor: await getEditorText(page), disk: await bytes(page, 'p1-source') }
  expect(normal).toEqual({ editor: 'BASELINE', disk: 'BASELINE' })
  await idle(page)

  await page.locator('#input textarea').pressSequentially('DIRTY_BEFORE_REVIEW_')
  const newer = await getEditorText(page)
  await toggle.check()
  const protectedBefore = await bytes(page, 'p1-source')
  expect(newer).toContain('DIRTY_BEFORE_REVIEW_')
  expect(protectedBefore).toBe('BASELINE')
  await open(page, 'other.txt')
  const otherBeforeOff = await getEditorText(page)
  await toggle.click()
  await expect(toggle).not.toBeChecked()
  await open(page)
  const reopened = await getEditorText(page)
  const diskAfterReopen = await bytes(page, 'p1-source')
  const final = await persistAndReload(page, 'p1-source')
  await open(page)
  const reloadedEditor = await getEditorText(page)
  await record(page, info, { normal, newer, protectedBefore, otherBeforeOff, reopened, diskAfterReopen, ...final, reloadedEditor, fixture: 'No fault injection; real keyboard → Review on → another same-workspace file → Review off → source → explicit save → native read → reload consumer' })
  expect({ reopened, ...final, reloadedEditor }).toEqual({ reopened: newer, nativeBytes: newer, reloaded: newer, reloadedEditor: newer })
})
