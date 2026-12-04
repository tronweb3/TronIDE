import { expect, Page, Route, test } from '@playwright/test'
import { blockCompilerSources, ensureSidePanel, gotoHome, readSavedFile, seedGithubBffSession, treeItem } from './helpers'

// Isolated browser contexts and synthetic BFF responses only. No real session,
// repository write, wallet signature or backend capacity change is involved.
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,PUT,DELETE,OPTIONS', 'access-control-expose-headers': 'Retry-After', 'retry-after': '1' }
const json = (route: Route, status: number, body: unknown) => route.fulfill({ status, headers: cors, contentType: 'application/json', body: JSON.stringify(body) })
const file = 'github/qa/overload/README.md'
const fileUrl = 'https://github.com/qa/overload/blob/main/README.md'
const content = '# Overload fixture\nLocal data must survive.\n'
const busy = (route: Route, plane = 'control') => json(route, 503, { error: `github_${plane}_overloaded` })
const session = (page: Page) => page.evaluate(() => sessionStorage.getItem('tronide.github.session'))
const status = (page: Page) => page.locator('[data-id="gitStatus"]')
async function advanced (page: Page) {
  const toggle = page.locator('[data-id="landingAdvancedToolsToggle"]')
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
}
async function importFile (page: Page) {
  await page.locator('[data-id="landingGithubTokenImport"]').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('textbox').fill(fileUrl)
  await dialog.getByRole('button', { name: 'OK', exact: true }).click()
}
async function homeFixture (page: Page, failures: number) {
  const state = { reads: [] as number[], writes: 0 }
  await blockCompilerSources(page)
  await page.route('**/api/repos/qa/overload/**', route => {
    const request = route.request()
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    if (request.method() === 'PUT') { state.writes++; return busy(route) }
    const url = new URL(request.url())
    if (url.pathname.endsWith('/contents')) return json(route, 200, [])
    state.reads.push(Date.now())
    if (state.reads.length <= failures) return busy(route)
    return json(route, 200, { type: 'file', encoding: 'base64', sha: 'fixture-sha', content: Buffer.from(content).toString('base64') })
  })
  await gotoHome(page)
  await seedGithubBffSession(page)
  await advanced(page)
  return state
}

test('BFF overload: safe GET waits then imports; PUT is never replayed', { tag: '@gate' }, async ({ page }) => {
  const state = await homeFixture(page, 1)
  await importFile(page)
  await revealImported(page, file)
  await expect(page.locator(treeItem(file))).toBeVisible()
  expect(await readSavedFile(page, file)).toBe(content)
  expect(state.reads).toHaveLength(2)
  expect(state.reads[1] - state.reads[0]).toBeGreaterThanOrEqual(990)
  await page.locator('remix-tab').getByRole('button', { name: 'Home', exact: true }).click()
  await page.locator('[data-id="landingGithubTokenCommit"]').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('textbox').fill(fileUrl)
  await dialog.getByRole('button', { name: 'OK', exact: true }).click()
  await expect(page.locator('[data-shared="tooltipPopup"]').filter({ hasText: 'GitHub service is temporarily busy.' }).first()).toBeVisible()
  await page.waitForTimeout(1400) // Observe a complete advertised retry interval.
  expect(state.writes).toBe(1)
  expect(await session(page)).toContain('test_bff_session')
  expect(await readSavedFile(page, file)).toBe(content)
})

test('BFF overload: three failed GETs show busy, preserve session and allow manual retry', { tag: '@gate' }, async ({ page }) => {
  const state = await homeFixture(page, 3)
  await importFile(page)
  await expect(page.locator('[data-shared="tooltipPopup"]').filter({ hasText: 'GitHub service is temporarily busy.' }).first()).toBeVisible()
  expect(state.reads).toHaveLength(3)
  expect(await session(page)).toContain('test_bff_session')
  expect(await readSavedFile(page, file)).toBe('')
  await importFile(page)
  await revealImported(page, file)
  await expect(page.locator(treeItem(file))).toBeVisible()
  expect(await readSavedFile(page, file)).toBe(content)
  expect(state.reads).toHaveLength(4)
})

