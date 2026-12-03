import { test, expect, Page } from '@playwright/test'
import { dismissWelcomeModal, ensureFilePanel, ensureSidePanel, getEditorText } from './helpers'

// Ordinary configured workflows in fresh contexts, never a user's profile.
// Failure probes affect only owned synthetic files / real worker transport.
test.setTimeout(150_000)
const selectAll = process.platform === 'darwin' ? 'Meta+A' : 'Control+A'
async function ready (page: Page) {
  await page.addInitScript(() => localStorage.setItem('usageIntroductionModalOpened', 'true'))
  await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
  await page.goto('/#version=builtin', { waitUntil: 'domcontentloaded' })
  await dismissWelcomeModal(page)
  await page.locator('[data-id=landingWorkspaceStatus]').waitFor({ state: 'attached', timeout: 30_000 })
}
async function workspace (page: Page, name: string) {
  await ensureFilePanel(page)
  await page.locator('[data-id=workspaceCreate]').click()
  await page.locator('#workspaceCreateName').fill(name)
  await page.locator('#wsTemplateSelect').selectOption('empty')
  await page.locator('[data-id=workspacesModalDialog-modal-footer-ok-react]').click()
  await expect(page.locator('#workspacesSelect')).toHaveValue(name)
}
async function upload (page: Page, files: Record<string, string>) {
  await page.locator('[data-id=fileExplorerFileUpload]').setInputFiles(Object.entries(files).map(([name, text]) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(text) })))
  for (const name of Object.keys(files)) await expect(page.locator(`[data-id="treeViewLitreeViewItem${name}"]`)).toBeVisible()
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
}
async function openFile (page: Page, name: string) {
  await ensureFilePanel(page)
  await page.locator(`[data-id="treeViewLitreeViewItem${name}"]`).click()
  await expect(page.getByRole('textbox', { name: 'Code editor: ' + name, exact: true })).toBeVisible()
}
async function compile (page: Page) {
  await ensureSidePanel(page, 'solidity', '#compileTabView')
  await expect(page.locator('[aria-label="compiler is loading"]')).toHaveCount(0, { timeout: 60_000 })
  await expect(page.locator('[data-id=compilerContainerCompileBtn]')).toBeEnabled({ timeout: 60_000 })
  await page.locator('[data-id=compilerContainerCompileBtn]').click()
}
const source = (name: string) => `// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20; contract ${name} {}`
async function holdCompile (page: Page) {
  await page.evaluate(() => {
    const w = window as any
    const original = Worker.prototype.postMessage
    w.__heldCompile = []
    w.__releaseCompile = false
    Worker.prototype.postMessage = function (data, ...rest) {
      if (data?.cmd === 'compile' && !w.__releaseCompile) { w.__heldCompile.push({ worker: this, data, rest }); return }
      return original.call(this, data, ...rest)
    }
    w.__resumeCompile = async () => {
      w.__releaseCompile = true
      await Promise.all(w.__heldCompile.map(item => new Promise<void>(resolve => {
        const completed = (event: MessageEvent) => {
          if (event.data?.cmd !== 'compiled' || event.data.job !== item.data.job) return
          item.worker.removeEventListener('message', completed)
          resolve()
        }
        item.worker.addEventListener('message', completed)
        original.call(item.worker, item.data, ...item.rest)
      })))
    }
  })
}

