import { test, expect, Page } from '@playwright/test'
import { blockCompilerSources, gotoHome, ensureFilePanel, getEditorText } from './helpers'
import fs from 'node:fs'
const JSZip = require('jszip')
const target = 'qa221-cold'
const source = 'default_workspace'
const root = '/.workspaces/' + target

test.setTimeout(120000)
async function setup (page: Page) {
  await blockCompilerSources(page)
  await gotoHome(page)
  await page.locator('[data-id="headerWorkspaceDropdown"]').click()
  await page.locator('[data-id="headerCreateWorkspace"]').click()
  await page.locator('#workspaceCreateName').fill(target)
  await page.locator('#wsTemplateSelect').selectOption('empty')
  await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
  await expect(page.locator('#workspacesSelect')).toHaveValue(target)
  // Data-only fixture writes use the actual BrowserFS/IndexedDB queue. The
  // operations under test below use the public selector, ZIP, rename and delete UI.
  await page.evaluate(async ({ root, source }) => {
    const w = window as any; const bfs = w.remixFileSystem
    for (const dir of ['empty', '.git', '.git/objects', '.deps']) bfs.mkdirSync(root + '/' + dir)
    for (const [name, content] of Object.entries({ 'lazy.txt': 'COLD TEXT\n', '.git/objects/synthetic': 'GIT BYTES', '.deps/source.sol': '// DEPENDENCY\n' })) bfs.writeFileSync(root + '/' + name, content)
    bfs.writeFileSync(root + '/bytes.bin', w.BrowserFS.BFSRequire('buffer').Buffer.from([0, 128, 255]))
    bfs.writeFileSync('/.workspaces/' + source + '/source.txt', 'SOURCE SAVED\n')
    await w.tronideWorkspaceStorage.whenIdle()
  }, { root, source })
  await page.locator('#workspacesSelect').selectOption(source)
  await expect(page.locator('[data-id="headerWorkspaceDropdown"]')).toContainText(source)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.locator('[data-id="headerWorkspaceDropdown"]').waitFor()
  await ensureFilePanel(page)
  expect(await page.evaluate(target => (window as any).remixFileSystem.getRootFS().workspaceLoader.isWorkspaceReady(target), target)).toBe(false)
}
async function openSource (page: Page) {
  await page.locator('[data-id="treeViewLitreeViewItemsource.txt"]').click()
  await expect.poll(() => getEditorText(page)).toBe('SOURCE SAVED\n')
}
async function bytes (page: Page, file: string) {
  return page.evaluate(file => Array.from((window as any).remixFileSystem.readFileSync(file)), file)
}

test('QA221 #9 @gate: cold selection, ZIP, rename, reload and delete preserve exact data and load fallback on demand', async ({ page }, info) => {
  await setup(page)
  await page.locator('#workspacesSelect').selectOption(target)
  await expect(page.locator('[data-id="headerWorkspaceDropdown"]')).toContainText(target)
  await page.locator('[data-id="treeViewLitreeViewItemlazy.txt"]').click()
  await expect.poll(() => getEditorText(page)).toBe('COLD TEXT\n')
  const pending = page.waitForEvent('download')
  await page.locator('[data-id="headerWorkspaceDropdown"]').click()
  await page.locator('[data-id="headerBackupWorkspace"]').click()
  const archive = info.outputPath('cold-workspace.zip')
  await (await pending).saveAs(archive)
  const zip = await JSZip.loadAsync(fs.readFileSync(archive), { checkCRC32: true })
  expect(Array.from(await zip.file('.workspaces/' + target + '/bytes.bin').async('uint8array'))).toEqual([0, 128, 255])
  expect(await zip.file('.workspaces/' + target + '/.git/objects/synthetic').async('string')).toBe('GIT BYTES')
  expect(await zip.file('.workspaces/' + target + '/.deps/source.sol').async('string')).toBe('// DEPENDENCY\n')
  expect(zip.files['.workspaces/' + target + '/empty/'].dir).toBe(true)
  await page.locator('[data-id="workspaceRename"]').click()
  await page.locator('#workspaceRenameName').fill('qa221-renamed')
  await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
  await expect(page.locator('#workspacesSelect')).toHaveValue('qa221-renamed')
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.locator('[data-id="headerWorkspaceDropdown"]').waitFor()
  expect(await bytes(page, '/.workspaces/qa221-renamed/bytes.bin')).toEqual([0, 128, 255])
  expect(await page.evaluate(source => (window as any).remixFileSystem.getRootFS().workspaceLoader.isWorkspaceReady(source), source)).toBe(false)
  await ensureFilePanel(page)
  await page.locator('[data-id="workspaceDelete"]').click()
  await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
  await expect(page.locator('[data-id="headerWorkspaceDropdown"]')).toContainText(source)
  await openSource(page)
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.locator('[data-id="headerWorkspaceDropdown"]').waitFor()
  expect(await page.evaluate(() => (window as any).remixFileSystem.existsSync('/.workspaces/qa221-renamed'))).toBe(false)
  expect(Buffer.from(await bytes(page, '/.workspaces/' + source + '/source.txt')).toString()).toBe('SOURCE SAVED\n')
})

