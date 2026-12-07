import assert from 'node:assert/strict'
import test from 'node:test'
import { MCPConnectionManager, MCP_CONNECTION_STORAGE_KEY, MCP_SERVICE_CATALOG, sanitizeMCPConnectionConfig } from './src/services/ai-mcp-connection-manager.js'

const memoryStorage = () => {
  const values = new Map()
  return {
    getItem: (key) => values.get(key) || null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key)
  }
}

test('MCP policy persists only catalog-bound read-only connection metadata', () => {
  const config = sanitizeMCPConnectionConfig({
    id: 'tron-docs',
    name: 'Docs',
    serviceId: 'tron-docs',
    url: 'https://mcp.example.test/tron',
    allowedTools: ['search_tron_docs'],
    enabled: true
  })
  assert.equal(config.schemaVersion, 1)
  assert.equal(config.credentialMode, 'session-only')
  assert.equal(config.url, 'https://mcp.example.test/tron')
  assert.deepEqual(config.allowedTools, ['search_tron_docs'])
  assert.throws(() => sanitizeMCPConnectionConfig({ ...config, apiKey: 'never-persist' }), /credential field/)
  assert.throws(() => sanitizeMCPConnectionConfig({ ...config, url: 'http://evil.example.test' }), /HTTPS/)
  assert.throws(() => sanitizeMCPConnectionConfig({ ...config, allowedTools: ['write_contract'] }), /outside the service policy/)
})

test('MCP probe exposes only approved tools and never adds auth headers', async () => {
  const storage = memoryStorage()
  let request
  const manager = new MCPConnectionManager({
    storage,
    now: () => 1000,
    fetchFn: async (url, options) => {
      request = { url, options }
      return { ok: true, status: 200, json: async () => ({ tools: [{ name: 'search_tron_docs' }, { name: 'write_contract' }] }) }
    }
  })
  manager.saveConnection({ id: 'tron-docs', name: 'Docs', serviceId: 'tron-docs', url: 'https://mcp.example.test/tron' })
  const report = await manager.probeConnection('tron-docs')
  assert.equal(report.ok, true)
  assert.deepEqual(report.health.safeTools, ['search_tron_docs'])
  assert.deepEqual(report.health.blockedTools, ['write_contract'])
  assert.equal(request.options.method, 'GET')
  assert.equal(Object.hasOwn(request.options.headers, 'Authorization'), false)
  assert.equal(JSON.parse(storage.getItem(MCP_CONNECTION_STORAGE_KEY))[0].credentialMode, 'session-only')
})

test('MCP health failures degrade to bounded diagnostics and catalog remains available', async () => {
  const manager = new MCPConnectionManager({ storage: memoryStorage(), fetchFn: async () => { throw new Error('remote secret should not leak') } })
  manager.saveConnection({ id: 'node-readonly', name: 'Node', serviceId: 'tron-node-readonly', url: 'https://mcp.example.test/node' })
  const report = await manager.inspectConnection('node-readonly')
  assert.equal(report.ok, false)
  assert.equal(report.code, 'MCP_NETWORK_ERROR')
  assert.doesNotMatch(report.summary, /remote secret/)
  assert.equal(report.service.id, 'tron-node-readonly')
  assert.equal(MCP_SERVICE_CATALOG.length, 2)
})