test('QA30 core: compiler diagnostic clicks honor full ASCII and Unicode columns', { tag: '@gate' }, async ({ page }) => {
  await ready(page); await workspace(page, 'diagnostic-columns')
  const prefix = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\ncontract Diagnostic { function f() public pure returns(uint) {\n'
  await upload(page, { 'Diagnostic.sol': prefix + 'missing;\nreturn 1; } }' }); await openFile(page, 'Diagnostic.sol')
  for (const comment of ['', '/*ASCII*/ ', '/*中文🌐*/ ']) {
    const value = prefix + comment + 'missing;\nreturn 1; } }'
    const input = page.getByRole('textbox', { name: 'Code editor: Diagnostic.sol', exact: true })
    await input.press(selectAll); await input.fill(value)
    expect(await getEditorText(page)).toBe(value)
    await compile(page)
    const diagnostic = page.locator('[data-id=compiledErrors] .sol').filter({ hasText: 'Undeclared identifier' })
    await expect(diagnostic).toContainText(comment + 'missing;', { timeout: 30_000 })
    await diagnostic.locator('pre').click()
    const result = await page.evaluate(() => {
      const editor = (document.getElementById('input') as any).editor
      return { cursor: editor.getCursorPosition(), annotations: editor.session.getAnnotations() }
    })
    expect(result.cursor).toEqual({ row: 3, column: comment.length })
    expect(result.annotations.find(item => item.type === 'error')?.column).toBe(comment.length)
  }
})

test('QA30 core: a late compiler result cannot write artifacts into another workspace', { tag: '@gate' }, async ({ page }) => {
  await ready(page); await workspace(page, 'compile-target-b'); await upload(page, { 'Source.sol': source('Beta') })
  await workspace(page, 'compile-source-a'); await upload(page, { 'Source.sol': source('Alpha') }); await openFile(page, 'Source.sol')
  await holdCompile(page); await compile(page)
  await expect.poll(() => page.evaluate(() => (window as any).__heldCompile.length)).toBe(1)
  await ensureFilePanel(page); await page.locator('#workspacesSelect').selectOption('compile-target-b')
  await expect(page.locator('#workspacesSelect')).toHaveValue('compile-target-b')
  await page.evaluate(() => (window as any).__resumeCompile())
  await ensureSidePanel(page, 'solidity', '#compileTabView')
  // __resumeCompile awaited the actual Worker terminal event, not a mock.
  await expect(page.locator('[data-id=compiledContracts] option')).toHaveCount(0)
  expect(await page.evaluate(() => (window as any).remixFileSystem.existsSync('/.workspaces/compile-target-b/artifacts/Alpha.json'))).toBe(false)
  await openFile(page, 'Source.sol'); await compile(page)
  await expect(page.locator('[data-id=compiledContracts]')).toContainText('Beta', { timeout: 30_000 })
})

test('QA30 core: switching files retains a pending compile, closing the last file invalidates it', async ({ page }) => {
  await ready(page); await workspace(page, 'compile-files'); await upload(page, { 'A.sol': source('Alpha'), 'B.sol': source('Beta') }); await openFile(page, 'A.sol')
  await holdCompile(page); await compile(page)
  await expect.poll(() => page.evaluate(() => (window as any).__heldCompile.length)).toBe(1)
  await openFile(page, 'B.sol'); await page.evaluate(() => (window as any).__resumeCompile())
  await ensureSidePanel(page, 'solidity', '#compileTabView')
  await expect(page.locator('[data-id=compiledContracts]')).toContainText('Alpha', { timeout: 30_000 })
  await holdCompile(page); await compile(page)
  await expect.poll(() => page.evaluate(() => (window as any).__heldCompile.length)).toBe(1)
  await page.locator('remix-tab[id$="A.sol"]').hover()
  await page.getByRole('button', { name: 'Close A.sol', exact: true }).click()
  await page.locator('remix-tab[id$="B.sol"]').hover()
  await page.getByRole('button', { name: 'Close B.sol', exact: true }).click()
  await page.evaluate(() => (window as any).__resumeCompile())
  await expect(page.locator('[data-id=compiledContracts] option')).toHaveCount(0)
})

test('QA30 core: Delete reports rejected removal and recovers without losing the file', { tag: '@gate' }, async ({ page }) => {
  await ready(page); await workspace(page, 'delete-recovery'); await upload(page, { 'keep.txt': 'KEEP' })
  await page.evaluate(() => {
    const w = window as any; const original = w.remixFileSystem.unlinkSync
    w.__restoreDelete = () => { w.remixFileSystem.unlinkSync = original }
    w.__deleteFaults = 0
    w.remixFileSystem.unlinkSync = function (path, ...rest) {
      if (String(path).replace(/^\/+/, '') === '.workspaces/delete-recovery/keep.txt') {
        w.__deleteFaults++; throw Object.assign(new Error('Synthetic filesystem EIO'), { code: 'EIO' })
      }
      return original.call(this, path, ...rest)
    }
  })
  const remove = async () => {
    await page.locator('[data-id="treeViewLitreeViewItemkeep.txt"]').click({ button: 'right' })
    await page.locator('#menuitemdelete').click()
    await page.locator('[data-id$="ModalDialogContainer-react"]').filter({ hasText: 'Are you sure you want to delete' }).locator('.modal-ok').click()
  }
  await remove()
  await expect(page.locator('body')).toContainText('Failed to remove file keep.txt.')
  const failed = await page.evaluate(() => ({ faults: (window as any).__deleteFaults, content: String((window as any).remixFileSystem.readFileSync('/.workspaces/delete-recovery/keep.txt', 'utf8')) }))
  expect(failed).toEqual({ faults: 1, content: 'KEEP' })
  await page.evaluate(() => (window as any).__restoreDelete()); await remove()
  await expect(page.locator('[data-id="treeViewLitreeViewItemkeep.txt"]')).toHaveCount(0)
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  await page.reload({ waitUntil: 'domcontentloaded' }); await page.locator('#workspacesSelect').waitFor()
  expect(await page.evaluate(() => (window as any).remixFileSystem.existsSync('/.workspaces/delete-recovery/keep.txt'))).toBe(false)
})
