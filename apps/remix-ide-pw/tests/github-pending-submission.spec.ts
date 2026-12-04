import { test, expect, Page, BrowserContext, Route } from '@playwright/test'
import fs from 'node:fs/promises'
const login = 'qa30-synthetic-only'; const session = 'qa100_' + 'c'.repeat(37)
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,PUT,DELETE,OPTIONS' }
const json = (r:Route, status:number, body:any) => r.fulfill({ status, headers: cors, contentType: 'application/json', body: JSON.stringify(body) })
async function ready (page:Page, context:BrowserContext) {
  const origin = new URL(test.info().project.use.baseURL!).origin
  // Context routing covers the actual synthetic OAuth popup too. No real BFF/API.
  await page.unroute('**/*'); await page.routeWebSocket('**/*', ws => ws.close()); await page.addInitScript(() => localStorage.setItem('usageIntroductionModalOpened', 'true'))
  await context.route('**/*', r => new URL(r.request().url()).origin === origin ? r.continue() : r.abort())
  await context.route('**/capabilities', r => json(r, 200, { authMode: 'bff-v1', githubTokenInBrowser: false, authProvider: 'oauth_app', repositoryInstallationRequired: false }))
  await context.route('**/session', r => json(r, 200, { login, repositoryInstallationRequired: false }))
  await context.route('**/installations', r => json(r, 200, { provider: 'oauth_app', required: false, installed: true, installations: [] }))
  await context.route('**/oauth/start?**', r => {
    const channel = new URL(r.request().url()).searchParams.get('channel')
    return r.fulfill({ contentType: 'text/html', body: `<h1>Synthetic provider</h1><button id="approve">Approve synthetic session</button><script>document.querySelector('#approve').onclick=()=>opener.postMessage(${JSON.stringify({ source: 'tronide-github-oauth', channel, session, login, userId: 102 })},${JSON.stringify(origin)})</script>` })
  })
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await expect(page.locator('[data-id="landingWorkspaceStatus"]')).toBeVisible({ timeout: 30000 })
  const banner = page.locator('[data-id="usageAnalyticsConsent"]'); if (await banner.isVisible()) await banner.getByRole('button', { name: 'No thanks', exact: true }).click()
  const opening = page.waitForEvent('popup'); await page.locator('[data-id="headerGithubConnect"]').click(); const popup = await opening; await popup.locator('#approve').click()
  await expect(page.locator('[data-id="headerGithubConnect"]')).toContainText(login)
  await home(page)
}
async function home (page:Page) { await page.locator('.homeIcon[role="button"]').click(); const advanced = page.locator('[data-id="landingAdvancedToolsToggle"]'); if (await advanced.getAttribute('aria-expanded') !== 'true') await advanced.click() }
async function prompt (page:Page, kind = 'Import') { await home(page); await page.locator('[data-id="landingGithubToken' + kind + '"]').click(); await expect(page.locator('#prompt_text')).toBeVisible() }
async function submit (page:Page, url:string) { await page.locator('#prompt_text').fill(url); await page.locator('#modal-footer-ok').click() }
const pathUrl = (name:string) => 'https://github.com/fixture/repo/blob/main/' + encodeURIComponent(name)
const payload = (text:string) => ({ type: 'file', encoding: 'base64', size: Buffer.byteLength(text), content: Buffer.from(text).toString('base64'), sha: 'qa-fixture-sha' })
const artifacts = new Map<string, any>()
test.afterEach(async ({ page }, info) => { if (artifacts.has(info.testId)) { artifacts.get(info.testId).pageUrl = page.url(); await fs.writeFile(info.outputPath('observations.json'), JSON.stringify(artifacts.get(info.testId), null, 2)); artifacts.delete(info.testId) } })

