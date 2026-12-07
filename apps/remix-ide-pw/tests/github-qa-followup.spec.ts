import { createHash } from 'node:crypto'
import { test, expect, Page, Route } from '@playwright/test'
import { blockCompilerSources, gotoHome, seedGithubBffSession, ensureFilePanel, ensureSidePanel, readSavedFile } from './helpers'

// Synthetic BFF responses only; the local Git checkout test uses real browser
// storage/isomorphic-git. No real GitHub writes, session credentials or wallet.
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,PUT,POST,PATCH,OPTIONS', 'access-control-expose-headers': 'Retry-After' }
const reply = (route: Route, body: unknown, status = 200, headers = {}) => route.fulfill({ status, contentType: 'application/json', headers: { ...cors, ...headers }, body: JSON.stringify(body) })
const modal = (page: Page) => page.locator('[data-id$="ModalDialogContainer-react"]:visible').last()
async function ready (page: Page, connected = true) {
  await blockCompilerSources(page)
  await page.addInitScript(() => localStorage.setItem('usageIntroductionModalOpened', 'true'))
  await gotoHome(page)
  if (connected) await seedGithubBffSession(page)
  const toggle = page.locator('[data-id="landingAdvancedToolsToggle"]')
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
}
test.afterEach(async ({ page }, info) => {
  await page.screenshot({ path: info.outputPath('final-state.png'), fullPage: true }).catch(() => {})
})
for (const size of [1024 * 1024 + 1, 5 * 1024 * 1024]) {
  test(`QA255 raw Contents imports ${size} UTF-8 bytes exactly`, async ({ page }) => {
    const bytes = Buffer.concat([Buffer.from('\ufeff中文\r\n'), Buffer.alloc(size - 11, 97)])
    const reads: { path: string, accept?: string }[] = []
    await page.route('**/api/repos/**', route => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
      const request = route.request(); const url = new URL(request.url())
      reads.push({ path: url.pathname + url.search, accept: request.headers().accept })
      if (request.headers().accept?.includes('application/vnd.github.raw')) return route.fulfill({ status: 200, contentType: 'application/octet-stream', headers: cors, body: bytes })
      return reply(route, { type: 'file', size: bytes.length, encoding: 'none', content: '', sha: 'fixture', download_url: 'https://never-follow.invalid/private' })
    })
    await ready(page)
    await page.locator('[data-id="landingGithubTokenImport"]').click()
    await page.locator('#prompt_text').fill('https://github.com/fixture/repo/blob/main/large.txt')
    await page.locator('#modal-footer-ok').click()
    await expect.poll(async () => createHash('sha256').update(await readSavedFile(page, 'github/fixture/repo/large.txt')).digest('hex'), { timeout: 30_000 }).toBe(createHash('sha256').update(bytes).digest('hex'))
    expect(reads).toHaveLength(2)
    expect(reads[1].path).toBe(reads[0].path)
    expect(reads[1].accept).toContain('application/vnd.github.raw')
  })
}

test('QA250 blocks oversized Home PUT and Gist POST without sending writes', async ({ page }) => {
  let writes = 0
  await page.route('**/api/**', route => {
    const request = route.request()
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    if (['PUT', 'POST', 'PATCH'].includes(request.method())) writes++
    return reply(route, request.method() === 'GET' ? { sha: 'fixture' } : { error: 'request_body_too_large' }, request.method() === 'GET' ? 200 : 413)
  })
  await ready(page)
  await ensureFilePanel(page)
  // Use the ordinary upload entry point rather than filling Ace with megabytes.
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'large.txt', mimeType: 'text/plain', buffer: Buffer.alloc(4 * 1024 * 1024, 97) })
  await expect.poll(async () => (await readSavedFile(page, 'large.txt')).length).toBe(4 * 1024 * 1024)
  await page.locator('[data-id="treeViewLitreeViewItemlarge.txt"]').click()
  await page.locator('.homeIcon[role="button"]').click()
  await page.locator('[data-id="landingGithubTokenCommit"]').click()
  await page.locator('#prompt_text').fill('https://github.com/fixture/repo/blob/main/large.txt')
  await page.locator('#modal-footer-ok').click()
  await expect(page.locator('[data-shared="tooltipPopup"]').filter({ hasText: '5 MiB' }).first()).toContainText('5 MiB')
  expect(writes).toBe(0)
  await ensureFilePanel(page)
  // JSON escaping alone pushes this ordinary <5 MiB text file over the limit.
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'escaped.txt', mimeType: 'text/plain', buffer: Buffer.alloc(3 * 1024 * 1024, 34) })
  await expect.poll(async () => (await readSavedFile(page, 'escaped.txt')).length).toBe(3 * 1024 * 1024)
  await page.locator('[data-id="treeViewDivtreeViewItemescaped.txt"]').click({ button: 'right' })
  await page.locator('#menuItemsContainer li').filter({ hasText: /^Publish file to gist$/ }).click()
  await expect(modal(page)).toContainText('5 MiB')
  await expect(modal(page)).toContainText('Git panel')
  await expect(page.locator('[data-id="gistPayloadConfirmation"]')).toHaveCount(0)
  expect(writes).toBe(0)
})

