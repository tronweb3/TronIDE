import { test, expect, type Route } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { gotoHome } from './helpers'

// Exported by the Java backend's OAuthPopupHttpTest with -Doauth.popup.fixtures=DIR.
// These are real controller responses, including the generated page script and CSP.
const fixtureDirectory = process.env.TRONIDE_OAUTH_POPUP_FIXTURES
type PopupResponse = { status: number, headers: Record<string, string>, body: string, origin: string, channel: string }
const incomplete = {
  en: 'GitHub connection was not completed. No authorization result was received. Please reconnect.',
  'zh-CN': 'GitHub 连接未完成，未收到授权结果。请重新连接。',
  'zh-TW': 'GitHub 連線未完成，未收到授權結果。請重新連線。'
}
const unavailable = {
  en: 'GitHub connection is temporarily unavailable. Please try again later.',
  'zh-CN': 'GitHub 连接服务暂时不可用，请稍后重试。',
  'zh-TW': 'GitHub 連線服務暫時無法使用，請稍後重試。'
}
const rateLimited = {
  en: 'Too many GitHub connection attempts. Wait as indicated in the popup, then try again.',
  'zh-CN': 'GitHub 连接请求过于频繁，请按弹窗提示等待后重试。',
  'zh-TW': 'GitHub 連線請求過於頻繁，請依彈出視窗提示等待後重試。'
}
const authorizationFailed = {
  en: 'GitHub authorization failed.',
  'zh-CN': 'GitHub 授权失败，请重试。',
  'zh-TW': 'GitHub 授權失敗，請重試。'
}

test.describe('OAuth generated error pages', () => {
  test.skip(!fixtureDirectory, 'Provide backend-generated responses via TRONIDE_OAUTH_POPUP_FIXTURES')

  for (const [scenario, locale, notifies, retryAfter] of [
    ['start_limit', 'en', true, 60], ['start_rate', 'zh-CN', true, 0], ['start_save', 'zh-TW', true, 0],
    ['callback_limit', 'zh-CN', false, 60], ['callback_rate', 'en', false, 0],
    ['callback_consume', 'zh-TW', false, 0], ['callback_save', 'zh-CN', true, 0],
    ['start_limit_remaining_13', 'en', true, 13], ['callback_limit_remaining_13', 'zh-CN', false, 13],
    ['start_limit_cors', 'zh-CN', true, 60], ['start_limit', 'zh-TW', true, 60],
    ['callback_denied', 'zh-CN', true, 0], ['callback_denied', 'zh-TW', true, 0]
  ] as const) {
    test(scenario + ' (' + locale + ') remains readable and never reports cancellation', async ({ page, context }) => {
      const response: PopupResponse = JSON.parse(fs.readFileSync(path.join(fixtureDirectory!, scenario + '.json'), 'utf8'))
      await context.route('**/capabilities', route => route.fulfill({
        headers: { 'access-control-allow-origin': '*' },
        json: { authMode: 'bff-v1', githubTokenInBrowser: false, authProvider: 'oauth_app', repositoryInstallationRequired: false }
      }))
      let channel = ''
      const fulfill = (route: Route) => route.fulfill({
        status: response.status,
        headers: response.headers,
        // Rebind only the synthetic fixture's origin/channel; do not replace the script or CSP.
        body: response.body.split(JSON.stringify(response.origin)).join(JSON.stringify(new URL(page.url()).origin))
          .split(JSON.stringify(response.channel)).join(JSON.stringify(channel))
      })
      await context.route('**/oauth/start?**', async route => {
        const url = new URL(route.request().url())
        channel = url.searchParams.get('channel')!
        if (scenario.startsWith('callback')) {
          url.pathname = url.pathname.replace(/\/oauth\/start$/, '/callback')
          url.search = ''
          // Playwright only routes the first request in an HTTP redirect chain.
          // A fresh navigation lets the callback replay its actual response and CSP.
          return route.fulfill({ contentType: 'text/html', body: `<script>location.replace(${JSON.stringify(url.toString())})</script>` })
        }
        return fulfill(route)
      })
      await context.route('**/callback', fulfill)
      await gotoHome(page)
      await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
      const popupEvent = page.waitForEvent('popup')
      await page.locator('[data-id="headerGithubConnect"]').click()
      const popup = await popupEvent
      let text = 'GitHub connection is temporarily unavailable.'
      if (retryAfter) text = `Wait ${retryAfter} seconds`
      else if (scenario === 'callback_denied') text = 'GitHub connection could not be completed.'
      await expect(popup.locator('body')).toContainText(text)
      if (retryAfter) {
        expect(response.status).toBe(429)
        expect(Object.entries(response.headers).find(([key]) => key.toLowerCase() === 'retry-after')?.[1]).toBe(String(retryAfter))
      }
      if (scenario.startsWith('start')) {
        const vary = Object.entries(response.headers).find(([key]) => key.toLowerCase() === 'vary')?.[1]
        expect(vary?.toLowerCase().split(/,\s*/).sort()).toEqual(['accept', 'origin'])
      }
      await expect(popup.locator('html')).toHaveAttribute('lang', 'en')
      await expect(popup.locator('body')).not.toContainText(/\p{Script=Han}/u)
      await expect(popup.getByRole('button', { name: 'Close window', exact: true })).toBeVisible()
      if (notifies) {
        let message = unavailable[locale]
        if (retryAfter) message = rateLimited[locale]
        else if (scenario === 'callback_denied') message = authorizationFailed[locale]
        await expect(page.locator('body')).toContainText(message)
        // The error remains readable beyond the old 300ms auto-close deadline.
        await popup.waitForTimeout(600)
        expect(popup.isClosed()).toBe(false)
        await popup.getByRole('button', { name: 'Close window', exact: true }).click()
        await expect.poll(() => popup.isClosed()).toBe(true)
        await expect(page.locator('body')).not.toContainText(incomplete[locale])
      } else {
        await popup.getByRole('button', { name: 'Close window', exact: true }).click()
        await expect.poll(() => popup.isClosed()).toBe(true)
        await expect(page.locator('body')).toContainText(incomplete[locale])
      }
      await expect(page.locator('body')).not.toContainText('GitHub connection cancelled.')
      await expect(page.locator('body')).not.toContainText('已取消连接 GitHub。')
      await expect(page.locator('body')).not.toContainText('已取消連線 GitHub。')
    })
  }

  test('error explanations survive missing JavaScript and missing opener', async ({ browser }) => {
    const response: PopupResponse = JSON.parse(fs.readFileSync(path.join(fixtureDirectory!, 'callback_rate.json'), 'utf8'))
    for (const javaScriptEnabled of [false, true]) {
      const context = await browser.newContext({ javaScriptEnabled })
      try {
        await context.route('https://bff.fixture.test/callback', route => route.fulfill({
          status: response.status, headers: response.headers, body: response.body
        }))
        const page = await context.newPage()
        const errors: string[] = []
        page.on('pageerror', error => errors.push(error.message))
        await page.goto('https://bff.fixture.test/callback')
        await expect(page.locator('body')).toContainText('GitHub connection is temporarily unavailable.')
        await expect(page.locator('body')).not.toContainText(/\p{Script=Han}/u)
        expect(errors).toEqual([])
      } finally { await context.close() }
    }
  })
})
