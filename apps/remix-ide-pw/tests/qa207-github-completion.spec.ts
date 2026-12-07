import { expect, Page, Route, test } from '@playwright/test'
import { blockCompilerSources, ensureSidePanel, gotoHome, readSavedFile, seedGithubBffSession, useBuiltinCompiler } from './helpers'

// Real public UI and deployed code; only external GitHub responses are synthetic.
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
const json = (route: Route, status: number, body: unknown) => route.fulfill({ status, headers: cors, contentType: 'application/json', body: JSON.stringify(body) })
async function ready (page: Page, compile = false) {
  if (compile) await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
  else await blockCompilerSources(page)
  await gotoHome(page); await seedGithubBffSession(page)
  const advanced = page.locator('[data-id="landingAdvancedToolsToggle"]')
  if (await advanced.getAttribute('aria-expanded') !== 'true') await advanced.click()
}
async function importFile (page: Page, url: string) {
  await page.locator('.homeIcon[role="button"]').click()
  await page.locator('[data-id="landingGithubTokenImport"]').click()
  await page.locator('#prompt_text').fill(url)
  await page.locator('#modal-footer-ok').click()
}
const install = (installed: boolean) => ({ required: true, installed, installUrl: 'https://github.com/apps/qa207/installations/new', installations: [] })

test('QA207 repository configuration shows failure and refreshes stale state after returning', async ({ page, context }) => {
  await ready(page)
  let fails = true; let installed = false; let calls = 0
  await page.route('**/installations', route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    calls++; return json(route, fails ? 502 : 200, fails ? { error: 'github_installations_unavailable' } : install(installed))
  })
  await page.reload({ waitUntil: 'domcontentloaded' })
  const button = page.locator('[data-id="landingGithubAppInstall"]')
  await expect(button).toBeVisible(); await button.click()
  await expect(page.locator('[data-shared="tooltipPopup"]').filter({ hasText: 'GitHub App installation status is temporarily unavailable.' }).first()).toBeVisible()
  await expect(button).toBeEnabled()
  fails = false
  await context.route('https://github.com/apps/qa207/installations/new', route => route.fulfill({ contentType: 'text/html', body: '<h1>Synthetic repository selection</h1>' }))
  const popupWait = context.waitForEvent('page')
  await button.click()
  const popup = await popupWait
  await expect(button).toHaveText('Grant repository access')
  installed = true
  // Simulate the browser's return event without changing account/profile state.
  await popup.close(); await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(button).toHaveText('Manage repository access')
  expect(calls).toBeGreaterThanOrEqual(3)
  await page.locator('[data-id="headerInterfaceLanguage"]').selectOption('zh-CN')
  await expect(button).toHaveText('管理仓库访问权限')
})

test('QA207 deep single-ref import reuses the first namespaced response and preserves the exact file', async ({ page }) => {
  const requests: string[] = []
  const body = '# deep path fixture\n'
  await page.route('**/api/repos/qa/deep/**', route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    const url = new URL(route.request().url()); requests.push(url.pathname + url.search)
    if (url.pathname.endsWith('/contents')) return json(route, url.searchParams.has('ref') ? 404 : 200, url.searchParams.has('ref') ? { message: 'Not Found' } : [])
    return json(route, 200, { type: 'file', encoding: 'base64', content: Buffer.from(body).toString('base64') })
  })
  await ready(page)
  await importFile(page, 'https://github.com/qa/deep/blob/main/a/b/c/d/e/f/note.txt')
  await expect.poll(() => readSavedFile(page, 'github/qa/deep/a/b/c/d/e/f/note.txt')).toBe(body)
  expect(requests).toHaveLength(1)
  const request = new URL(requests[0], page.url())
  expect(request.pathname).toMatch(/\/repos\/qa\/deep\/contents\/a\/b\/c\/d\/e\/f\/note\.txt$/)
  expect(request.searchParams.get('ref')).toBe('refs/heads/main')
})

test('QA207 remote-only update uses neutral replacement wording and cancel preserves local bytes', async ({ page }) => {
  let content = 'version one\n'
  await page.route('**/api/repos/qa/updated/**', route => route.request().method() === 'OPTIONS' ? route.fulfill({ status: 204, headers: cors }) : json(route, 200, { type: 'file', encoding: 'base64', content: Buffer.from(content).toString('base64') }))
  await ready(page)
  const url = 'https://github.com/qa/updated/blob/main/note.txt'
  const path = 'github/qa/updated/note.txt'
  await importFile(page, url); await expect.poll(() => readSavedFile(page, path)).toBe(content)
  content = 'version two\n'
  await importFile(page, url)
  await expect(page.getByRole('dialog')).toContainText('The local and GitHub versions differ.')
  await expect(page.getByRole('dialog')).not.toContainText('local changes')
  await page.locator('#modal-footer-cancel').click()
  expect(await readSavedFile(page, path)).toBe('version one\n')
})