test('MCP manager completes initialize, tools/list and read-only tools/call with session binding', async () => {
  const storage = memoryStorage()
  const requests = []
  const headers = (session) => ({ get: (name) => name.toLowerCase() === 'mcp-session-id' ? session : null })
  const responses = [
    { ok: true, status: 200, headers: headers('session-1'), result: () => ({ result: { protocolVersion: '2025-06-18' } }) },
    { ok: true, status: 202, headers: headers('session-1'), result: () => { throw new Error('Notifications have no response body') } },
    { ok: true, status: 200, headers: headers('session-1'), result: () => ({ result: { tools: [{ name: 'get_balance', description: 'read balance' }, { name: 'write_contract' }] } }) },
    { ok: true, status: 200, headers: headers('session-1'), result: () => ({ result: { content: [{ type: 'text', text: 'balance' }] } }) }
  ]
  let sequence = 0
  const manager = new (await import('./src/services/ai-mcp-connection-manager.js')).MCPConnectionManager({ storage, now: () => 1000 + sequence++, fetchFn: async (_url, options) => { requests.push(options); const response = responses.shift(); const id = JSON.parse(options.body).id; return { ...response, json: async () => ({ jsonrpc: '2.0', id, ...response.result() }) } } })
  manager.saveConnection({ id: 'node-readonly', name: 'Node', serviceId: 'tron-node-readonly', url: 'https://mcp.example.test/node', allowedTools: ['get_balance'] })
  const listed = await manager.listTools('node-readonly')
  assert.equal(listed.ok, true)
  assert.deepEqual(listed.tools.map((tool) => tool.name), ['get_balance'])
  assert.deepEqual(listed.blockedTools, ['write_contract'])
  const called = await manager.callReadonlyTool('node-readonly', 'get_balance', { address: 'Tabc' })
  assert.equal(called.ok, true)
  assert.equal(called.result.content[0].text, 'balance')
  assert.equal(requests[0].headers['Mcp-Session-Id'], undefined)
  assert.equal(requests[1].headers['Mcp-Session-Id'], 'session-1')
  assert.equal(requests[2].headers['Mcp-Session-Id'], 'session-1')
  assert.equal(requests[3].headers['Mcp-Session-Id'], 'session-1')
  assert.deepEqual(requests.map(request => JSON.parse(request.body).method), ['initialize', 'notifications/initialized', 'tools/list', 'tools/call'])
  assert.equal(requests[1].headers['MCP-Protocol-Version'], '2025-06-18')
  assert.equal(requests[2].headers['MCP-Protocol-Version'], '2025-06-18')
  assert.equal(requests.every((request) => request.credentials === 'omit' && request.redirect === 'error'), true)
  const blocked = await manager.callReadonlyTool('node-readonly', 'write_contract', {})
  assert.equal(blocked.code, 'MCP_TOOL_BLOCKED')
  assert.equal(manager.listCallLog('node-readonly').filter((entry) => entry.method === 'tools/call').length, 1)
})

test('default browser fetch retains its global receiver for health and JSON-RPC', async () => {
  const original = globalThis.fetch
  const requests = []
  globalThis.fetch = async function (url, options) {
    assert.equal(this, globalThis, 'native browser fetch requires the Window/global receiver')
    requests.push(options.method)
    const message = options.body ? JSON.parse(options.body) : null
    if (message?.method === 'notifications/initialized') return { ok: true, status: 202 }
    const id = message?.id
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => options.method === 'GET' ? { tools: [{ name: 'search_tron_docs' }] } : { jsonrpc: '2.0', id, result: { protocolVersion: '2025-06-18', tools: [{ name: 'search_tron_docs' }] } } }
  }
  try {
    const manager = new MCPConnectionManager({ storage: memoryStorage() })
    manager.saveConnection({ id: 'docs', name: 'Docs', serviceId: 'tron-docs', url: 'https://mcp.example.test/tron' })
    assert.equal((await manager.probeConnection('docs')).ok, true)
    assert.equal((await manager.listTools('docs')).ok, true)
    assert.deepEqual(requests, ['GET', 'POST', 'POST', 'POST'])
  } finally { globalThis.fetch = original }
})

const connectionConfig = (url) => ({ id: 'docs', name: 'Docs', serviceId: 'tron-docs', url, allowedTools: ['search_tron_docs'] })
const endpointA = 'https://mcp-a.example.test/rpc'
const endpointB = 'https://mcp-b.example.test/rpc'

