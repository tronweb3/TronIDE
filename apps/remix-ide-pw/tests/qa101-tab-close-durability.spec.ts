import { test, expect, Page } from '@playwright/test'
import { blockCompilerSources, ensureFilePanel, getEditorText, gotoHome, readSavedFile } from './helpers'

const id = (name: string) => `[data-id="${name}"]`
async function workspace (page: Page, name: string) {
  await page.locator(id('headerWorkspaceDropdown')).click()
  await page.locator(id('headerCreateWorkspace')).click()
  await page.locator('#workspaceCreateName').fill(name)
  await page.locator('#wsTemplateSelect').selectOption('empty')
  await page.locator(id('workspacesModalDialog-modal-footer-ok-react')).click()
  await ensureFilePanel(page)
  await expect(page.locator('#workspacesSelect')).toHaveValue(name)
}
async function upload (page: Page, name: string, content: string) {
  await page.locator(id('fileExplorerFileUpload')).setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(content) })
  await expect(page.locator(id('treeViewLitreeViewItem' + name))).toBeVisible()
}
async function open (page: Page, name: string) {
  await ensureFilePanel(page)
  await page.locator(id('treeViewLitreeViewItem' + name)).click()
  await expect(page.locator('#input textarea')).toHaveAttribute('aria-label', `Code editor: ${name}`)
}
async function delayedSave (page: Page) {
  await page.evaluate(() => {
    const backend = (window as any).remixFileSystem.getRootFS()._async
    const begin = backend.store.beginTransaction
    backend.store.beginTransaction = function (mode) {
      const transaction = begin.call(this, mode)
      if (mode === 'readwrite') {
        backend.store.beginTransaction = begin
        const commit = transaction.commit
        transaction.commit = callback => commit(error => {
          ;(window as any).__finishCloseSave = () => callback(error)
        })
      }
      return transaction
    }
  })
}
async function armCloseConsumerAck (page: Page, savedInput: string) {
  await page.evaluate(savedInput => {
    const w = window as any
    const original = w.tronideWorkspaceStorage
    if (original?.mode !== 'indexeddb-mirror') throw new Error('Checked-save ACK fixture requires real IndexedDB storage.')
    const expected = { workspace: 'qa-close', path: 'qa-close/only.txt', input: savedInput }
    const evidence: any = w.__closeConsumerAck = { phase: 'armed', expected, hits: 0 }
    let claimed = false
    let restored = false
    let release: (() => void) | undefined
    w.__restoreCloseConsumerAck = () => {
      restored = true
      w.tronideWorkspaceStorage = original
      release?.()
      delete w.__releaseCloseConsumerAck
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
            release = w.__releaseCloseConsumerAck = () => {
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
async function nativeCloseBytes (page: Page, workspace: string) {
  return page.evaluate(async workspace => {
    const w = window as any
    const backend = w.remixFileSystem.getRootFS()._async
    const full = '/.workspaces/' + workspace + '/only.txt'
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
  }, workspace)
}
async function closeError (page: Page) {
  const dialog = page.getByRole('dialog', { name: 'File kept open', exact: true })
  await expect(dialog).toBeVisible()
  return dialog
}
async function reloadBytes (page: Page, expected: string) {
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.locator('#workspacesSelect').waitFor()
  expect(await readSavedFile(page, 'only.txt')).toBe(expected)
}
async function reviewControl (page: Page) {
  const review = page.locator(id('aiReviewModeToggle'))
  if (!await review.isVisible()) {
    const settings = page.locator('.ai-topset-wrapper .ant-collapse-header')
    if (await settings.getAttribute('aria-expanded') === 'false') await settings.click()
  }
  await expect(review).toBeVisible()
  return review
}

test.beforeEach(async ({ page }) => {
  await blockCompilerSources(page)
  await gotoHome(page)
  await workspace(page, 'qa-close')
  await upload(page, 'only.txt', 'BASELINE')
  await open(page, 'only.txt')
  await expect.poll(() => getEditorText(page)).toBe('BASELINE')
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
})

test('CORE-110: closing the last dirty file persists its actual keyboard input before removing the tab', { tag: '@gate' }, async ({ page }) => {
  await page.locator('#input textarea').pressSequentially('UNSAVED_')
  const typed = await getEditorText(page)
  expect(await readSavedFile(page, 'only.txt')).toBe('BASELINE')
  await page.locator('remix-tab[id="qa-close/only.txt"] .close').click()
  await expect(page.locator('remix-tab[id="qa-close/only.txt"]')).toHaveCount(0)
  expect(await readSavedFile(page, 'only.txt')).toBe(typed)
  await open(page, 'only.txt')
  await expect.poll(() => getEditorText(page)).toBe(typed)
  await reloadBytes(page, typed)
})

test('CORE-110: a native save failure keeps the tab and keyboard close succeeds after Storage Retry', { tag: '@gate' }, async ({ page }) => {
  await page.evaluate(() => {
    const w = window as any
    const backend = w.remixFileSystem.getRootFS()._async
    const begin = backend.store.beginTransaction
    w.__closeAborts = 0
    backend.store.beginTransaction = function (mode) {
      const transaction = begin.call(this, mode)
      if (mode === 'readwrite') {
        backend.store.beginTransaction = begin
        const commit = transaction.commit
        transaction.commit = callback => { w.__closeAborts++; transaction.tx.abort(); commit(callback) }
      }
      return transaction
    }
  })
  await page.locator('#input textarea').pressSequentially('FAILED_SAVE_')
  const typed = await getEditorText(page)
  const tab = page.locator('remix-tab[id="qa-close/only.txt"]')
  await tab.locator('.close').press('Enter')
  const error = await closeError(page)
  await expect(error).toContainText('Save or retry, then close the tab again.')
  await expect(tab).toBeVisible()
  expect(await getEditorText(page)).toBe(typed)
  expect(await page.evaluate(() => (window as any).__closeAborts)).toBe(1)
  await error.getByRole('button', { name: /^(Close|OK)$/ }).click()
  await expect(page.locator(id('workspaceStorageStatusMessage'))).toContainText('Local save failed')
  await page.locator(id('workspaceStorageStatusRetry')).click()
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  await tab.locator('.close').press('Enter')
  await expect(tab).toHaveCount(0)
  await reloadBytes(page, typed)
})

test('CORE-110: typing during a delayed durable ACK keeps the file open and a fresh close saves the newer input', { tag: '@gate' }, async ({ page }) => {
  await page.locator('#input textarea').pressSequentially('BEFORE_CLOSE_')
  await delayedSave(page)
  const tab = page.locator('remix-tab[id="qa-close/only.txt"]')
  await tab.locator('.close').click()
  await expect.poll(() => page.evaluate(() => typeof (window as any).__finishCloseSave)).toBe('function')
  await expect(tab).toBeVisible()
  await page.locator('#input .ace_scroller').click({ position: { x: 70, y: 15 } })
  await page.locator('#input textarea').pressSequentially('LATER_TYPING_')
  const typed = await getEditorText(page)
  expect(typed).toContain('LATER_TYPING_')
  await page.evaluate(() => (window as any).__finishCloseSave())
  const error = await closeError(page)
  await expect(error).toContainText('The file or editor changed while saving. Retry closing the tab.')
  await expect(tab).toBeVisible()
  expect(await getEditorText(page)).toBe(typed)
  await error.getByRole('button', { name: /^(Close|OK)$/ }).click()
  await tab.locator('.close').click()
  await expect(tab).toHaveCount(0)
  await reloadBytes(page, typed)
})

test('CORE-110: a workspace switch requested during a pending close never closes the same-name destination tab', { tag: '@gate' }, async ({ page }, testInfo) => {
  await workspace(page, 'qa-close-b')
  await upload(page, 'only.txt', 'DESTINATION_B')
  await open(page, 'only.txt')
  await page.locator('#workspacesSelect').selectOption('qa-close')
  await expect(page.locator(id('headerWorkspaceDropdown'))).toContainText('qa-close')
  await open(page, 'only.txt')
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  await page.locator('#input textarea').pressSequentially('SOURCE_A_')
  const typed = await getEditorText(page)
  await armCloseConsumerAck(page, typed)
  let boundary: any
  try {
    await page.locator('remix-tab[id="qa-close/only.txt"] .close').click()
    await expect.poll(() => page.evaluate(() => (window as any).__closeConsumerAck?.phase), {
      message: 'Require the real close checked-save caller and successful durability before switching workspace'
    }).toBe('durable-ack-held')
    boundary = await page.evaluate(() => (window as any).__closeConsumerAck)
    expect(boundary.hits).toBe(1)
    expect(boundary.actual).toEqual({ workspace: 'qa-close', path: 'qa-close/only.txt', input: typed })
    expect(boundary.caller).toContain(boundary.resource)
    expect(boundary.result).toBe(boundary.checkpoint)
    expect(await nativeCloseBytes(page, 'qa-close')).toBe(typed)
    await expect(page.locator('remix-tab[id="qa-close/only.txt"]')).toBeVisible()
    // Only close's Promise ACK is held. The switch uses the restored real service.
    await page.locator('#workspacesSelect').selectOption('qa-close-b')
    await expect(page.locator('#workspacesSelect')).toHaveValue('qa-close-b')
    await expect(page.locator(id('headerWorkspaceDropdown'))).toContainText('qa-close-b')
    await expect(page.locator('remix-tab[id="qa-close-b/only.txt"]')).toBeVisible()
    await expect(page.locator('remix-tab[id="qa-close-b/only.txt"]')).toHaveAttribute('active', '')
    await expect.poll(() => getEditorText(page)).toBe('DESTINATION_B')
    expect(await nativeCloseBytes(page, 'qa-close-b')).toBe('DESTINATION_B')
    await page.evaluate(() => {
      const w = window as any
      w.__closeConsumerAck.destinationBeforeRelease = {
        workspace: (document.querySelector('#workspacesSelect') as HTMLSelectElement).value,
        path: document.querySelector('remix-tab[active]')?.id,
        input: (document.querySelector('#input') as any).editor.session.getValue()
      }
      w.__releaseCloseConsumerAck()
    })
    const changedContext = page.getByRole('dialog', { name: 'File kept open', exact: true })
    await expect(changedContext).toContainText('The file or editor changed while saving. Retry closing the tab.')
    await changedContext.getByRole('button', { name: /^(Close|OK)$/ }).click()
  } finally {
    boundary = await page.evaluate(() => {
      const w = window as any
      w.__restoreCloseConsumerAck?.()
      const result = w.__closeConsumerAck
      delete w.__closeConsumerAck
      delete w.__restoreCloseConsumerAck
      return result
    })
    await testInfo.attach('close-consumer-ack', {
      body: JSON.stringify({ boundary, fault: 'Real close-consumer durable Promise ACK delivery delayed after native success; not a native callback delay' }),
      contentType: 'application/json'
    })
  }
  expect(boundary.restored).toBe(true)
  expect(boundary.destinationBeforeRelease).toEqual({ workspace: 'qa-close-b', path: 'qa-close-b/only.txt', input: 'DESTINATION_B' })
  await expect(page.locator(id('headerWorkspaceDropdown'))).toContainText('qa-close-b')
  await expect(page.locator('remix-tab[id="qa-close-b/only.txt"]')).toBeVisible()
  await expect.poll(() => getEditorText(page)).toBe('DESTINATION_B')
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  expect(await nativeCloseBytes(page, 'qa-close')).toBe(typed)
  expect(await nativeCloseBytes(page, 'qa-close-b')).toBe('DESTINATION_B')
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.locator('#workspacesSelect').waitFor()
  await expect(page.locator('#workspacesSelect')).toHaveValue('qa-close-b')
  expect(await readSavedFile(page, 'only.txt')).toBe('DESTINATION_B')
  expect(await page.evaluate(() => new Promise<string>((resolve, reject) => (window as any).remixFileSystem.readFile('/.workspaces/qa-close/only.txt', 'utf8', (error: Error | null, value: string) => error ? reject(error) : resolve(value))))).toBe(typed)
})

test('CORE-110 control: closing inactive and plugin tabs leaves the active editor and its input unchanged', { tag: '@gate' }, async ({ page }) => {
  await upload(page, 'other.txt', 'OTHER')
  await open(page, 'other.txt')
  await open(page, 'only.txt')
  await page.locator('#input textarea').pressSequentially('ACTIVE_')
  const typed = await getEditorText(page)
  await page.locator('remix-tab[id="qa-close/other.txt"]').hover()
  await page.locator('remix-tab[id="qa-close/other.txt"] .close').click()
  await expect(page.locator('remix-tab[id="qa-close/other.txt"]')).toHaveCount(0)
  await expect.poll(() => getEditorText(page)).toBe(typed)
  await page.locator('remix-tab[id="home"]').hover()
  await page.locator('remix-tab[id="home"] .close').click()
  await expect(page.locator('remix-tab[id="home"]')).toHaveCount(0)
  await expect(page.locator('#input textarea')).toHaveAttribute('aria-label', 'Code editor: only.txt')
  expect(await getEditorText(page)).toBe(typed)
  await page.locator('remix-tab[id="qa-close/only.txt"] .close').click()
  await expect(page.locator('remix-tab[id="qa-close/only.txt"]')).toHaveCount(0)
  await reloadBytes(page, typed)
})

test('CORE-110: dirty Review keeps the source without writing, while clean Review can close normally', { tag: '@gate' }, async ({ page }) => {
  const review = await reviewControl(page)
  await page.locator('#input textarea').pressSequentially('REVIEW_DIRTY_')
  const typed = await getEditorText(page)
  await review.check()
  await expect(page.locator(id('aiReviewModeStatus'))).toContainText('Enabled:')
  expect(await readSavedFile(page, 'only.txt')).toBe('BASELINE')
  const tab = page.locator('remix-tab[id="qa-close/only.txt"]')
  await tab.locator('.close').click()
  const error = await closeError(page)
  await expect(error).toContainText('This file has unsaved changes. Save or copy your edits before closing it.')
  await expect(tab).toBeVisible()
  expect(await getEditorText(page)).toBe(typed)
  expect(await readSavedFile(page, 'only.txt')).toBe('BASELINE')
  await error.getByRole('button', { name: /^(Close|OK)$/ }).click()
  // Leaving Review awaits real checked saves; Playwright uncheck verifies
  // synchronously before this controlled checkbox can acknowledge completion.
  await review.click()
  await expect(review).not.toBeChecked()
  await expect(page.locator(id('aiReviewModeStatus'))).toContainText('Disabled:')
  expect(await nativeCloseBytes(page, 'qa-close')).toBe(typed)
  await tab.locator('.close').click()
  await expect(tab).toHaveCount(0)
  await open(page, 'only.txt')
  await expect.poll(() => getEditorText(page)).toBe(typed)
  await review.check()
  await tab.locator('.close').click()
  await expect(tab).toHaveCount(0)
  expect(await readSavedFile(page, 'only.txt')).toBe(typed)
  await reloadBytes(page, typed)
})

test('CORE-110: closing a clean inactive source in Review never rereads the unrelated dirty current editor', { tag: '@gate' }, async ({ page }) => {
  await upload(page, 'other.txt', 'OTHER')
  await open(page, 'other.txt')
  await open(page, 'only.txt')
  const review = await reviewControl(page)
  await page.locator('#input textarea').pressSequentially('REVIEW_ACTIVE_')
  const typed = await getEditorText(page)
  await review.check()
  await expect(page.locator(id('aiReviewModeStatus'))).toContainText('Enabled:')
  expect(await readSavedFile(page, 'only.txt')).toBe('BASELINE')
  await page.locator('remix-tab[id="qa-close/other.txt"]').hover()
  await page.locator('remix-tab[id="qa-close/other.txt"] .close').click()
  await expect(page.locator('remix-tab[id="qa-close/other.txt"]')).toHaveCount(0)
  expect(await getEditorText(page)).toBe(typed)
  expect(await readSavedFile(page, 'only.txt')).toBe('BASELINE')
  await expect(review).toBeChecked()
  // Leaving Review awaits real checked saves; Playwright uncheck verifies
  // synchronously before this controlled checkbox can acknowledge completion.
  await review.click()
  await expect(review).not.toBeChecked()
  await expect(page.locator(id('aiReviewModeStatus'))).toContainText('Disabled:')
  expect(await nativeCloseBytes(page, 'qa-close')).toBe(typed)
  await page.locator('remix-tab[id="qa-close/only.txt"] .close').click()
  await expect(page.locator('remix-tab[id="qa-close/only.txt"]')).toHaveCount(0)
  await reloadBytes(page, typed)
})