for (const [status, error, seconds, expected] of [
  [503, 'github_control_overloaded', '7', '7 seconds'],
  [429, 'rate_limited', '30', '30 seconds'],
  [413, 'request_body_too_large', '', '5 MiB'],
  [401, 'invalid_session', '', 'session has expired']
] as const) {
  test(`QA254 Gist ${status} shows actionable feedback after exact approval`, async ({ page }) => {
    let writes = 0
    await page.route('**/api/gists**', route => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
      writes++
      return reply(route, { error }, status, { 'Retry-After': seconds })
    })
    await ready(page)
    await ensureFilePanel(page)
    await page.locator('[data-id="fileExplorerNewFilepublishToGist"]').click()
    await expect(page.locator('[data-id="gistPayloadConfirmation"]')).toBeVisible()
    expect(writes).toBe(0)
    await modal(page).locator('.modal-ok').click()
    await expect(modal(page)).toContainText(expected)
    expect(writes).toBe(1)
    if (status === 401) await expect(modal(page)).not.toContainText('Gists permission')
  })
}

test('QA256 actual branch checkout shows new deep folders and preserves expanded siblings without reload', async ({ page }) => {
  test.setTimeout(120_000)
  await ready(page, false)
  await ensureFilePanel(page)
  const storage = page.locator('[data-id="treeViewLitreeViewItemcontracts/1_Storage.sol"]')
  if (!await storage.isVisible()) await page.locator('[data-id="treeViewDivtreeViewItemcontracts"]').click()
  await expect(storage).toBeVisible()
  const openGit = () => ensureSidePanel(page, 'gitPanel', '[data-id="gitPanel"]')
  await openGit()
  if (await page.locator('[data-id="gitInit"]').isVisible()) await page.locator('[data-id="gitInit"]').click()
  const commit = async (message: string) => {
    await page.locator('[data-id="gitStageAll"]').click()
    await expect(page.locator('[data-id="gitUnstageFile"]').first()).toBeVisible()
    await page.locator('[data-id="gitCommitMessage"]').fill(message)
    await page.locator('[data-id="gitCommit"]').click()
    await expect(page.locator('[data-id="gitLogEntry"]', { hasText: message })).toBeVisible()
  }
  await commit('QA256 baseline')
  const select = page.locator('[data-id="gitBranchSelect"]')
  const original = await select.inputValue()
  await page.locator('[data-id="gitNewBranch"]').click()
  await page.locator('[data-id="modalDialogCustomPromptText"]').fill('qa-deep-folders')
  await page.locator('#modal-footer-ok').click()
  await expect(select).toHaveValue('qa-deep-folders')
  // Seed tracked fixture bytes directly, like Git's raw writes. Never hydrate
  // these tree nodes before the checkout under test.
  const paths = ['a/b/c/f.sol', 'qa-chars/@scope/[id]/f.sol']
  await page.evaluate(paths => {
    const fs = (window as any).remixFileSystem
    const workspace = (document.querySelector('#workspacesSelect') as HTMLSelectElement).value
    for (const file of paths) {
      let parent = '.workspaces/' + workspace
      for (const segment of file.split('/').slice(0, -1)) { parent += '/' + segment; if (!fs.existsSync(parent)) fs.mkdirSync(parent) }
      fs.writeFileSync('.workspaces/' + workspace + '/' + file, '// ' + file)
    }
  }, paths)
  await ensureFilePanel(page)
  await openGit()
  await commit('QA256 deep files')
  await select.selectOption(original)
  await expect(select).toHaveValue(original)
  await expect.poll(() => readSavedFile(page, paths[0])).toBe('')
  await select.selectOption('qa-deep-folders')
  await expect(select).toHaveValue('qa-deep-folders')
  await expect.poll(() => readSavedFile(page, paths[0])).toBe('// ' + paths[0])
  await ensureFilePanel(page)
  await expect(storage).toBeVisible()
  for (const path of paths) {
    let current = ''
    for (const segment of path.split('/')) {
      current = current ? current + '/' + segment : segment
      const row = page.locator(`[data-id="treeViewDivtreeViewItem${current}"]`)
      await expect(row).toBeVisible()
      if (!current.endsWith('.sol')) {
        const childPath = path.split('/').slice(0, current.split('/').length + 1).join('/')
        if (!await page.locator(`[data-id="treeViewDivtreeViewItem${childPath}"]`).isVisible()) await row.click()
      }
    }
    expect(await readSavedFile(page, path)).toBe('// ' + path)
  }
  // QA257: the reverse checkout is a deletion, not a new-file hint. Keep the
  // same expanded tree and verify removed rows disappear without a reload.
  await openGit()
  await select.selectOption(original)
  await expect(select).toHaveValue(original)
  await expect.poll(() => readSavedFile(page, paths[0])).toBe('')
  await ensureFilePanel(page)
  await expect(storage).toBeVisible()
  for (const path of paths) await expect(page.locator(`[data-id="treeViewDivtreeViewItem${path}"]`)).toHaveCount(0)
})

