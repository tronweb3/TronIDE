import { test, expect, Page } from '@playwright/test'
import { gotoHome, ensureFilePanel, blockCompilerSources, getEditorText, setEditorText, readSavedFile } from './helpers'
test.use({ video: 'off' })
const id = (value: string) => `[data-id="${value}"]`
async function createWorkspace (page: Page, name: string) {
  await ensureFilePanel(page)
  await page.locator(id('workspaceCreate')).click()
  await page.locator(id('modalDialogCustomPromptTextCreate')).fill(name)
  await page.locator(id('modalDialogCustomSelectTemplate')).selectOption('empty')
  await page.locator(id('workspacesModalDialog-modal-footer-ok-react')).click()
  await expect(page.locator(id('workspacesSelect'))).toHaveValue(name)
}
async function upload (page: Page, value: string) {
  await page.locator(id('fileExplorerFileUpload')).setInputFiles([{ name: 'same.txt', mimeType: 'text/plain', buffer: Buffer.from(value) }, { name: 'other.txt', mimeType: 'text/plain', buffer: Buffer.from('OTHER') }])
}
async function open (page: Page, file: string) {
  await ensureFilePanel(page); await page.locator(id('treeViewLitreeViewItem' + file)).click()
}
async function undoEdit (page: Page, key: string) {
  // Ace records edits on a zero-delay timer. Flush that record before testing
  // keyboard Undo; do not wait for autosave or change the ownership race.
  if (key !== 'Backspace') await page.evaluate(() => (document.getElementById('input') as any).editor.session.markUndoGroup())
  await page.locator('#input textarea').press(key)
}
async function readWorkspaceFile (page: Page, workspace: string, file: string): Promise<string> {
  // Reload hydrates only the selected workspace. Read the inactive workspace
  // through the async provider, after the ownership observation window ends.
  return page.evaluate(({ workspace, file }) => new Promise<string>((resolve, reject) => {
    (window as any).remixFileSystem.readFile(`.workspaces/${workspace}/${file}`, 'utf8', (error: Error | null, value: string) => error ? reject(error) : resolve(value))
  }), { workspace, file })
}
async function saveReviewDraft (page: Page) {
  await open(page, 'same.txt')
  const toggle = page.locator(id('aiReviewModeToggle'))
  if (!await toggle.isVisible()) await page.locator('.ai-topset-wrapper .ant-collapse-header').click()
  await setEditorText(page, 'A REVIEW DRAFT')
  await toggle.check()
  await open(page, 'other.txt')
  await toggle.click() // Leaving Review is asynchronous; do not assert checkbox synchronously.
  await expect(page.locator(id('aiReviewModeStatus'))).toContainText('Disabled:')
  await expect.poll(() => readSavedFile(page, 'same.txt')).toBe('A REVIEW DRAFT')
}
async function gitPanel (page: Page) {
  await page.locator('#icon-panel div[plugin="gitPanel"]').click()
  await expect(page.locator(id('gitPanel'))).toBeVisible()
}
async function commit (page: Page, message: string) {
  await page.locator(id('gitStageAll')).click()
  await expect(page.locator(id('gitCommit'))).toBeEnabled()
  await page.locator(id('gitCommitMessage')).fill(message)
  await page.locator(id('gitCommit')).click()
  await expect(page.locator(id('gitLogEntry')).filter({ hasText: message })).toBeVisible()
}

test('QA217 Review-saved inactive session never overwrites the same path in another workspace', { tag: '@gate' }, async ({ page }) => {
  await blockCompilerSources(page); await gotoHome(page)
  await createWorkspace(page, 'qa217-B'); await upload(page, 'B SAVED')
  await createWorkspace(page, 'qa217-A'); await upload(page, 'A SAVED')
  await saveReviewDraft(page)
  await page.locator(id('workspacesSelect')).selectOption('qa217-B')
  await open(page, 'same.txt'); expect(await getEditorText(page)).toBe('B SAVED')
  await open(page, 'other.txt'); expect(await readSavedFile(page, 'same.txt')).toBe('B SAVED')
  await page.reload(); await expect.poll(() => readSavedFile(page, 'same.txt')).toBe('B SAVED')
  // Reload restores this selected panel before its file tree finishes mounting;
  // clicking its icon during that gap would collapse the restored panel.
  await expect(page.locator(id('filePanelFileExplorerTree'))).toBeVisible()
  await page.locator(id('workspacesSelect')).selectOption('qa217-A')
  // selectOption dispatches the change before the async workspace transition
  // commits. The controlled select still points at B while aria-busy is true.
  await expect(page.locator(id('workspacesSelect'))).toHaveValue('qa217-A')
  await expect(page.locator(id('workspacesSelect'))).toBeEnabled()
  expect(await readSavedFile(page, 'same.txt')).toBe('A REVIEW DRAFT')
  expect(await page.evaluate(() => ({
    a: (window as any).remixFileSystem.readFileSync('.workspaces/qa217-A/same.txt', 'utf8'),
    b: (window as any).remixFileSystem.readFileSync('.workspaces/qa217-B/same.txt', 'utf8')
  }))).toEqual({ a: 'A REVIEW DRAFT', b: 'B SAVED' })
})

