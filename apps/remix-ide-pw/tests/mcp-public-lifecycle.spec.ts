import { test, expect, Page, TestInfo } from '@playwright/test'
import fs from 'node:fs/promises'
import { openAIAdvancedSettings } from './helpers'
const captured = new Map<string, any>()
test.afterEach(async ({ page }, info) => {
  const state = captured.get(info.testId)
  if (state) {
    state.pageUrl = page.url()
    await writeEvidence(info, state)
    captured.delete(info.testId)
  }
})

// Deployed application UI, synthetic provider/MCP HTTP only. No private Chat
// state, paid API, real credentials, wallet or remote writes are used.
test.beforeEach(async ({ page, baseURL }) => {
  test.setTimeout(120000)
  const origin = new URL(baseURL!).origin
  await page.addInitScript(() => localStorage.setItem('usageIntroductionModalOpened', 'true'))
  await page.routeWebSocket('**/*', (ws) => ws.close())
  await page.route('**/*', (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort()
  )
  await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io|\/assets\/js\/soljson\.js/, (route) =>
    route.abort()
  )
})
test.use({ video: 'off' })
const gateway = 'https://qa-continuation-ai.invalid'
const a = 'https://qa-mcp-a.invalid/mcp'
const b = 'https://qa-mcp-b.invalid/mcp'
const headers = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-expose-headers': 'mcp-session-id'
}
const answer = (content: any[], stop = 'end_turn') => ({
  id: 'qa-public',
  type: 'message',
  role: 'assistant',
  model: 'qa-model',
  content,
  stop_reason: stop,
  usage: { input_tokens: 1, output_tokens: 1 }
})
async function ready (page: Page) {
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await expect(page.locator('[data-id="landingWorkspaceStatus"]')).toBeVisible({ timeout: 30000 })
  const banner = page.locator('[data-id="usageAnalyticsConsent"]')
  if (await banner.isVisible()) await banner.getByRole('button', { name: 'No thanks', exact: true }).click()
  await page.locator('[data-id="aiBaseUrlInput"]').fill(gateway)
  await page.locator('[data-id="aiApiKeyInput"]').fill('qa-synthetic-continuation-only')
  await page.locator('[data-id="aiWorkspaceActionsToggle"]').check()
  await page.locator('[data-id="aiStreamingToggle"]').uncheck()
  await page.locator('.ai-topset-wrapper .ant-collapse-header').click()
  await expect(page.locator('[data-id="aiChatLoadStatus"]')).toBeHidden()
}
async function fixture (page: Page) {
  const state: any = {
    turn: 0,
    pending: null,
    results: [],
    modelRequests: [],
    mcp: [],
    holdHealth: false,
    healthStarted: false,
    strict: true,
    initialized: new Set(),
    holdInitialize: false,
    initializeStarted: false,
    releaseInitialize: () => {},
    releaseHealth: () => {}
  }
  let release = () => {}
  let held = new Promise<void>((resolve) => (release = resolve))
  state.releaseHealth = () => release()
  let initRelease = () => {}
  const initHeld = new Promise<void>((resolve) => (initRelease = resolve))
  state.releaseInitialize = () => initRelease()
  await page.route(gateway + '/**', (route) => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const body = route.request().postDataJSON()
    state.modelRequests.push(body)
    let content: any[] = [{ type: 'text', text: 'FLOW-DONE-' + state.turn }]
    let stop = 'end_turn'
    if (state.pending) {
      content = [{ type: 'tool_use', id: 'tool-' + state.turn, name: state.pending.name, input: state.pending.input }]
      stop = 'tool_use'
      state.pending = null
    } else {
      const m = body.messages.at(-1)
      const r = Array.isArray(m.content) ? m.content.find((x: any) => x.type === 'tool_result') : null
      if (r) state.results.push({ turn: state.turn, content: r.content })
    }
    return route.fulfill({
      status: 200,
      headers,
      contentType: 'application/json',
      body: JSON.stringify(answer(content, stop))
    })
  })
  for (const [url, id] of [
    [a, 'session-a'],
    [b, 'session-b']
  ]) {
    await page.route(url, async (route) => {
      const req = route.request()
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
      const body = req.method() === 'POST' ? req.postDataJSON() : null
      const item = {
        url,
        method: body?.method || 'GET',
        session: req.headers()['mcp-session-id'] || null,
        protocol: req.headers()['mcp-protocol-version'] || null,
        body
      }
      state.mcp.push(item)
      if (req.method() === 'GET') {
        if (state.get405) return route.fulfill({ status: 405, headers, body: '' })
        if (state.holdHealth) {
          state.healthStarted = true
          await held
        }
        return route
          .fulfill({
            status: 200,
            headers,
            contentType: 'application/json',
            body: JSON.stringify({ tools: [{ name: 'search_tron_docs' }] })
          })
          .catch(() => {})
      }
      let result: any = {}
      if (body.method === 'initialize') {
        state.initialized.delete(url)
        if (state.holdInitialize && url === a) {
          state.initializeStarted = true
          await initHeld
        }
        result = { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: id, version: '1' } }
      } else if (item.session !== id) {
        return route.fulfill({
          status: 400,
          headers,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'synthetic session belongs to the other endpoint' })
        })
      } else if (body.method === 'notifications/initialized') {
        expect(body.id).toBeUndefined()
        expect(req.headers()['mcp-protocol-version']).toBe('2025-06-18')
        state.initialized.add(url)
        return route.fulfill({ status: 202, headers, body: '' })
      } else if (state.strict && !state.initialized.has(url)) {
        return route.fulfill({
          status: 400,
          headers,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'notifications/initialized required before operational requests' })
        })
      } else if (body.method === 'tools/list') {
        if (state.paginated && !body.params?.cursor) return route.fulfill({ status: 200, headers, contentType: 'application/json', body: JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { tools: [{ name: 'qa_other_tool', inputSchema: { type: 'object' } }], nextCursor: 'qa/page+2' } }) })
        result = {
          tools: [
            {
              name: 'search_tron_docs',
              description: 'Synthetic read-only docs',
              inputSchema: { type: 'object', properties: {} }
            }
          ]
        }
      } else if (body.method === 'tools/call') result = state.toolError || { content: [{ type: 'text', text: 'PUBLIC-DOCS-' + id }] }
      if (body.method === 'tools/call' && state.invalidReply) return route.fulfill({ status: 200, headers, contentType: 'application/json', body: JSON.stringify(state.invalidReply === 'no-result' ? { jsonrpc: '2.0', id: body.id } : { jsonrpc: '2.0', result }) })
      return route
        .fulfill({
          status: 200,
          headers: { ...headers, 'mcp-session-id': id },
          contentType: 'application/json',
          body: JSON.stringify({ jsonrpc: '2.0', id: body.id, result })
        })
        .catch(() => {})
    })
  }
  await ready(page)
  captured.set(test.info().testId, state)
  // Public capability probe: synthetic model completes the real echo protocol.
  // This is the documented R1 gate; do not seed private capability state.
  const probe = async (route: any) => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const body = route.request().postDataJSON()
    state.modelRequests.push({ capability: true, body })
    const echo =
      body.tools?.some((t: any) => t.name === 'tronide_capability_echo') &&
      !body.messages?.some((m: any) => m.content?.some?.((x: any) => x.type === 'tool_result'))
    const msg = answer(
      echo
        ? [
          {
            type: 'tool_use',
            id: 'echo',
            name: 'tronide_capability_echo',
            input: { nonce: 'TRONIDE_SYNTHETIC_PROBE' }
          }
        ]
        : [{ type: 'text', text: 'QA-CAPABILITY-OK' }],
      echo ? 'tool_use' : 'end_turn'
    )
    const events = [
      { type: 'message_start', message: { ...msg, content: [] } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'QA-CAPABILITY-OK' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' } },
      { type: 'message_stop' }
    ]
    return route.fulfill({
      status: 200,
      headers,
      contentType: body.stream ? 'text/event-stream' : 'application/json',
      body: body.stream
        ? events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('')
        : JSON.stringify(msg)
    })
  }
  await page.route(gateway + '/**', probe)
  await page.locator('.ai-topset-wrapper .ant-collapse-header').click()
  await openAIAdvancedSettings(page)
  await page.locator('[data-id="aiCheckCapabilities"]').click()
  await expect(page.locator('[data-id="aiCapability-completion"]')).toHaveAttribute('data-status', 'supported')
  await expect(page.locator('[data-id="aiCapability-tools"]')).toHaveAttribute('data-status', 'supported')
  await page.unroute(gateway + '/**', probe)
  await page.locator('.ai-topset-wrapper .ant-collapse-header').click()
  const begin = async (name: string, input: any, approveMcp = true) => {
    state.turn++
    state.pending = { name, input }
    const box = page.locator('.textarea-wrapper textarea')
    await box.fill('Synthetic public MCP ' + name + ' step ' + state.turn)
    await expect(page.locator('[data-id="aiSendButton"]')).toBeEnabled()
    await box.press('Enter')
    if (name === 'call_mcp_readonly' && approveMcp) {
      const modal = page.locator('.ant-modal-confirm').filter({ hasText: 'Review MCP outbound arguments' })
      await expect(modal.locator('[data-id=ai-tool-approval-body]')).toContainText(JSON.stringify(input.arguments || {}))
      await modal.getByRole('button', { name: 'Send approved arguments' }).click()
      await expect(modal).toBeHidden()
    }
  }
  const finish = async () => {
    await expect(page.locator('.chat-content-wrapper')).toContainText('FLOW-DONE-' + state.turn)
    await expect(page.locator('[data-id="aiStopButton"]')).toHaveCount(0)
    return state.results.findLast((x: any) => x.turn === state.turn)?.content
  }
  const tool = async (name: string, input: any) => {
    await begin(name, input)
    return finish()
  }
  const decide = async (approve: boolean) => {
    const modal = page.locator('.ant-modal-confirm')
    await expect(modal).toBeVisible()
    await modal
      .getByRole('button', { name: approve ? /Register connection|Remove connection|Send approved arguments/ : /Cancel|Reject/ })
      .click()
    await expect(modal).toBeHidden()
    return finish()
  }
  const registration = (url: string) => ({
    id: 'qa-public-docs',
    name: 'QA Public Docs',
    service_id: 'tron-docs',
    url,
    allowed_tools: ['search_tron_docs']
  })
  return { state, begin, finish, tool, decide, registration }
}
const read = { id: 'qa-public-docs', tool: 'search_tron_docs', arguments: { query: 'public fixture' } }
async function writeEvidence (info: TestInfo, state: any) {
  await fs.writeFile(
    info.outputPath('observations.json'),
    JSON.stringify({ mcp: state.mcp, results: state.results, modelRequests: state.modelRequests }, null, 2)
  )
}

