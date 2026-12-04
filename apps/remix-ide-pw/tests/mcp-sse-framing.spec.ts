import { test, expect, Page, TestInfo } from '@playwright/test'
import fs from 'node:fs/promises'
import { blockCompilerSources, dismissAnalyticsConsent, openAIAdvancedSettings } from './helpers'

// Real public registration/capability/tool loop; only the provider and owned
// loopback MCP replies are synthetic. No real keys, signatures or remote writes.
const gateway = 'https://qa-mcp-sse.invalid'
const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }
type Tool = { name: string, input: Record<string, unknown> }
type State = { pending: Tool | null, turn: number, activeId: string, calls: any[], results: Record<string, any>, requested: Record<string, string>, files: any[], historyDisplays: any[] }
const states = new Map<string, State>()
test.afterEach(async ({ page }, info) => {
  const state = states.get(info.testId)
  if (state) {
    await fs.writeFile(info.outputPath('observations.json'), JSON.stringify({ ...state, pageUrl: page.url() }, null, 2))
    states.delete(info.testId)
  }
})
async function prepare (page: Page, baseURL: string, info: TestInfo) {
  await page.addInitScript(() => localStorage.setItem('usageIntroductionModalOpened', 'true'))
  const origin = new URL(baseURL).origin
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  await blockCompilerSources(page)
  const state: State = { pending: null, turn: 0, activeId: '', calls: [], results: {}, requested: {}, files: [], historyDisplays: [] }
  states.set(info.testId, state)
  await page.route(gateway + '/**', async route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const body = route.request().postDataJSON()
    const probe = String(body.system || '').startsWith('This is an isolated capability check.')
    const echo = probe && body.tools?.some((tool: any) => tool.name === 'tronide_capability_echo') && !body.messages?.some((message: any) => message.content?.some?.((block: any) => block.type === 'tool_result'))
    let tool = null
    if (!probe) {
      state.calls.push({ turn: state.turn, advertisedTools: body.tools?.map((tool: any) => tool.name) || [] })
      const latest = body.messages?.at(-1)
      if (Array.isArray(latest?.content)) {
        for (const block of latest.content.filter((block: any) => block.type === 'tool_result')) state.results[block.tool_use_id] = JSON.parse(block.content).result
      }
      tool = state.pending
      state.pending = null
    }
    const content = probe
      ? echo ? [{ type: 'tool_use', id: 'echo', name: 'tronide_capability_echo', input: { nonce: 'TRONIDE_SYNTHETIC_PROBE' } }] : [{ type: 'text', text: 'QA-CAPABILITY-OK' }]
      : tool ? [{ type: 'tool_use', id: state.activeId, name: tool.name, input: tool.input }] : [{ type: 'text', text: `QA-MCP-SSE-DONE-${state.turn}` }]
    const message = { id: `qa-${state.turn}`, type: 'message', role: 'assistant', model: body.model, content, stop_reason: echo || tool ? 'tool_use' : 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }
    const events = [
      { type: 'message_start', message: { ...message, content: [] } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'QA-CAPABILITY-OK' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' } },
      { type: 'message_stop' }
    ]
    return route.fulfill({ status: 200, headers, contentType: body.stream ? 'text/event-stream' : 'application/json', body: body.stream ? events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('') : JSON.stringify(message) })
  })
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await expect(page.locator('[data-id="landingWorkspaceStatus"]')).toBeVisible({ timeout: 30_000 })
  await dismissAnalyticsConsent(page)
  await expect(page.locator('[data-id="aiChatLoadStatus"]')).toBeHidden()
  await page.locator('[data-id="aiBaseUrlInput"]').fill(gateway)
  await page.locator('[data-id="aiApiKeyInput"]').fill('qa-synthetic-only')
  await page.locator('[data-id="aiWorkspaceActionsToggle"]').check()
  await page.locator('[data-id="aiStreamingToggle"]').uncheck()
  await openAIAdvancedSettings(page)
  await page.locator('[data-id="aiCheckCapabilities"]').click()
  await expect(page.locator('[data-id="aiCapability-tools"]')).toHaveAttribute('data-status', 'supported')
  await expect(page.locator('[data-id="aiCapability-completion"]')).toHaveAttribute('data-status', 'supported')
  await page.locator('.ai-topset-wrapper .ant-collapse-header').click()
  await expect(page.locator('[data-id="workspacesSelect"]')).toHaveValue('default_workspace')
  return state
}
async function sendTool (page: Page, state: State, tool: Tool) {
  state.turn++
  state.activeId = `qa-tool-${state.turn}`
  state.pending = tool
  state.requested[state.activeId] = tool.name
  await page.locator('.textarea-wrapper textarea').fill(`Perform the requested ${tool.name} on the isolated QA fixture. Ask approval for any write.`)
  await expect(page.locator('[data-id="aiSendButton"]')).toBeEnabled()
  await page.locator('[data-id="aiSendButton"]').click()
  if (tool.name === 'call_mcp_readonly') await page.locator('.ant-modal-confirm').getByRole('button', { name: /Send approved arguments|发送已批准的参数|傳送已核准的參數/ }).click()
  return state.activeId
}
async function done (page: Page, state: State, id: string) {
  await expect(page.locator('.chat-content-wrapper')).toContainText(`QA-MCP-SSE-DONE-${state.turn}`, { timeout: 30_000 })
  await expect(page.locator('[data-id="aiStopButton"]')).toHaveCount(0)
  expect(state.calls.find(call => call.turn === state.turn)?.advertisedTools).toContain(state.requested[id])
  expect(state.results[id]).toBeDefined()
  return state.results[id]
}
async function approve (page: Page, text: string) {
  const modal = page.locator('.ant-modal-confirm').filter({ hasText: text })
  await expect(modal).toBeVisible({ timeout: 20_000 })
  await modal.locator('.ant-btn-primary').click()
}
for (const attempt of [1, 2]) {
  test(`MCP accepts legal multiline SSE response ${attempt}`, async ({ page, baseURL }, info) => {
    test.setTimeout(120_000)
    const state = await prepare(page, baseURL!, info)
    const identity = () => page.evaluate(async () => ({ version: await fetch('/ver.txt', { cache: 'no-store' }).then(r => r.text()), scripts: Array.from(document.scripts).map(s => s.src).filter(Boolean) }))
    const before = await identity()
    const traffic: any[] = []
    const endpoint = 'https://qa-mcp-sse-server.invalid/mcp'
    const session = 'qa-sse-session'
    let initialized = false
    await page.route(endpoint, async route => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
      if (route.request().method() !== 'POST') return route.fulfill({ status: 405, headers })
      const message = route.request().postDataJSON()
      const query = message.params?.arguments?.query
      traffic.push({ method: message.method, query })
      const responseHeaders = { ...headers, 'mcp-session-id': session, 'access-control-expose-headers': 'mcp-session-id' }
      if (message.method === 'notifications/initialized') { initialized = true; return route.fulfill({ status: 202, headers: responseHeaders }) }
      const result = message.method === 'initialize'
        ? { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'synthetic-sse', version: '1' } }
        : message.method === 'tools/list'
          ? { tools: [{ name: 'search_tron_docs', description: 'Synthetic public docs', inputSchema: { type: 'object', properties: { query: { type: 'string' } } } }] }
          : { content: [{ type: 'text', text: 'EXPECTED-DOCS-' + query }] }
      if (message.method !== 'initialize') {
        expect(route.request().headers()['mcp-session-id']).toBe(session)
        expect(route.request().headers()['mcp-protocol-version']).toBe('2025-06-18')
        expect(initialized).toBe(true)
      }
      const payload = { jsonrpc: '2.0', id: message.id, result }
      if (message.method !== 'tools/call' || query === 'json') return route.fulfill({ status: 200, headers: responseHeaders, contentType: 'application/json', body: JSON.stringify(payload) })
      const body = query === 'multiline'
        ? 'event: message\n' + JSON.stringify(payload, null, 2).split('\n').map(line => 'data: ' + line + '\n').join('') + '\n'
        : 'data: ' + JSON.stringify(payload) + '\n\n'
      return route.fulfill({ status: 200, headers: responseHeaders, contentType: 'text/event-stream', body })
    })
    const register = await sendTool(page, state, { name: 'add_mcp_connection', input: { id: 'qa-sse-docs', name: 'QA SSE Docs', service_id: 'tron-docs', url: endpoint, allowed_tools: ['search_tron_docs'] } })
    await approve(page, 'QA SSE Docs')
    expect((await done(page, state, register)).ok).toBe(true)
    const observed: any[] = []
    for (const query of ['json', 'line', 'multiline', 'json']) {
      const id = await sendTool(page, state, { name: 'call_mcp_readonly', input: { id: 'qa-sse-docs', tool: 'search_tron_docs', arguments: { query } } })
      const result = await done(page, state, id)
      observed.push({ query, result })
      if (query === 'multiline') await page.screenshot({ path: info.outputPath('multiline-result.png') })
      else { expect(result.ok).toBe(true); expect(JSON.stringify(result)).toContain('EXPECTED-DOCS-' + query) }
    }
    const after = await identity()
    await fs.writeFile(info.outputPath('sse-observed.json'), JSON.stringify({ attempt, before, after, observed, traffic, boundary: 'Public AI capability gate and approved MCP registration; synthetic provider/endpoint replies only; no private runtime entry or real credentials' }, null, 2))
    expect(observed.find(o => o.query === 'multiline').result.ok, 'Legal multi-data-line SSE must be decoded as one JSON-RPC event').toBe(true)
  })
}