for (const lookupFailure of ['busy', 'rate-limit', 'network', 'upstream-502']) {
  test(`BFF overload: approved OAuth survives ${lookupFailure} installation lookup`, { tag: '@gate' }, async ({ page, context }) => {
    const synthetic = 'qa242_' + 'a'.repeat(37)
    let installations = 0; let revocations = 0
    await context.route('**/capabilities', route => json(route, 200, { authMode: 'bff-v1', githubTokenInBrowser: false, authProvider: 'github_app', repositoryInstallationRequired: true, githubAppSlug: 'qa242-synthetic' }))
    await context.route('**/session', route => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
      if (route.request().method() === 'DELETE') { revocations++; return route.fulfill({ status: 204, headers: cors }) }
      return json(route, 200, { login: 'qa242-synthetic', repositoryInstallationRequired: true })
    })
    await context.route('**/installations', route => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
      installations++
      return lookupFailure === 'upstream-502' ? json(route, 502, { error: 'github_installations_unavailable' }) : lookupFailure === 'network' ? route.abort('failed') : lookupFailure === 'rate-limit' ? json(route, 429, { error: 'rate_limited' }) : busy(route)
    })
    await context.route('**/oauth/start?**', route => {
      const channel = new URL(route.request().url()).searchParams.get('channel')
      const data = { source: 'tronide-github-oauth', channel, session: synthetic, login: 'qa242-synthetic', userId: 242 }
      return route.fulfill({ contentType: 'text/html', body: `<button id="approve">Approve synthetic session</button><script>document.getElementById('approve').onclick=()=>opener.postMessage(${JSON.stringify(data)},${JSON.stringify(new URL(page.url()).origin)})</script>` })
    })
    await blockCompilerSources(page); await gotoHome(page)
    const popupWait = page.waitForEvent('popup')
    await page.locator('[data-id="headerGithubConnect"]').click()
    const popup = await popupWait
    await popup.locator('#approve').click()
    await expect(page.locator('[data-shared="tooltipPopup"]').filter({ hasText: lookupFailure === 'upstream-502' ? 'GitHub App installation status is temporarily unavailable.' : lookupFailure === 'network' ? 'GitHub connection service is unavailable.' : lookupFailure === 'rate-limit' ? 'GitHub request limit reached.' : 'GitHub service is temporarily busy.' }).first()).toBeVisible()
    expect(installations).toBe(lookupFailure === 'busy' ? 3 : 1); expect(revocations).toBe(0)
    expect(await session(page)).toBe(synthetic)
    await expect(page.locator('[data-id="headerGithubConnect"]')).toContainText('qa242-synthetic')
    await advanced(page)
    await expect(page.locator('[data-id="landingGithubAppInstall"]')).toHaveText('Check repository access')
    await page.locator('[data-id="headerInterfaceLanguage"]').selectOption('zh-CN')
    await expect(page.locator('[data-id="landingGithubAppInstall"]')).toHaveText('检查仓库访问权限')
  })
}

test('Git overload: clone failure restores workspace without retry or partial files', { tag: '@gate' }, async ({ page }) => {
  let calls = 0
  await blockCompilerSources(page)
  await page.route('**/git/**', route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    calls++; return busy(route, 'git')
  })
  await gotoHome(page); await seedGithubBffSession(page)
  const before = await page.locator('select[data-id="workspacesSelect"]').inputValue()
  const source = await readSavedFile(page, 'contracts/1_Storage.sol')
  await ensureSidePanel(page, 'gitPanel', '[data-id="gitPanel"]')
  await page.locator('[data-id="gitCloneUrl"]').fill('https://github.com/qa/overload.git')
  await page.locator('[data-id="gitClone"]').click()
  await expect(status(page)).toContainText('GitHub Git service is temporarily busy.')
  await expect(page.locator('[data-id="gitBusy"]')).toHaveCount(0)
  await expect(page.locator('select[data-id="workspacesSelect"]')).toHaveValue(before)
  expect(await readSavedFile(page, 'contracts/1_Storage.sol')).toBe(source)
  await page.waitForTimeout(1400)
  expect(calls).toBe(1)
  expect(await session(page)).toContain('test_bff_session')
})

