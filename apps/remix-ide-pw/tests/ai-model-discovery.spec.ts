import { test, expect, Page, Route } from '@playwright/test'
import { gotoHome, blockCompilerSources } from './helpers'

// Real UI and SDKs, isolated browser storage, synthetic credentials/responses.
// All unhandled external traffic is blocked; discovery never needs inference.
test.use({ video: 'off' })
const gateway = 'https://model-list-fixture.example'
const key = 'qa-synthetic-model-list-key'
const model = 'qa-future-model'
const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }
type Protocol = 'anthropic' | 'openai' | 'google'
type Schema = Protocol | 'dashscope' | 'xai'
const providers: Array<{ vendor: string, protocol: Protocol, schema: Schema, origin: string, path: string }> = [
  { vendor: 'Anthropic', protocol: 'anthropic', schema: 'anthropic', origin: 'https://api.anthropic.com', path: '/v1/models' },
  { vendor: 'OpenAI', protocol: 'openai', schema: 'openai', origin: 'https://api.openai.com', path: '/v1/models' },
  { vendor: 'Google', protocol: 'google', schema: 'google', origin: 'https://generativelanguage.googleapis.com', path: '/v1beta/models' },
  { vendor: 'DeepSeek', protocol: 'openai', schema: 'openai', origin: 'https://api.deepseek.com', path: '/models' },
  { vendor: 'Qwen', protocol: 'openai', schema: 'dashscope', origin: 'https://dashscope-intl.aliyuncs.com', path: '/api/v1/models' },
  { vendor: 'xAI', protocol: 'openai', schema: 'xai', origin: 'https://api.x.ai', path: '/v1/language-models' },
  { vendor: 'OpenAI-compatible', protocol: 'openai', schema: 'openai', origin: gateway, path: '/tenant/v1/models' }
]

function catalog (schema: Schema, ids = [model]) {
  if (schema === 'google') return { models: [...ids.map(id => ({ name: `models/${id}`, supportedGenerationMethods: ['generateContent'] })), { name: 'models/qa-embedding-only', supportedGenerationMethods: ['embedContent'] }] }
  if (schema === 'dashscope') return { output: { total: ids.length, page_no: 1, page_size: 100, models: ids.map(id => ({ model: id, capabilities: ['TG'] })) } }
  const data = ids.map(id => ({ id, display_name: 'UNTRUSTED-DISPLAY-NAME', supports_tools: true }))
  return schema === 'xai' ? { models: data } : { data, ...(schema === 'anthropic' ? { has_more: false } : {}) }
}
function answer (protocol: Protocol) {
  if (protocol === 'anthropic') return { id: 'qa', type: 'message', role: 'assistant', model, content: [{ type: 'text', text: 'MODEL-LIST-CHAT-OK' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }
  if (protocol === 'google') return { candidates: [{ content: { role: 'model', parts: [{ text: 'MODEL-LIST-CHAT-OK' }] }, finishReason: 'STOP' }] }
  return { id: 'qa', object: 'chat.completion', model, choices: [{ index: 0, message: { role: 'assistant', content: 'MODEL-LIST-CHAT-OK' }, finish_reason: 'stop' }] }
}
const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, headers, contentType: 'application/json', body: JSON.stringify(body) })
async function select (page: Page, id: string, label: string) {
  const field = page.locator(`[data-id="${id}"]`)
  await field.click()
  // Search also reaches options outside Ant Design's virtualized viewport.
  if (id === 'aiModelSelect') await field.locator('input').fill(label)
  await page.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option')
    .filter({ has: page.locator('.ant-select-item-option-content', { hasText: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }) }).click()
}
async function prepare (page: Page, vendor = 'OpenAI', baseUrl = gateway + '/tenant/v1', custom = false) {
  await gotoHome(page)
  await select(page, 'aiModelVendorSelect', vendor)
  await page.locator('[data-id="aiBaseUrlInput"]').fill(baseUrl)
  if (custom) {
    if (vendor !== 'OpenAI-compatible') await select(page, 'aiModelSelect', 'Custom Model ID…')
    await page.locator('#aiCustomModelInput').fill('qa-hand-entered-model')
  }
  await expect(page.locator('[data-id="aiRefreshModels"]')).toBeDisabled()
  await page.locator('[data-id="aiApiKeyInput"]').fill(key)
  await expect(page.locator('[data-id="aiRefreshModels"]')).toBeEnabled()
}
async function refresh (page: Page, count = 1) {
  await page.locator('[data-id="aiRefreshModels"]').click()
  await expect(page.locator('[data-id="aiModelListStatus"]')).toContainText(`Loaded ${count} models in memory`)
  await expect(page.locator('[data-id="aiCancelModelRefresh"]')).toHaveCount(0)
  await expect(page.locator('[data-id="aiModelListError"]')).toHaveCount(0)
}
async function closeSettings (page: Page) {
  const header = page.locator('.ai-topset-wrapper .ant-collapse-header')
  if (await header.getAttribute('aria-expanded') === 'true') await header.click()
}