test(
  'MCP registration cancellation changes nothing and explicit approval enables read-only control',
  { tag: '@gate' },
  async ({ page }, info) => {
    const f = await fixture(page)
    await f.begin('add_mcp_connection', f.registration(a))
    await f.decide(false)
    const cancelled = await f.tool('list_mcp_connections', {})
    expect(JSON.stringify(cancelled)).not.toContain('qa-public-docs')
    expect(f.state.mcp).toHaveLength(0)
    await f.begin('add_mcp_connection', f.registration(a))
    await f.decide(true)
    const result = await f.tool('call_mcp_readonly', read)
    await writeEvidence(info, f.state)
    expect(JSON.stringify(result)).toContain('PUBLIC-DOCS-session-a')
    expect(f.state.mcp.map((x: any) => x.method)).toEqual([
      'initialize',
      'notifications/initialized',
      'tools/list',
      'tools/call'
    ])
  }
)
test('Stopping the first lazy MCP action cannot save its late registration and a fresh action recovers', { tag: '@gate' }, async ({ page }, info) => {
  const f = await fixture(page)
  let release = () => {}
  let requested = false
  const held = new Promise<void>(resolve => { release = resolve })
  await page.route(/\/ai-mcp[^/]*\.js(?:\?|$)/, async route => {
    requested = true
    await held
    await route.continue().catch(() => {})
  })
  try {
    await f.begin('add_mcp_connection', f.registration(a))
    await expect.poll(() => requested, { message: 'First MCP tool loads its real production module on demand' }).toBe(true)
    await page.locator('[data-id="aiStopButton"]').click()
    await expect(page.locator('[data-id="aiStopButton"]')).toHaveCount(0)
    await expect(page.locator('.ant-modal-confirm')).toHaveCount(0)
    expect(f.state.mcp).toHaveLength(0)
    // Stop finishes while the real module response is still held, and the
    // downloaded task must not claim an uncertain write or preserve a lease.
    await page.locator('[data-id="aiTaskHistoryToggle"]').click()
    const latest = page.locator('[data-id="aiTaskTimeline"] [data-task-status]').first()
    await expect(latest).toHaveAttribute('data-task-status', 'cancelled')
    if (await latest.getAttribute('open') === null) await latest.locator(':scope > summary').click()
    const downloading = page.waitForEvent('download')
    await latest.locator('[data-id="aiTaskExportJson"]').click()
    await (await downloading).saveAs(info.outputPath('cold-stop-task.json'))
    const stopped = JSON.parse(await fs.readFile(info.outputPath('cold-stop-task.json'), 'utf8'))
    expect(stopped.task.status).toBe('cancelled')
    expect(stopped.steps).toHaveLength(0)
    await page.locator('[data-id="aiTaskHistoryToggle"]').click()
    release()
    const listed = await f.tool('list_mcp_connections', {})
    expect(JSON.stringify(listed)).not.toContain('qa-public-docs')
    await f.begin('add_mcp_connection', f.registration(a))
    await f.decide(true)
    expect(JSON.stringify(await f.tool('call_mcp_readonly', read))).toContain('PUBLIC-DOCS-session-a')
  } finally { release() }
})

