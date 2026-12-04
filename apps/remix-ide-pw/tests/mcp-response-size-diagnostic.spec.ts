import { test, expect, Page, TestInfo } from '@playwright/test'
import fs from 'node:fs/promises'
import http from 'node:http'
import { blockCompilerSources, dismissAnalyticsConsent, openAIAdvancedSettings } from './helpers'

// Real public registration/capability/tool loop; only the provider and owned
// loopback MCP replies are synthetic. No real keys, signatures or remote writes.
const gateway = 'https://qa-mcp-response-size.invalid'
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
async function prepare (page: Page, baseURL: string, info: TestInfo, configuredGateway = gateway) {
  await page.addInitScript(() => localStorage.setItem('usageIntroductionModalOpened', 'true'))
  const origin = new URL(baseURL).origin
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  await blockCompilerSources(page)
  const state: State = { pending: null, turn: 0, activeId: '', calls: [], results: {}, requested: {}, files: [], historyDisplays: [] }
  states.set(info.testId, state)
  await page.route(configuredGateway + '/**', async route => {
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
      : tool ? [{ type: 'tool_use', id: state.activeId, name: tool.name, input: tool.input }] : [{ type: 'text', text: `QA-MCP-SIZE-DONE-${state.turn}` }]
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
  await page.locator('[data-id="aiBaseUrlInput"]').fill(configuredGateway)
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
  await expect(page.locator('.chat-content-wrapper')).toContainText(`QA-MCP-SIZE-DONE-${state.turn}`, { timeout: 30_000 })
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
async function openLatestTask (page: Page) {
  const timeline = page.locator('[data-id="aiTaskTimeline"]')
  if (await timeline.getAttribute('open') === null) await timeline.locator('[data-id="aiTaskHistoryToggle"]').click()
  const latest = timeline.locator('[data-task-status]').first()
  if (await latest.getAttribute('open') === null) await latest.locator(':scope > summary').click()
  await expect(latest.locator('code')).toHaveText('call_mcp_readonly')
  return latest
}
// A bounded response, not a load test: at most600KiB, 8KiB/20ms, a2s
// send cutoff and a separate5s transport deadline. No first-use permission
// assertion is claimed: Local Network Access is granted to reach this boundary.
test('MCP oversized replies explain the local size limit without blaming JSON-RPC @gate', async ({ page, context, baseURL }, info) => {
  test.setTimeout(90_000)
  const origin = new URL(baseURL!).origin
  const sockets = new Set<any>()
  const traffic: any[] = []
  let initialized = false
  const session = 'qa-size-session'
  const server = http.createServer(async (request, response) => {
    const cors = { 'access-control-allow-origin': origin, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST,GET,OPTIONS', 'access-control-expose-headers': 'mcp-session-id', 'access-control-allow-private-network': 'true' }
    if (request.method === 'OPTIONS') { response.writeHead(204, cors); response.end(); return }
    if (request.method !== 'POST') { response.writeHead(405, cors); response.end(); return }
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(Buffer.from(chunk))
    const message = JSON.parse(Buffer.concat(chunks).toString())
    const query = message.params?.arguments?.query
    const entry: any = { method: message.method, query, bytes: 0 }
    traffic.push(entry)
    const json = (result: any) => { response.writeHead(200, { ...cors, 'content-type': 'application/json', 'mcp-session-id': session }); response.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result })) }
    if (message.method === 'initialize') return json({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'owned-size-test', version: '1' } })
    if (request.headers['mcp-session-id'] !== session || request.headers['mcp-protocol-version'] !== '2025-06-18') { response.writeHead(400, cors); response.end(); return }
    if (message.method === 'notifications/initialized') { initialized = true; response.writeHead(202, cors); response.end(); return }
    if (!initialized) { response.writeHead(409, cors); response.end(); return }
    if (message.method === 'tools/list') return json({ tools: [{ name: 'search_tron_docs', description: 'Owned public-docs fixture', inputSchema: { type: 'object', properties: { query: { type: 'string' } } } }] })
    if (message.method !== 'tools/call' || message.params?.name !== 'search_tron_docs') { response.writeHead(400, cors); response.end(); return }
    if (query === 'malformed') { response.writeHead(200, { ...cors, 'content-type': 'application/json' }); response.end('{not-json'); return }
    if (!String(query).startsWith('oversized-')) return json({ content: [{ type: 'text', text: 'SMALL-RESULT-OK' }] })
    const skeleton = JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: '' }] } })
    const bytes = Buffer.from(skeleton.replace('"text":""', '"text":"' + 'x'.repeat(600 * 1024 - Buffer.byteLength(skeleton)) + '"'))
    expect(bytes.length).toBe(600 * 1024)
    const declared = query === 'oversized-length'
    response.writeHead(200, { ...cors, 'content-type': 'application/json', ...(declared ? { 'content-length': bytes.length } : { 'transfer-encoding': 'chunked' }) })
    response.flushHeaders()
    const began = Date.now()
    const hard = setTimeout(() => response.destroy(), 5000)
    const send = setInterval(() => {
      if (Date.now() - began > 2000) { response.destroy(); return }
      const part = bytes.subarray(entry.bytes, Math.min(entry.bytes + 8192, bytes.length))
      response.write(part)
      entry.bytes += part.length
      if (entry.bytes === bytes.length) { clearInterval(send); response.end() }
    }, 20)
    response.on('close', () => { clearInterval(send); clearTimeout(hard); entry.elapsedMs = Date.now() - began })
  })
  server.on('connection', socket => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)) })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const endpoint = `http://127.0.0.1:${(server.address() as any).port}/mcp`
  try {
    await context.grantPermissions(['local-network-access'], { origin })
    const state = await prepare(page, baseURL!, info)
    await page.route(endpoint, route => route.continue())
    const register = await sendTool(page, state, { name: 'add_mcp_connection', input: { id: 'qa-size-docs', name: 'QA Size Docs', service_id: 'tron-docs', url: endpoint, allowed_tools: ['search_tron_docs'] } })
    await approve(page, 'QA Size Docs')
    expect((await done(page, state, register)).ok).toBe(true)
    const call = async (query: string) => {
      const id = await sendTool(page, state, { name: 'call_mcp_readonly', input: { id: 'qa-size-docs', tool: 'search_tron_docs', arguments: { query } } })
      return done(page, state, id)
    }
    expect((await call('small-before')).ok).toBe(true)
    for (const query of ['oversized-chunked', 'oversized-length']) {
      const result = await call(query)
      expect(result).toMatchObject({ ok: false, code: 'MCP_RESPONSE_TOO_LARGE', retryable: false, summary: 'MCP response exceeds the 256 KiB limit.', userAction: 'Narrow the query or ask the MCP server for fewer results, then try again.' })
      const wire = traffic.find(entry => entry.query === query)
      await expect.poll(() => wire.elapsedMs).toBeDefined()
      // Observe the owned server, not just the eventual size-error message:
      // the client must cancel before downloading the entire600KiB reply.
      expect(wire.bytes).toBeLessThanOrEqual(query === 'oversized-length' ? 8192 : 256 * 1024 + 4 * 8192)
      expect(JSON.stringify(result).length).toBeLessThan(1000)
      expect(result.data).toBeUndefined()
      expect(result.summary).not.toMatch(/invalid JSON-RPC|network/i)
      const canonicalBytes = JSON.stringify(result)
      const latest = await openLatestTask(page)
      for (const [locale, summary, userAction] of [
        ['en', 'MCP response exceeds the 256 KiB limit.', 'Narrow the query or ask the MCP server for fewer results, then try again.'],
        ['zh-CN', 'MCP 响应超过 256 KiB 限制。', '缩小查询范围，或让 MCP 服务器返回更少的结果，然后重试。'],
        ['zh-TW', 'MCP 回應超過 256 KiB 限制。', '縮小查詢範圍，或讓 MCP 伺服器傳回較少的結果，然後重試。']
      ]) {
        await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
        await expect(latest.locator('[data-id="aiTaskStepSummary"]')).toHaveText(summary)
        await expect(latest.locator('[data-id="aiTaskStepNextAction"]')).toContainText(userAction)
        // Task history localizes owned UI copy, not machine diagnostics in the
        // main chat log or the actual provider-facing canonical envelope.
        await expect(page.locator('.chat-content-wrapper')).toContainText(result.summary)
        expect(JSON.stringify(result)).toBe(canonicalBytes)
        state.historyDisplays.push({ query, locale, summary: await latest.locator('[data-id="aiTaskStepSummary"]').textContent(), userAction: await latest.locator('[data-id="aiTaskStepNextAction"]').textContent(), canonicalBytes })
        if (query === 'oversized-chunked') await latest.screenshot({ path: info.outputPath(`mcp-size-history-${locale}.png`) })
      }
      // Leave Traditional Chinese selected: the next real tool result must
      // still be sent to the provider with the exact English canonical copy.
    }
    const malformed = await call('malformed')
    expect(malformed.ok).toBe(false)
    expect(malformed.summary).toContain('invalid JSON-RPC')
    expect(malformed.code).not.toBe('MCP_RESPONSE_TOO_LARGE')
    const malformedTask = await openLatestTask(page)
    await expect(malformedTask.locator('[data-id="aiTaskStepSummary"]')).toHaveText(malformed.summary)
    await expect(malformedTask.locator('[data-id="aiTaskStepNextAction"]')).toHaveCount(0)
    state.historyDisplays.push({ query: 'malformed', locale: 'zh-TW', summary: await malformedTask.locator('[data-id="aiTaskStepSummary"]').textContent(), canonical: malformed })
    const recovered = await call('small-after')
    expect(recovered.ok).toBe(true)
    expect(JSON.stringify(recovered)).toContain('SMALL-RESULT-OK')
  } finally {
    for (const socket of sockets) socket.destroy()
    await new Promise<void>(resolve => server.close(() => resolve()))
    await fs.writeFile(info.outputPath('mcp-size-transport.json'), JSON.stringify({ endpoint, traffic }, null, 2))
  }
})