test.beforeEach(async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  await blockCompilerSources(page)
})

for (const provider of providers) test(`${provider.vendor}: explicit refresh offers a new model and chat uses it`, async ({ page }) => {
  const requests: Array<{ method: string, url: string, headers: Record<string, string>, body: any }> = []
  await page.route(provider.origin + '/**', async route => {
    const request = route.request()
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    requests.push({ method: request.method(), url: request.url(), headers: request.headers(), body: request.postData() ? request.postDataJSON() : null })
    return json(route, request.method() === 'GET' ? catalog(provider.schema) : answer(provider.protocol))
  })
  await prepare(page, provider.vendor, provider.vendor === 'OpenAI-compatible' ? gateway + '/tenant/v1' : '')
  const previousModel = await page.locator('[data-id="aiModelSelect"]').innerText()
  expect(requests).toHaveLength(0)
  await expect(page.locator('[data-id="bankOfAILoadModels"]')).toHaveCount(0)
  await expect(page.locator('[data-id="aiModelListEndpoint"]')).toContainText(provider.origin + provider.path)
  await refresh(page)
  expect(requests).toHaveLength(1)
  expect(requests[0].method).toBe('GET')
  expect(requests[0].body).toBeNull()
  expect(new URL(requests[0].url).pathname).toBe(provider.path)
  expect(requests[0].headers[provider.protocol === 'google' ? 'x-goog-api-key' : provider.protocol === 'anthropic' ? 'x-api-key' : 'authorization']).toBe(provider.protocol === 'openai' ? `Bearer ${key}` : key)
  expect(requests[0].url).not.toContain(key)
  expect(requests[0].headers.cookie).toBeUndefined()
  expect(requests[0].headers.referer).toBeUndefined()
  await expect(page.locator('[data-id="aiModelSelect"]')).toHaveText(previousModel)
  await expect(page.locator('[data-id="aiCapability-chat"]')).toHaveAttribute('data-status', 'untested')
  await select(page, 'aiModelSelect', model)
  await expect(page.locator('[data-id="aiModelSelect"]')).toContainText(model)
  await expect(page.locator('#aiCustomModelInput')).toHaveCount(0)
  const actions = page.locator('[data-id="aiWorkspaceActionsToggle"]')
  if (await actions.count()) await actions.uncheck()
  await page.locator('[data-id="aiStreamingToggle"]').uncheck()
  await closeSettings(page)
  const input = page.locator('.textarea-wrapper textarea')
  await input.fill('Synthetic hello with the selected model')
  await input.press('Enter')
  await expect(page.locator('.chat-content-wrapper')).toContainText('MODEL-LIST-CHAT-OK')
  expect(requests).toHaveLength(2)
  expect(requests[1].method).toBe('POST')
  if (provider.protocol === 'google') expect(requests[1].url).toContain(`/models/${model}:generateContent`)
  else expect(requests[1].body.model).toBe(model)
})

