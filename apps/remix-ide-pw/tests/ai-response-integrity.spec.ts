import { test, expect, Page } from '@playwright/test'
import { openAIAdvancedSettings, gotoHome, blockCompilerSources } from './helpers'

const endpoint = 'https://api.bankofai.io/v1/messages'
const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }
const message = (content: unknown) => ({ id: 'qa-message', type: 'message', role: 'assistant', model: 'claude-sonnet-4-6', content, stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 2 } })

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('usageIntroductionModalOpened', 'true'))
  await blockCompilerSources(page)
})

async function prepare (page: Page, stream = false, workspaceActions = false) {
  await gotoHome(page)
  await page.locator('[data-id="aiWorkspaceActionsToggle"]').setChecked(workspaceActions, { force: true })
  await page.locator('[data-id="aiStreamingToggle"]').setChecked(stream, { force: true })
  await page.locator('[data-id="aiApiKeyInput"]').fill('qa-synthetic-not-a-credential')
}
async function send (page: Page) {
  const input = page.locator('.textarea-wrapper textarea')
  await input.fill('Synthetic response QA: show a short answer')
  await input.press('Enter')
}
async function metrics (page: Page) {
  const header = page.locator('.ai-topset-wrapper .ant-collapse-header')
  if (await header.getAttribute('aria-expanded') === 'false') await header.click()
  await openAIAdvancedSettings(page)
  const details = page.locator('[data-id="aiLocalMetricsDetails"]')
  await expect(details).toBeVisible()
  if (!await details.evaluate((element: HTMLDetailsElement) => element.open)) await details.locator('summary').click()
  return details
}

for (const thinking of [false, true]) test(`R2-02: all nonstreaming text blocks survive (thinking=${thinking})`, { tag: '@gate' }, async ({ page }) => {
  const content = [...(thinking ? [{ type: 'thinking', thinking: 'QA-HIDDEN-THOUGHT' }] : []), { type: 'text', text: 'QA-FIRST-PART' }, { type: 'text', text: 'QA-SECOND-PART' }]
  await page.route(endpoint, route => route.fulfill({ status: 200, headers, contentType: 'application/json', body: JSON.stringify(message(content)) }))
  await prepare(page)
  await send(page)
  const chat = page.locator('.chat-content-wrapper')
  await expect(chat).toContainText('QA-FIRST-PART')
  await expect(chat).toContainText('QA-SECOND-PART')
  await expect(chat).not.toContainText('QA-HIDDEN-THOUGHT')
  await expect(page.locator('.other-dialogue-item.error-item')).toHaveCount(0)
})

test('R2-03: empty response is a failed request and Retry succeeds without reloading', { tag: '@gate' }, async ({ page }) => {
  let requests = 0
  await page.route(endpoint, route => {
    requests++
    return route.fulfill({ status: 200, headers, contentType: 'application/json', body: JSON.stringify(message(requests === 1 ? [] : [{ type: 'text', text: 'QA-RETRY-SUCCEEDED' }])) })
  })
  await prepare(page)
  await send(page)
  await expect(page.locator('.other-dialogue-item.error-item')).toContainText('The provider returned no valid assistant message.')
  await expect(await metrics(page)).toContainText('requests 1 · succeeded 0 · failed 1 · cancelled 0')
  // The metrics inspection opens the settings overlay. Return to the visible
  // conversation through the same collapse action a user performs.
  const settings = page.locator('.ai-topset-wrapper .ant-collapse-header')
  await expect(settings).toHaveAttribute('aria-expanded', 'true')
  await settings.click()
  await expect(settings).toHaveAttribute('aria-expanded', 'false')
  await page.locator('.re-answer').last().click()
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETRY-SUCCEEDED')
  expect(requests).toBe(2)
  await expect(await metrics(page)).toContainText('requests 2 · succeeded 1 · failed 1 · cancelled 0')
})

