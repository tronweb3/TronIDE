import { test, expect, Page, Route } from '@playwright/test'
import { blockCompilerSources, gotoHome, seedGithubBffSession, ensureFilePanel } from './helpers'

// Exercise public preview/approval and the real error mapper. All remote
// responses are synthetic; this suite never publishes to a real Gist.
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,PATCH,OPTIONS' }
const reply = (route: Route, status: number, body: unknown) => route.fulfill({ status, contentType: 'application/json', headers: cors, body: JSON.stringify(body) })
const modal = (page: Page) => page.locator('[data-id$="ModalDialogContainer-react"]:visible').last()
const guidance = {
  en: ['Gist not found. It may be deleted or inaccessible to your GitHub account.', "GitHub denied access to this gist. Check the TronIDE GitHub App's Gists permission, then reconnect GitHub from Home and try again."],
  'zh-CN': ['找不到 Gist。它可能已被删除，或你的 GitHub 账户没有访问权限。', 'GitHub 拒绝访问此 Gist。请检查 TronIDE GitHub App 的 Gists 权限，然后从首页重新连接 GitHub 并重试。'],
  'zh-TW': ['找不到 Gist。它可能已被刪除，或你的 GitHub 帳戶沒有存取權限。', 'GitHub 拒絕存取此 Gist。請檢查 TronIDE GitHub App 的 Gists 權限，然後從首頁重新連線 GitHub 並重試。']
}
for (const language of Object.keys(guidance)) {
  for (const status of [404, 403]) {
    test(`QA250 #82 Gist ${status} in ${language} gives specific recovery and waits for renewed approval`, async ({ page }) => {
      const methods: string[] = []; let fail = true
      await page.route('**/api/gists**', route => {
        const method = route.request().method()
        if (method === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
        methods.push(method)
        return reply(route, fail ? status : 201, fail ? { message: status === 404 ? 'Not Found' : 'Resource not accessible by integration' } : { html_url: 'https://gist.github.com/qa250-synthetic' })
      })
      await blockCompilerSources(page); await gotoHome(page); await seedGithubBffSession(page)
      await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(language)
      await ensureFilePanel(page)
      await page.locator('[data-id="fileExplorerNewFilepublishToGist"]').click()
      await expect(page.locator('[data-id="gistPayloadConfirmation"]')).toBeVisible()
      expect(methods).toEqual([])
      await modal(page).locator('.modal-ok').click()
      await expect(modal(page)).toContainText(guidance[language][status === 404 ? 0 : 1])
      expect(methods).toEqual(['POST'])
      const stored = await page.evaluate(() => sessionStorage.getItem('tronide.github.session'))
      expect(stored).toBeTruthy()
      await modal(page).locator('.modal-ok').click()
      fail = false
      await page.locator('[data-id="fileExplorerNewFilepublishToGist"]').click()
      await expect(page.locator('[data-id="gistPayloadConfirmation"]')).toBeVisible()
      expect(methods).toEqual(['POST'])
      await modal(page).locator('.modal-ok').click()
      await expect(modal(page)).toContainText('https://gist.github.com/qa250-synthetic')
      expect(methods).toEqual(['POST', 'POST'])
      expect(await page.evaluate(() => sessionStorage.getItem('tronide.github.session'))).toBe(stored)
    })
  }
}
test('QA250 #82 native network failure keeps actionable guidance without replaying publication', async ({ page }) => {
  let writes = 0
  await page.route('**/api/gists**', route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    writes++; return route.abort('failed')
  })
  await blockCompilerSources(page); await gotoHome(page); await seedGithubBffSession(page); await ensureFilePanel(page)
  const session = await page.evaluate(() => sessionStorage.getItem('tronide.github.session'))
  await page.locator('[data-id="fileExplorerNewFilepublishToGist"]').click()
  await expect(page.locator('[data-id="gistPayloadConfirmation"]')).toBeVisible(); expect(writes).toBe(0)
  await modal(page).locator('.modal-ok').click()
  await expect(modal(page)).toContainText('A network error occurred while contacting github.com. Please check your connection and try again.')
  expect(writes).toBe(1)
  expect(await page.evaluate(() => sessionStorage.getItem('tronide.github.session'))).toBe(session)
})
