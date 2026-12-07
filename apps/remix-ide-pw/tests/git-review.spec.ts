import { test, expect, Page } from '@playwright/test'
import { gotoHome, ensureSidePanel, createFile, setEditorText, ensureFilePanel, blockCompilerSources } from './helpers'

const openGit = async (page: Page) => {
  await ensureSidePanel(page, 'gitPanel', '[data-id="gitPanel"]')
  const init = page.locator('[data-id="gitInit"]')
  if (await init.isVisible()) await init.click()
  await expect(page.locator('[data-id="gitStageAll"]')).toBeVisible()
}
const row = (page: Page, name: string, staged = false) => page.locator('[data-id="gitFileRow"]').filter({ hasText: name }).filter({ has: page.locator(`[data-id="${staged ? 'gitUnstageFile' : 'gitStageFile'}"]`) })
async function seed (page: Page, files: Record<string, string>) {
  await page.evaluate(files => {
    const fs = (window as any).remixFileSystem
    const ws = (document.querySelector('select[data-id="workspacesSelect"]') as HTMLSelectElement).value
    for (const [file, text] of Object.entries(files)) {
      const full = `.workspaces/${ws}/${file}`
      const parts = full.split('/')
      for (let i = 1; i < parts.length; i++) { try { fs.mkdirSync(parts.slice(0, i).join('/')) } catch {} }
      fs.writeFileSync(full, text)
    }
  }, files)
  // Direct fixture writes do not emit File Manager events. Re-enter Git to
  // request the same live status refresh used after external/plugin changes.
  await ensureFilePanel(page)
  await openGit(page)
}
async function commit (page: Page, message: string) {
  await page.locator('[data-id="gitStageAll"]').click()
  await expect(page.locator('[data-id="gitUnstageAll"]')).toBeVisible()
  await page.locator('[data-id="gitCommitMessage"]').fill(message)
  await page.locator('[data-id="gitCommit"]').click()
  await expect(page.locator('[data-id="gitLogEntry"]').first()).toContainText(message)
}

test.beforeEach(async ({ page }) => { await blockCompilerSources(page); await gotoHome(page) })

test('GIT-01: creating a workspace with an active unsaved editor does not copy its file', { tag: '@gate' }, async ({ page }) => {
  await createFile(page, 'source-only.txt')
  await setEditorText(page, 'Keep this in the source workspace only.\n')
  const source = await page.locator('select[data-id="workspacesSelect"]').inputValue()
  await page.locator('[data-id="headerWorkspaceDropdown"]').click()
  await page.locator('[data-id="headerCreateWorkspace"]').click()
  await page.locator('input[data-id="modalDialogCustomPromptTextCreate"]').fill('git-isolation-target')
  await page.locator('select[data-id="modalDialogCustomSelectTemplate"]').selectOption('empty')
  await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
  await expect(page.locator('select[data-id="workspacesSelect"]')).toHaveValue('git-isolation-target')
  await expect.poll(() => page.evaluate(source => {
    const fs = (window as any).remixFileSystem
    return { target: fs.existsSync('.workspaces/git-isolation-target/source-only.txt'), source: fs.readFileSync(`.workspaces/${source}/source-only.txt`, 'utf8') }
  }, source)).toEqual({ target: false, source: 'Keep this in the source workspace only.\n' })
  await page.reload(); await gotoHome(page)
  expect(await page.evaluate(() => (window as any).remixFileSystem.existsSync('.workspaces/git-isolation-target/source-only.txt'))).toBe(false)
})

test('GIT-02/05/07: nested generated files stay out; review staged and unstaged bytes; unstage all preserves edits', { tag: '@gate' }, async ({ page }) => {
  const diffDialog = page.getByRole('dialog').filter({ has: page.locator('[data-id="gitDiffPreview"]') })
  const close = diffDialog.getByRole('button', { name: 'Close', exact: true })
  await openGit(page)
  await seed(page, { 'review.txt': 'base\n', 'contracts/artifacts/Storage.json': '{}', 'contracts/artifacts/Storage_metadata.json': '{}', 'src/artifacts.sol': 'source' })
  await commit(page, 'review baseline')
  await expect(page.locator('[data-id="gitGeneratedFiles"]')).toHaveJSProperty('open', false)
  await page.locator('[data-id="gitGeneratedFiles"] summary').click()
  await expect(row(page, 'contracts/artifacts/Storage.json')).toBeVisible()
  await expect(row(page, 'src/artifacts.sol')).toHaveCount(0)
  await seed(page, { 'review.txt': 'staged\n' })
  await row(page, 'review.txt').locator('[data-id="gitStageFile"]').click()
  await expect(row(page, 'review.txt', true)).toBeVisible()
  await seed(page, { 'review.txt': 'working\n' })
  await row(page, 'review.txt', true).locator('[data-id="gitReviewFile"]').click()
  await expect(page.locator('[data-id="gitDiffPreview"]')).toContainText('-base')
  await expect(page.locator('[data-id="gitDiffPreview"]')).toContainText('+staged')
  await expect(page.locator('[data-id="gitDiffPreview"]')).not.toContainText('+working')
  await close.click()
  await expect(diffDialog).toBeHidden()
  await row(page, 'review.txt').locator('[data-id="gitReviewFile"]').click()
  await expect(page.locator('[data-id="gitDiffPreview"]')).toContainText('-staged')
  await expect(page.locator('[data-id="gitDiffPreview"]')).toContainText('+working')
  // A second immediate pointer click is intentionally ignored during dialog handoff.
  // Activate the visible Close button with a distinct native keyboard gesture.
  await close.press('Enter')
  await expect(diffDialog).toBeHidden()
  await page.locator('[data-id="gitUnstageAll"]').click()
  await expect(page.locator('[data-id="gitUnstageFile"]')).toHaveCount(0)
  await row(page, 'review.txt').locator('[data-id="gitReviewFile"]').click()
  await expect(page.locator('[data-id="gitDiffPreview"]')).toContainText('-base')
  await expect(page.locator('[data-id="gitDiffPreview"]')).toContainText('+working')
})