// Deliberately uncooperative transport: a superseded fetch can resolve or reject
// after a connection changes. Production manager identity checks, not abort
// compliance of this double, must protect the current session.
const sessionFixture = () => {
  const requests = []
  const toolReplies = []
  let holdMethod = null
  let release = () => {}
  let rejectHeld = false
  let held = Promise.resolve()
  const manager = new MCPConnectionManager({
    storage: memoryStorage(),
    fetchFn: async (url, options) => {
      const payload = JSON.parse(options.body)
      const session = url === endpointA ? 'session-a' : 'session-b'
      requests.push({ url, method: payload.method, session: options.headers['Mcp-Session-Id'] })
      if (url === endpointA && payload.method === holdMethod) {
        await held
        if (rejectHeld) throw Object.assign(new Error('Old connection failed'), { code: 'MCP_HTTP_ERROR', status: 400 })
      }
      if (payload.method === 'notifications/initialized') return { ok: true, status: 202 }
      if (payload.method !== 'initialize') assert.equal(options.headers['Mcp-Session-Id'], session, 'session must belong to the exact registered endpoint')
      const result = payload.method === 'initialize' ? { protocolVersion: '2025-06-18' }
        : payload.method === 'tools/list' ? { tools: [{ name: 'search_tron_docs' }] }
          : toolReplies.shift() || { content: [{ type: 'text', text: session }] }
      return { ok: true, status: 200, headers: { get: (name) => name.toLowerCase() === 'mcp-session-id' ? session : null }, json: async () => ({ jsonrpc: '2.0', id: payload.id, result }) }
    }
  })
  return {
    manager,
    requests,
    reply (value) { toolReplies.push(value) },
    hold (method, reject = false) { holdMethod = method; rejectHeld = reject; held = new Promise(resolve => { release = resolve }) },
    release () { release() }
  }
}
const callDocs = (manager) => manager.callReadonlyTool('docs', 'search_tron_docs', { query: 'synthetic' })
const readDocs = async (manager) => {
  const result = await callDocs(manager)
  assert.equal(result.ok, true, result.summary)
  return result.result.content[0].text
}

for (const removeFirst of [false, true]) {
  test(`MCP ${removeFirst ? 'remove/re-add' : 'replacement'} starts a fresh session on the first call`, async () => {
    const { manager, requests } = sessionFixture()
    manager.saveConnection(connectionConfig(endpointA))
    assert.equal(await readDocs(manager), 'session-a')
    if (removeFirst) manager.removeConnection('docs')
    manager.saveConnection(connectionConfig(endpointB))
    assert.equal(await readDocs(manager), 'session-b')
    const bRequests = requests.filter(request => request.url === endpointB)
    assert.deepEqual(bRequests.map(request => request.method), ['initialize', 'notifications/initialized', 'tools/list', 'tools/call'])
    assert.equal(bRequests[0].session, undefined)
    assert.equal(await readDocs(manager), 'session-b')
    assert.equal(requests.filter(request => request.url === endpointB && request.method === 'initialize').length, 1)
  })
}

for (const removeFirst of [false, true]) {
  test(`late MCP initialization cannot revive a ${removeFirst ? 'removed and re-added' : 'replaced'} connection`, async () => {
    const f = sessionFixture()
    f.manager.saveConnection(connectionConfig(endpointA))
    f.hold('initialize')
    const old = callDocs(f.manager)
    if (removeFirst) f.manager.removeConnection('docs')
    f.manager.saveConnection(connectionConfig(endpointB))
    assert.equal(await readDocs(f.manager), 'session-b')
    f.release()
    assert.equal((await old).ok, false)
    assert.equal(await readDocs(f.manager), 'session-b')
    assert.equal(f.requests.filter(request => request.url === endpointB && request.method === 'initialize').length, 1, 'late A response must not replace current B session')
    assert.deepEqual(f.requests.filter(request => request.url === endpointA).map(request => request.method), ['initialize'], 'superseded handshake must not continue')
  })
}

for (const method of ['tools/list', 'tools/call']) {
  for (const rejection of [false, true]) {
    test(`late MCP ${method} ${rejection ? 'failure' : 'success'} cannot modify the replacement session`, async () => {
      const f = sessionFixture()
      f.manager.saveConnection(connectionConfig(endpointA))
      assert.equal((await callDocs(f.manager)).ok, true)
      f.hold(method, rejection)
      const old = method === 'tools/list' ? f.manager.listTools('docs') : callDocs(f.manager)
      f.manager.saveConnection(connectionConfig(endpointB))
      assert.equal(await readDocs(f.manager), 'session-b')
      f.release()
      assert.equal((await old).ok, false)
      assert.equal(await readDocs(f.manager), 'session-b')
      assert.equal(f.requests.filter(request => request.url === endpointB && request.method === 'initialize').length, 1, 'old completion must neither overwrite nor delete the new session')
    })
  }
}

