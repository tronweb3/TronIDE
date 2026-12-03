import { BrowserContext, expect, Page, Route, test } from '@playwright/test'
import { blockCompilerSources, gotoHome } from './helpers'

const FIRST = 'qa100_' + 'a'.repeat(37)
const REPLACEMENT = 'qa100_' + 'b'.repeat(37)
const LOGIN = 'qa100-synthetic-user'
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,DELETE,OPTIONS' }
const header = (page: Page) => page.locator('[data-id="headerGithubConnect"]')
const connect = (page: Page) => page.locator('[data-id="landingGithubOAuthConnect"]')

/** Real product popup/source/channel checks; only the remote BFF is synthetic. */
async function fixture (page: Page, context: BrowserContext) {
  let releaseCallback = () => {}
  let releaseInstallation = () => {}
  const callbackReady = new Promise<void>(resolve => { releaseCallback = resolve })
  const installationReady = new Promise<void>(resolve => { releaseInstallation = resolve })
  const state = {
    provider: 'oauth_app', flow: 0, holdCallback: false, callbackRequested: false,
    holdInstallation: false, installationRequested: false, installationStatus: 200,
    revoked: new Set<string>(), releaseCallback, releaseInstallation
  }
  const json = (route: Route, status: number, body: unknown) => route.fulfill({ status, headers: cors, contentType: 'application/json', body: JSON.stringify(body) })
  await context.route('**/capabilities', route => json(route, 200, {
    authMode: 'bff-v1', githubTokenInBrowser: false, authProvider: state.provider,
    repositoryInstallationRequired: state.provider === 'github_app', githubAppSlug: 'qa100-synthetic'
  }))
  await context.route('**/session', route => {
    const request = route.request()
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    if (request.method() === 'DELETE') {
      state.revoked.add(request.headers()['x-tronide-session'])
      return route.fulfill({ status: 204, headers: cors })
    }
    return json(route, 200, { login: LOGIN, repositoryInstallationRequired: state.provider === 'github_app' })
  })
  await context.route('**/installations', async route => {
    const request = route.request()
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    const replacement = request.headers()['x-tronide-session'] === REPLACEMENT
    if (replacement && state.holdInstallation) {
      state.installationRequested = true
      await installationReady
    }
    const status = replacement ? state.installationStatus : 200
    // The old session retains its own provider policy during rollback; changing
    // the next authorization provider must not rewrite this fixture's history.
    const provider = replacement ? state.provider : 'oauth_app'
    await json(route, status, status === 200
      ? { provider, required: provider === 'github_app', installed: true, installations: [], installUrl: 'https://github.com/apps/qa100-synthetic/installations/new' }
      : { error: 'installation_status_unavailable' }).catch(() => {})
  })
  await context.route('**/qa100-callback-ready', async route => {
    state.callbackRequested = true
    await callbackReady
    await route.fulfill({ status: 200, body: 'Synthetic callback ready' }).catch(() => {})
  })
  await context.route('**/oauth/start?**', async route => {
    state.flow++
    const channel = new URL(route.request().url()).searchParams.get('channel')
    const data = { source: 'tronide-github-oauth', channel, session: state.flow === 1 ? FIRST : REPLACEMENT, login: LOGIN, userId: 100 }
    await route.fulfill({ contentType: 'text/html', body: `<!doctype html><h1>Synthetic OAuth provider</h1><button id="approve">Approve synthetic session</button><script>document.getElementById('approve').onclick=async()=>{${state.holdCallback ? "await fetch('/qa100-callback-ready');" : ''}opener.postMessage(${JSON.stringify(data)},${JSON.stringify(new URL(page.url()).origin)})}</script>` })
  })
  await blockCompilerSources(page)
  await gotoHome(page)
  const popupWait = page.waitForEvent('popup')
  await header(page).click()
  const popup = await popupWait
  await popup.locator('#approve').click()
  await expect(header(page)).toContainText(LOGIN)
  const advanced = page.locator('[data-id="landingAdvancedToolsToggle"]')
  if (await advanced.getAttribute('aria-expanded') === 'false') await advanced.click()
  // The initial header action has no native Home trigger to expose its 650ms
  // duplicate-click cooldown. This normal completion wait is not the held race.
  await page.waitForTimeout(700)
  return state
}

async function reconnect (page: Page) {
  const opened = page.waitForEvent('popup')
  await connect(page).click()
  const popup = await opened
  await popup.locator('#approve').waitFor()
  return popup
}