test('QA221 #9 @gate: a failed cold read retains unsaved source input and a retry switches only after loading', async ({ page }) => {
  await setup(page); await openSource(page)
  await page.evaluate(() => {
    const w = window as any; const backend = w.remixFileSystem.getRootFS()._async
    const original = backend.readFile.bind(backend)
    w.qa221RestoreRead = () => { backend.readFile = original }
    backend.readFile = (name: string, ...args: any[]) => name.endsWith('/bytes.bin') ? args.at(-1)(new Error('Synthetic workspace read failed')) : original(name, ...args)
  })
  await page.locator('#input textarea').pressSequentially('UNSAVED_BEFORE_LOAD_')
  const draft = await getEditorText(page)
  await page.locator('#workspacesSelect').selectOption(target)
  await expect(page.getByText('Synthetic workspace read failed', { exact: true })).toBeVisible()
  await expect(page.locator('[data-id="headerWorkspaceDropdown"]')).toContainText(source)
  expect(await getEditorText(page)).toBe(draft)
  expect(await page.evaluate(target => (window as any).remixFileSystem.getRootFS().workspaceLoader.isWorkspaceReady(target), target)).toBe(false)
  await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
  await page.evaluate(() => (window as any).qa221RestoreRead())
  await page.locator('#workspacesSelect').selectOption(target)
  await expect(page.locator('[data-id="headerWorkspaceDropdown"]')).toContainText(target)
  expect(await bytes(page, root + '/bytes.bin')).toEqual([0, 128, 255])
  await page.locator('#workspacesSelect').selectOption(source)
  await expect.poll(() => getEditorText(page)).toBe(draft)
  expect(Buffer.from(await bytes(page, '/.workspaces/' + source + '/source.txt')).toString()).toBe(draft)
})

test('QA221 #9 @gate: loading keeps the source editable and saves input typed during the wait before switching', async ({ page }) => {
  await setup(page); await openSource(page)
  await page.evaluate(() => {
    const w = window as any; const backend = w.remixFileSystem.getRootFS()._async
    const original = backend.readFile.bind(backend)
    backend.readFile = (name: string, ...args: any[]) => {
      if (name.endsWith('/bytes.bin')) w.qa221FinishRead = () => { backend.readFile = original; original(name, ...args) }
      else original(name, ...args)
    }
  })
  await page.locator('#workspacesSelect').selectOption(target)
  await expect.poll(() => page.evaluate(() => typeof (window as any).qa221FinishRead)).toBe('function')
  await expect(page.locator('#workspacesSelect')).toBeDisabled()
  await expect(page.locator('[data-id="headerWorkspaceDropdown"]')).toContainText(source)
  await page.locator('#input textarea').pressSequentially('TYPED_DURING_LOAD_')
  const draft = await getEditorText(page)
  await page.evaluate(() => (window as any).qa221FinishRead())
  await expect(page.locator('[data-id="headerWorkspaceDropdown"]')).toContainText(target)
  expect(Buffer.from(await bytes(page, '/.workspaces/' + source + '/source.txt')).toString()).toBe(draft)
  expect(await bytes(page, root + '/bytes.bin')).toEqual([0, 128, 255])
})
