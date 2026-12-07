import { BrowserContext, ElementHandle, expect, Page, Route, test } from '@playwright/test'
import { blockCompilerSources, gotoHome, seedGithubBffSession } from './helpers'

// Actual product popup/channel flow and session invalidation; BFF responses
// are synthetic. No real GitHub grant, credentials or repository write.
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,DELETE,OPTIONS' }
const json = (route: Route, status: number, body: unknown) => route.fulfill({ status, headers: cors, contentType: 'application/json', body: JSON.stringify(body) })
const synthetic = 'qa250_' + 'a'.repeat(37)
const installUrl = 'https://github.com/apps/qa250-synthetic/installations/new'
const messages = {
  en: ['GitHub session has expired or was revoked. Connect GitHub again from the Home tab, then try again.', 'GitHub connection service is unavailable. Check your connection and try again.'],
  'zh-CN': ['GitHub 会话已过期或授权已撤销。请前往首页重新连接 GitHub，然后重试。', 'GitHub 连接服务暂时不可用。请检查网络连接后重试。'],
  'zh-TW': ['GitHub 工作階段已過期或授權已撤銷。請前往首頁重新連線 GitHub，然後重試。', 'GitHub 連線服務暫時無法使用。請檢查網路連線後重試。']
}
async function endpoints (page: Page, context: BrowserContext) {
  const revoked: string[] = []
  await context.route('**/capabilities', route => json(route, 200, { authMode: 'bff-v1', githubTokenInBrowser: false, authProvider: 'github_app', repositoryInstallationRequired: true, githubAppSlug: 'qa250-synthetic' }))
  await context.route('**/session', route => {
    const request = route.request()
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    if (request.method() === 'DELETE') { revoked.push(request.headers()['x-tronide-session']); return route.fulfill({ status: 204, headers: cors }) }
    return json(route, 200, { login: 'qa250-synthetic', repositoryInstallationRequired: true })
  })
  await context.route('**/oauth/start?**', route => {
    const channel = new URL(route.request().url()).searchParams.get('channel')
    const data = { source: 'tronide-github-oauth', channel, session: synthetic, login: 'qa250-synthetic', userId: 250 }
    return route.fulfill({ contentType: 'text/html', body: `<button id="approve">Approve synthetic session</button><script>document.getElementById('approve').onclick=()=>opener.postMessage(${JSON.stringify(data)},${JSON.stringify(new URL(page.url()).origin)})</script>` })
  })
  await context.route(installUrl, route => route.fulfill({ contentType: 'text/html', body: '<h1>Synthetic repository access</h1>' }))
  return revoked
}
async function approve (page: Page) {
  const wait = page.waitForEvent('popup')
  await page.locator('[data-id="headerGithubConnect"]').click()
  const popup = await wait
  await popup.locator('#approve').click()
}
for (const language of Object.keys(messages)) {
  for (const code of ['authorization_revoked', 'invalid_session']) {
    test(`QA250 #80 ${code} after OAuth is visible in ${language} and explicit reconnect recovers`, async ({ page, context }, info) => {
      const revoked = await endpoints(page, context); let fail = true; let lookups = 0
      await context.route('**/installations', route => {
        if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
        lookups++
        return json(route, fail ? 401 : 200, fail ? { error: code } : { required: true, installed: true, installUrl, installations: [] })
      })
      await blockCompilerSources(page); await gotoHome(page)
      await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(language)
      await approve(page)
      await expect(page.locator('[data-shared="tooltipPopup"]').filter({ hasText: messages[language][0] }).first()).toBeVisible()
      await expect.poll(() => page.evaluate(() => sessionStorage.getItem('tronide.github.session'))).toBeNull()
      await expect.poll(() => revoked.includes(synthetic)).toBe(true)
      const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('tronide.home.notifications') || '[]'))
      expect(stored[0].title).toBe('GitHub connection failed')
      expect(stored.some(item => item.title === 'GitHub connected')).toBe(false)
      await info.attach('failed-current-connection', { body: JSON.stringify({ lookups, revoked, notification: stored[0] }), contentType: 'application/json' })
      fail = false
      // The shared action gate has a fixed cooldown, but current failure is
      // already asserted. Wait its existing650ms contract, not a network race.
      await page.waitForTimeout(700)
      await approve(page)
      await expect(page.locator('[data-id="headerGithubConnect"]')).toContainText('qa250-synthetic')
      await expect.poll(() => page.evaluate(() => sessionStorage.getItem('tronide.github.session'))).toBe(synthetic)
    })
  }
  for (const manage of [false, true]) {
    test(`QA250 #81 ${manage ? 'Manage' : 'Check'} network failure in ${language} is localized and retry opens access`, async ({ page, context }) => {
      await endpoints(page, context); let network = false; let available = manage
      await context.route('**/installations', route => {
        if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
        if (network) return route.abort('failed')
        return json(route, available ? 200 : 502, available ? { required: true, installed: true, installUrl, installations: [] } : { error: 'github_installations_unavailable' })
      })
      await blockCompilerSources(page); await gotoHome(page)
      await seedGithubBffSession(page, 'qa250-synthetic', { mockBff: false })
      const advanced = page.locator('[data-id="landingAdvancedToolsToggle"]')
      if (await advanced.getAttribute('aria-expanded') !== 'true') await advanced.click()
      const button = page.locator('[data-id="landingGithubAppInstall"]')
      await expect(button).toHaveText(manage ? 'Manage repository access' : 'Check repository access')
      await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(language)
      network = true
      const stored = await page.evaluate(() => sessionStorage.getItem('tronide.github.session'))
      await button.click()
      await expect(page.locator('[data-shared="tooltipPopup"]').filter({ hasText: messages[language][1] }).first()).toBeVisible()
      expect(await page.evaluate(() => sessionStorage.getItem('tronide.github.session'))).toBe(stored)
      expect(context.pages()).toHaveLength(1)
      network = false; available = true
      await expect(button).toBeEnabled()
      const popupWait = context.waitForEvent('page'); await button.click()
      const popup = await popupWait
      await expect(popup.getByRole('heading', { name: 'Synthetic repository access' })).toBeVisible()
      await popup.close()
    })
  }
}
for (const action of ['OAuth', 'Manage']) {
  test(`QA250 #80–81 late ${action}401 cannot replace the user's explicit disconnect`, async ({ page, context }) => {
    const revoked = await endpoints(page, context)
    let accessControl: ElementHandle | null = null
    let hold = action === 'OAuth'; let held: Route | undefined
    await context.route('**/installations', route => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
      if (hold) { held = route; return }
      return json(route, 200, { required: true, installed: true, installUrl, installations: [] })
    })
    await blockCompilerSources(page); await gotoHome(page)
    if (action === 'OAuth') await approve(page)
    else await seedGithubBffSession(page, 'qa250-synthetic', { mockBff: false })
    const advanced = page.locator('[data-id="landingAdvancedToolsToggle"]')
    if (await advanced.getAttribute('aria-expanded') !== 'true') await advanced.click()
    if (action === 'Manage') {
      const button = page.locator('[data-id="landingGithubAppInstall"]')
      await expect(button).toHaveText('Manage repository access')
      accessControl = await button.elementHandle()
      hold = true; await button.click()
    }
    await expect.poll(() => Boolean(held)).toBe(true)
    await page.locator('[data-id="landingGithubTokenDisconnect"]').click()
    await expect.poll(() => page.evaluate(() => sessionStorage.getItem('tronide.github.session'))).toBeNull()
    const before = await page.evaluate(() => localStorage.getItem('tronide.home.notifications'))
    const beforeRevoked = revoked.length
    await json(held!, 401, { error: 'invalid_session' })
    // Observe the actual old action settling, not an arbitrary sleep.
    if (action === 'OAuth') await expect.poll(() => revoked.length).toBeGreaterThan(beforeRevoked)
    else await expect.poll(() => accessControl!.getAttribute('aria-busy')).toBeNull()
    expect(await page.evaluate(() => localStorage.getItem('tronide.home.notifications'))).toBe(before)
    expect(await page.evaluate(() => sessionStorage.getItem('tronide.github.session'))).toBeNull()
  })
}