test('MCP notifies initialized with session/version before operation and accepts 202 without parsing JSON', async () => {
  let initialized = false
  const requests = []
  const manager = new MCPConnectionManager({
    storage: memoryStorage(),
    fetchFn: async (url, options) => {
      const message = JSON.parse(options.body)
      requests.push(message.method)
      if (message.method !== 'initialize') {
        assert.equal(options.headers['Mcp-Session-Id'], 'strict-session')
        assert.equal(options.headers['MCP-Protocol-Version'], '2025-06-18')
      }
      if (message.method === 'notifications/initialized') {
        assert.equal(Object.hasOwn(message, 'id'), false)
        initialized = true
        return { ok: true, status: 202, json: async () => { throw new Error('202 notifications have no JSON body') } }
      }
      if (message.method !== 'initialize') assert.equal(initialized, true, 'tools require the completed readiness notification')
      const result = message.method === 'initialize' ? { protocolVersion: '2025-06-18' }
        : message.method === 'tools/list' ? { tools: [{ name: 'search_tron_docs' }] }
          : { content: [{ type: 'text', text: 'strict ready' }] }
      return { ok: true, status: 200, headers: { get: (name) => name.toLowerCase() === 'mcp-session-id' ? 'strict-session' : null }, json: async () => ({ jsonrpc: '2.0', id: message.id, result }) }
    }
  })
  manager.saveConnection(connectionConfig(endpointA))
  assert.equal(await readDocs(manager), 'strict ready')
  assert.deepEqual(requests, ['initialize', 'notifications/initialized', 'tools/list', 'tools/call'])
})

for (const error of [
  { isError: true, content: [{ type: 'text', text: 'Synthetic source unavailable' }] },
  { isError: true, content: [{ type: 'text', text: 'Synthetic result missing' }], structuredContent: { code: 'QA_DOC_NOT_FOUND', ok: false } }
]) {
  test(`MCP execution errors remain failures with ${error.structuredContent ? 'structured' : 'text'} details and a usable session`, async () => {
    const f = sessionFixture()
    f.manager.saveConnection(connectionConfig(endpointA))
    assert.equal((await callDocs(f.manager)).ok, true)
    f.reply(error)
    const result = await callDocs(f.manager)
    assert.equal(result.ok, false)
    assert.equal(result.code, 'MCP_TOOL_ERROR')
    assert.deepEqual(result.result, error, 'untrusted remote error details must remain data')
    assert.equal(f.manager.listCallLog('docs').at(-1).ok, false)
    f.reply({ isError: false, content: [{ type: 'text', text: 'Error is just a word in this successful result' }] })
    assert.equal((await callDocs(f.manager)).ok, true)
    assert.equal(f.requests.filter(request => request.method === 'initialize').length, 1, 'execution failure does not invalidate the protocol session')
  })
}

const boundaryFixture = (respond) => {
  const requests = []
  const manager = new MCPConnectionManager({
    storage: memoryStorage(),
    fetchFn: async (_url, options) => {
      const message = options.body ? JSON.parse(options.body) : null
      requests.push({ message, options })
      if (!message) return new Response('', { status: 405 })
      if (message.method === 'notifications/initialized') return new Response(null, { status: 202 })
      const result = message.method === 'initialize' ? { protocolVersion: '2025-06-18' }
        : message.method === 'tools/list' ? { tools: [{ name: 'search_tron_docs' }] }
          : { content: [{ type: 'text', text: 'normal' }] }
      const payload = respond?.(message, result) || { jsonrpc: '2.0', id: message.id, result }
      return new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json', 'mcp-session-id': 'boundary-session' } })
    }
  })
  manager.saveConnection(connectionConfig(endpointA))
  return { manager, requests }
}

test('MCP paginated discovery follows opaque cursors on the same session', async () => {
  const f = boundaryFixture((message, result) => ({ jsonrpc: '2.0', id: message.id, result: message.method === 'tools/list' && !message.params?.cursor ? { tools: [{ name: 'not_allowed' }], nextCursor: 'page/+2' } : result }))
  assert.equal(await readDocs(f.manager), 'normal')
  const lists = f.requests.filter(request => request.message?.method === 'tools/list')
  assert.deepEqual(lists.map(request => request.message.params), [{}, { cursor: 'page/+2' }])
  assert.equal(lists.every(request => request.options.headers['Mcp-Session-Id'] === 'boundary-session'), true)
})