test('Git overload: fetch, pull, push and force push release busy without replay', { tag: '@gate' }, async ({ page }) => {
  let calls = 0; let limited = false
  await blockCompilerSources(page)
  await page.route('**/git/**', route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    calls++; return limited ? json(route, 429, { error: 'rate_limited' }) : busy(route, 'git')
  })
  await gotoHome(page); await seedGithubBffSession(page)
  await ensureSidePanel(page, 'gitPanel', '[data-id="gitPanel"]')
  const init = page.locator('[data-id="gitInit"]')
  await expect(init).toBeEnabled(); await init.click()
  await page.locator('[data-id="gitStageAll"]').click()
  await expect(page.locator('[data-id="gitUnstageFile"]').first()).toBeVisible()
  await page.locator('[data-id="gitCommitMessage"]').fill('test(github): keep local history on overload')
  await page.locator('[data-id="gitCommit"]').click()
  const entry = page.locator('[data-id="gitLogEntry"]').first()
  await expect(entry).toContainText('keep local history on overload')
  await page.locator('[data-id="gitAddRemoteUrl"]').fill('https://github.com/qa/overload.git')
  await page.locator('[data-id="gitAddRemote"]').click()
  await expect(status(page)).toContainText('Use Fetch to retry.')
  await expect(page.locator('[data-id="gitBusy"]')).toHaveCount(0)
  for (const action of ['gitFetch', 'gitPull', 'gitPush', 'gitForcePush']) {
    const before = calls
    await page.locator(`[data-id="${action}"]`).click()
    if (action === 'gitForcePush') await page.locator('#modal-footer-ok').click()
    await expect(status(page)).toContainText('GitHub Git service is temporarily busy.')
    await expect(page.locator('[data-id="gitBusy"]')).toHaveCount(0)
    await expect(page.locator(`[data-id="${action}"]`)).toBeEnabled()
    await page.waitForTimeout(1400)
    expect(calls - before).toBe(1)
    expect(await session(page)).toContain('test_bff_session')
    await expect(entry).toContainText('keep local history on overload')
  }
  await page.locator('[data-id="headerInterfaceLanguage"]').selectOption('zh-CN')
  await expect(status(page)).toContainText('暂时繁忙')
  await expect(status(page)).toContainText('远端状态')
  await page.locator('[data-id="headerInterfaceLanguage"]').selectOption('zh-TW')
  await expect(status(page)).toContainText('暫時繁忙')
  limited = true
  const beforeLimit = calls
  await page.locator('[data-id="gitPush"]').click()
  await expect(status(page)).toContainText('GitHub 請求已達速率限制')
  await expect(page.locator('[data-id="gitBusy"]')).toHaveCount(0)
  await page.waitForTimeout(1400)
  expect(calls - beforeLimit).toBe(1)
})

for (const code of [401, 429, 403]) {
  test(`GitHub error feedback: Home import ${code} is localized and has safe recovery`, { tag: '@gate' }, async ({ page }) => {
    await homeFixture(page, 0)
    let calls = 0
    await page.route('**/api/repos/qa/overload/**', route => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
      calls++
      return json(route, code, { error: code === 401 ? 'invalid_session' : code === 429 ? 'rate_limited' : 'github_api_operation_not_allowed' })
    })
    await page.locator('[data-id="headerInterfaceLanguage"]').selectOption('zh-CN')
    await page.locator('[data-id="landingGithubTokenImport"]').click()
    await page.locator('#prompt_text').fill(fileUrl)
    await page.locator('#modal-footer-ok').click()
    const message = code === 401 ? 'GitHub 会话已过期或授权已撤销' : code === 429 ? 'GitHub 请求已达速率限制' : '连接服务暂不支持此 GitHub 文件操作'
    await expect(page.locator('[data-shared="tooltipPopup"]').filter({ hasText: message }).first()).toBeVisible()
    expect(calls).toBe(1)
    if (code === 401) {
      expect(await session(page)).toBeNull()
      await expect(page.locator('[data-id="headerGithubConnect"]')).toHaveAccessibleName('连接 GitHub')
    } else expect(await session(page)).toContain('test_bff_session')
  })
}

test('GitHub error feedback: write denial does not replace global installation state', { tag: '@gate' }, async ({ page }) => {
  await homeFixture(page, 0)
  await importFile(page)
  await revealImported(page, file)
  await expect(page.locator(treeItem(file))).toBeVisible()
  await page.route('**/api/repos/qa/overload/**', route => route.request().method() === 'PUT' ? json(route, 403, { message: 'Resource not accessible by integration' }) : route.fallback())
  await page.locator('remix-tab').getByRole('button', { name: 'Home', exact: true }).click()
  await page.locator('[data-id="landingGithubTokenCommit"]').click()
  await page.locator('#prompt_text').fill(fileUrl)
  await page.locator('#modal-footer-ok').click()
  await expect(page.locator('[data-shared="tooltipPopup"]').filter({ hasText: 'Check your account write permission' }).first()).toBeVisible()
  await expect(page.locator('[data-id="landingGithubAppInstall"]')).toHaveCount(0)
  expect(await session(page)).toContain('test_bff_session')
})

test('GitHub error feedback: expired Gist session has a translated reconnect reason', { tag: '@gate' }, async ({ page }) => {
  await homeFixture(page, 0)
  await page.route('**/api/gists/**', route => route.request().method() === 'OPTIONS'
    ? route.fulfill({ status: 204, headers: cors }) : json(route, 401, { error: 'invalid_session' }))
  await page.locator('[data-id="headerInterfaceLanguage"]').selectOption('zh-CN')
  // A private/unavailable Gist is not recovered anonymously. The one safe
  // retry still retains the actionable reconnect reason from the BFF.
  let anonymousReads = 0
  await page.route('https://api.github.com/gists/**', route => { anonymousReads++; return json(route, 404, { message: 'Not Found' }) })
  await page.goto('/#gist=0123456789abcdef0123456789abcdef', { waitUntil: 'domcontentloaded' })
  await expect(page.locator('#modal-body-id')).toContainText('GitHub 会话已过期或授权已撤销')
  expect(anonymousReads).toBe(1)
  expect(await session(page)).toBeNull()
})

