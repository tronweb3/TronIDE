import { test, expect, Page, Route } from '@playwright/test'
import { openAIAdvancedSettings, gotoHome, blockCompilerSources } from './helpers'

// Screenshots and failure traces are sufficient for this synthetic protocol
// suite; avoid recording a video encoder for every isolated IDE context.
test.use({ video: 'off' })

// All keys, models and responses here are synthetic. The real browser SDKs and
// UI run, but no external model, wallet, workspace tool or paid API is reached.
const gateway = 'https://model-capability-fixture.example'
const model = 'qa-new-model-v1'
const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }
type Protocol = 'anthropic' | 'openai' | 'google'
const rows: Array<[string, Protocol]> = [
  ['Bank of AI', 'anthropic'], ['Anthropic', 'anthropic'], ['OpenAI', 'openai'],
  ['Google', 'google'], ['DeepSeek', 'openai'], ['Qwen', 'openai'], ['xAI', 'openai'], ['OpenAI-compatible', 'openai']
]

function answer (protocol: Protocol, tool = false) {
  const name = 'tronide_capability_echo'; const args = { nonce: 'TRONIDE_SYNTHETIC_PROBE' }
  if (protocol === 'anthropic') return { id: 'qa-message', type: 'message', role: 'assistant', model, content: tool ? [{ type: 'tool_use', id: 'qa-tool', name, input: args }] : [{ type: 'text', text: 'QA-CAPABILITY-OK' }], stop_reason: tool ? 'tool_use' : 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }
  if (protocol === 'google') return { candidates: [{ content: { role: 'model', parts: tool ? [{ functionCall: { name, args } }] : [{ text: 'QA-CAPABILITY-OK' }] }, finishReason: 'STOP' }] }
  return { id: 'qa-completion', object: 'chat.completion', model, choices: [{ index: 0, message: tool ? { role: 'assistant', content: null, tool_calls: [{ id: 'qa-tool', type: 'function', function: { name, arguments: JSON.stringify(args) } }] } : { role: 'assistant', content: 'QA-CAPABILITY-OK' }, finish_reason: tool ? 'tool_calls' : 'stop' }] }
}
function stream (protocol: Protocol) {
  if (protocol === 'anthropic') return [
    { type: 'message_start', message: { ...answer(protocol), content: [] } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'QA-CAPABILITY-OK' } },
    { type: 'content_block_stop', index: 0 }, { type: 'message_delta', delta: { stop_reason: 'end_turn' } }, { type: 'message_stop' }
  ].map(chunk => `event: ${chunk.type}\ndata: ${JSON.stringify(chunk)}\n\n`).join('')
  if (protocol === 'google') return `data: ${JSON.stringify(answer(protocol))}\n\n`
  return [{ choices: [{ index: 0, delta: { role: 'assistant', content: 'QA-CAPABILITY-OK' }, finish_reason: null }] }, { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }].map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n'
}
async function reply (route: Route, protocol: Protocol, rejectTools = false) {
  if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
  const body = route.request().postDataJSON()
  const anthropicEcho = protocol === 'anthropic' && body.tools?.some((tool: any) => tool.name === 'tronide_capability_echo') && !body.messages?.some((message: any) => Array.isArray(message.content) && message.content.some((item: any) => item.type === 'tool_result'))
  const tool = anthropicEcho || body.tool_choice?.type === 'function' || body.toolConfig?.functionCallingConfig?.mode === 'ANY'
  if (tool && rejectTools) return route.fulfill({ status: 400, headers, contentType: 'application/json', body: JSON.stringify({ error: { type: 'invalid_request_error', message: 'Tool calling is not supported by this model.' } }) })
  const streaming = body.stream || route.request().url().includes('streamGenerateContent')
  return route.fulfill({ status: 200, headers, contentType: streaming ? 'text/event-stream' : 'application/json', body: streaming ? stream(protocol) : JSON.stringify(answer(protocol, tool)) })
}
async function select (page: Page, id: string, label: string) {
  await page.locator(`[data-id="${id}"]`).click()
  // Ant Select virtualizes options around the current selection. Search the
  // model label so presets outside that rendered window can be selected too.
  if (id === 'aiModelSelect') await page.locator(`[data-id="${id}"]`).getByRole('combobox').fill(label)
  await page.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option').filter({ has: page.locator('.ant-select-item-option-content', { hasText: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }) }).click()
}
async function prepare (page: Page, vendor = 'Anthropic') {
  await gotoHome(page)
  await select(page, 'aiModelVendorSelect', vendor)
  await page.locator('[data-id="aiBaseUrlInput"]').fill(gateway + (['Google', 'Anthropic', 'Bank of AI'].includes(vendor) ? '' : '/v1'))
  if (vendor !== 'OpenAI-compatible') await select(page, 'aiModelSelect', 'Custom Model ID…')
  await page.locator('#aiCustomModelInput').fill(model)
  await page.locator('[data-id="aiApiKeyInput"]').fill('qa-synthetic-capability-key')
  await openAIAdvancedSettings(page)
}
async function closeSettings (page: Page) {
  const header = page.locator('.ai-topset-wrapper .ant-collapse-header')
  if (await header.getAttribute('aria-expanded') === 'true') await header.click()
}
async function send (page: Page) {
  await closeSettings(page)
  const input = page.locator('.textarea-wrapper textarea')
  await input.fill('Say a short synthetic hello')
  await input.press('Enter')
}

