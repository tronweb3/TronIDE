import { test, expect, Page } from '@playwright/test'
import { openAIAdvancedSettings, gotoHome, blockCompilerSources } from './helpers'

const endpoint = 'https://api.bankofai.io/v1/messages'
const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-expose-headers': 'retry-after' }
const success = { id: 'qa', type: 'message', role: 'assistant', model: 'claude-sonnet-4-6', content: [{ type: 'text', text: 'QA-RECOVERED-ONCE' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('usageIntroductionModalOpened', 'true'))
  await blockCompilerSources(page)
})
async function prepare (page: Page) {
  await gotoHome(page)
  await page.locator('[data-id="aiWorkspaceActionsToggle"]').setChecked(false, { force: true })
  await page.locator('[data-id="aiStreamingToggle"]').setChecked(false, { force: true })
  await page.locator('[data-id="aiApiKeyInput"]').fill('qa-synthetic-not-a-credential')
}
async function send (page: Page) {
  const input = page.locator('.textarea-wrapper textarea')
  await input.fill('Synthetic error handling QA')
  await input.press('Enter')
}
async function expectMetrics (page: Page, expected: string) {
  const header = page.locator('.ai-topset-wrapper .ant-collapse-header')
  if (await header.getAttribute('aria-expanded') === 'false') await header.click()
  await openAIAdvancedSettings(page)
  const details = page.locator('[data-id="aiLocalMetricsDetails"]')
  if (!await details.evaluate((element: HTMLDetailsElement) => element.open)) await details.locator('summary').click()
  await expect(details).toContainText(expected)
}

test('AI-RETRY: quota failures do not retry and the owned hint follows locale and reload', { tag: '@gate' }, async ({ page }) => {
  let calls = 0
  await page.route(endpoint, route => {
    calls++
    return route.fulfill({ status: 429, headers, contentType: 'application/json', body: JSON.stringify({ error: { type: 'insufficient_quota', message: 'Synthetic exhausted quota' } }) })
  })
  await prepare(page); await send(page)
  const error = page.locator('.other-dialogue-item.error-item')
  await expect(error).toContainText('reported insufficient quota or budget')
  await expectMetrics(page, 'requests 1 · succeeded 0 · failed 1 · cancelled 0')
  const languages = page.locator('select').filter({ has: page.locator('option[value="zh-CN"]') }).first()
  await languages.selectOption('zh-CN')
  await expect(error).toContainText('额度或预算不足')
  await languages.selectOption('zh-TW')
  await expect(error).toContainText('額度或預算不足')
  await page.reload()
  // Reload opens settings and starts a fresh conversation. Reveal the persisted history through the UI.
  const reloadedSettings = page.locator('.ai-topset-wrapper .ant-collapse-header')
  await expect(reloadedSettings).toHaveAttribute('aria-expanded', 'true')
  await reloadedSettings.click()
  await page.locator('[data-id="aiToggleEarlierConversations"]').click()
  await expect(page.locator('.other-dialogue-item.error-item')).toContainText('額度或預算不足')
  expect(calls).toBe(1)
})

test('AI-RETRY: transient 503 retries once, with no duplicate answer or usage count', { tag: '@gate' }, async ({ page }) => {
  let calls = 0
  await page.route(endpoint, route => {
    calls++
    return route.fulfill({ status: calls === 1 ? 503 : 200, headers, contentType: 'application/json', body: JSON.stringify(calls === 1 ? { error: { message: 'Synthetic gateway failure' } } : success) })
  })
  await prepare(page); await send(page)
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RECOVERED-ONCE')
  await expect(page.locator('.other-dialogue-item.error-item')).toHaveCount(0)
  expect(calls).toBe(2)
  await expectMetrics(page, 'requests 1 · succeeded 1 · failed 0 · cancelled 0')
})

for (const failure of ['503', 'network']) {
  test(`AI-RETRY: persistent ${failure} stops after two attempts with an actionable hint`, { tag: '@gate' }, async ({ page }) => {
    let calls = 0
    await page.route(endpoint, route => {
      calls++
      return failure === 'network' ? route.abort('failed') : route.fulfill({ status: 503, headers, contentType: 'text/html', body: '<html>Service Unavailable</html>' })
    })
    await prepare(page); await send(page)
    const error = page.locator('.other-dialogue-item.error-item')
    await expect(error).toContainText(failure === 'network' ? 'this does not confirm quota exhaustion' : 'AI service is temporarily unavailable')
    expect(calls).toBe(2)
    await expectMetrics(page, 'requests 1 · succeeded 0 · failed 1 · cancelled 0')
  })
}

test('AI-RETRY: Esc cancels the cooldown without another request', { tag: '@gate' }, async ({ page }) => {
  let calls = 0
  await page.route(endpoint, route => {
    calls++
    return route.fulfill({ status: 429, headers: { ...headers, 'retry-after': '4' }, contentType: 'application/json', body: JSON.stringify({ error: { type: 'rate_limit_error', message: 'Synthetic rate limit' } }) })
  })
  await prepare(page); await send(page)
  await expect.poll(() => calls).toBe(1)
  await page.keyboard.press('Escape')
  await expect(page.locator('.ai-response-notice')).toContainText('Stopped')
  await expect(page.locator('.other-dialogue-item.error-item')).toHaveCount(0)
  await expectMetrics(page, 'requests 1 · succeeded 0 · failed 0 · cancelled 1')
  // Negative assertion spans the advertised retry window, not a UI readiness wait.
  await page.waitForTimeout(4300)
  expect(calls).toBe(1)
})