test('QA250 #71 public MCP loop bounds escaped results actually sent to the model', async ({ page, baseURL }, info) => {
  test.setTimeout(90_000)
  const state = await prepare(page, baseURL!, info)
  const endpoint = 'https://qa-mcp-serialized-result.invalid/mcp'
  let initialized = false
  let payload: any = { content: [{ type: 'text', text: 'small-before' }] }
  const methods: string[] = []
  await page.route(endpoint, route => {
    const request = route.request()
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const message = request.postDataJSON()
    methods.push(message.method)
    const json = (result: any) => route.fulfill({ status: 200, headers: { ...headers, 'mcp-session-id': 'qa-bounded', 'access-control-expose-headers': 'mcp-session-id' }, contentType: 'application/json', body: JSON.stringify({ jsonrpc: '2.0', id: message.id, result }) })
    if (message.method === 'initialize') return json({ protocolVersion: '2025-06-18', capabilities: { tools: {} } })
    expect(request.headers()['mcp-session-id']).toBe('qa-bounded')
    expect(request.headers()['mcp-protocol-version']).toBe('2025-06-18')
    if (message.method === 'notifications/initialized') { initialized = true; return route.fulfill({ status: 202, headers }) }
    expect(initialized).toBe(true)
    if (message.method === 'tools/list') return json({ tools: [{ name: 'search_tron_docs' }] })
    expect(message.method).toBe('tools/call')
    expect(message.params.name).toBe('search_tron_docs')
    return json(payload)
  })
  const register = await sendTool(page, state, { name: 'add_mcp_connection', input: { id: 'qa-bounded-docs', name: 'QA Bounded Docs', service_id: 'tron-docs', url: endpoint } })
  await approve(page, 'QA Bounded Docs')
  expect((await done(page, state, register)).ok).toBe(true)
  const call = async () => {
    const id = await sendTool(page, state, { name: 'call_mcp_readonly', input: { id: 'qa-bounded-docs', tool: 'search_tron_docs', arguments: { query: 'synthetic public documentation' } } })
    return done(page, state, id)
  }
  expect((await call()).data.result).toEqual(payload)
  for (const isError of [false, true]) {
    payload = { content: [{ type: 'text', text: '\\"\n'.repeat(10000) }], isError }
    const result = await call()
    expect(result.ok).toBe(!isError)
    if (isError) expect(result.code).toBe('MCP_TOOL_ERROR')
    expect(result.data.result).toMatchObject({ truncated: true, isError, originalChars: JSON.stringify(payload).length })
    expect(JSON.stringify(result.data.result).length).toBeLessThanOrEqual(20000)
    expect(JSON.stringify(result).length).toBeLessThan(21000)
  }
  payload = { content: [{ type: 'text', text: 'small-after' }] }
  expect((await call()).data.result).toEqual(payload)
  expect(methods.filter(method => method === 'initialize')).toHaveLength(1)
  await page.screenshot({ path: info.outputPath('bounded-model-result.png') })
})

