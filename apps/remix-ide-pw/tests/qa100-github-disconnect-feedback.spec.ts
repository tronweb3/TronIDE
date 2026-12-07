import { expect, Page, Route, test } from '@playwright/test'
import { blockCompilerSources, dismissWelcomeModal, gotoHome } from './helpers'

const SESSION = 'qa100_' + 'r'.repeat(37)
const USER = 'qa100-revocation-user'
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,DELETE,OPTIONS' }
const copy: Record<string, string> = {
  en: 'GitHub disconnected in this tab.',
  'zh-CN': 'GitHub 已在此标签页断开连接。',
  'zh-TW': 'GitHub 已在此分頁中斷連線。'
}

for (const revokeStatus of [204, 500]) test(`I12: disconnect feedback reports tab scope after BFF ${revokeStatus}, with the copied-session consumer`, { tag: '@gate' }, async ({ page, context }) => {
  let revoked = false
  let deleteRequests = 0
  let other: Page
  const json = (route: Route, status: number, body: unknown) => route.fulfill({ status, headers: cors, contentType: 'application/json', body: JSON.stringify(body) })
  // Only the remote OAuth/BFF is mocked. The product's popup checks, opaque
  // handle persistence, Disconnect and native copied-tab lock/Retry are real.
  await context.route('**/capabilities', route => json(route, 200, { authMode: 'bff-v1', githubTokenInBrowser: false, authProvider: 'oauth_app', repositoryInstallationRequired: false }))
  for (const pattern of ['**/session', '**/installations']) await context.route(pattern, route => {
    const request = route.request()
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    if (request.method() === 'DELETE') {
      deleteRequests++
      expect(request.headers()['x-tronide-session']).toBe(SESSION)
      revoked = revokeStatus === 204
      return revokeStatus === 204 ? route.fulfill({ status: 204, headers: cors }) : json(route, 500, { error: 'synthetic_revocation_unavailable' })
    }
    if (revoked) return json(route, 401, { error: 'authorization_revoked' })
    return json(route, 200, new URL(request.url()).pathname.endsWith('/session')
      ? { login: USER, repositoryInstallationRequired: false }
      : { provider: 'oauth_app', required: false, installed: true, installations: [] })
  })
  await context.route('**/oauth/start?**', route => {
    const channel = new URL(route.request().url()).searchParams.get('channel')
    const data = { source: 'tronide-github-oauth', channel, session: SESSION, login: USER, userId: 100 }
    return route.fulfill({ contentType: 'text/html', body: `<!doctype html><button id="approve">Approve synthetic session</button><script>document.getElementById('approve').onclick=()=>opener.postMessage(${JSON.stringify(data)},${JSON.stringify(new URL(page.url()).origin)})</script>` })
  })
  await blockCompilerSources(page)
  await gotoHome(page)
  const popupWait = page.waitForEvent('popup')
  await page.locator('[data-id="headerGithubConnect"]').click()
  const popup = await popupWait
  await popup.locator('#approve').click()
  await expect(page.locator('[data-id="headerGithubConnect"]')).toContainText(USER)

  const copied = context.waitForEvent('page')
  await page.evaluate(() => window.open(location.origin, 'qa100-copied-revocation-session'))
  other = await copied
  await blockCompilerSources(other)
  await expect(other.getByRole('button', { name: 'Retry', exact: true })).toBeVisible()
  expect(await other.evaluate(() => sessionStorage.getItem('tronide.github.session'))).toBe(SESSION)
  const advanced = page.locator('[data-id="landingAdvancedToolsToggle"]')
  if (await advanced.getAttribute('aria-expanded') === 'false') await advanced.click()
  await page.locator('[data-id="landingGithubTokenDisconnect"]').click()
  await expect(page.locator('[data-id="headerGithubConnect"]')).toHaveAccessibleName('Connect GitHub')
  expect(await page.evaluate(() => sessionStorage.getItem('tronide.github.session'))).toBeNull()
  await expect.poll(() => deleteRequests).toBe(1)

  await page.locator('[data-id="headerNotificationsButton"]').click()
  for (const locale of ['en', 'zh-CN', 'zh-TW', 'en']) {
    await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
    const notifications = page.locator('[data-id="headerNotificationsPanel"]')
    if (!await notifications.isVisible()) await page.locator('[data-id="headerNotificationsButton"]').click()
    await expect(notifications).toContainText(copy[locale])
    await expect(notifications).not.toContainText('The TronIDE GitHub session was revoked.')
  }

  await page.close()
  await other.getByRole('button', { name: 'Retry', exact: true }).click()
  await dismissWelcomeModal(other)
  const header = other.locator('[data-id="headerGithubConnect"]')
  if (revokeStatus === 204) {
    await expect(header).toHaveAccessibleName('Connect GitHub')
    expect(await other.evaluate(() => sessionStorage.getItem('tronide.github.session'))).toBeNull()
  } else {
    await expect(header).toContainText(USER)
    expect(await other.evaluate(() => sessionStorage.getItem('tronide.github.session'))).toBe(SESSION)
  }
  // Persisted notification also stays honest when read in the copied tab.
  await other.locator('[data-id="headerNotificationsButton"]').click()
  await expect(other.locator('[data-id="headerNotificationsPanel"]')).toContainText(copy.en)
})
