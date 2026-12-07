import { test, expect, Page } from '@playwright/test'
import { blockCompilerSources, gotoHome, openAIAdvancedSettings, dismissAnalyticsConsent, ensureFilePanel, treeItem, getEditorText } from './helpers'

// Public settings/composer, actual shipped SDKs/runtime/storage. Only model
// HTTP is synthetic. Both storage backends intentionally reject a second
// writable IDE tab; test the public close/retry handoff without bypassing it.
test.use({ video: 'off' })
const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
const aUrl = 'https://qa215-route-a.invalid'
const bUrl = 'https://qa215-route-b.invalid/v1'
const keyA = 'qa215-synthetic-key-a-not-a-real-credential'
const keyB = 'qa215-synthetic-key-b-not-a-real-credential'
const answer = (text: string) => ({ id: 'qa215-message', type: 'message', role: 'assistant', model: 'qa-route-a', content: [{ type: 'text', text }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } })
async function select (page: Page, id: string, label: string) {
  const control = page.locator(`[data-id="${id}"]`)
  await control.click()
  if (id === 'aiModelSelect') await control.getByRole('combobox').fill(label)
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }).click()
}
async function settings (page: Page) {
  const header = page.locator('.ai-topset-wrapper .ant-collapse-header')
  if (await header.getAttribute('aria-expanded') !== 'true') await header.click()
  await openAIAdvancedSettings(page)
}
async function send (page: Page, text: string) {
  const header = page.locator('.ai-topset-wrapper .ant-collapse-header')
  if (await header.getAttribute('aria-expanded') === 'true') await header.click()
  await page.locator('.textarea-wrapper textarea').fill(text)
  await expect(page.locator('[data-id="aiSendButton"]')).toBeEnabled()
  await page.locator('.textarea-wrapper textarea').press('Enter')
}