test('QA250 #72 public inspection verifies POST after optional GET refusals', async ({ page, baseURL }, info) => {
  test.setTimeout(90_000)
  const state = await prepare(page, baseURL!, info)
  const endpoint = 'https://qa-mcp-optional-get.invalid/mcp'
  let getStatus = 400
  let initialized = false
  let failList = false
  const methods: string[] = []
  await page.route(endpoint, route => {
    const request = route.request()
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    if (request.method() === 'GET') { methods.push('GET'); return route.fulfill({ status: getStatus, headers, contentType: 'application/json', body: '{}' }) }
    const message = request.postDataJSON()
    methods.push(message.method)
    const reply = (outcome: any) => route.fulfill({ status: 200, headers: { ...headers, 'mcp-session-id': 'qa-health', 'access-control-expose-headers': 'mcp-session-id' }, contentType: 'application/json', body: JSON.stringify({ jsonrpc: '2.0', id: message.id, ...outcome }) })
    if (message.method === 'initialize') return reply({ result: { protocolVersion: '2025-06-18', capabilities: { tools: {} } } })
    expect(request.headers()['mcp-session-id']).toBe('qa-health')
    expect(request.headers()['mcp-protocol-version']).toBe('2025-06-18')
    if (message.method === 'notifications/initialized') { initialized = true; return route.fulfill({ status: 202, headers }) }
    expect(initialized).toBe(true)
    if (message.method === 'tools/list') return reply(failList ? { error: { code: -32603, message: 'Synthetic POST refused' } } : { result: { tools: [{ name: 'search_tron_docs' }, { name: 'write_contract' }] } })
    expect(message.method).toBe('tools/call')
    expect(message.params.name).toBe('search_tron_docs')
    return reply({ result: { content: [{ type: 'text', text: 'public POST works' }] } })
  })
  const register = await sendTool(page, state, { name: 'add_mcp_connection', input: { id: 'qa-health-docs', name: 'QA Health Docs', service_id: 'tron-docs', url: endpoint } })
  await approve(page, 'QA Health Docs')
  expect((await done(page, state, register)).ok).toBe(true)
  const run = async (tool: Tool) => {
    const id = await sendTool(page, state, tool)
    return done(page, state, id)
  }
  const call: Tool = { name: 'call_mcp_readonly', input: { id: 'qa-health-docs', tool: 'search_tron_docs', arguments: { query: 'synthetic' } } }
  const inspect: Tool = { name: 'inspect_mcp_connection', input: { id: 'qa-health-docs' } }
  // Reproduce the report's distinguishing fact first: tools/call is usable.
  expect((await run(call)).data.result.content[0].text).toBe('public POST works')
  for (getStatus of [400, 404, 406]) {
    const result = await run(inspect)
    expect(result.ok).toBe(true)
    expect(result.data.health).toMatchObject({ status: 'reachable', httpStatus: getStatus, safeTools: ['search_tron_docs'], blockedTools: ['write_contract'] })
    await expect(page.locator('.chat-content-wrapper')).toContainText('MCP POST protocol reachable')
  }
  getStatus = 401
  const beforeAuthFailure = methods.filter(method => method !== 'GET').length
  expect((await run(inspect)).ok).toBe(false)
  expect(methods.filter(method => method !== 'GET')).toHaveLength(beforeAuthFailure)
  getStatus = 404; failList = true
  const failedPost = await run(inspect)
  expect(failedPost.ok).toBe(false)
  expect(failedPost.data.health.status).toBe('unavailable')
  failList = false
  expect((await run(inspect)).data.health.status).toBe('reachable')
  expect((await run(call)).data.result.content[0].text).toBe('public POST works')
  expect(methods.filter(method => method === 'initialize')).toHaveLength(1)
  await page.screenshot({ path: info.outputPath('optional-get-post-health.png') })
})