test('GIT-03/04/06: history loads the thirteenth commit, details show full identity and errors stay visible', { tag: '@gate' }, async ({ page }) => {
  test.setTimeout(150_000)
  await openGit(page)
  for (let i = 1; i <= 13; i++) {
    await seed(page, { 'history.txt': `revision ${i}\n` })
    await commit(page, `history revision ${i}`)
  }
  await expect(page.locator('[data-id="gitLogEntry"]')).toHaveCount(12)
  await page.locator('[data-id="gitLoadMoreHistory"]').click()
  await expect(page.locator('[data-id="gitLogEntry"]')).toHaveCount(13)
  await expect(page.locator('[data-id="gitLoadMoreHistory"]')).toHaveCount(0)
  await page.locator('[data-id="gitLogEntry"]').last().click()
  await expect(page.locator('[data-id="gitCommitOid"]')).toHaveText(/^[0-9a-f]{40}$/)
  await expect(page.locator('[data-id="gitCommitDetails"]')).toContainText('TronIDE Test User')
  await expect(page.locator('[data-id="gitCommitDetails"]')).toContainText('A · history.txt')
  await page.locator('#modal-footer-ok').click()
  await page.locator('[data-id="gitCloneUrl"]').fill('not-a-url')
  await page.locator('[data-id="gitClone"]').click()
  await expect(page.locator('[data-id="gitStatus"]')).toBeInViewport()
  await expect(page.locator('[data-id="gitStatus"]')).toContainText(/GitHub|https/i)
})

test('GIT-08/09/10/11: remote editing is local, branch errors retain draft and force push names the target', { tag: '@gate' }, async ({ page }) => {
  await openGit(page)
  await commit(page, 'remote settings baseline')
  let networkCalls = 0
  await page.route('**/git/**', async route => { networkCalls++; await route.abort() })
  await page.locator('[data-id="gitAddRemoteUrl"]').fill('https://github.com/octocat/Hello-World.git')
  await page.locator('[data-id="gitAddRemote"]').click()
  await expect(page.locator('[data-id="gitStatus"]')).toContainText(/fetching branches failed/i)
  await expect(page.locator('[data-id="gitBranchSelect"] optgroup[label="Local branches"] option')).toHaveText(['main'])
  await page.locator('[data-id="gitEditRemote"]').click()
  await page.locator('#gitDialogInput').fill('not-a-url')
  await page.locator('#modal-footer-ok').click()
  await expect(page.locator('[data-id="gitDialogError"]')).not.toBeEmpty()
  await expect(page.locator('#gitDialogInput')).toHaveValue('not-a-url')
  const beforeEdit = networkCalls
  await page.locator('#gitDialogInput').fill('https://github.com/octocat/Spoon-Knife.git')
  await page.locator('#modal-footer-ok').click()
  await expect(page.locator('#modal-dialog')).toHaveCount(0)
  await expect(page.locator('[data-id="gitRemoteUrl"]')).toContainText('Spoon-Knife')
  expect(networkCalls).toBe(beforeEdit)
  await page.locator('[data-id="gitForcePush"]').click()
  await expect(page.locator('#modal-body-id')).toContainText('https://github.com/octocat/Spoon-Knife.git')
  await expect(page.locator('#modal-body-id')).toContainText('main')
  await expect(page.locator('#modal-footer-ok')).toHaveText('Force push')
  await page.locator('#modal-footer-cancel').click()
  expect(networkCalls).toBe(beforeEdit)
  await page.locator('[data-id="gitNewBranch"]').click()
  await page.locator('#gitDialogInput').fill('bad branch name')
  await page.locator('#modal-footer-ok').click()
  await expect(page.locator('[data-id="gitDialogError"]')).not.toBeEmpty()
  await expect(page.locator('#gitDialogInput')).toHaveValue('bad branch name')
  await page.locator('#gitDialogInput').fill('codex/review-fixture')
  await page.locator('#modal-footer-ok').click()
  await expect(page.locator('[data-id="gitBranchSelect"]')).toHaveValue('codex/review-fixture')
  await page.locator('[data-id="gitEditRemote"]').click()
  await page.locator('[data-id="gitRemoveRemote"]').click()
  await expect(page.locator('[data-id="gitAddRemoteUrl"]')).toBeVisible()
  await expect(page.locator('[data-id="gitLogEntry"]').first()).toContainText('remote settings baseline')
  expect(networkCalls).toBe(beforeEdit)
  await page.locator('#headerInterfaceLanguage').selectOption('zh-CN')
  await expect(page.locator('[data-id="gitBranchSelect"] optgroup').first()).toHaveAttribute('label', '本地分支')
  await page.locator('[data-id="gitLogEntry"]').first().click()
  await expect(page.locator('#modal-title-h6')).toHaveText('提交详情')
})

test('Git details chunk failure is visible and releases the busy state', { tag: '@gate' }, async ({ page }) => {
  await page.route('**/git-review-ui*.js', route => route.abort())
  await openGit(page)
  await page.locator('[data-id="gitReviewFile"]').first().click()
  await expect(page.locator('[data-id="gitStatus"]')).toContainText(/diff failed/i, { timeout: 20_000 })
  await expect(page.locator('[data-id="gitReviewFile"]').first()).toBeEnabled()
  await expect(page.locator('[data-id="gitStatus"]')).toBeInViewport()
  await expect(page.locator('[data-id="gitDiffPreview"]')).toHaveCount(0)
})