const storedSession = (page: Page) => page.evaluate(() => sessionStorage.getItem('tronide.github.session'))
const latestNotification = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('tronide.home.notifications') || '[]')[0]?.title)

async function disconnect (page: Page, entry: 'home' | 'header') {
  if (entry === 'header') {
    await header(page).click()
    await page.locator('[data-id="headerGithubDisconnect"]').click()
  } else await page.locator('[data-id="landingGithubTokenDisconnect"]').click()
  await expect(header(page)).toHaveAccessibleName('Connect GitHub')
  expect(await storedSession(page)).toBeNull()
}

test('I11: normal popup reconnect replaces and revokes only the old session', { tag: '@gate' }, async ({ page, context }) => {
  const state = await fixture(page, context)
  const popup = await reconnect(page)
  await popup.locator('#approve').click()
  await expect.poll(() => state.revoked.has(FIRST)).toBe(true)
  expect(await storedSession(page)).toBe(REPLACEMENT)
  expect(state.revoked.has(REPLACEMENT)).toBe(false)
  await expect(header(page)).toContainText(LOGIN)
})

test('I11: cancelled popup reconnect preserves the valid original session', { tag: '@gate' }, async ({ page, context }) => {
  const state = await fixture(page, context)
  const popup = await reconnect(page)
  await popup.close()
  await expect(page.locator('[data-shared="tooltipPopup"]').filter({ hasText: 'GitHub connection was not completed. No authorization result was received. Please reconnect.' }).first()).toBeVisible()
  expect(await storedSession(page)).toBe(FIRST)
  expect(state.revoked.size).toBe(0)
  await expect(header(page)).toContainText(LOGIN)
})

test('I11: disconnect supersedes an already-approved callback and revokes the late session', { tag: '@gate' }, async ({ page, context }) => {
  const state = await fixture(page, context)
  state.holdCallback = true
  try {
    const popup = await reconnect(page)
    await popup.locator('#approve').click()
    await expect.poll(() => state.callbackRequested).toBe(true)
    await disconnect(page, 'home')
    await expect.poll(() => state.revoked.has(FIRST)).toBe(true)
    state.releaseCallback() // No user action after Disconnect.
    await expect.poll(() => state.revoked.has(REPLACEMENT)).toBe(true)
    expect(await storedSession(page)).toBeNull()
    await expect(header(page)).toHaveAccessibleName('Connect GitHub')
    expect(await latestNotification(page)).toBe('GitHub disconnected')
  } finally { state.releaseCallback() }
})

for (const status of [200, 500]) test(`I11: disconnect wins over late installation ${status} without restoring the old session`, { tag: '@gate' }, async ({ page, context }) => {
  const state = await fixture(page, context)
  state.provider = 'github_app'
  state.holdInstallation = true
  state.installationStatus = status
  try {
    const popup = await reconnect(page)
    await popup.locator('#approve').click()
    await expect.poll(() => state.installationRequested).toBe(true)
    expect(await storedSession(page)).toBe(REPLACEMENT)
    await disconnect(page, status === 200 ? 'home' : 'header')
    await expect.poll(() => state.revoked.has(REPLACEMENT)).toBe(true)
    const notification = await latestNotification(page)
    state.releaseInstallation()
    await expect.poll(() => state.revoked.has(FIRST)).toBe(true)
    expect(await storedSession(page)).toBeNull()
    await expect(header(page)).toHaveAccessibleName('Connect GitHub')
    await expect(page.locator('[data-id="landingGithubAppInstall"]')).toHaveCount(0)
    expect(await latestNotification(page)).toBe(notification)
  } finally { state.releaseInstallation() }
})

test('I11: temporary installation failure preserves the valid new connection', { tag: '@gate' }, async ({ page, context }) => {
  const state = await fixture(page, context)
  state.provider = 'github_app'
  state.installationStatus = 500
  const popup = await reconnect(page)
  await popup.locator('#approve').click()
  await expect.poll(() => state.revoked.has(FIRST)).toBe(true)
  expect(await storedSession(page)).toBe(REPLACEMENT)
  expect(state.revoked.has(REPLACEMENT)).toBe(false)
  await expect(header(page)).toContainText(LOGIN)
  await expect(page.locator('[data-id="landingGithubAppInstall"]')).toHaveText('Check repository access')
  await page.locator('[data-id="headerNotificationsButton"]').click()
  await expect(page.locator('[data-id="headerNotificationsPanel"]')).toContainText('GitHub request failed.')
})