for (const vendor of ['Anthropic', 'Qwen', 'xAI']) test(`${vendor}: custom gateway keeps its origin and full path prefix`, async ({ page }) => {
  const urls: string[] = []
  await page.route(gateway + '/**', route => {
    urls.push(route.request().url())
    return json(route, catalog(vendor === 'Anthropic' ? 'anthropic' : 'openai'))
  })
  await prepare(page, vendor, gateway + '/tenant/v1')
  await refresh(page)
  expect(urls).toHaveLength(1)
  expect(new URL(urls[0]).pathname).toBe(vendor === 'Anthropic' ? '/tenant/v1/v1/models' : '/tenant/v1/models')
  await select(page, 'aiModelSelect', model)
})

test('Google pagination combines new text models without trusting capability metadata', async ({ page }) => {
  const pages: URL[] = []
  await page.route(gateway + '/**', route => {
    const url = new URL(route.request().url()); pages.push(url)
    return json(route, { ...catalog('google', [pages.length === 1 ? model : 'qa-second-page']), ...(pages.length === 1 ? { nextPageToken: 'qa/token+2' } : {}) })
  })
  await prepare(page, 'Google', gateway + '/tenant', true)
  await refresh(page, 2)
  expect(pages.map(url => url.searchParams.get('pageToken'))).toEqual([null, 'qa/token+2'])
  expect(pages.every(url => url.origin === gateway && url.pathname === '/tenant/v1beta/models')).toBe(true)
  await expect(page.locator('#aiCustomModelInput')).toHaveValue('qa-hand-entered-model')
  await expect(page.locator('[data-id="aiCapability-tools"]')).toHaveAttribute('data-status', 'untested')
  await page.locator('[data-id="aiModelSelect"]').click()
  await page.locator('[data-id="aiModelSelect"] input').fill('qa-embedding-only')
  await expect(page.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await select(page, 'aiModelSelect', 'qa-second-page')
})

test('refresh failures preserve the last list, and later refresh retains a disappeared selection', async ({ page }) => {
  let count = 0
  await page.route(gateway + '/**', route => {
    count++
    if (count === 2) return json(route, { error: `UNTRUSTED-ERROR ${key}` }, 503)
    return json(route, catalog('openai', count === 1 ? [model, 'qa-old-unselected'] : ['qa-new-list-only']))
  })
  await prepare(page)
  await refresh(page, 2)
  await select(page, 'aiModelSelect', model)
  await page.locator('[data-id="aiRefreshModels"]').click()
  await expect(page.locator('[data-id="aiModelListError"]')).toContainText('HTTP 503')
  await expect(page.locator('[data-id="aiModelListError"]')).not.toContainText(key)
  await expect(page.locator('[data-id="aiModelListStatus"]')).toContainText('Loaded 2')
  expect(count).toBe(2)
  await expect(page.locator('[data-id="aiModelSelect"]')).toContainText(model)
  await select(page, 'aiModelSelect', 'qa-old-unselected')
  await select(page, 'aiModelSelect', model)
  await refresh(page)
  await expect(page.locator('[data-id="aiModelSelect"]')).toContainText(model)
  await page.locator('[data-id="aiModelSelect"]').click()
  await page.locator('[data-id="aiModelSelect"] input').fill('qa-old-unselected')
  await expect(page.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await select(page, 'aiModelSelect', 'qa-new-list-only')
  await select(page, 'aiModelSelect', 'GPT-5.5')
  expect(count).toBe(3)
})

for (const failure of ['unsupported', 'empty', 'redirect']) test(`${failure} endpoint keeps presets and custom Model ID available`, async ({ page }) => {
  let requests = 0; let redirected = 0
  await page.route('https://untrusted-redirect-fixture.example/**', route => { redirected++; return route.abort() })
  await page.route(gateway + '/**', route => {
    requests++
    if (failure === 'redirect') return route.fulfill({ status: 302, headers: { ...headers, location: 'https://untrusted-redirect-fixture.example/models' } })
    return json(route, { data: [] }, failure === 'unsupported' ? 404 : 200)
  })
  await prepare(page, 'OpenAI', gateway + '/tenant/v1', true)
  await page.locator('[data-id="aiRefreshModels"]').click()
  await expect(page.locator('[data-id="aiModelListError"]')).toContainText(failure === 'unsupported' ? 'does not provide a supported model-list API' : failure === 'empty' ? 'no usable model IDs' : 'Could not reach')
  await expect(page.locator('#aiCustomModelInput')).toHaveValue('qa-hand-entered-model')
  await expect(page.locator('[data-id="aiModelListStatus"]')).toContainText('Ready to refresh the model list.')
  await select(page, 'aiModelSelect', 'GPT-5.5')
  expect(requests).toBe(1)
  expect(redirected).toBe(0)
})

for (const change of ['cancel', 'model', 'provider', 'key', 'url', 'hide']) test(`pending model refresh cannot apply after ${change}`, async ({ page }) => {
  let release: () => void = () => {}; let finish: () => void = () => {}; let requests = 0
  const held = new Promise<void>(resolve => { release = resolve })
  const finished = new Promise<void>(resolve => { finish = resolve })
  await page.route(gateway + '/**', async route => {
    requests++; await held
    await json(route, catalog('openai')).catch(() => {})
    finish()
  })
  await prepare(page, 'OpenAI', gateway + '/tenant/v1', true)
  await page.locator('[data-id="aiRefreshModels"]').click()
  await expect.poll(() => requests).toBe(1)
  await expect(page.locator('[data-id="aiRefreshModels"]')).toBeDisabled()
  if (change === 'cancel') await page.locator('[data-id="aiCancelModelRefresh"]').click()
  if (change === 'model') await page.locator('#aiCustomModelInput').fill('qa-changed-model')
  if (change === 'provider') await select(page, 'aiModelVendorSelect', 'DeepSeek')
  if (change === 'key') await page.locator('[data-id="aiApiKeyInput"]').fill('qa-replacement-key')
  if (change === 'url') {
    await page.locator('[data-id="aiBaseUrlInput"]').fill('https://new-model-list-fixture.example/v1')
    await expect(page.locator('[data-id="aiApiKeyInput"]')).toHaveValue('')
    await expect(page.locator('[data-id="aiRefreshModels"]')).toBeDisabled()
  }
  if (change === 'hide') {
    await closeSettings(page)
    await page.locator('[data-id="verticalIconsAiAssistantIcons"]').click()
    await page.locator('[data-id="verticalIconsAiAssistantIcons"]').click()
    const header = page.locator('.ai-topset-wrapper .ant-collapse-header')
    if (await header.getAttribute('aria-expanded') !== 'true') await header.click()
  }
  release()
  await finished
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  await expect(page.locator('[data-id="aiCancelModelRefresh"]')).toHaveCount(0)
  await expect(page.locator('[data-id="aiModelListError"]')).toHaveCount(0)
  await expect(page.locator('[data-id="aiModelListStatus"]')).toContainText(/^(Ready to refresh the model list\.|Presets remain available\.)/)
  await expect(page.locator('[data-id="aiCapability-chat"]')).toHaveAttribute('data-status', 'untested')
  expect(requests).toBe(1)
})

test('bounded partial list is labeled; searchable IDs need not be in the rendered viewport', async ({ page }) => {
  await page.route(gateway + '/**', route => json(route, catalog('openai', Array.from({ length: 501 }, (_, i) => `qa-bounded-${i}`))))
  await prepare(page)
  await refresh(page, 500)
  await expect(page.locator('[data-id="aiModelListStatus"]')).toContainText('this list is partial')
  await select(page, 'aiModelSelect', 'qa-bounded-499')
  await expect(page.locator('[data-id="aiModelSelect"]')).toContainText('qa-bounded-499')
})

test('Chinese labels preserve IDs; key edits, panel close and reload clear live metadata', async ({ page }, testInfo) => {
  await page.route(gateway + '/**', route => json(route, catalog('openai')))
  await prepare(page, 'OpenAI', gateway + '/tenant/v1', true)
  await refresh(page)
  for (const [locale, text] of [['zh-CN', '更新模型列表'], ['zh-TW', '更新模型列表']]) {
    await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
    await expect(page.locator('[data-id="aiRefreshModels"]')).toHaveText(text)
    await expect(page.locator('#aiCustomModelInput')).toHaveValue('qa-hand-entered-model')
    await page.locator('[data-id="aiProviderModelList"]').screenshot({ path: testInfo.outputPath(`model-list-${locale}.png`) })
  }
  const storage = await page.evaluate(() => JSON.stringify({ local: localStorage, session: sessionStorage }))
  expect(storage).not.toContain(key)
  expect(storage).not.toContain(model)
  await page.locator('[data-id="headerInterfaceLanguage"]').selectOption('en')
  await page.locator('[data-id="aiApiKeyInput"]').fill('qa-updated-model-list-key')
  await expect(page.locator('[data-id="aiModelListStatus"]')).toContainText('Ready to refresh the model list.')
  await refresh(page)
  await closeSettings(page)
  await page.locator('[data-id="verticalIconsAiAssistantIcons"]').click()
  await page.locator('[data-id="verticalIconsAiAssistantIcons"]').click()
  const header = page.locator('.ai-topset-wrapper .ant-collapse-header')
  if (await header.getAttribute('aria-expanded') !== 'true') await header.click()
  await expect(page.locator('[data-id="aiApiKeyInput"]')).toHaveValue('')
  await expect(page.locator('[data-id="aiModelListStatus"]')).toContainText('Presets remain available')
  await page.locator('[data-id="aiApiKeyInput"]').fill(key)
  await refresh(page)
  await page.reload()
  // Provider itself is not persisted. Choose it again, and verify no key/list
  // was resurrected from the prior browser document.
  await select(page, 'aiModelVendorSelect', 'OpenAI')
  await expect(page.locator('[data-id="aiApiKeyInput"]')).toHaveValue('')
  await expect(page.locator('[data-id="aiModelListStatus"]')).toContainText('Presets remain available')
  await expect(page.locator('[data-id="aiRefreshModels"]')).toBeDisabled()
})

for (const outcome of ['success', 'failure']) test(`Ollama without an optional key settles model discovery after ${outcome}`, { tag: '@gate' }, async ({ page }) => {
  const endpoint = 'http://127.0.0.1:19134'
  let requests = 0
  await page.route(endpoint + '/**', route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    requests++
    expect(route.request().headers().authorization).toBeUndefined()
    return json(route, outcome === 'success' ? { models: [{ name: 'qa-local:latest' }] } : { error: 'offline fixture' }, outcome === 'success' ? 200 : 503)
  })
  await gotoHome(page)
  await select(page, 'aiModelVendorSelect', 'Ollama')
  await page.locator('[data-id="aiBaseUrlInput"]').fill(endpoint)
  await expect(page.locator('[data-id="aiApiKeyInput"]')).toHaveValue('')
  await page.locator('[data-id="aiRefreshModels"]').click()
  await expect.poll(() => requests).toBe(1)
  await expect(page.locator('[data-id="aiCancelModelRefresh"]')).toHaveCount(0)
  if (outcome === 'success') {
    await expect(page.locator('[data-id="aiModelListStatus"]')).toContainText('Loaded 1 models in memory')
    await select(page, 'aiModelSelect', 'qa-local:latest')
    await expect(page.locator('[data-id="aiCheckCapabilities"]')).toBeEnabled()
  } else await expect(page.locator('[data-id="aiModelListError"]')).toContainText('HTTP 503')
  await expect(page.locator('[data-id="aiRefreshModels"]')).toBeEnabled()
})