for (const mode of ['replace', 'remove-and-readd']) {
  test('MCP same ID ' + mode + ' must initialize the new endpoint', { tag: '@gate' }, async ({ page }, info) => {
    const f = await fixture(page)
    await f.begin('add_mcp_connection', f.registration(a))
    await f.decide(true)
    const normal = await f.tool('call_mcp_readonly', read)
    expect(JSON.stringify(normal)).toContain('PUBLIC-DOCS-session-a')
    if (mode === 'remove-and-readd') {
      await f.begin('remove_mcp_connection', { id: 'qa-public-docs' })
      await f.decide(false)
      expect(JSON.stringify(await f.tool('list_mcp_connections', {}))).toContain('qa-public-docs')
      await f.begin('remove_mcp_connection', { id: 'qa-public-docs' })
      await f.decide(true)
      expect(JSON.stringify(await f.tool('list_mcp_connections', {}))).not.toContain('qa-public-docs')
    }
    await f.begin('add_mcp_connection', f.registration(b))
    await f.decide(true)
    const first = await f.tool('call_mcp_readonly', read)
    const firstB = f.state.mcp.find((x: any) => x.url === b)
    const recovered = await f.tool('call_mcp_readonly', read)
    await writeEvidence(info, f.state)
    expect(JSON.stringify(recovered), 'Fresh retry must be a normal new-endpoint success control').toContain(
      'PUBLIC-DOCS-session-b'
    )
    expect(firstB, 'A prior endpoint session must not be forwarded to a newly registered server').toMatchObject({
      method: 'initialize',
      session: null
    })
    expect(JSON.stringify(first)).toContain('PUBLIC-DOCS-session-b')
  })
}