test.beforeEach(async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  await blockCompilerSources(page)
})

test('GPT-5.6 presets are selectable without making model requests', async ({ page }) => {
  const requests: string[] = []
  page.on('request', request => {
    if (/\/(?:chat\/completions|messages|responses|models)(?:[/?]|$)/.test(new URL(request.url()).pathname)) requests.push(request.url())
  })
  await gotoHome(page)
  await select(page, 'aiModelVendorSelect', 'Anthropic')
  await expect(page.locator('[data-id="aiModelSelect"]')).toContainText('Claude Opus 5')
  await select(page, 'aiModelVendorSelect', 'OpenAI')
  await expect(page.locator('[data-id="aiModelSelect"]')).toContainText('GPT-5.6 Sol')
  for (const label of ['GPT-5.6 Terra', 'GPT-5.6 Luna', 'GPT-5.5', 'GPT-5.6 Sol']) {
    await select(page, 'aiModelSelect', label)
    await expect(page.locator('[data-id="aiModelSelect"]')).toContainText(label)
  }
  await expect(page.locator('[data-id="aiApiKeyInput"]')).toHaveValue('')
  expect(requests).toEqual([])
})

for (const [vendor, protocol] of rows) test(`custom model and explicit capability checks use ${vendor}`, async ({ page }) => {
  const requests: Array<{ url: string, body: any }> = []
  await page.route(gateway + '/**', async route => {
    if (route.request().method() !== 'OPTIONS') requests.push({ url: route.request().url(), body: route.request().postDataJSON() })
    await reply(route, protocol)
  })
  await prepare(page, vendor)
  await expect(page.locator('[data-id="aiModelSelect"]')).toContainText('Custom Model ID')
  expect(requests).toHaveLength(0)
  await page.locator('[data-id="aiCheckCapabilities"]').click()
  for (const capability of ['chat', 'streaming', 'tools', 'completion']) await expect(page.locator(`[data-id="aiCapability-${capability}"]`)).toHaveAttribute('data-status', 'supported')
  expect(requests).toHaveLength(5)
  for (const request of requests) {
    if (protocol === 'google') expect(request.url).toContain(`/models/${model}:`)
    else {
      expect(request.body.model).toBe(model)
      expect(new URL(request.url).pathname).toBe(protocol === 'anthropic' ? '/v1/messages' : '/v1/chat/completions')
    }
  }
  expect(JSON.stringify(requests)).not.toMatch(/read_file|edit_file|deploy_contract|pragma solidity|qa-synthetic-capability-key/)
  // The real chat request must use the same custom model too, not an old preset.
  await page.locator('[data-id="aiWorkspaceActionsToggle"]').uncheck()
  await send(page)
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA-CAPABILITY-OK')
  expect(requests).toHaveLength(6)
  if (protocol !== 'google') expect(requests[5].body.model).toBe(model)
  if (protocol !== 'google') expect(requests[5].body.stream).toBe(true)
  else expect(requests[5].url).toContain('streamGenerateContent')
})

test('blank custom IDs are invalid; returning to a preset uses that preset', async ({ page }) => {
  const models: string[] = []
  await page.route(gateway + '/**', async route => {
    if (route.request().method() !== 'OPTIONS') models.push(route.request().postDataJSON().model)
    await reply(route, 'anthropic')
  })
  await prepare(page)
  await page.locator('#aiCustomModelInput').fill('')
  await expect(page.locator('[data-id="aiCheckCapabilities"]')).toBeDisabled()
  await expect(page.locator('#aiCustomModelInput')).toHaveAttribute('aria-invalid', 'true')
  await select(page, 'aiModelSelect', 'Claude Haiku 4.5')
  await expect(page.locator('#aiCustomModelInput')).toHaveCount(0)
  await page.locator('[data-id="aiCheckCapabilities"]').click()
  await expect(page.locator('[data-id="aiCapability-completion"]')).toHaveAttribute('data-status', 'supported')
  expect(models).toEqual(Array(5).fill('claude-haiku-4-5-20251001'))
})