test('R2-03: truncated SSE keeps its fragment, reports failure and can retry', { tag: '@gate' }, async ({ page }) => {
  let requests = 0
  await page.route(endpoint, route => {
    requests++
    const chunks = [
      { type: 'message_start', message: message([]) },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: requests === 1 ? 'QA-PARTIAL-ANSWER' : 'QA-COMPLETE-ANSWER' } },
      ...(requests === 1 ? [] : [{ type: 'content_block_stop', index: 0 }, { type: 'message_delta', delta: { stop_reason: 'end_turn' } }, { type: 'message_stop' }])
    ]
    return route.fulfill({ status: 200, headers, contentType: 'text/event-stream', body: chunks.map(chunk => `event: ${chunk.type}\ndata: ${JSON.stringify(chunk)}\n\n`).join('') })
  })
  await prepare(page, true)
  await send(page)
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA-PARTIAL-ANSWER')
  await expect(page.locator('.other-dialogue-item.error-item')).toContainText('The response ended before it was complete.')
  await expect(await metrics(page)).toContainText('requests 1 · succeeded 0 · failed 1 · cancelled 0')
  // The metrics inspection opens the settings overlay. Return to the visible
  // conversation through the same collapse action a user performs.
  const settings = page.locator('.ai-topset-wrapper .ant-collapse-header')
  await expect(settings).toHaveAttribute('aria-expanded', 'true')
  await settings.click()
  await expect(settings).toHaveAttribute('aria-expanded', 'false')
  await page.locator('.re-answer').last().click()
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA-COMPLETE-ANSWER')
  expect(requests).toBe(2)
  await expect(await metrics(page)).toContainText('requests 2 · succeeded 1 · failed 1 · cancelled 0')
})

for (const locale of ['zh-CN', 'zh-TW']) test(`R2-04: owned error switches language in place and survives reload (${locale})`, { tag: '@gate' }, async ({ page }) => {
  let requests = 0
  await page.route(endpoint, route => {
    requests++
    return route.fulfill({ status: 200, headers, contentType: 'application/json', body: JSON.stringify(message(null)) })
  })
  await prepare(page)
  await page.getByRole('combobox', { name: 'Interface language' }).selectOption(locale)
  await send(page)
  const expected = locale === 'zh-CN' ? '服务商未返回有效的助手回复。请重试。' : '服務商未傳回有效的助手回覆。請重試。'
  const error = page.locator('.other-dialogue-item.error-item')
  await expect(error).toContainText(expected)
  await page.locator('select').filter({ has: page.locator('option[value="zh-CN"]') }).first().selectOption('en')
  await expect(error).toContainText('The provider returned no valid assistant message.')
  await page.getByRole('combobox', { name: 'Interface language' }).selectOption(locale)
  await expect(error).toContainText(expected)
  await page.reload()
  // Reload opens settings and starts a fresh conversation. Reveal the persisted history through the UI.
  const reloadedSettings = page.locator('.ai-topset-wrapper .ant-collapse-header')
  await expect(reloadedSettings).toHaveAttribute('aria-expanded', 'true')
  await reloadedSettings.click()
  await page.locator('[data-id="aiToggleEarlierConversations"]').click()
  await expect(page.locator('.other-dialogue-item.error-item')).toContainText(expected)
  expect(requests).toBe(1)
})

test('R2-04: raw provider error text is not mistaken for an owned translated error', async ({ page }) => {
  await page.route(endpoint, route => route.fulfill({ status: 400, headers, contentType: 'application/json', body: JSON.stringify({ error: { type: 'invalid_request_error', message: 'The provider returned no valid assistant message.' } }) }))
  await prepare(page)
  await page.getByRole('combobox', { name: 'Interface language' }).selectOption('zh-CN')
  await send(page)
  await expect(page.locator('.other-dialogue-item.error-item')).toContainText('The provider returned no valid assistant message.')
  await expect(page.locator('.other-dialogue-item.error-item')).not.toContainText('服务商未返回有效的助手回复')
})

test('R2-04: workspace tool-loop validation errors retain their translated UI identity', async ({ page }) => {
  await page.route(endpoint, route => route.fulfill({ status: 200, headers, contentType: 'application/json', body: JSON.stringify(message(null)) }))
  await prepare(page, false, true)
  await page.getByRole('combobox', { name: 'Interface language' }).selectOption('zh-TW')
  await send(page)
  await expect(page.locator('.other-dialogue-item.error-item')).toContainText('服務商未傳回有效的助手回覆。請重試。')
})