test('MCP pending public health check Stop rejects its late reply and a new check recovers', async ({ page }, info) => {
  const f = await fixture(page)
  try {
    await f.begin('add_mcp_connection', f.registration(a))
    await f.decide(true)
    f.state.holdHealth = true
    await f.begin('inspect_mcp_connection', { id: 'qa-public-docs' })
    const stoppedTurn = f.state.turn
    await expect.poll(() => f.state.healthStarted).toBe(true)
    await page.locator('[data-id="aiStopButton"]').click()
    await expect(page.locator('.ai-response-notice').filter({ hasText: 'Stopped.' })).toBeVisible()
    f.state.releaseHealth()
    f.state.holdHealth = false
    await page.waitForTimeout(300)
    await expect(page.locator('.chat-content-wrapper')).not.toContainText('FLOW-DONE-' + stoppedTurn)
    const recovered = await f.tool('inspect_mcp_connection', { id: 'qa-public-docs' })
    await writeEvidence(info, f.state)
    expect(JSON.stringify(recovered)).toContain('reachable')
  } finally {
    f.state.releaseHealth()
  }
})

for (const repetition of [1]) {
  test(
    'Strict MCP initialization notifies readiness before tools/list #' + repetition,
    { tag: '@gate' },
    async ({ page }, info) => {
      const f = await fixture(page)
      await f.begin('add_mcp_connection', f.registration(a))
      await f.decide(true)
      f.state.strict = true
      const strict = await f.tool('call_mcp_readonly', read)
      // Same endpoint and schema with readiness enforcement relaxed is the normal
      // control. No product state is touched; only synthetic server policy differs.
      f.state.strict = false
      const permissive = await f.tool('call_mcp_readonly', read)
      await writeEvidence(info, f.state)
      expect(JSON.stringify(permissive)).toContain('PUBLIC-DOCS-session-a')
      expect(JSON.stringify(strict)).toContain('PUBLIC-DOCS-session-a')
      expect(f.state.mcp.some((r: any) => r.method === 'notifications/initialized')).toBe(true)
    }
  )
}