test('GitHub error feedback: unavailable capabilities does not claim an upgrade', { tag: '@gate' }, async ({ page }) => {
  await blockCompilerSources(page)
  await page.route('**/capabilities', route => route.abort())
  await gotoHome(page)
  await page.locator('[data-id="headerGithubConnect"]').click()
  await expect(page.locator('[data-shared="tooltipPopup"]').filter({ hasText: 'GitHub connection service is unavailable.' }).first()).toBeVisible()
  expect(await session(page)).toBeNull()
})

test('GitHub error feedback: expired commit stops before PUT and keeps local bytes', { tag: '@gate' }, async ({ page }) => {
  await homeFixture(page, 0); await importFile(page)
  await revealImported(page, file)
  await expect(page.locator(treeItem(file))).toBeVisible()
  let puts = 0
  await page.route('**/api/repos/qa/overload/**', route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    if (route.request().method() === 'PUT') puts++
    return json(route, 401, { error: 'invalid_session' })
  })
  await page.locator('remix-tab').getByRole('button', { name: 'Home', exact: true }).click()
  await page.locator('[data-id="landingGithubTokenCommit"]').click()
  await page.locator('#prompt_text').fill(fileUrl); await page.locator('#modal-footer-ok').click()
  await expect(page.locator('[data-shared="tooltipPopup"]').filter({ hasText: 'GitHub session has expired' }).first()).toBeVisible()
  expect(puts).toBe(0); expect(await session(page)).toBeNull()
  expect(await readSavedFile(page, file)).toBe(content)
})

async function revealImported (page: Page, path: string) {
  await expect.poll(() => readSavedFile(page, path)).not.toBe('')
  const parts = path.split('/'); let parent = ''
  for (const part of parts.slice(0, -1)) {
    parent = parent ? parent + '/' + part : part
    const row = page.locator(treeItem(parent))
    await expect(row).toBeVisible()
    if (await row.getAttribute('aria-expanded') !== 'true') await row.click()
  }
}

test('QA250 Git push POST 413 preserves local history and never retries', async ({ page }) => {
  let posts = 0
  const packet = (value: string) => (Buffer.byteLength(value) + 4).toString(16).padStart(4, '0') + value
  const empty = packet('# service=git-receive-pack\n') + '0000' + packet('0'.repeat(40) + ' capabilities^{}\0report-status delete-refs ofs-delta\n') + '0000'
  await blockCompilerSources(page)
  await page.route('**/git/**', route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    if (route.request().method() === 'POST') { posts++; return json(route, 413, { error: 'request_body_too_large' }) }
    if (route.request().url().includes('git-receive-pack')) return route.fulfill({ status: 200, contentType: 'application/x-git-receive-pack-advertisement', headers: cors, body: empty })
    return busy(route, 'git') // Add remote's automatic fetch must not change local data.
  })
  await gotoHome(page); await seedGithubBffSession(page)
  await ensureSidePanel(page, 'gitPanel', '[data-id="gitPanel"]')
  await page.locator('[data-id="gitInit"]').click()
  await page.locator('[data-id="gitStageAll"]').click()
  await expect(page.locator('[data-id="gitUnstageFile"]').first()).toBeVisible()
  await page.locator('[data-id="gitCommitMessage"]').fill('test(github): retain size-limited push')
  await page.locator('[data-id="gitCommit"]').click()
  const entry = page.locator('[data-id="gitLogEntry"]').first()
  await expect(entry).toContainText('retain size-limited push')
  await page.locator('[data-id="gitAddRemoteUrl"]').fill('https://github.com/qa/overload.git')
  await page.locator('[data-id="gitAddRemote"]').click()
  await expect(status(page)).toContainText('Use Fetch to retry.')
  await expect(page.locator('[data-id="gitBusy"]')).toHaveCount(0)
  await page.locator('[data-id="gitPush"]').click()
  await expect(status(page)).toContainText('Git upload exceeds the connection service size limit')
  await expect(status(page)).not.toContainText('5 MiB')
  await expect(page.locator('[data-id="gitBusy"]')).toHaveCount(0)
  await expect(page.locator('[data-id="gitPush"]')).toBeEnabled()
  await page.waitForTimeout(1400)
  expect(posts).toBe(1)
  await expect(entry).toContainText('retain size-limited push')
  await page.locator('[data-id="headerInterfaceLanguage"]').selectOption('zh-CN')
  await expect(status(page)).toContainText('本地提交未改变')
  await page.locator('[data-id="headerInterfaceLanguage"]').selectOption('zh-TW')
  await expect(status(page)).toContainText('本機提交未變更')
})