test('QA207 imported BOM Solidity compiles in the real compiler and normalization is disclosed', async ({ page }) => {
  test.setTimeout(90000)
  const source = '\ufeff// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0; contract ImportedBom { function value() external pure returns(uint) { return 42; } }'
  await page.route('**/api/repos/qa/bom/**', route => route.request().method() === 'OPTIONS' ? route.fulfill({ status: 204, headers: cors }) : json(route, 200, { type: 'file', encoding: 'base64', content: Buffer.from(source).toString('base64') }))
  await ready(page, true)
  await importFile(page, 'https://github.com/qa/bom/blob/main/ImportedBom.sol')
  await expect.poll(() => readSavedFile(page, 'github/qa/bom/ImportedBom.sol')).toBe(source.slice(1))
  expect(await page.evaluate(() => localStorage.getItem('tronide.home.notifications'))).toContain('Removed the UTF-8 BOM')
  await ensureSidePanel(page, 'solidity', '[data-id="compilerContainerCompileBtn"]')
  await useBuiltinCompiler(page)
  await page.locator('[data-id="compilerContainerCompileBtn"]').click()
  await expect(page.locator('[data-id="compiledContracts"]')).toContainText('ImportedBom', { timeout: 45000 })
})

for (const repo of ['.github', '_repo']) test('QA207 legal clone name reaches transport with recoverable failure: ' + repo, async ({ page }) => {
  let calls = 0
  await page.route('**/git/**', route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    calls++; return json(route, 503, { error: 'github_git_overloaded' })
  })
  await ready(page)
  const workspace = await page.locator('select[data-id="workspacesSelect"]').inputValue()
  await ensureSidePanel(page, 'gitPanel', '[data-id="gitPanel"]')
  await page.locator('[data-id="gitCloneUrl"]').fill('https://github.com/qa/' + repo + '.git')
  await page.locator('[data-id="gitClone"]').click()
  await expect(page.locator('[data-id="gitStatus"]')).toContainText('GitHub Git service is temporarily busy.')
  await expect(page.locator('[data-id="gitBusy"]')).toHaveCount(0)
  expect(calls).toBe(1)
  await expect(page.locator('select[data-id="workspacesSelect"]')).toHaveValue(workspace)
})

test('QA207 an untrusted local plugin cannot clone through the bundled Git panel without permission', async ({ page }) => {
  const endpoint = 'https://localhost:39117/qa207'
  let gitRequests = 0
  await blockCompilerSources(page)
  await page.route('**/git/**', route => { gitRequests++; return json(route, 503, { error: 'github_git_overloaded' }) })
  await page.route(endpoint, route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><button id="clone">Request clone</button><pre id="result"></pre><script>
    let origin;
    addEventListener('message', event => {
      const m = event.data;
      if (m && m.key === 'handshake' && ['request','call'].includes(m.action)) {
        origin = event.origin;
        parent.postMessage({action:'response',name:m.name,key:m.key,id:m.id,payload:[]},origin);
      }
      if (m && m.id === 207) document.getElementById('result').textContent = JSON.stringify(m);
    });
    document.getElementById('clone').onclick = () => parent.postMessage({action:'request',name:'gitPanel',key:'aiClone',id:207,payload:[{url:'https://github.com/qa/private.git'}]},origin);
    </script>` }))
  await gotoHome(page)
  const before = await page.locator('select[data-id="workspacesSelect"]').inputValue()
  await ensureSidePanel(page, 'pluginManager', '[data-id="pluginManagerComponentPluginSearchButton"]')
  await page.locator('[data-id="pluginManagerComponentPluginSearchButton"]').click()
  await page.locator('[data-id="localPluginName"]').fill('qa207PermissionProbe')
  await page.locator('[data-id="localPluginUrl"]').fill(endpoint)
  await page.locator('#modal-footer-ok').click()
  await ensureSidePanel(page, 'qa207PermissionProbe', '#plugin-qa207PermissionProbe')
  const frame = page.frameLocator('#plugin-qa207PermissionProbe')
  await frame.getByRole('button', { name: 'Request clone' }).click()
  await expect(page.getByRole('dialog')).toContainText('aiClone')
  await expect(page.getByRole('dialog')).toContainText('qa207PermissionProbe')
  expect(gitRequests).toBe(0)
  await expect(page.locator('select[data-id="workspacesSelect"]')).toHaveValue(before)
  await page.locator('#modal-footer-cancel').click()
  await expect(frame.locator('#result')).toContainText(/permission|denied|declined/i)
  expect(gitRequests).toBe(0)
  await expect(page.locator('select[data-id="workspacesSelect"]')).toHaveValue(before)
})