test(
  'Stopped MCP initialization cannot repopulate a replaced connection after a late reply',
  { tag: '@gate' },
  async ({ page }, info) => {
    const f = await fixture(page)
    try {
      await f.begin('add_mcp_connection', f.registration(a))
      await f.decide(true)
      f.state.holdInitialize = true
      await f.begin('call_mcp_readonly', read)
      await expect.poll(() => f.state.initializeStarted).toBe(true)
      const stoppedTurn = f.state.turn
      await page.locator('[data-id="aiStopButton"]').click()
      await expect(page.locator('.ai-response-notice').filter({ hasText: 'Stopped.' })).toBeVisible()
      await f.begin('add_mcp_connection', f.registration(b))
      await f.decide(true)
      const first = await f.tool('call_mcp_readonly', read)
      expect(JSON.stringify(first)).toContain('PUBLIC-DOCS-session-b')
      f.state.releaseInitialize()
      const next = await f.tool('call_mcp_readonly', read)
      await writeEvidence(info, f.state)
      expect(JSON.stringify(next)).toContain('PUBLIC-DOCS-session-b')
      expect(f.state.mcp.filter((r: any) => r.url === b && r.method === 'initialize')).toHaveLength(1)
      expect(f.state.mcp.filter((r: any) => r.url === a).map((r: any) => r.method)).toEqual(['initialize'])
      await expect(page.locator('.chat-content-wrapper')).not.toContainText('FLOW-DONE-' + stoppedTurn)
    } finally {
      f.state.releaseInitialize()
    }
  }
)

const errorPayloads = [
  { isError: true, content: [{ type: 'text', text: 'Synthetic documentation source unavailable' }] },
  { isError: true, content: [{ type: 'text', text: 'Synthetic documentation result missing' }], structuredContent: { code: 'QA_DOC_NOT_FOUND', ok: false } }
]
for (const [index, payload] of errorPayloads.entries()) {
  test('MCP execution isError is a failed tool outcome #' + (index + 1), { tag: '@gate' }, async ({ page }, info) => {
    const f = await fixture(page)
    await f.begin('add_mcp_connection', f.registration(a))
    await f.decide(true)
    const normal = JSON.parse(await f.tool('call_mcp_readonly', read)).result
    expect(normal.ok).toBe(true)
    expect(normal.data.result.content[0].text).toBe('PUBLIC-DOCS-session-a')
    f.state.toolError = payload
    const failedEnvelope = JSON.parse(await f.tool('call_mcp_readonly', read))
    const failed = failedEnvelope.result
    await page.locator('[data-id="aiTaskHistoryToggle"]').click()
    const latest = page.locator('[data-id="aiTaskTimeline"] [data-task-status]').first()
    if (await latest.getAttribute('open') === null) await latest.locator(':scope > summary').click()
    const visibleTask = await latest.innerText()
    const taskStatus = await latest.getAttribute('data-task-status')
    const downloading = page.waitForEvent('download')
    await latest.locator('[data-id="aiTaskExportJson"]').click()
    const download = await downloading
    await download.saveAs(info.outputPath('tool-task.json'))
    const exported = JSON.parse(await fs.readFile(info.outputPath('tool-task.json'), 'utf8'))
    await page.screenshot({ path: info.outputPath('tool-error-visible.png') })
    await fs.writeFile(info.outputPath('tool-error-observation.json'), JSON.stringify({ normal, failed, visibleTask, taskStatus, errorPayload: payload }, null, 2))
    // Recovery must reuse the healthy protocol session; error-looking text in
    // an explicitly successful result is not reclassified by a string heuristic.
    await page.locator('[data-id="aiTaskHistoryToggle"]').click()
    f.state.toolError = { isError: false, content: [{ type: 'text', text: 'Error is a word, not an outcome' }] }
    const recovered = JSON.parse(await f.tool('call_mcp_readonly', read)).result
    await writeEvidence(info, f.state)
    expect(recovered.ok).toBe(true)
    expect(f.state.mcp.filter((request:any) => request.method === 'initialize')).toHaveLength(1)
    expect(failed.ok).toBe(false)
    expect(failed.code).toBe('MCP_TOOL_ERROR')
    expect(failed.data.result).toEqual(payload)
    expect(failed.data.dataSource).toBe('remote-untrusted')
    expect(failedEnvelope.boundary.type).toBe('tronide_untrusted_tool_output')
    expect(taskStatus).toBe('failed')
    expect(visibleTask).toContain('Failed')
    expect(visibleTask).not.toContain('Succeeded')
    expect(exported.task.status).toBe('failed')
    expect(exported.steps[0]).toMatchObject({ status: 'failed', result: { ok: false, code: 'MCP_TOOL_ERROR' } })
  })
}

