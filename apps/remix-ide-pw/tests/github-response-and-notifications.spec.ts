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
async function api (page:Page) {
  let release = () => {}; const held = new Promise<void>(resolve => { release = resolve })
  const state:any = { bad: null, requests: [], puts: [], text: 'CONTINUATION-IMPORTED-中文\n', hold: false, started: false, fail: false, release }
  await page.route('**/api/repos/**', async r => {
    const req = r.request(); const url = new URL(req.url()); if (req.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors })
    const item = { method: req.method(), path: url.pathname, search: url.search, body: req.postData() ? req.postDataJSON() : null }; state.requests.push(item)
    if (req.method() === 'PUT') { state.puts.push(item); if (state.bad === 'html') return r.fulfill({ status: 200, headers: cors, contentType: 'text/html', body: '<h1>Synthetic temporary gateway page</h1>' }); if (state.bad === 'empty') return json(r, 200, {}); return json(r, 201, { commit: { sha: 'a'.repeat(40) }, content: { sha: 'b'.repeat(40) } }) }
    if (url.pathname.endsWith('/contents')) { const exists = !url.searchParams.has('ref') || url.searchParams.get('ref') === 'main'; return json(r, exists ? 200 : 404, exists ? [] : { message: 'Not Found' }) }
    state.started = true; if (state.hold) await held
    return json(r, state.fail ? 503 : 200, state.fail ? { message: 'Synthetic temporary import failure' } : payload(state.text)).catch(() => {})
  })
  return state
}
const artifacts = new Map<string, any>()
test.afterEach(async ({ page }, info) => { if (artifacts.has(info.testId)) { artifacts.get(info.testId).pageUrl = page.url(); await fs.writeFile(info.outputPath('observations.json'), JSON.stringify(artifacts.get(info.testId), null, 2)); artifacts.delete(info.testId) } })

for (const bad of ['html', 'empty']) {
  test('GitHub malformed PUT success must not create a false commit notification ' + bad, { tag: '@gate' }, async ({ page, context }, info) => {
    await ready(page, context); const state = await api(page); artifacts.set(info.testId, state)
    await prompt(page); await submit(page, pathUrl('source.txt'))
    await expect(page.locator('#input .ace_content')).toContainText('CONTINUATION-IMPORTED-')
    await prompt(page, 'Commit'); await submit(page, pathUrl('normal.txt'))
    await expect.poll(() => state.puts.length).toBe(1)
    await page.getByRole('button', { name: 'Open notifications', exact: true }).click()
    const panel = page.locator('[data-id="headerNotificationsPanel"]')
    await expect(panel).toContainText('GitHub commit created')
    await expect(panel).toContainText('normal.txt')
    state.normalNotification = await panel.innerText()
    await page.locator('[data-id="headerNotificationsClear"]').click()
    await page.getByRole('button', { name: 'Open notifications', exact: true }).click()
    state.bad = bad
    await prompt(page, 'Commit'); await submit(page, pathUrl('not-confirmed.txt'))
    await expect.poll(() => state.puts.length).toBe(2)
    // Wait for the public operation to finish before checking the durable notification consumer.
    await expect(page.locator('[data-id="landingGithubTokenCommit"]')).toBeEnabled()
    await expect(page.locator('[data-shared="tooltipPopup"]').filter({ hasText: 'GitHub returned an invalid response.' }).first()).toBeVisible()
    await page.getByRole('button', { name: 'Open notifications', exact: true }).click()
    await expect(panel).toBeVisible()
    state.badNotification = await panel.innerText(); state.targetRow = await panel.locator('.notification-row').filter({ hasText: 'fixture/repo:not-confirmed.txt' }).allTextContents()
    await page.screenshot({ path: info.outputPath('malformed-commit.png') })
    expect(state.targetRow.join('\n'), 'HTTP2xx without valid commit evidence cannot prove this target commit exists').not.toContain('GitHub commit created')
    expect(state.puts).toHaveLength(2)
    await page.getByRole('button', { name: 'Open notifications', exact: true }).click()
    state.bad = null; await prompt(page, 'Commit'); await submit(page, pathUrl('not-confirmed.txt')); await expect.poll(() => state.puts.length).toBe(3)
    await page.getByRole('button', { name: 'Open notifications', exact: true }).click()
    await expect(panel.locator('.notification-row').filter({ hasText: 'fixture/repo:not-confirmed.txt' })).toContainText('GitHub commit created')
  })
}

for (const rep of [1]) {
  test('Cleared notifications stay cleared when a new public Home action completes #' + rep, { tag: '@gate' }, async ({ page, context }, info) => {
    await ready(page, context); const state = await api(page); artifacts.set(info.testId, state)
    const panel = page.locator('[data-id="headerNotificationsPanel"]'); const bell = page.getByRole('button', { name: 'Open notifications', exact: true })
    await prompt(page); await submit(page, pathUrl('old-notification.txt'))
    await expect(page.locator('#input .ace_content')).toContainText('CONTINUATION-IMPORTED-')
    await bell.click(); await expect(panel).toContainText('old-notification.txt'); state.before = await panel.innerText()
    await page.locator('[data-id="headerNotificationsClear"]').click()
    await expect(panel).toContainText('No notifications yet.'); state.cleared = await panel.innerText()
    await bell.click(); await bell.click(); await expect(panel).toContainText('No notifications yet.'); state.reopened = await panel.innerText(); await bell.click()
    state.text = 'SECOND-VALID-IMPORTED\n'
    await prompt(page); await submit(page, pathUrl('new-notification.txt'))
    await expect(page.locator('#input .ace_content')).toContainText('SECOND-VALID-IMPORTED')
    await bell.click(); await expect(panel).toContainText('new-notification.txt'); state.afterNew = await panel.innerText()
    await page.screenshot({ path: info.outputPath('cleared-notifications-reappear.png') })
    expect(state.afterNew).not.toContain('old-notification.txt')
    await page.reload({ waitUntil: 'domcontentloaded' }); await home(page); await expect(page.locator('[data-id="landingWorkspaceStatus"]')).toBeVisible(); await bell.click(); await expect(panel).toContainText('new-notification.txt'); await expect(panel).not.toContainText('old-notification.txt')
  })
}