for (const rep of [1, 2]) {
  test('A pending GitHub commit blocks a second public submission #' + rep, { tag: '@gate' }, async ({ page, context }, info) => {
    test.setTimeout(90000)
    await ready(page, context)
    const state:any = { requests: [], puts: [], held: false, normal: false }; let release = () => {}; const pending = new Promise<void>(resolve => { release = resolve })
    artifacts.set(info.testId, state)
    await page.route('**/api/repos/**', async r => {
      const q = r.request(); const u = new URL(q.url()); if (q.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors }); state.requests.push({ method: q.method(), url: u.pathname })
      if (q.method() === 'PUT') {
        const entry = { path: u.pathname, body: q.postDataJSON(), started: Date.now(), settled: false }; state.puts.push(entry)
        if (state.held) await pending
        const duplicate = state.puts.filter((x:any) => x.path === entry.path).indexOf(entry) > 0
        entry.settled = true; return json(r, duplicate ? 409 : 201, duplicate ? { message: 'Synthetic stale file SHA conflict' } : { commit: { sha: 'c'.repeat(40) } })
      }
      if (u.pathname.endsWith('/contents')) { const yes = !u.searchParams.has('ref') || u.searchParams.get('ref') === 'main'; return json(r, yes ? 200 : 404, yes ? [] : { message: 'Not Found' }) }
      return json(r, 200, payload('SYNTHETIC-SOURCE\n'))
    })
    try {
      await prompt(page); await submit(page, pathUrl('source.txt')); await expect(page.locator('#input .ace_content')).toContainText('SYNTHETIC-SOURCE')
      await prompt(page, 'Commit'); await page.getByRole('button', { name: 'Cancel', exact: true }).click(); await expect(page.locator('[data-id="landingGithubTokenCommit"]')).toBeEnabled(); expect(state.puts).toHaveLength(0)
      await prompt(page, 'Commit'); await submit(page, pathUrl('normal-control.txt')); await expect.poll(() => state.puts.filter((x:any) => x.settled).length).toBe(1)
      await page.getByRole('button', { name: 'Open notifications', exact: true }).click(); await expect(page.locator('[data-id="headerNotificationsPanel"]')).toContainText('normal-control.txt'); state.normal = true; await page.getByRole('button', { name: 'Open notifications', exact: true }).click()
      state.held = true; await prompt(page, 'Commit'); await submit(page, pathUrl('pending.txt')); await expect.poll(() => state.puts.length).toBe(2)
      // Test a held operation, not a fast double-click within the650ms leading debounce.
      await page.waitForTimeout(800); const button = page.locator('[data-id="landingGithubTokenCommit"]'); state.enabledWhilePending = await button.isEnabled(); state.pendingCount = state.puts.filter((x:any) => !x.settled).length
      const bounds = await button.boundingBox(); expect(bounds).toBeTruthy(); await page.mouse.click(bounds!.x + bounds!.width / 2, bounds!.y + bounds!.height / 2)
      if (state.enabledWhilePending) { await expect(page.locator('#prompt_text')).toBeVisible(); await submit(page, pathUrl('pending.txt')); await expect.poll(() => state.puts.length).toBe(3) }
      state.pendingBeforeRelease = state.puts.filter((x:any) => !x.settled).length; await page.screenshot({ path: info.outputPath('pending-git-action.png') }); release(); await expect.poll(() => state.puts.every((x:any) => x.settled)).toBe(true)
      await page.getByRole('button', { name: 'Open notifications', exact: true }).click(); state.finalNotifications = await page.locator('[data-id="headerNotificationsPanel"]').innerText(); expect(state.pendingBeforeRelease, 'One unresolved GitHub PUT should not accept another commit submission').toBe(1)
      await page.getByRole('button', { name: 'Open notifications', exact: true }).click()
      await expect(button).toBeEnabled()
      await prompt(page, 'Commit'); await submit(page, pathUrl('after-pending-recovery.txt')); await expect.poll(() => state.puts.length).toBe(3)
      await page.getByRole('button', { name: 'Open notifications', exact: true }).click(); await expect(page.locator('[data-id="headerNotificationsPanel"]')).toContainText('after-pending-recovery.txt')
    } finally { release() }
  })
}