async function capture (page:Page, info:TestInfo, f:any, details:any) {
  await writeEvidence(info, f.state)
  await fs.writeFile(info.outputPath('outcome.json'), JSON.stringify(details, null, 2))
  await page.locator('[data-id="aiTaskHistoryToggle"]').click()
  const latest = page.locator('[data-id="aiTaskTimeline"] [data-task-status]').first()
  if (await latest.getAttribute('open') === null) await latest.locator(':scope > summary').click()
  await fs.writeFile(info.outputPath('visible-task.txt'), await latest.innerText())
  await page.screenshot({ path: info.outputPath('outcome.png') })
}
for (const rep of [1, 2]) {
  test('MCP paginated catalog discovers allowed tool on second page #' + rep, { tag: '@gate' }, async ({ page }, info) => {
    const f = await fixture(page); await f.begin('add_mcp_connection', f.registration(a)); await f.decide(true)
    const normal = JSON.parse(await f.tool('call_mcp_readonly', read)).result
    expect(normal.ok).toBe(true)
    f.state.paginated = true
    const paginated = JSON.parse(await f.tool('call_mcp_readonly', read)).result
    await capture(page, info, f, { normal, paginated, requests: f.state.mcp })
    expect(paginated.ok).toBe(true)
    expect(f.state.mcp.some((r:any) => r.body?.params?.cursor === 'qa/page+2')).toBe(true)
  })
  test('MCP valid POST endpoint with GET405 is not diagnosed unavailable #' + rep, { tag: '@gate' }, async ({ page }, info) => {
    const f = await fixture(page); await f.begin('add_mcp_connection', f.registration(a)); await f.decide(true)
    f.state.get405 = true
    const normal = JSON.parse(await f.tool('call_mcp_readonly', read)).result
    expect(normal.ok).toBe(true)
    const inspect = JSON.parse(await f.tool('inspect_mcp_connection', { id: read.id })).result
    await capture(page, info, f, { normal, inspect, requests: f.state.mcp })
    expect(inspect.ok).toBe(true)
    expect(inspect.data.health.status).not.toBe('unavailable')
  })
  test('Malformed MCP JSON-RPC reply must not become successful empty result #' + rep, { tag: '@gate' }, async ({ page }, info) => {
    const f = await fixture(page); await f.begin('add_mcp_connection', f.registration(a)); await f.decide(true)
    const normal = JSON.parse(await f.tool('call_mcp_readonly', read)).result
    expect(normal.ok).toBe(true)
    f.state.invalidReply = rep === 1 ? 'no-result' : 'no-id'
    const invalid = JSON.parse(await f.tool('call_mcp_readonly', read)).result
    await capture(page, info, f, { normal, invalid, payloadVariant: f.state.invalidReply, requests: f.state.mcp })
    expect(invalid.ok).toBe(false)
  })
}


test('QA209 MCP outbound preview can be rejected; Review still permits explicitly approved public reads', async ({ page }) => {
  const f = await fixture(page)
  await f.begin('add_mcp_connection', f.registration(a)); await f.decide(true)
  await f.begin('call_mcp_readonly', read, false)
  await expect(page.locator('[data-id=ai-tool-approval-body]')).toContainText(a)
  await expect(page.locator('[data-id=ai-tool-approval-body]')).toContainText(JSON.stringify(read.arguments))
  expect(f.state.mcp).toHaveLength(0)
  await f.decide(false)
  expect(f.state.mcp).toHaveLength(0)
  // Public UI toggle; registration is complete before entering Review.
  await page.locator('.ai-topset-wrapper .ant-collapse-header').click()
  await page.locator('[data-id=aiReviewModeToggle]').click()
  await expect(page.locator('[data-id=aiReviewModeToggle]')).toBeChecked()
  await page.locator('.ai-topset-wrapper .ant-collapse-header').click()
  const result = await f.tool('call_mcp_readonly', read)
  expect(JSON.stringify(result)).toContain('PUBLIC-DOCS-session-a')
  expect(f.state.mcp.map((x: any) => x.method)).toContain('tools/call')
})