test('explicit tool rejection never silently converts workspace requests into chat', async ({ page }) => {
  let requests = 0
  await page.route(gateway + '/**', async route => { if (route.request().method() !== 'OPTIONS') requests++; await reply(route, 'anthropic', true) })
  await prepare(page)
  await page.locator('[data-id="aiCheckCapabilities"]').click()
  await expect(page.locator('[data-id="aiCapability-tools"]')).toHaveAttribute('data-status', 'unsupported')
  await expect(page.locator('[data-id="aiCapability-completion"]')).toHaveAttribute('data-status', 'supported')
  const before = requests
  await expect(page.locator('[data-id="aiWorkspaceActionsToggle"]')).toBeChecked()
  await send(page)
  await expect(page.locator('.chat-content-wrapper')).toContainText('requests will not silently fall back to chat')
  expect(requests).toBe(before)
  await page.locator('[data-id="aiWorkspaceActionsToggle"]').uncheck()
  await send(page)
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA-CAPABILITY-OK')
  expect(requests).toBe(before + 1)
})

test('503 is inconclusive, no retries; model, URL and key edits invalidate evidence', async ({ page }) => {
  let requests = 0; let healthy = false
  await page.route(gateway + '/**', async route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    requests++
    if (healthy) return reply(route, 'anthropic')
    return route.fulfill({ status: 503, headers, contentType: 'application/json', body: JSON.stringify({ error: { message: 'synthetic service outage' } }) })
  })
  await prepare(page)
  await page.locator('[data-id="aiCheckCapabilities"]').click()
  await expect(page.locator('[data-id="aiCapability-chat"]')).toHaveAttribute('data-status', 'inconclusive')
  await expect(page.locator('[data-id="aiCapability-tools"]')).toHaveAttribute('data-status', 'untested')
  expect(requests).toBe(1)
  healthy = true
  for (const [field, value] of [['#aiCustomModelInput', 'qa-another-model'], ['[data-id="aiBaseUrlInput"]', gateway + '/other-path'], ['[data-id="aiApiKeyInput"]', 'qa-new-synthetic-key']]) {
    await page.locator('[data-id="aiCheckCapabilities"]').click()
    await expect(page.locator('[data-id="aiCapability-completion"]')).toHaveAttribute('data-status', 'supported')
    await page.locator(field).fill(value)
    for (const feature of ['chat', 'streaming', 'tools', 'completion']) await expect(page.locator(`[data-id="aiCapability-${feature}"]`)).toHaveAttribute('data-status', 'untested')
  }
})

for (const change of ['cancel', 'model', 'provider', 'key', 'url', 'hide']) test(`pending checks cannot apply after ${change}`, async ({ page }) => {
  let release: () => void = () => {}; let requests = 0
  const held = new Promise<void>(resolve => { release = resolve })
  await page.route(gateway + '/**', async route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    requests++; await held
    await reply(route, 'anthropic').catch(() => {})
  })
  await prepare(page)
  await page.locator('[data-id="aiCheckCapabilities"]').click()
  await expect.poll(() => requests).toBe(1)
  if (change === 'cancel') await page.locator('[data-id="aiCancelCapabilityCheck"]').click()
  if (change === 'model') await page.locator('#aiCustomModelInput').fill('qa-changed-model')
  if (change === 'provider') await select(page, 'aiModelVendorSelect', 'OpenAI')
  if (change === 'key') await page.locator('[data-id="aiApiKeyInput"]').fill('qa-changed-key')
  if (change === 'url') await page.locator('[data-id="aiBaseUrlInput"]').fill(gateway + '/changed-path')
  if (change === 'hide') {
    await closeSettings(page)
    await page.locator('[data-id="verticalIconsAiAssistantIcons"]').click()
    await page.locator('[data-id="verticalIconsAiAssistantIcons"]').click()
    const header = page.locator('.ai-topset-wrapper .ant-collapse-header')
    if (await header.getAttribute('aria-expanded') !== 'true') await header.click()
  }
  release()
  await expect(page.locator('[data-id="aiCancelCapabilityCheck"]')).toHaveCount(0)
  await expect(page.locator('[data-id="aiCapability-chat"]')).toHaveAttribute('data-status', 'untested')
  expect(requests).toBe(1)
})

