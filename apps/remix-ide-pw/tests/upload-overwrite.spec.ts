import { test, expect, Page } from '@playwright/test'
import { gotoHome, getEditorText, blockCompilerSources } from './helpers'

const original = 'ORIGINAL\n'
const replacement = 'NEW_UPLOAD\n'
const upload = (page: Page, name: string, text: string) => page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(text) })
const row = (page: Page, path: string) => page.locator(`[data-id="treeViewLitreeViewItem${path}"]`)
const saved = (page: Page, path: string) => page.evaluate(path => String((window as any).remixFileSystem.readFileSync(`/.workspaces/default_workspace/${path}`, 'utf8')), path)
async function fixture (page: Page, nested = false) {
  await blockCompilerSources(page)
  await gotoHome(page)
  if (nested) await page.locator('[data-path="contracts"]').click()
  await upload(page, 'overwrite.txt', original)
  const path = nested ? 'contracts/overwrite.txt' : 'overwrite.txt'
  await row(page, path).click()
  await expect.poll(() => getEditorText(page)).toBe(original)
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  return path
}
async function confirm (page: Page, action = 'OK') {
  await page.getByRole('dialog', { name: 'Confirm overwrite' }).getByRole('button', { name: action, exact: true }).click()
}
async function reload (page: Page) {
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.locator('#workspacesSelect').waitFor()
}
for (const variant of ['clean', 'dirty', 'nested']) {
  test(`upload overwrite synchronizes ${variant} active editor and survives autosave/reload`, { tag: '@gate' }, async ({ page }) => {
    const path = await fixture(page, variant === 'nested')
    if (variant === 'dirty') {
      await page.locator('#input textarea').pressSequentially('UNSAVED_')
      expect(await getEditorText(page)).toContain('UNSAVED_')
    }
    await upload(page, 'overwrite.txt', replacement)
    await confirm(page)
    await expect.poll(() => getEditorText(page)).toBe(replacement)
    // A previously scheduled save used to silently undo the successful upload.
    await page.waitForTimeout(6100)
    expect(await saved(page, path)).toBe(replacement)
    await reload(page)
    expect(await saved(page, path)).toBe(replacement)
    await expect.poll(() => getEditorText(page)).toBe(replacement)
  })
}

test('cancelled upload overwrite preserves the dirty source after reload', { tag: '@gate' }, async ({ page }) => {
  const path = await fixture(page)
  await page.locator('#input textarea').pressSequentially('UNSAVED_')
  const edited = await getEditorText(page)
  await upload(page, 'overwrite.txt', replacement)
  await confirm(page, 'Cancel')
  expect(await getEditorText(page)).toBe(edited)
  await page.keyboard.press('Control+S')
  await expect.poll(() => saved(page, path)).toBe(edited)
  await reload(page)
  expect(await saved(page, path)).toBe(edited)
})

async function uploadPersistenceSnapshot (page: Page) {
  return page.evaluate(async fullPath => {
    const w = window as any
    const backend = w.remixFileSystem.getRootFS()._async
    const path = w.BrowserFS.BFSRequire('path')
    const native = await new Promise<any>((resolve, reject) => {
      const tx = backend.store.beginTransaction('readonly')
      backend._findINode(tx, path.dirname(fullPath), path.basename(fullPath), (error, inodeKey) => {
        if (error) return reject(error)
        backend.getINode(tx, fullPath, inodeKey, (error, inode) => {
          if (error) return reject(error)
          tx.get(inode.id, (error, data) => error ? reject(error) : resolve({ inodeKey, dataKey: inode.id, bytes: Array.from(data), text: String(data) }))
        })
      })
    })
    const ace = document.querySelector('#input') as any
    const status = w.tronideWorkspaceStorage.getStatus()
    const visible = (element: Element | null) => Boolean(element && (element as HTMLElement).getClientRects().length)
    const retry = document.querySelector('[data-id="workspaceStorageStatusRetry"]')
    return {
      at: performance.now(),
      fullPath,
      native,
      mirror: String(w.remixFileSystem.readFileSync(fullPath, 'utf8')),
      editor: ace?.editor?.session.getValue(),
      editorReadOnly: ace?.editor?.getReadOnly(),
      editorUndoClean: ace?.editor?.session.getUndoManager()?.isClean?.(),
      activeTab: document.querySelector('remix-tab[active]')?.id,
      storage: { state: status.state, sequence: status.sequence, durableSequence: status.durableSequence, pending: status.pending, error: status.error?.message || null },
      failedGuidance: (document.querySelector('[data-id="workspaceStorageStatusMessage"]') as HTMLElement)?.innerText || '',
      retry: { visible: visible(retry), text: (retry as HTMLElement)?.innerText || '', disabled: (retry as HTMLButtonElement)?.disabled ?? null },
      visibleDialogs: [...document.querySelectorAll('[role="dialog"]')].filter(visible).map(element => (element as HTMLElement).innerText),
      fault: w.__uploadPersistenceFault ? JSON.parse(JSON.stringify(w.__uploadPersistenceFault)) : null,
      assets: [...document.scripts].map(script => script.src).filter(src => /\/(?:main|runtime|vendor)\.js/.test(src))
    }
  }, '/.workspaces/default_workspace/overwrite.txt')
}

