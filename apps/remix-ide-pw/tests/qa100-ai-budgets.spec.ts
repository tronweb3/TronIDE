import { test, expect, Page } from '@playwright/test'
import { blockCompilerSources, gotoHome, openAIAdvancedSettings } from './helpers'

// Public settings/composer + real deployed SDK/runtime. Only the external
// provider is synthetic; no capability pre-grant, paid request, or private
// React state is used. These scenarios work from a fresh browser context.
const gateway = 'https://qa100-ai-budgets.invalid/v1'
const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
const budgetError = 'The local AI session budget was reached.'

async function settings (page: Page) {
  const header = page.locator('.ai-topset-wrapper .ant-collapse-header')
  if (await header.getAttribute('aria-expanded') !== 'true') await header.click()
  await openAIAdvancedSettings(page)
}
async function send (page: Page, text: string) {
  const header = page.locator('.ai-topset-wrapper .ant-collapse-header')
  if (await header.getAttribute('aria-expanded') === 'true') await header.click()
  const input = page.locator('.textarea-wrapper textarea')
  await input.fill(text)
  await input.press('Enter')
}
async function prepare (page: Page) {
  await blockCompilerSources(page)
  await gotoHome(page)
  await page.locator('[data-id="aiModelVendorSelect"]').click()
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: /^OpenAI$/ }).click()
  await page.locator('[data-id="aiBaseUrlInput"]').fill(gateway)
  await page.locator('[data-id="aiApiKeyInput"]').fill('qa-synthetic-not-a-real-key')
  await settings(page)
}

