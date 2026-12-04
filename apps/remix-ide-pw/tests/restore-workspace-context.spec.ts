import { test, expect, Page } from '@playwright/test'
import { gotoHome, blockCompilerSources } from './helpers'
const JSZip = require('jszip')

async function prepare (page: Page) {
  await blockCompilerSources(page)
  await gotoHome(page)
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'second.txt', mimeType: 'text/plain', buffer: Buffer.from('KEEP EXISTING\n') })
  await expect(page.locator('[data-id="treeViewLitreeViewItemsecond.txt"]')).toBeVisible()
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  const zip = new JSZip()
  zip.file('.workspaces/RestoreBound/first.txt', 'FIRST\n')
  zip.file('.workspaces/RestoreBound/second.txt', 'SECOND\n')
  zip.folder('.workspaces/RestoreBound/empty')
  await page.locator('[data-id="headerWorkspaceDropdown"]').click()
  await page.locator('[data-id="headerRestoreWorkspace"]').click()
  const frame = page.frameLocator('#plugin-restorebackupzip')
  await frame.locator('#file-input').setInputFiles({ name: 'bound.zip', mimeType: 'application/zip', buffer: await zip.generateAsync({ type: 'nodebuffer' }) })
  await expect(frame.locator('.importfile')).toBeEnabled()
  return frame
}
async function withGrants (page: Page, action: () => Promise<void>) {
  let active = true
  const granting = (async () => {
    while (active) {
      const remember = page.locator('#remember')
      if (await remember.isVisible() && !await remember.isChecked()) await remember.check()
      const ok = page.locator('#modal-footer-ok')
      if (await ok.isVisible()) await ok.click()
      await page.waitForTimeout(150)
    }
  })()
  try { await action() } finally { active = false; await granting }
}
async function file (page: Page, workspace: string, name: string) {
  return page.evaluate(({ workspace, name }) => {
    try { return String((window as any).remixFileSystem.readFileSync(`/.workspaces/${workspace}/${name}`, 'utf8')) } catch { return null }
  }, { workspace, name })
}
async function durableReload (page: Page) {
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.locator('#workspacesSelect').waitFor()
}
for (const roundTrip of [false, true]) {
  test(`ZIP restore keeps its generation when the user ${roundTrip ? 'switches away and back' : 'switches to another workspace'} during decoding`, { tag: '@gate' }, async ({ page }) => {
    // Only pause delivery of a real decoded ZIP entry. The deployed decoder,
    // bridge, permissions, workspace switch and persistent writes remain real.
    await page.addInitScript(() => {
      if (!location.pathname.includes('/restorebackupzip/')) return
      Object.defineProperty(window, 'TronIDEBackupRestore', { configurable: true, set (api) {
        delete (window as any).TronIDEBackupRestore
        ;(window as any).TronIDEBackupRestore = api
        const start = api.start
        api.start = options => {
          let reads = 0
          return start({ ...options, readContent: async entry => {
            const content = await options.readContent(entry)
            if (++reads === 2) {
              ;(window as any).__restoreWaiting = true
              await new Promise(resolve => { (window as any).__releaseRestore = resolve })
            }
            return content
          } })
        }
      } })
    })
    const frame = await prepare(page)
    const runtime = page.frames().find(frame => frame.url().includes('/restorebackupzip/'))!
    await withGrants(page, async () => {
      await frame.locator('.importfile').click()
      await expect.poll(() => runtime.evaluate(() => (window as any).__restoreWaiting === true)).toBe(true)
    })
    await expect(frame.locator('#log-entry')).toContainText('imported first.txt')
    await page.locator('#workspacesSelect').selectOption('default_workspace')
    await expect(page.locator('#workspacesSelect')).toHaveValue('default_workspace')
    if (roundTrip) {
      await page.locator('#workspacesSelect').selectOption('RestoreBound')
      await expect(page.locator('#workspacesSelect')).toHaveValue('RestoreBound')
    }
    await withGrants(page, async () => {
      await runtime.evaluate(() => (window as any).__releaseRestore())
      await expect(frame.locator('#restore-status')).toContainText('Restore incomplete: 1 entries imported, 2 failed.')
    })
    expect(await file(page, 'default_workspace', 'second.txt')).toBe('KEEP EXISTING\n')
    expect(await file(page, 'RestoreBound', 'first.txt')).toBe('FIRST\n')
    expect(await file(page, 'RestoreBound', 'second.txt')).toBeNull()
    expect(await page.evaluate(() => (window as any).remixFileSystem.existsSync('/.workspaces/RestoreBound/empty'))).toBe(false)
    await expect(frame.locator('.importfile')).toBeEnabled()
    // Retry is a fresh collision-safe workspace, not a claim that the partial
    // result rolled back. It must acquire a new context and restore all entries.
    await withGrants(page, async () => {
      await frame.locator('.importfile').click()
      await expect(frame.locator('#restore-status')).toContainText('Restore completed into RestoreBound1: 3 entries imported.')
    })
    await durableReload(page)
    expect(await file(page, 'RestoreBound1', 'first.txt')).toBe('FIRST\n')
    expect(await file(page, 'RestoreBound1', 'second.txt')).toBe('SECOND\n')
    expect(await page.evaluate(() => (window as any).remixFileSystem.readdirSync('/.workspaces/RestoreBound1/empty'))).toEqual([])
    // Only the active workspace is hydrated after reload. Select the original
    // through the public control before asserting its saved bytes; a raw read
    // of an inactive mirror is a NOT_LOADED error, not evidence of deletion.
    await page.locator('#workspacesSelect').selectOption('default_workspace')
    await expect.poll(() => file(page, 'default_workspace', 'second.txt')).toBe('KEEP EXISTING\n')
  })
}

test('late ZIP write approval cannot redirect a restore after a background workspace change', { tag: '@gate' }, async ({ page }) => {
  const frame = await prepare(page)
  await frame.locator('.importfile').click()
  const permission = page.locator('[data-id="permissionHandlerMessage"]')
  for (let i = 0; i < 10; i++) {
    await expect(permission).toBeVisible()
    const text = await permission.textContent() || ''
    if (text.includes('"writeFile"')) break
    const remember = page.locator('#remember')
    if (!await remember.isChecked()) await remember.check()
    await page.locator('#modal-footer-ok').click()
    await expect.poll(() => permission.allTextContents()).not.toContain(text)
  }
  await expect(permission).toContainText('"writeFile"')
  await expect(page.locator('#workspacesSelect')).toHaveValue('RestoreBound')
  // A permission modal prevents pointer navigation. Dispatch the actual select
  // control's change to model another IDE action changing context while the
  // real permission Promise is pending; this is an injected concurrency case.
  await page.locator('#workspacesSelect').selectOption('default_workspace')
  await expect(page.locator('#workspacesSelect')).toHaveValue('default_workspace')
  await withGrants(page, async () => {
    await expect(frame.locator('#restore-status')).toContainText('Restore incomplete: 0 entries imported, 3 failed.')
  })
  expect(await file(page, 'RestoreBound', 'first.txt')).toBeNull()
  expect(await file(page, 'RestoreBound', 'second.txt')).toBeNull()
  expect(await file(page, 'default_workspace', 'first.txt')).toBeNull()
  expect(await file(page, 'default_workspace', 'second.txt')).toBe('KEEP EXISTING\n')
  await durableReload(page)
  expect(await file(page, 'default_workspace', 'second.txt')).toBe('KEEP EXISTING\n')
})