test('Chinese capability labels preserve IDs and reload clears session-only evidence', async ({ page }, testInfo) => {
  await page.route(gateway + '/**', route => reply(route, 'anthropic'))
  await prepare(page)
  await page.locator('[data-id="aiCheckCapabilities"]').click()
  await expect(page.locator('[data-id="aiCapability-completion"]')).toHaveAttribute('data-status', 'supported')
  for (const [locale, title] of [['zh-CN', '模型能力检测'], ['zh-TW', '模型能力檢測']]) {
    await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
    // The heading also owns a hidden help tooltip; assert the visible label.
    await expect(page.locator('.ai-model-capabilities h5')).toHaveText(title, { useInnerText: true })
    await expect(page.locator('#aiCustomModelInput')).toHaveValue(model)
    await expect(page.locator('[data-id="aiCapability-tools"]')).toHaveAttribute('data-status', 'supported')
  }
  await page.locator('.ai-model-capabilities').screenshot({ path: testInfo.outputPath('capabilities-zh-TW.png') })
  const storage = await page.evaluate(() => JSON.stringify(localStorage))
  expect(storage).not.toContain('qa-synthetic-capability-key')
  await page.reload()
  await expect(page.locator('[data-id="aiApiKeyInput"]')).toHaveValue('')
  await expect(page.locator('[data-id="aiCapability-chat"]')).toHaveAttribute('data-status', 'untested')
})


test('Bank API-format changes clear evidence and send the new protocol/model', async ({ page }) => {
  const requests: Array<{ url: string, body: any }> = []
  await page.route(gateway + '/**', async route => {
    if (route.request().method() !== 'OPTIONS') requests.push({ url: route.request().url(), body: route.request().postDataJSON() })
    return reply(route, route.request().url().includes('chat/completions') ? 'openai' : 'anthropic')
  })
  await prepare(page, 'Bank of AI')
  await page.locator('[data-id="aiCheckCapabilities"]').click()
  await expect(page.locator('[data-id="aiCapability-completion"]')).toHaveAttribute('data-status', 'supported')
  await select(page, 'bankOfAIEndpointTypeSelect', 'OpenAI-compatible')
  await expect(page.locator('[data-id="aiCapability-chat"]')).toHaveAttribute('data-status', 'untested')
  await page.locator('[data-id="aiBaseUrlInput"]').fill(gateway + '/v1')
  await select(page, 'aiModelSelect', 'Custom Model ID…')
  await page.locator('#aiCustomModelInput').fill('qa-bank-openai')
  await page.locator('[data-id="aiCheckCapabilities"]').click()
  await expect(page.locator('[data-id="aiCapability-completion"]')).toHaveAttribute('data-status', 'supported')
  expect(requests).toHaveLength(10)
  for (const request of requests.slice(5)) {
    expect(new URL(request.url).pathname).toBe('/v1/chat/completions')
    expect(request.body.model).toBe('qa-bank-openai')
  }
})

for (const failure of ['refusal-only completion', 'repeated tool calls']) test(`${failure} is not verified as usable capability`, async ({ page }) => {
  let requests = 0
  await page.route(gateway + '/**', async route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    requests++
    const body = route.request().postDataJSON()
    if (failure === 'refusal-only completion' && body.temperature === 0) {
      const response: any = answer('openai')
      response.choices[0].message = { role: 'assistant', content: null, refusal: 'Synthetic refusal; no completion text.' }
      return route.fulfill({ status: 200, headers, contentType: 'application/json', body: JSON.stringify(response) })
    }
    if (failure === 'repeated tool calls' && body.tool_choice === 'auto') {
      const response: any = answer('openai', true)
      // Text does not make a continuing tool loop a completed round trip.
      response.choices[0].message.content = 'Synthetic extra request.'
      return route.fulfill({ status: 200, headers, contentType: 'application/json', body: JSON.stringify(response) })
    }
    return reply(route, 'openai')
  })
  await prepare(page, 'OpenAI')
  await page.locator('[data-id="aiCheckCapabilities"]').click()
  const feature = failure === 'refusal-only completion' ? 'completion' : 'tools'
  await expect(page.locator(`[data-id="aiCapability-${feature}"]`)).toHaveAttribute('data-status', 'inconclusive')
  await expect(page.locator('[data-id="aiCancelCapabilityCheck"]')).toHaveCount(0)
  await expect(page.locator('[data-id="aiCapability-chat"]')).toHaveAttribute('data-status', 'supported')
  expect(requests).toBe(5)
})
