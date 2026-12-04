import { BrowserContext, expect, Page, Route, test, TestInfo } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { blockCompilerSources, dismissWelcomeModal, gotoHome } from './helpers'

const FIRST = 'qa100_' + 'p'.repeat(37)
const REPLACEMENT = 'qa100_' + 'q'.repeat(37)
const LOGIN = 'qa100-header-synthetic'
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,DELETE,OPTIONS' }
const header = (page: Page) => page.locator('[data-id="headerGithubConnect"]')
const errorToast = (page: Page) => page.locator('.ant-message-error').filter({ hasText: 'GitHub authorization failed.' })

async function fixture (page: Page, context: BrowserContext, info: TestInfo) {
  const origin = new URL(String(info.project.use.baseURL)).origin
  const state = { flows: 0, revoked: [] as string[] }
  // The public controls, popup and plugin queue are real. Only the remote
  // OAuth/BFF is synthetic; no real handle, provider request or remote write.
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  const json = (route: Route, body: unknown) => route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify(body) })
  await context.route('**/capabilities', route => json(route, { authMode: 'bff-v1', githubTokenInBrowser: false, authProvider: 'oauth_app', repositoryInstallationRequired: false }))
  for (const pattern of ['**/session', '**/installations']) {
    await context.route(pattern, route => {
      const request = route.request()
      if (request.method() === 'DELETE') state.revoked.push(request.headers()['x-tronide-session'])
      if (request.method() === 'OPTIONS' || request.method() === 'DELETE') return route.fulfill({ status: 204, headers: cors })
      return json(route, pattern === '**/session'
        ? { login: LOGIN, repositoryInstallationRequired: false }
        : { provider: 'oauth_app', required: false, installed: true, installations: [] })
    })
  }
  await context.route('**/oauth/start?**', route => {
    const channel = new URL(route.request().url()).searchParams.get('channel')
    const session = ++state.flows === 1 ? FIRST : REPLACEMENT
    const data = { source: 'tronide-github-oauth', channel, session, login: LOGIN, userId: 100 }
    return route.fulfill({ contentType: 'text/html', body: `<!doctype html><h1>Synthetic OAuth account choice</h1><p>Still waiting for the user to continue.</p><button id="approve">Continue as ${LOGIN}</button><script>document.getElementById('approve').onclick=()=>opener.postMessage(${JSON.stringify(data)},${JSON.stringify(origin)})</script>` })
  })
  await blockCompilerSources(page)
  await gotoHome(page)
  await dismissWelcomeModal(page)
  await expect(header(page)).toHaveAccessibleName('Connect GitHub')
  expect(await page.evaluate(() => sessionStorage.getItem('tronide.github.session'))).toBeNull()
  return state
}

async function openHeader (page: Page, reconnect = false) {
  if (reconnect) await header(page).click()
  const opened = page.waitForEvent('popup')
  const clickedAt = Date.now()
  await (reconnect ? page.locator('[data-id="headerGithubReconnect"]') : header(page)).click()
  const popup = await opened
  await popup.locator('#approve').waitFor({ state: 'visible' })
  return { popup, clickedAt }
}

for (const mode of ['pending', 'pending reconnect', 'normal', 'cancel'] as const) {
  test(`QA100-I20: header OAuth ${mode}`, { tag: '@gate' }, async ({ page, context }, info) => {
    const state = await fixture(page, context, info)
    if (mode === 'pending reconnect') {
      const first = await openHeader(page)
      await first.popup.locator('#approve').click()
      await expect(header(page)).toContainText(LOGIN)
      expect(await page.evaluate(() => sessionStorage.getItem('tronide.github.session'))).toBe(FIRST)
      // The already-finished normal first connection has a 650ms click cooldown.
      // This is before the independently held reconnect, not its pending race.
      await page.waitForTimeout(700)
    }
    const { popup, clickedAt } = await openHeader(page, mode === 'pending reconnect')
    const observations: Record<string, unknown> = { mode, entry: 'public header', clickedAt: new Date(clickedAt).toISOString(), syntheticRemoteOnly: true }
    try {
      if (mode.startsWith('pending')) {
      // Use the real ten-second queue budget: no shortened timers, injected
      // session, private plugin call, or early approval conceals the boundary.
        const prematureErrorVisible = await errorToast(page).waitFor({ state: 'visible', timeout: 14000 }).then(() => true, () => false)
        Object.assign(observations, {
          elapsedMs: Date.now() - clickedAt,
          prematureErrorVisible,
          errorText: prematureErrorVisible ? await errorToast(page).innerText() : null,
          popupOpen: !popup.isClosed(),
          awaitingContinue: await popup.locator('#approve').isVisible(),
          priorSessionPreserved: await page.evaluate(expected => sessionStorage.getItem('tronide.github.session') === expected, mode === 'pending reconnect' ? FIRST : null)
        })
        await page.screenshot({ path: info.outputPath('main-pending.png'), fullPage: true })
        await popup.screenshot({ path: info.outputPath('popup-pending.png'), fullPage: true })
        expect(observations.elapsedMs).toBeGreaterThanOrEqual(10000)
        expect(observations.popupOpen).toBe(true)
        expect(observations.awaitingContinue).toBe(true)
        expect(observations.priorSessionPreserved).toBe(true)
        await popup.locator('#approve').click()
        await expect(header(page)).toContainText(LOGIN)
        const expected = mode === 'pending reconnect' ? REPLACEMENT : FIRST
        await expect.poll(() => page.evaluate(() => sessionStorage.getItem('tronide.github.session'))).toBe(expected)
        if (mode === 'pending reconnect') await expect.poll(() => state.revoked.includes(FIRST)).toBe(true)
        Object.assign(observations, { eventualSuccess: true, elapsedAtSuccessMs: Date.now() - clickedAt, popupClosedAfterSuccess: popup.isClosed(), flows: state.flows })
        await page.screenshot({ path: info.outputPath('after-continue.png'), fullPage: true })
        expect(prematureErrorVisible, 'A valid pending OAuth flow must not be reported as failed by the plugin queue').toBe(false)
      } else if (mode === 'normal') {
        await popup.locator('#approve').click()
        await expect(header(page)).toContainText(LOGIN, { timeout: 8000 })
        expect(await errorToast(page).count()).toBe(0)
        expect(await page.evaluate(() => sessionStorage.getItem('tronide.github.session'))).toBe(FIRST)
        Object.assign(observations, { eventualSuccess: true, elapsedMs: Date.now() - clickedAt, genericErrorVisible: false, flows: state.flows })
      } else {
        await popup.close()
        const cancelled = page.locator('[data-shared="tooltipPopup"]').filter({ hasText: 'GitHub connection was not completed. No authorization result was received. Please reconnect.' }).first()
        await expect(cancelled).toBeVisible()
        await expect(header(page)).toHaveAccessibleName('Connect GitHub')
        expect(await errorToast(page).count()).toBe(0)
        expect(await page.evaluate(() => sessionStorage.getItem('tronide.github.session'))).toBeNull()
        Object.assign(observations, { cancelledFeedback: await cancelled.innerText(), elapsedMs: Date.now() - clickedAt, genericErrorVisible: false, flows: state.flows })
        await page.screenshot({ path: info.outputPath('cancel-feedback.png'), fullPage: true })
      }
    } finally {
      writeFileSync(info.outputPath('observations.json'), JSON.stringify(observations, null, 2))
      if (!popup.isClosed()) await popup.close()
    }
  })
}