test('QA250 #73 public AI settings reach an HTTPS IPv6 gateway under the existing CSP', async ({ page, baseURL }, info) => {
  const endpoint = 'https://[2001:db8::1]:8443'
  const requested: string[] = []
  page.on('request', request => { if (request.url().startsWith(endpoint + '/')) requested.push(request.url()) })
  await prepare(page, baseURL!, info, endpoint)
  expect(requested.length).toBeGreaterThan(0)
  expect(requested.every(url => new URL(url).origin === endpoint)).toBe(true)
  await page.screenshot({ path: info.outputPath('https-ipv6-ai-capabilities.png') })
})

test('QA250 #73 public MCP registration and call permit HTTPS IPv6 without enabling HTTP IPv6', async ({ page, baseURL }, info) => {
  const state = await prepare(page, baseURL!, info)
  const endpoint = 'https://[2001:db8::2]:8443/mcp'
  const methods: string[] = []
  let initialized = false
  await page.route(endpoint, route => {
    const request = route.request()
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    if (request.method() === 'GET') { methods.push('GET'); return route.fulfill({ status: 405, headers, body: '' }) }
    const message = request.postDataJSON()
    methods.push(message.method)
    const reply = (result: any) => route.fulfill({ status: 200, headers: { ...headers, 'mcp-session-id': 'qa-ipv6', 'access-control-expose-headers': 'mcp-session-id' }, contentType: 'application/json', body: JSON.stringify({ jsonrpc: '2.0', id: message.id, result }) })
    if (message.method === 'initialize') return reply({ protocolVersion: '2025-06-18' })
    expect(request.headers()['mcp-session-id']).toBe('qa-ipv6')
    expect(request.headers()['mcp-protocol-version']).toBe('2025-06-18')
    if (message.method === 'notifications/initialized') { initialized = true; return route.fulfill({ status: 202, headers }) }
    expect(initialized).toBe(true)
    if (message.method === 'tools/list') return reply({ tools: [{ name: 'search_tron_docs' }] })
    expect(message.method).toBe('tools/call')
    expect(message.params.name).toBe('search_tron_docs')
    return reply({ content: [{ type: 'text', text: 'IPv6 public docs' }] })
  })
  const register = await sendTool(page, state, { name: 'add_mcp_connection', input: { id: 'qa-ipv6-docs', name: 'QA IPv6 Docs', service_id: 'tron-docs', url: endpoint } })
  await approve(page, 'QA IPv6 Docs')
  expect((await done(page, state, register)).ok).toBe(true)
  const call = await sendTool(page, state, { name: 'call_mcp_readonly', input: { id: 'qa-ipv6-docs', tool: 'search_tron_docs', arguments: { query: 'public docs' } } })
  expect((await done(page, state, call)).data.result.content[0].text).toBe('IPv6 public docs')
  expect(methods).toEqual(['initialize', 'notifications/initialized', 'tools/list', 'tools/call'])
  const inspect = await sendTool(page, state, { name: 'inspect_mcp_connection', input: { id: 'qa-ipv6-docs' } })
  expect((await done(page, state, inspect)).data.health).toMatchObject({ status: 'reachable', httpStatus: 405, safeTools: ['search_tron_docs'] })
  expect(methods).toEqual(['initialize', 'notifications/initialized', 'tools/list', 'tools/call', 'GET', 'tools/list'])
  const refused = await sendTool(page, state, { name: 'add_mcp_connection', input: { id: 'qa-ipv6-http', name: 'QA HTTP IPv6', service_id: 'tron-docs', url: endpoint.replace('https:', 'http:') } })
  expect((await done(page, state, refused)).ok).toBe(false)
  await expect(page.locator('.ant-modal-confirm')).toHaveCount(0)
  expect(methods).toHaveLength(6)
  await page.screenshot({ path: info.outputPath('https-ipv6-mcp-call.png') })
})