test('MCP repeated pagination cursors fail without publishing a partial allowed catalog', async () => {
  const f = boundaryFixture((message, result) => ({ jsonrpc: '2.0', id: message.id, result: message.method === 'tools/list' ? { ...result, nextCursor: 'again' } : result }))
  const listed = await f.manager.listTools('docs')
  assert.equal(listed.ok, false)
  assert.equal(listed.code, 'MCP_PAGINATION_ERROR')
  assert.equal(f.requests.filter(request => request.message?.method === 'tools/list').length, 2)
  assert.equal(f.manager._protocolSession('docs').tools, null)
})

test('MCP GET405 diagnosis verifies working POST protocol rather than declaring the endpoint unavailable', async () => {
  const f = boundaryFixture()
  const report = await f.manager.probeConnection('docs')
  assert.equal(report.ok, true)
  assert.equal(report.health.status, 'reachable')
  assert.equal(report.health.httpStatus, 405)
  assert.deepEqual(report.health.safeTools, ['search_tron_docs'])
  assert.match(report.summary, /POST/)
  assert.equal(f.requests.some(request => request.message?.method === 'tools/call'), false)
})

test('MCP GET405 never disguises a failed POST probe as healthy', async () => {
  const f = boundaryFixture(message => ({ jsonrpc: '2.0', id: message.id, error: { code: -32603, message: 'Synthetic protocol failure' } }))
  const report = await f.manager.probeConnection('docs')
  assert.equal(report.ok, false)
  assert.equal(report.health.status, 'unavailable')
  assert.equal(report.code, 'MCP_RPC_-32603')
})

for (const shape of ['missing-id', 'missing-outcome', 'both-outcomes', 'wrong-version', 'wrong-id-type']) {
  test(`MCP refuses malformed ${shape} response instead of empty success`, async () => {
    const f = boundaryFixture((message, result) => {
      if (message.method !== 'tools/call') return null
      return shape === 'missing-id' ? { jsonrpc: '2.0', result }
        : shape === 'missing-outcome' ? { jsonrpc: '2.0', id: message.id }
          : shape === 'both-outcomes' ? { jsonrpc: '2.0', id: message.id, result, error: { code: -32603, message: 'Conflict' } }
            : shape === 'wrong-version' ? { jsonrpc: '1.0', id: message.id, result }
              : { jsonrpc: '2.0', id: 123, result }
    })
    const result = await callDocs(f.manager)
    assert.equal(result.ok, false)
    assert.equal(result.code, 'MCP_INVALID_RESPONSE')
  })
}

for (const id of ['7', 7]) {
  test(`MCP accepts matching ${typeof id} ids and distinguishes valid RPC errors`, async () => {
    let fail = false
    const f = boundaryFixture((message, result) => fail ? { jsonrpc: '2.0', id: message.id, error: { code: 0, message: 'Protocol zero' } } : { jsonrpc: '2.0', id: message.id, result })
    const connection = f.manager.getConnection('docs')
    const request = { jsonrpc: '2.0', id, method: 'initialize', params: {} }
    assert.equal((await f.manager._protocolRequest(connection, request)).result.protocolVersion, '2025-06-18')
    fail = true
    await assert.rejects(f.manager._protocolRequest(connection, request), { code: 'MCP_RPC_0' })
  })
}

test('MCP unending pagination is bounded and does not expose an incomplete catalog', async () => {
  let pages = 0
  const f = boundaryFixture((message, result) => ({ jsonrpc: '2.0', id: message.id, result: message.method === 'tools/list' ? { ...result, nextCursor: 'page-' + (++pages) } : result }))
  assert.equal((await f.manager.listTools('docs')).code, 'MCP_PAGINATION_ERROR')
  assert.equal(pages, 64)
  assert.equal(f.manager._protocolSession('docs').tools, null)
})

for (const error of [null, { message: 'No code' }, { code: -32603 }]) {
  test('MCP rejects malformed RPC error ' + JSON.stringify(error), async () => {
    const f = boundaryFixture(message => ({ jsonrpc: '2.0', id: message.id, error }))
    assert.equal((await f.manager.initializeConnection('docs')).code, 'MCP_INVALID_RESPONSE')
  })
}
