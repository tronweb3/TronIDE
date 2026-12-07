import { expect, Page, Route, test } from '@playwright/test'
import { ensureSidePanel, gotoHome, seedGithubBffSession } from './helpers'

const SESSION_MESSAGE = 'GitHub session has expired or was revoked. Connect GitHub again from the Home tab, then try again.'

function json (route: Route, status: number, body: unknown) {
  return route.fulfill({
    status,
    contentType: 'application/json',
    headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST, OPTIONS' },
    body: JSON.stringify(body)
  })
}

async function preparePush (page: Page) {
  const state = { status: 503, accessStatus: 401, accessible: false, pushes: 0, diagnoses: 0 }
  // Isolated browser and synthetic session only. Every Git and BFF endpoint
  // used here is fulfilled locally; no repository or real account is written.
  await page.route('**/git/**', route => {
    if (route.request().method() === 'OPTIONS') return json(route, 204, null)
    state.pushes++
    return json(route, state.status, { error: 'fixture_git_response' })
  })
  await page.route('**/repository-access*', route => {
    if (route.request().method() === 'OPTIONS') return json(route, 204, null)
    state.diagnoses++
    return json(route, state.accessStatus, state.accessStatus === 401
      ? { error: 'invalid_session' }
      : { required: true, installed: true, accessible: state.accessible })
  })
  await gotoHome(page)
  await seedGithubBffSession(page)
  await ensureSidePanel(page, 'gitPanel', '[data-id="gitPanel"]')
  await expect(page.locator('[data-id="gitInit"]')).toBeEnabled()
  await page.locator('[data-id="gitInit"]').click()
  await page.locator('[data-id="gitStageAll"]').click()
  await expect(page.locator('[data-id="gitUnstageFile"]').first()).toBeVisible()
  await page.locator('[data-id="gitCommitMessage"]').fill('test(github): create isolated push fixture')
  await page.locator('[data-id="gitCommit"]').click()
  await expect(page.locator('[data-id="gitLogEntry"]').first()).toContainText('create isolated push fixture')
  await page.locator('[data-id="gitAddRemoteUrl"]').fill('https://github.com/tronide-test/auth-fixture.git')
  await page.locator('[data-id="gitAddRemote"]').click()
  await expect(page.locator('[data-id="gitStatus"]')).toContainText('Use Fetch to retry.')
  await expect(page.locator('[data-id="gitBusy"]')).toHaveCount(0)
  await expect(page.locator('[data-id="gitPush"]')).toBeEnabled()
  state.pushes = 0
  state.diagnoses = 0
  return state
}

test('TC-GIT-AUTH-001: expired session shows reconnect guidance in all locales, with a bounded retry', { tag: '@gate' }, async ({ page }) => {
  const state = await preparePush(page)
  state.status = 401
  await page.locator('[data-id="gitPush"]').click()
  const status = page.locator('[data-id="gitStatus"]')
  await expect(status).toHaveText('Push failed: ' + SESSION_MESSAGE)
  await expect(page.locator('[data-id="gitBusy"]')).toHaveCount(0)
  await expect(page.locator('[data-id="gitRemoteAuthHint"]')).toBeVisible()
  expect(state.pushes).toBe(2)
  expect(state.diagnoses).toBe(1)
  expect(await page.evaluate(() => window.sessionStorage.getItem('tronide.github.session'))).toBeNull()
  const language = page.locator('[data-id="headerInterfaceLanguage"]')
  await language.selectOption('zh-CN')
  await expect(status).toHaveText('推送失败：GitHub 会话已过期或授权已撤销。请前往首页重新连接 GitHub，然后重试。')
  await language.selectOption('zh-TW')
  await expect(status).toHaveText('推送失敗：GitHub 工作階段已過期或授權已撤銷。請前往首頁重新連線 GitHub，然後重試。')
  await language.selectOption('en')
  await expect(status).toHaveText('Push failed: ' + SESSION_MESSAGE)
  expect(state.pushes).toBe(2)
  expect(state.diagnoses).toBe(1)
  await expect(page.locator('[data-id="gitLogEntry"]').first()).toContainText('create isolated push fixture')
  await page.locator('[data-id="gitPush"]').click()
  await expect(status).toContainText('Connect to GitHub first')
  expect(state.pushes).toBe(2)
  expect(state.diagnoses).toBe(1)
})

test('TC-GIT-AUTH-002: repository-specific 401 and 403 keep the valid session and access guidance', { tag: '@gate' }, async ({ page }) => {
  const state = await preparePush(page)
  state.accessStatus = 200
  for (const code of [401, 403]) {
    state.status = code
    await page.locator('[data-id="gitPush"]').click()
    await expect(page.locator('[data-id="gitStatus"]')).toContainText('could not write to tronide-test/auth-fixture')
    await expect(page.locator('[data-id="gitStatus"]')).toContainText('account write permission, App repository selection and branch rules')
    await expect(page.locator('[data-id="gitBusy"]')).toHaveCount(0)
    await expect(page.locator('[data-id="gitPush"]')).toBeEnabled()
    expect(await page.evaluate(() => window.sessionStorage.getItem('tronide.github.session'))).toContain('test_bff_session')
  }
  expect(state.pushes).toBe(3)
  expect(state.diagnoses).toBe(2)
})

test('TC-GIT-AUTH-003: diagnosis outage preserves the HTTP failure without falsely disconnecting', { tag: '@gate' }, async ({ page }) => {
  const state = await preparePush(page)
  state.status = 401
  state.accessStatus = 503
  await page.locator('[data-id="gitPush"]').click()
  await expect(page.locator('[data-id="gitStatus"]')).toHaveText(/^Push failed: HTTP Error: 401\b/)
  await expect(page.locator('[data-id="gitStatus"]')).not.toContainText(/expired|canceled|repository access/i)
  await expect(page.locator('[data-id="gitPush"]')).toBeEnabled()
  expect(state.pushes).toBe(2)
  expect(state.diagnoses).toBe(1)
  expect(await page.evaluate(() => window.sessionStorage.getItem('tronide.github.session'))).toContain('test_bff_session')
})