test('QA215 #14 public Auto candidates send their own key/model/protocol; remove and Manual remain explicit', { tag: '@gate' }, async ({ page }) => {
  const requests: Array<{ url: string, auth: string, model: string }> = []
  await page.route('https://qa215-route-*.invalid/**', route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const req = route.request(); const body = req.postDataJSON()
    requests.push({ url: req.url(), auth: req.headers()['x-api-key'] || req.headers().authorization, model: body.model })
    const reply = req.url().startsWith(aUrl) ? answer('QA215-A-' + requests.length) : { choices: [{ message: { role: 'assistant', content: 'QA215-B-' + requests.length }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }
    return route.fulfill({ status: 200, headers, contentType: 'application/json', body: JSON.stringify(reply) })
  })
  await blockCompilerSources(page); await gotoHome(page)
  await select(page, 'aiModelVendorSelect', 'Anthropic')
  await page.locator('[data-id="aiBaseUrlInput"]').fill(aUrl)
  await select(page, 'aiModelSelect', 'Custom Model ID…')
  await page.locator('#aiCustomModelInput').fill('qa-route-a')
  await page.locator('[data-id="aiApiKeyInput"]').fill(keyA)
  await page.locator('[data-id="aiWorkspaceActionsToggle"]').uncheck()
  await page.locator('[data-id="aiStreamingToggle"]').uncheck()
  await settings(page)
  await select(page, 'aiRouteModeSelect', 'Auto — choose from explicitly allowed candidates')
  await select(page, 'aiRouteScopeSelect', 'Any explicitly configured provider')
  await page.locator('[data-id="aiRouteCandidateAdd"]').click()
  await expect(page.locator('[data-id="aiRouteCandidates"] li')).toHaveCount(1)
  await expect(page.locator('[data-id="aiRouteCandidates"]')).toContainText('qa-route-a')
  await select(page, 'aiModelVendorSelect', 'OpenAI-compatible')
  await page.locator('[data-id="aiBaseUrlInput"]').fill(bUrl)
  await page.locator('#aiCustomModelInput').fill('qa-route-b')
  await page.locator('[data-id="aiApiKeyInput"]').fill(keyB)
  await send(page, 'Use the explicitly allowed Auto candidate')
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA215-A-1')
  expect(requests[0]).toEqual({ url: aUrl + '/v1/messages', auth: keyA, model: 'qa-route-a' })
  await settings(page)
  await expect(page.locator('[data-id="aiRouteStatus"]')).toContainText('Anthropic / qa-route-a')
  await page.locator('[data-id="aiRouteCandidateRemove"]').click()
  await expect(page.locator('[data-id="aiRouteCandidates"] li')).toHaveCount(0)
  await send(page, 'After removal use the current configuration')
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA215-B-2')
  expect(requests[1]).toEqual({ url: bUrl + '/chat/completions', auth: 'Bearer ' + keyB, model: 'qa-route-b' })
  await settings(page)
  await select(page, 'aiRouteScopeSelect', 'Local loopback only')
  await select(page, 'aiRouteModeSelect', 'Manual — use the selected provider/model')
  await send(page, 'Manual ignores the prior Auto scope')
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA215-B-3')
  expect(requests).toHaveLength(3)
  expect(requests[2].auth).toBe('Bearer ' + keyB)
})

async function workbenchReady (page: Page) {
  await page.locator('.ai-topset-wrapper').waitFor({ state: 'visible', timeout: 30000 })
  const intro = page.locator('.usage-introduction-modal .btns-wrapper button')
  if (await intro.waitFor({ state: 'visible', timeout: 10000 }).then(() => true, () => false)) {
    // The legacy-backend warning can overlap this button at 720px height.
    // Use its normal keyboard action, not a force-click through another surface.
    await intro.press('Enter')
    await expect(intro).toBeHidden()
  }
  await dismissAnalyticsConsent(page)
  await expect(page.locator('[data-id="aiChatLoadStatus"]')).toBeHidden()
}

for (const legacy of [false, true]) {
  test(`QA215 #17 public writer lock and tab handoff retain AI tasks/stats (legacy=${legacy})`, { tag: '@gate' }, async ({ context, page }) => {
    test.setTimeout(90000)
    if (legacy) await context.addInitScript(() => Object.defineProperty(window, 'indexedDB', { configurable: true, value: undefined }))
    await context.route(aUrl + '/**', route => route.fulfill({ status: route.request().method() === 'OPTIONS' ? 204 : 200, headers, contentType: 'application/json', body: route.request().method() === 'OPTIONS' ? '' : JSON.stringify(answer('QA215-MULTITAB-DONE')) }))
    const prepare = async (tab: Page) => {
      await workbenchReady(tab)
      await expect.poll(() => tab.evaluate(() => (window as any).tronideWorkspaceStorage?.mode)).toBe(legacy ? 'legacy-localstorage' : 'indexeddb-mirror')
      await settings(tab)
      await tab.locator('[data-id="aiBaseUrlInput"]').fill(aUrl)
      await tab.locator('[data-id="aiApiKeyInput"]').fill(keyA)
      await expect(tab.locator('[data-id="aiWorkspaceActionsToggle"]')).toBeChecked()
    }
    const submit = async (tab: Page, text: string, count: number) => {
      await send(tab, text)
      await expect(tab.locator('.chat-content-wrapper')).toContainText('QA215-MULTITAB-DONE')
      await expect(tab.locator('[data-id="aiStopButton"]')).toHaveCount(0)
      await settings(tab)
      await expect(tab.locator('[data-id="aiLocalMetricsSummary"]')).toContainText(`Tasks ${count} ·`)
    }
    await blockCompilerSources(page)
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await prepare(page)
    await submit(page, 'QA215-task-A', 1)
    const other = await context.newPage()
    await blockCompilerSources(other)
    await other.goto('/', { waitUntil: 'domcontentloaded' })
    await expect(other.locator('#tronide-initial-status')).toContainText('already open in another tab')
    await page.close()
    await other.locator('[data-id="workspaceStorageRetry"]').click()
    await prepare(other)
    await submit(other, 'QA215-task-B', 2)
    await other.reload({ waitUntil: 'domcontentloaded' })
    await workbenchReady(other)
    await settings(other)
    await expect(other.locator('[data-id="aiApiKeyInput"]')).toHaveValue('')
    await expect(other.locator('[data-id="aiLocalMetricsSummary"]')).toContainText('Tasks 2 ·')
    const timeline = other.locator('[data-id="aiTaskTimeline"]')
    await expect(timeline).toContainText('QA215-task-A')
    await expect(timeline).toContainText('QA215-task-B')
    await other.close()
  })
}

test('QA215 #7 first-use introduction permits typing outside the AI panel without stealing focus', { tag: '@gate' }, async ({ page }) => {
  await blockCompilerSources(page)
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  const intro = page.locator('.usage-introduction-modal .btns-wrapper button')
  await expect(intro).toBeVisible({ timeout: 30000 })
  await dismissAnalyticsConsent(page)
  await page.locator('[data-id="verticalIconsKindglobalSearch"]').click()
  const input = page.locator('[data-id="globalSearchInput"]')
  await input.click()
  await input.pressSequentially('retrieve')
  // Span all documented delayed autofocus retries, not merely one focus event.
  await page.waitForTimeout(1700)
  await expect(input).toBeFocused()
  await expect(input).toHaveValue('retrieve')
  await expect(intro).toBeVisible()
  await input.press('Space')
  await expect(input).toHaveValue('retrieve ')
  await expect(intro).toBeVisible()
  await intro.press('Enter')
  await expect(intro).toBeHidden()
})

test('QA215 #9 default provider warns on Anthropic-looking keys; custom gateway and correct provider remain allowed', { tag: '@gate' }, async ({ page }) => {
  const requests: string[] = []
  await page.route('https://api.bankofai.io/**', route => { requests.push(route.request().url()); return route.abort() })
  await blockCompilerSources(page); await gotoHome(page)
  const input = page.locator('[data-id="aiApiKeyInput"]')
  const warning = page.locator('[data-id="aiProviderKeyWarning"]')
  const sentinel = 'sk-ant-qa215-synthetic-not-a-real-credential'
  await expect(page.locator('[data-id="aiModelVendorSelect"]')).toContainText('Bank of AI')
  await input.fill(sentinel)
  await expect(warning).toContainText('selected endpoint belongs to another provider')
  await expect(input).toHaveAttribute('aria-describedby', /aiProviderKeyWarning/)
  for (const locale of ['zh-CN', 'zh-TW']) {
    await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
    await expect(warning).toContainText(locale === 'zh-CN' ? '其他服务商' : '其他服務商')
    await expect(warning).not.toContainText(sentinel)
  }
  await page.locator('[data-id="headerInterfaceLanguage"]').selectOption('en')
  await page.locator('[data-id="aiBaseUrlInput"]').fill(aUrl)
  await input.fill(sentinel)
  await expect(warning).toHaveCount(0)
  await select(page, 'aiModelVendorSelect', 'Anthropic')
  await page.locator('[data-id="aiBaseUrlInput"]').fill('')
  await input.fill(sentinel)
  await expect(warning).toHaveCount(0)
  expect(requests).toHaveLength(0)
})

for (const bank of [false, true]) {
  test(`QA215 #2 lazy model refresh cancels before HTTP and filters retired aliases (Bank=${bank})`, { tag: '@gate' }, async ({ page }) => {
    let release = () => {}; let chunkRequests = 0; let modelRequests = 0
    const held = new Promise<void>(resolve => { release = resolve })
    await page.route('**/ai-model-discovery.*.js', async route => { chunkRequests++; await held; await route.continue().catch(() => {}) })
    const endpoint = bank ? 'https://api.bankofai.io/v1/models' : aUrl + '/v1/models*'
    await page.route(endpoint, route => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
      modelRequests++
      const ids = ['claude-sonnet-4-5-20250929', 'claude-sonnet-4.5', 'anthropic/claude-sonnet-4-5', 'qa-discovery-safe']
      return route.fulfill({ status: 200, headers, contentType: 'application/json', body: JSON.stringify({ data: ids.map(id => ({ id, supported_endpoint_types: ['anthropic'] })), has_more: false }) })
    })
    try {
      await blockCompilerSources(page); await gotoHome(page)
      if (!bank) { await select(page, 'aiModelVendorSelect', 'Anthropic'); await page.locator('[data-id="aiBaseUrlInput"]').fill(aUrl) }
      await page.locator('[data-id="aiApiKeyInput"]').fill(keyA)
      expect(chunkRequests).toBe(0); expect(modelRequests).toBe(0)
      const refresh = page.locator(bank ? '[data-id="bankOfAILoadModels"]' : '[data-id="aiRefreshModels"]')
      const cancel = page.locator(bank ? '[data-id="bankOfAICancelModelLoad"]' : '[data-id="aiCancelModelRefresh"]')
      await refresh.click()
      await expect.poll(() => chunkRequests).toBe(1)
      await cancel.click()
      await expect(cancel).toHaveCount(0)
      const loaded = page.waitForResponse(response => /\/ai-model-discovery\.[^/]+\.js/.test(response.url()))
      release(); await loaded
      await refresh.click()
      await expect(page.locator(bank ? '[data-id="bankOfAIModelLoadHelp"]' : '[data-id="aiModelListStatus"]')).toContainText(bank ? '1 models loaded' : 'Loaded 1')
      expect(modelRequests).toBe(1)
      await page.locator('[data-id="aiModelSelect"]').click()
      const search = page.locator('[data-id="aiModelSelect"] input')
      for (const retired of ['claude-sonnet-4-5-20250929', 'claude-sonnet-4.5', 'anthropic/claude-sonnet-4-5']) {
        await search.fill(retired)
        await expect(page.locator('.ant-select-dropdown:visible .ant-select-item-option')).toHaveCount(0)
      }
      await search.fill('qa-discovery-safe')
      await expect(page.locator('.ant-select-dropdown:visible .ant-select-item-option')).toHaveCount(1)
    } finally { release() }
  })
}

