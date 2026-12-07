import { expect, Page, Route, test } from '@playwright/test'
import { blockCompilerSources, createFile, gotoHome, readSavedFile, saveCurrentFile, seedGithubBffSession, setEditorText } from './helpers'

// All BFF calls are synthetic; no OAuth token, remote write or paid service.
const destination = 'https://github.com/fixture/repo/blob/main/note.txt'
const localPath = 'github/fixture/repo/note.txt'
const payload = (content: string | Buffer) => ({ type: 'file', encoding: 'base64', size: Buffer.byteLength(content), content: Buffer.from(content).toString('base64'), sha: 'fixture-sha' })
const reply = (route: Route, status: number, body: unknown) => route.fulfill({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,PUT,OPTIONS' }, body: JSON.stringify(body) })
async function ready (page: Page) {
  await blockCompilerSources(page)
  await page.addInitScript(() => localStorage.setItem('usageIntroductionModalOpened', 'true'))
  await gotoHome(page)
  await seedGithubBffSession(page)
  const advanced = page.locator('[data-id="landingAdvancedToolsToggle"]')
  if (await advanced.getAttribute('aria-expanded') !== 'true') await advanced.click()
}
async function importFile (page: Page, url = destination) {
  await page.locator('.homeIcon[role="button"]').click()
  await page.locator('[data-id="landingGithubTokenImport"]').click()
  await page.locator('#prompt_text').fill(url)
  await page.locator('#modal-footer-ok').click()
}
async function commitFile (page: Page) {
  await page.locator('.homeIcon[role="button"]').click()
  await page.locator('[data-id="landingGithubTokenCommit"]').click()
  await page.locator('#prompt_text').fill(destination)
  await page.locator('#modal-footer-ok').click()
}

test('GitHub slash branch URLs preserve ref and filename through actual import and commit callbacks', async ({ page }) => {
  const puts: any[] = []
  const text = '中文 ✓\n'
  await page.route('**/api/repos/**', route => {
    const request = route.request(); const url = new URL(request.url())
    if (request.method() === 'OPTIONS') return reply(route, 204, null)
    if (request.method() === 'PUT') { puts.push({ path: url.pathname, body: request.postDataJSON() }); return reply(route, 201, { commit: { sha: 'created' } }) }
    if (url.searchParams.get('ref') === 'refs/heads/codex' && url.pathname.includes('/contents/')) return reply(route, 404, { message: 'Not Found' })
    if (url.pathname.endsWith('/contents')) {
      const exists = !url.searchParams.has('ref') || url.searchParams.get('ref') === 'refs/heads/codex/qa'
      return reply(route, exists ? 200 : 404, exists ? [] : { message: 'Not Found' })
    }
    return reply(route, 200, payload(text))
  })
  await ready(page)
  const url = 'https://github.com/fixture/repo/blob/codex/qa/contracts/note.txt#L1'
  await importFile(page, url)
  await expect.poll(() => readSavedFile(page, 'github/fixture/repo/contracts/note.txt')).toBe(text)
  await page.locator('.homeIcon[role="button"]').click()
  await page.locator('[data-id="landingGithubTokenCommit"]').click()
  await page.locator('#prompt_text').fill(url)
  await page.locator('#modal-footer-ok').click()
  await expect.poll(() => puts.length).toBe(1)
  expect(puts[0]).toMatchObject({ path: expect.stringMatching(/\/contents\/contracts\/note.txt$/), body: { branch: 'codex/qa', sha: 'fixture-sha' } })
  expect(Buffer.from(puts[0].body.content, 'base64').toString()).toBe(text)
})

test('GitHub re-import preserves local edits on cancel and only replaces the confirmed version', async ({ page }) => {
  await page.route('**/api/repos/**', route => reply(route, route.request().method() === 'OPTIONS' ? 204 : 200, payload('remote version\n')))
  await ready(page)
  await importFile(page)
  await expect.poll(() => readSavedFile(page, localPath)).toBe('remote version\n')
  await setEditorText(page, 'local edit\n')
  await saveCurrentFile(page, localPath, 'local edit')
  await importFile(page)
  await expect(page.getByRole('dialog')).toContainText('Replace existing file?')
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  expect(await readSavedFile(page, localPath)).toBe('local edit\n')
  await importFile(page)
  await expect(page.getByRole('dialog')).toContainText(localPath)
  await page.getByRole('button', { name: 'Replace', exact: true }).click()
  await expect.poll(() => readSavedFile(page, localPath)).toBe('remote version\n')
  // Re-importing an already open file may leave Home selected. Edit only the
  // visible file tab, not the hidden Ace session behind Home.
  await page.getByRole('button', { name: 'note.txt', exact: true }).click()
  await setEditorText(page, 'reviewed version\n')
  await saveCurrentFile(page, localPath, 'reviewed version')
  await importFile(page)
  await expect(page.getByRole('dialog')).toContainText('Replace existing file?')
  // Deterministic concurrent writer, not a real user's data or a hidden UI action.
  await page.evaluate(({ path, content }) => {
    const ws = (document.querySelector('#workspacesSelect') as HTMLSelectElement).value
    ;(window as any).remixFileSystem.writeFileSync(`.workspaces/${ws}/${path}`, content)
  }, { path: localPath, content: 'later concurrent edit\n' })
  await page.getByRole('button', { name: 'Replace', exact: true }).click()
  await expect(page.getByText(/Import target changed after preview/)).toBeVisible()
  expect(await readSavedFile(page, localPath)).toBe('later concurrent edit\n')
})

test('GitHub rejects binary imports without writing and preserves UTF-8 BOM text', async ({ page }) => {
  let content: string | Buffer = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0xff])
  await page.route('**/api/repos/**', route => reply(route, route.request().method() === 'OPTIONS' ? 204 : 200, payload(content)))
  await ready(page)
  await importFile(page)
  await expect(page.getByText('GitHub import supports UTF-8 text files only. Convert other text encodings to UTF-8, or download binary files directly from GitHub.', { exact: true })).toBeVisible()
  expect(await readSavedFile(page, localPath)).toBe('')
  content = '\ufeff中文 ✓\r\n'
  await importFile(page)
  await expect.poll(() => readSavedFile(page, localPath)).toBe(content)
})