test('QA100-I14 @gate: streaming Workspace Actions account for usage tails before another request', async ({ page }, testInfo) => {
  const requests: any[] = []
  await page.route(gateway + '/**', route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    requests.push(route.request().postDataJSON())
    const chunks = [
      { choices: [{ index: 0, delta: { role: 'assistant', content: `BUDGET-STREAM-${requests.length}` }, finish_reason: null }] },
      { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
      { choices: [], usage: { prompt_tokens: 1000, completion_tokens: 500, total_tokens: 1500 } }
    ]
    return route.fulfill({ status: 200, headers, contentType: 'text/event-stream', body: chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n' })
  })
  await prepare(page)
  await page.locator('[data-id="aiTokenBudgetInput"]').fill('9000')
  await page.locator('[data-id="aiStreamingToggle"]').check()
  await send(page, 'Synthetic usage check')
  await expect(page.locator('.chat-content-wrapper')).toContainText('BUDGET-STREAM-1')
  expect(requests[0].stream).toBe(true)
  expect(requests[0].stream_options.include_usage).toBe(true)
  expect(requests[0].tools.length).toBeGreaterThan(0)
  await settings(page)
  await expect(page.locator('[data-id="aiUsageSummary"]')).toContainText('1,500 / 9,000 reported tokens')
  await expect(page.locator('[data-id="aiUsageSummary"]')).toContainText('0 request(s) without provider usage')
  await send(page, 'The next 8192-token estimate must not fit')
  await expect(page.locator('.other-dialogue-item.error-item')).toContainText(budgetError)
  expect(requests).toHaveLength(1)
  await settings(page)
  await page.locator('[data-id="aiSessionBudgetReset"]').click()
  await send(page, 'Reset permits a new request')
  await expect(page.locator('.chat-content-wrapper')).toContainText('BUDGET-STREAM-2')
  expect(requests).toHaveLength(2)
  await testInfo.attach('synthetic-requests', { body: JSON.stringify(requests), contentType: 'application/json' })
})

test('QA100-I15 @gate: known cost above the session cap blocks new calls without a price estimate', async ({ page }, testInfo) => {
  const requests: any[] = []
  await page.route(gateway + '/**', route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    requests.push(route.request().postDataJSON())
    return route.fulfill({ status: 200, headers, contentType: 'application/json', body: JSON.stringify({
      id: `cost-${requests.length}`, object: 'chat.completion',
      choices: [{ index: 0, message: { role: 'assistant', content: `BUDGET-COST-${requests.length}` }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2, cost_usd: requests.length === 1 ? 0.02 : 0.004 }
    }) })
  })
  await prepare(page)
  await page.locator('[data-id="aiStreamingToggle"]').uncheck()
  await page.locator('[data-id="aiCostBudgetInput"]').fill('0.01')
  await send(page, 'Synthetic cost check')
  await expect(page.locator('.chat-content-wrapper')).toContainText('BUDGET-COST-1')
  await settings(page)
  await expect(page.locator('[data-id="aiUsageSummary"]')).toContainText('$0.020000')
  await send(page, 'Known spend is already above the cap')
  await expect(page.locator('.other-dialogue-item.error-item')).toContainText(budgetError)
  expect(requests).toHaveLength(1)
  await settings(page)
  await page.locator('[data-id="aiSessionBudgetReset"]').click()
  for (const number of [2, 3]) {
    await send(page, `Below-cap recovery request ${number}`)
    await expect(page.locator('.chat-content-wrapper')).toContainText(`BUDGET-COST-${number}`)
  }
  await settings(page)
  await expect(page.locator('[data-id="aiUsageSummary"]')).toContainText('$0.008000')
  expect(requests).toHaveLength(3)
  await testInfo.attach('synthetic-requests', { body: JSON.stringify(requests), contentType: 'application/json' })
})

for (const stream of [true, false]) test(`QA100-I16 @gate: Anthropic ${stream ? 'cumulative SSE usage' : 'nonstreaming control'} preserves the complete token total`, async ({ page }, testInfo) => {
  const requests: any[] = []
  await page.route(gateway + '/**', route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    requests.push(route.request().postDataJSON())
    const message = { id: 'anthropic-budget', type: 'message', role: 'assistant', model: 'fixture', content: [{ type: 'text', text: 'ANTHROPIC-BUDGET-DONE' }], stop_reason: 'end_turn', usage: { input_tokens: 1000, output_tokens: 500 } }
    const chunks = [
      { type: 'message_start', message: { ...message, content: [], stop_reason: null, usage: { input_tokens: 1000, output_tokens: 0 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ANTHROPIC-BUDGET-DONE' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 500 } },
      { type: 'message_stop' }
    ]
    return route.fulfill({ status: 200, headers, contentType: stream ? 'text/event-stream' : 'application/json', body: stream ? chunks.map(chunk => `event: ${chunk.type}\ndata: ${JSON.stringify(chunk)}\n\n`).join('') : JSON.stringify(message) })
  })
  await prepare(page)
  await page.locator('[data-id="aiModelVendorSelect"]').click()
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: /^Anthropic$/ }).click()
  await page.locator('[data-id="aiBaseUrlInput"]').fill(gateway.replace('/v1', ''))
  await page.locator('[data-id="aiApiKeyInput"]').fill('qa-synthetic-not-a-real-key')
  await page.locator('[data-id="aiWorkspaceActionsToggle"]').uncheck()
  await page.locator('[data-id="aiStreamingToggle"]').setChecked(stream)
  await page.locator('[data-id="aiTokenBudgetInput"]').fill('9500')
  await send(page, 'Synthetic cumulative usage check')
  await expect(page.locator('.chat-content-wrapper')).toContainText('ANTHROPIC-BUDGET-DONE')
  expect(requests[0].stream).toBe(stream)
  await settings(page)
  await expect(page.locator('[data-id="aiUsageSummary"]')).toContainText('1,500 / 9,500 reported tokens')
  await send(page, 'The next estimated request exceeds remaining tokens')
  await expect(page.locator('.other-dialogue-item.error-item')).toContainText(budgetError)
  expect(requests).toHaveLength(1)
  await testInfo.attach('synthetic-requests', { body: JSON.stringify(requests), contentType: 'application/json' })
})