for (const known of [true, false]) {
  test(`QA250 oversized import rejects ${known ? 'metadata before raw request' : 'actual bytes despite metadata'}`, async ({ page }) => {
    let rawReads = 0; let reads = 0
    await page.route('**/api/repos/**', route => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
      reads++
      if (route.request().headers().accept?.includes('application/vnd.github.raw')) {
        rawReads++
        return route.fulfill({ status: 200, contentType: 'application/octet-stream', headers: cors, body: Buffer.alloc(5 * 1024 * 1024 + 1, 97) })
      }
      return reply(route, { type: 'file', size: known ? 5 * 1024 * 1024 + 1 : 1, encoding: 'none', content: '' })
    })
    await ready(page)
    await page.locator('[data-id="headerInterfaceLanguage"]').selectOption('zh-CN')
    await page.locator('[data-id="landingGithubTokenImport"]').click()
    await page.locator('#prompt_text').fill('https://github.com/fixture/repo/blob/main/oversized.txt')
    await page.locator('#modal-footer-ok').click()
    await expect(page.locator('[data-shared="tooltipPopup"]').filter({ hasText: '5 MiB 导入限制' }).first()).toContainText('Git 面板')
    expect(reads).toBe(known ? 1 : 2); expect(rawReads).toBe(known ? 0 : 1)
    expect(await readSavedFile(page, 'github/fixture/repo/oversized.txt')).toBe('')
  })
}

for (const known of [true, false]) {
  test(`QA250 Gist ${known ? 'known operation denial gives one instruction' : 'unknown error keeps safe plain detail'}`, async ({ page }) => {
    let writes = 0
    await page.route('**/api/gists**', route => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
      writes++
      return reply(route, known ? { error: 'github_api_operation_not_allowed', message: 'should-not-show' } : { message: 'Validation Failed <img src=x> Bearer synthetic-secret-value {"X-TronIDE-Session":"synthetic-session-value"}' }, known ? 403 : 422)
    })
    await ready(page); await ensureFilePanel(page)
    await page.locator('[data-id="fileExplorerNewFilepublishToGist"]').click()
    await expect(page.locator('[data-id="gistPayloadConfirmation"]')).toBeVisible()
    await modal(page).locator('.modal-ok').click()
    await expect(modal(page)).toContainText(known ? 'not supported' : 'Validation Failed <img src=x>')
    await expect(modal(page)).not.toContainText(/Gists permission|Reconnect|synthetic-secret-value|synthetic-session-value|should-not-show/)
    await expect(modal(page).locator('img')).toHaveCount(0)
    expect(writes).toBe(1)
  })
}

test('QA250 Gist preview is loaded on demand and recovers from a failed chunk without publishing', async ({ page }) => {
  let chunkLoads = 0; let writes = 0
  await page.route('**/gist-publish-preview*.js', route => {
    chunkLoads++
    return chunkLoads === 1 ? route.abort('failed') : route.continue()
  })
  await page.route('**/api/gists**', route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    writes++
    return reply(route, { html_url: 'https://gist.github.com/synthetic-fixture' })
  })
  await ready(page); await ensureFilePanel(page)
  expect(chunkLoads).toBe(0, 'preview code is not fetched during startup')
  await page.locator('[data-id="fileExplorerNewFilepublishToGist"]').click()
  await expect(modal(page)).toContainText('Publish to gist Failed')
  await expect(modal(page)).toContainText(/Loading chunk .* failed/)
  expect(chunkLoads).toBe(1); expect(writes).toBe(0)
  await modal(page).locator('.modal-ok').click()
  await page.locator('[data-id="fileExplorerNewFilepublishToGist"]').click()
  await expect(page.locator('[data-id="gistPayloadConfirmation"]')).toBeVisible()
  const payload = JSON.parse(await page.locator('[data-id="gistExactPayload"]').innerText())
  expect(payload.public).toBe(true)
  expect(Object.keys(payload.files).length).toBeGreaterThan(0)
  expect(payload.description).toContain('https://tronide.io/')
  expect(chunkLoads).toBe(2); expect(writes).toBe(0)
  await modal(page).locator('.modal-cancel').click()
  expect(writes).toBe(0)
})