async function abortUploadedTargetOnce (page: Page, originalNative: any) {
  await page.evaluate(({ fullPath, target, replacement }) => {
    const w = window as any
    const backend = w.remixFileSystem.getRootFS()._async
    const store = backend.store
    const originalBegin = store.beginTransaction
    const evidence: any = w.__uploadPersistenceFault = {
      expected: { fullPath, inodeKey: target.inodeKey, dataKey: target.dataKey, original: target.text, replacement },
      phase: 'armed',
      targetTransactions: 0,
      abortCalls: 0,
      nativeAbortEvents: 0,
      nativeCompleteEvents: 0,
      unrelatedReadwriteTransactions: 0,
      restored: false,
      puts: []
    }
    let cancelled = false
    let claimed = false
    const restore = () => {
      if (store.beginTransaction === wrappedBegin) store.beginTransaction = originalBegin
      evidence.restored = store.beginTransaction === originalBegin
    }
    function wrappedBegin (mode) {
      const transaction = originalBegin.call(this, mode)
      if (mode !== 'readwrite') return transaction
      const originalPut = transaction.put
      const originalCommit = transaction.commit
      let dataMatched = false
      let inodeMatched = false
      const puts = []
      transaction.put = function (key, data, overwrite, callback) {
        if (key === target.dataKey) {
          dataMatched = String(data) === replacement
          puts.push({ kind: 'target-data', key, text: String(data), bytes: Array.from(data) })
        } else if (key === target.inodeKey) {
          inodeMatched = true
          puts.push({ kind: 'target-inode', key, byteLength: data.length })
        }
        return originalPut.call(this, key, data, overwrite, callback)
      }
      transaction.commit = function (callback) {
        if (!cancelled && !claimed && dataMatched && inodeMatched) {
          claimed = true
          restore() // Single-shot; the real Retry must not be faulted again.
          evidence.targetTransactions++
          evidence.puts = puts
          evidence.phase = 'target-commit-before-native-abort'
          evidence.caller = new Error('Exact upload target commit').stack
          transaction.tx.addEventListener('abort', () => {
            evidence.nativeAbortEvents++
            evidence.phase = 'native-abort-observed'
          }, { once: true })
          transaction.tx.addEventListener('complete', () => { evidence.nativeCompleteEvents++ }, { once: true })
          transaction.tx.abort() // Real native failure, never a forged rejected ACK.
          evidence.abortCalls++
        } else evidence.unrelatedReadwriteTransactions++
        return originalCommit.call(this, callback)
      }
      return transaction
    }
    store.beginTransaction = wrappedBegin
    w.__restoreUploadPersistence = () => { cancelled = true; restore() }
  }, { fullPath: '/.workspaces/default_workspace/overwrite.txt', target: originalNative, replacement })
}