test('QA217 Review-saved inactive session never undoes a real Git branch checkout', { tag: '@gate' }, async ({ page }) => {
  test.setTimeout(120000)
  await blockCompilerSources(page); await gotoHome(page)
  await createWorkspace(page, 'qa217-git'); await upload(page, 'MAIN SAVED')
  await gitPanel(page)
  const init = page.locator(id('gitInit')); if (await init.isVisible()) await init.click()
  await commit(page, 'qa217 main baseline')
  await page.locator(id('gitNewBranch')).click()
  await page.locator(id('modalDialogCustomPromptText')).fill('qa217-feature')
  await page.locator('#modal-footer-ok').click()
  await expect(page.locator(id('gitBranchSelect'))).toHaveValue('qa217-feature')
  await open(page, 'same.txt'); await setEditorText(page, 'FEATURE SAVED'); await page.keyboard.press('Control+S')
  await expect.poll(() => readSavedFile(page, 'same.txt')).toBe('FEATURE SAVED')
  await gitPanel(page); await commit(page, 'qa217 feature bytes')
  await page.locator(id('gitBranchSelect')).selectOption('main')
  await expect.poll(() => readSavedFile(page, 'same.txt')).toBe('MAIN SAVED')
  await saveReviewDraft(page)
  await gitPanel(page); await commit(page, 'qa217 review draft')
  await page.locator(id('gitBranchSelect')).selectOption('qa217-feature')
  await expect.poll(() => readSavedFile(page, 'same.txt')).toBe('FEATURE SAVED')
  await open(page, 'same.txt'); expect(await getEditorText(page)).toBe('FEATURE SAVED')
  await open(page, 'other.txt'); expect(await readSavedFile(page, 'same.txt')).toBe('FEATURE SAVED')
  await page.reload(); await expect.poll(() => readSavedFile(page, 'same.txt')).toBe('FEATURE SAVED')
})

for (const undo of ['Backspace', process.platform === 'darwin' ? 'Meta+Z' : 'Control+Z']) {
  test(`QA217 edit then ${undo} before Review cannot retain A's clean session in B`, { tag: '@gate' }, async ({ page }) => {
    await blockCompilerSources(page); await gotoHome(page)
    await createWorkspace(page, 'qa217-B'); await upload(page, 'B SAVED')
    await createWorkspace(page, 'qa217-A'); await upload(page, 'A SAVED')
    await open(page, 'same.txt')
    const toggle = page.locator(id('aiReviewModeToggle'))
    if (!await toggle.isVisible()) await page.locator('.ai-topset-wrapper .ant-collapse-header').click()
    const input = page.locator('#input textarea')
    await page.locator('#input .ace_content').click(); await input.press('End'); await input.press('X'); await undoEdit(page, undo)
    expect(await getEditorText(page)).toBe('A SAVED')
    await toggle.check()
    await page.locator(id('workspacesSelect')).selectOption('qa217-B')
    await expect(page.locator(id('workspacesSelect'))).toHaveValue('qa217-B')
    await expect(page.locator(id('workspacesSelect'))).toBeEnabled()
    await open(page, 'same.txt'); expect(await getEditorText(page)).toBe('B SAVED')
    await toggle.uncheck(); await expect(page.locator(id('aiReviewModeStatus'))).toContainText('Disabled:')
    await page.keyboard.press('Control+S'); await open(page, 'other.txt')
    expect(await readSavedFile(page, 'same.txt')).toBe('B SAVED')
    await page.reload(); await expect.poll(() => readSavedFile(page, 'same.txt')).toBe('B SAVED')
    expect(await readWorkspaceFile(page, 'qa217-A', 'same.txt')).toBe('A SAVED')
  })
}

for (const scenario of ['review-close', 'normal-close', 'review-open']) {
  test(`QA217 closed clean session ownership: ${scenario}`, { tag: '@gate' }, async ({ page }) => {
    await blockCompilerSources(page); await gotoHome(page)
    await createWorkspace(page, 'qa217-B'); await upload(page, 'B SAVED')
    await createWorkspace(page, 'qa217-A'); await upload(page, 'A SAVED')
    await open(page, 'other.txt'); await open(page, 'same.txt')
    await page.waitForTimeout(6000) // Establish the QA baseline before the edit/undo race.
    const toggle = page.locator(id('aiReviewModeToggle'))
    if (!await toggle.isVisible()) await page.locator('.ai-topset-wrapper .ant-collapse-header').click()
    const input = page.locator('#input textarea')
    await page.locator('#input .ace_content').click()
    await input.press('End'); await input.press('X')
    await undoEdit(page, process.platform === 'darwin' ? 'Meta+Z' : 'Control+Z')
    expect(await getEditorText(page)).toBe('A SAVED')
    if (scenario !== 'normal-close') await toggle.check()
    if (scenario !== 'review-open') {
      await page.locator('remix-tab[id="qa217-A/same.txt"] .close').click()
      await expect(page.locator('remix-tab[id="qa217-A/same.txt"]')).toHaveCount(0)
    }
    await page.locator(id('workspacesSelect')).selectOption('qa217-B')
    await expect(page.locator(id('workspacesSelect'))).toHaveValue('qa217-B')
    await expect(page.locator(id('workspacesSelect'))).toBeEnabled()
    await open(page, 'same.txt'); expect(await getEditorText(page)).toBe('B SAVED')
    await open(page, 'other.txt')
    await page.waitForTimeout(6000) // Let a stale autosave fire; waiting for idle would hide the bug.
    expect(await readSavedFile(page, 'same.txt')).toBe('B SAVED')
    await page.reload(); await expect.poll(() => readSavedFile(page, 'same.txt')).toBe('B SAVED')
    expect(await readWorkspaceFile(page, 'qa217-A', 'same.txt')).toBe('A SAVED')
  })
}