test('GitHub never sends PUT after a failed lookup but permits a confirmed missing file', async ({ page }) => {
  let missing = false; let puts = 0
  await page.route('**/api/repos/**', route => {
    if (route.request().method() === 'OPTIONS') return reply(route, 204, null)
    if (route.request().method() === 'PUT') { puts++; return reply(route, 201, { commit: { sha: 'created' } }) }
    if (!missing) return route.abort('connectionfailed')
    return reply(route, new URL(route.request().url()).pathname.endsWith('/contents') ? 200 : 404, [])
  })
  await ready(page)
  await createFile(page, 'note.txt')
  await setEditorText(page, 'new file\n')
  await saveCurrentFile(page, 'note.txt', 'new file')
  await commitFile(page)
  await expect(page.getByText('GitHub could not be reached. Check your connection and file URL, or use the Git panel to clone the repository.', { exact: true })).toBeVisible()
  expect(puts).toBe(0)
  missing = true
  await commitFile(page)
  await expect.poll(() => puts).toBe(1)
})

test('GitHub connected file-action tooltips follow the selected language without reloading', async ({ page }) => {
  await ready(page)
  const labels = {
    'zh-CN': ['从已授权的 GitHub 仓库导入文件。', '将打开的文件提交到已授权的 GitHub 仓库。'],
    'zh-TW': ['從已授權的 GitHub 儲存庫匯入檔案。', '將開啟的檔案提交至已授權的 GitHub 儲存庫。'],
    en: ['Import a file from an authorized GitHub repository.', 'Commit the open file to an authorized GitHub repository.']
  }
  for (const [locale, [importTitle, commitTitle]] of Object.entries(labels)) {
    await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
    await expect(page.locator('[data-id="landingGithubTokenImport"]')).toHaveAttribute('title', importTitle)
    await expect(page.locator('[data-id="landingGithubTokenCommit"]')).toHaveAttribute('title', commitTitle)
  }
})

for (const depth of [1, 2, 5, 7]) test('QA207 main file import uses a single BFF read at depth ' + depth, { tag: '@gate' }, async ({ page }) => {
  const path = [...Array(depth - 1).fill('dir'), 'note.txt'].join('/')
  const reads: string[] = []
  await page.route('**/api/repos/**', route => {
    const request = route.request()
    if (request.method() === 'OPTIONS') return reply(route, 204, {})
    reads.push(request.url())
    if (new URL(request.url()).pathname.endsWith('/contents/' + path)) return reply(route, 200, payload('QA207 depth ' + depth))
    return reply(route, 503, { error: 'github_control_overloaded' })
  })
  await ready(page)
  await importFile(page, 'https://github.com/fixture/repo/blob/main/' + path)
  await expect.poll(() => readSavedFile(page, 'github/fixture/repo/' + path)).toBe('QA207 depth ' + depth)
  expect(reads).toHaveLength(1)
})