test('QA215 #5 Current file sends code but stores/searches/continues only the user goal', { tag: '@gate' }, async ({ page }) => {
  const bodies: any[] = []
  await page.route(aUrl + '/**', route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    bodies.push(route.request().postDataJSON())
    return route.fulfill({ status: 200, headers, contentType: 'application/json', body: JSON.stringify({ ...answer('QA215-CURRENT-FILE-REPLY'), stop_reason: 'max_tokens' }) })
  })
  await blockCompilerSources(page); await gotoHome(page)
  await ensureFilePanel(page)
  await page.locator(treeItem('contracts/3_Ballot.sol')).click()
  await expect.poll(() => getEditorText(page)).toContain('contract Ballot')
  expect((await getEditorText(page)).length).toBeGreaterThan(1000)
  await page.locator('[data-id="aiBaseUrlInput"]').fill(aUrl)
  await page.locator('[data-id="aiApiKeyInput"]').fill(keyA)
  await page.locator('[data-id="aiContextSelect"] .ant-select').click()
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: 'Current file' }).click()
  const question = 'QA215-explain-the-voting-workflow'
  await send(page, question)
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA215-CURRENT-FILE-REPLY')
  const requestText = JSON.stringify(bodies[0].messages)
  expect(requestText).toContain('contract Ballot')
  expect(requestText).toContain(question)
  // #12: the public default tool path includes detailed operational guidance,
  // but never advertises a write tool absent from this request's schema.
  const system = JSON.stringify(bodies[0].system)
  expect(system).toContain('- read_file:')
  expect(system).toContain('Never invent a contract address.')
  expect(system).toContain('do NOT switch networks')
  for (const name of ['create_file', 'edit_file', 'write_contract', 'deploy_contract']) {
    if (!bodies[0].tools.some((tool: any) => tool.name === name)) expect(system).not.toContain('- ' + name + ':')
  }
  const history = page.locator('[data-id="aiTaskTimeline"]')
  await history.locator(':scope > summary').click()
  await page.locator('[data-id="aiTaskSearch"]').fill(question)
  const record = history.locator('details[data-task-status]')
  await expect(record).toHaveCount(1)
  await expect(record.locator(':scope > summary')).toContainText(question)
  await expect(record.locator(':scope > summary')).not.toContainText('pragma solidity')
  if (await record.getAttribute('open') === null) await record.locator(':scope > summary').click()
  await record.locator('[data-id="aiTaskContinue"]').click()
  await expect(page.locator('.textarea-wrapper textarea')).toHaveValue(question)
})