test('failed upload persistence keeps the replacement as an unsaved draft and public retry saves it', { tag: '@gate' }, async ({ page }, testInfo) => {
  const phases: any = {}
  try {
    await fixture(page)
    phases.before = await uploadPersistenceSnapshot(page)
    expect(phases.before.native.text).toBe(original)
    expect(phases.before.mirror).toBe(original)
    expect(phases.before.editor).toBe(original)
    expect(phases.before.native.inodeKey).toBeTruthy()
    expect(phases.before.native.dataKey).toBeTruthy()
    expect(phases.before.activeTab).toBe('default_workspace/overwrite.txt')

    await upload(page, 'overwrite.txt', replacement)
    await expect(page.getByRole('dialog', { name: 'Confirm overwrite' })).toBeVisible()
    await abortUploadedTargetOnce(page, phases.before.native)
    await confirm(page)
    const failure = page.getByRole('dialog', { name: 'File Upload Failed' })
    await expect(failure).toBeVisible()
    phases.failed = await uploadPersistenceSnapshot(page)
    expect(phases.failed.fault.targetTransactions).toBe(1)
    expect(phases.failed.fault.abortCalls).toBe(1)
    expect(phases.failed.fault.nativeAbortEvents).toBe(1)
    expect(phases.failed.fault.nativeCompleteEvents).toBe(0)
    expect(phases.failed.fault.restored).toBe(true)
    expect(phases.failed.fault.puts.map(item => item.kind)).toEqual(['target-data', 'target-inode'])
    expect(phases.failed.native.text).toBe(original)
    expect(phases.failed.mirror).toBe(replacement)
    expect(phases.failed.editor).toBe(replacement)
    expect(phases.failed.editorReadOnly).toBe(true)
    expect(phases.failed.storage.state).toBe('failed')
    expect(phases.failed.storage.pending).toBe(1)
    await expect(page.locator('[data-id="workspaceStorageStatusMessage"]')).toContainText('Local save failed')
    await expect(failure).toContainText('New content is kept in this tab but is not saved yet. Close this message and choose Retry local save. Do not refresh or close the tab until saving succeeds.')

    await failure.getByRole('button', { name: 'Close', exact: true }).click()
    await page.locator('[data-id="workspaceStorageStatusRetry"]').click()
    await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
    await expect.poll(() => page.locator('#input').evaluate((element: any) => element.editor.getReadOnly())).toBe(false)
    phases.retried = await uploadPersistenceSnapshot(page)
    expect(phases.retried.native.text).toBe(replacement)
    expect(phases.retried.mirror).toBe(replacement)
    expect(phases.retried.editor).toBe(replacement)
    expect(phases.retried.editorReadOnly).toBe(false)
    expect(phases.retried.storage.state).toBe('idle')
    expect(phases.retried.storage.pending).toBe(0)
    expect(phases.retried.fault.targetTransactions).toBe(1)
    expect(phases.retried.fault.nativeAbortEvents).toBe(1)

    await reload(page)
    await expect.poll(() => getEditorText(page)).toBe(replacement)
    phases.reloaded = await uploadPersistenceSnapshot(page)
    expect(phases.reloaded.native.text).toBe(replacement)
    expect(phases.reloaded.mirror).toBe(replacement)
    expect(phases.reloaded.editor).toBe(replacement)
    expect(phases.reloaded.storage.state).toBe('idle')
  } finally {
    if (!page.isClosed()) {
      try {
        await page.evaluate(() => (window as any).__restoreUploadPersistence?.())
        phases.finalFault = await page.evaluate(() => (window as any).__uploadPersistenceFault || null)
      } catch (error) { phases.cleanupError = String(error) }
    }
    await testInfo.attach('upload-native-failure-recovery', { body: Buffer.from(JSON.stringify(phases, null, 2)), contentType: 'application/json' })
  }
})

test('overwriting a background file never replaces the different active buffer', { tag: '@gate' }, async ({ page }) => {
  const path = await fixture(page)
  await upload(page, 'active.txt', 'ACTIVE\n')
  await row(page, 'active.txt').click()
  await expect.poll(() => getEditorText(page)).toBe('ACTIVE\n')
  await page.locator('#input textarea').pressSequentially('KEEP_')
  const active = await getEditorText(page)
  await upload(page, 'overwrite.txt', replacement)
  await confirm(page)
  await expect.poll(() => saved(page, path)).toBe(replacement)
  expect(await getEditorText(page)).toBe(active)
  await row(page, path).click()
  await expect.poll(() => getEditorText(page)).toBe(replacement)
  expect(await saved(page, 'active.txt')).toBe(active)
})
