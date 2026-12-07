/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
async function fixture ({ status = 400, contentType = 'application/json', fault, getResponse, tools = ['search_tron_docs', 'write_contract'] } = {}) {
  const { MCPConnectionManager } = await import('../../../libs/remix-code-reader/src/services/ai-mcp-connection-manager.js')
  const requests = []
  let initialized = false
  const manager = new MCPConnectionManager({
    storage: null,
    timeoutMs: 250,
    fetchFn: async (url, options) => {
      const message = options.body ? JSON.parse(options.body) : { method: 'GET' }
      requests.push({ url, message, options })
      if (message.method === 'GET') return getResponse ? getResponse() : new Response(JSON.stringify({ tools }), { status, headers: { 'content-type': contentType } })
      assert.equal(options.credentials, 'omit')
      assert.equal(options.redirect, 'error')
      assert.equal(Object.hasOwn(options.headers, 'Authorization'), false)
      const json = result => new Response(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }), { headers: { 'content-type': 'application/json', 'mcp-session-id': 'qa-health' } })
      const failure = fault?.(message)
      if (failure) return failure
      if (message.method === 'initialize') return json({ protocolVersion: '2025-06-18' })
      assert.equal(options.headers['Mcp-Session-Id'], 'qa-health')
      assert.equal(options.headers['MCP-Protocol-Version'], '2025-06-18')
      if (message.method === 'notifications/initialized') { initialized = true; return new Response(null, { status: 202 }) }
      assert.equal(initialized, true)
      if (message.method === 'tools/list') return json({ tools: tools.map(name => ({ name })) })
      assert.equal(message.method, 'tools/call')
      assert.equal(message.params.name, 'search_tron_docs')
      return json({ content: [{ type: 'text', text: 'public-docs' }] })
    }
  })
  manager.saveConnection({ id: 'docs', name: 'Docs', serviceId: 'tron-docs', url: 'https://synthetic.invalid/mcp' })
  return { manager, requests, probe: () => manager.probeConnection('docs'), call: () => manager.callReadonlyTool('docs', 'search_tron_docs', { query: 'synthetic' }) }
}

test('QA250 #72 optional GET refusal requires a real POST handshake before reachable health', async () => {
  for (const status of [400, 404, 405, 406]) {
    const f = await fixture({ status })
    const report = await f.probe()
    assert.equal(report.ok, true, String(status))
    assert.equal(report.health.status, 'reachable')
    assert.equal(report.health.httpStatus, status)
    assert.deepEqual(report.health.safeTools, ['search_tron_docs'])
    assert.deepEqual(report.health.blockedTools, ['write_contract'])
    assert.match(report.summary, /POST protocol reachable/)
    assert.deepEqual(f.requests.map(r => r.message.method), ['GET', 'initialize', 'notifications/initialized', 'tools/list'])
    assert.equal((await f.call()).result.content[0].text, 'public-docs')
    assert.equal((await f.probe()).ok, true)
    assert.equal(f.requests.filter(r => r.message.method === 'initialize').length, 1)
    assert.ok(f.requests.every(r => r.url === 'https://synthetic.invalid/mcp'))
  }
})

test('QA250 #72 GET fallback never disguises protocol or HTTP failures as healthy', async () => {
  for (const phase of ['initialize', 'tools/list']) {
    for (const failure of ['rpc', 'invalid', 'http']) {
      const f = await fixture({
        status: 404,
        fault: message => {
          if (message.method !== phase) return null
          const body = failure === 'rpc' ? { jsonrpc: '2.0', id: message.id, error: { code: -32603, message: 'Synthetic POST refused' } } : { jsonrpc: '2.0', id: 'wrong', result: {} }
          return new Response(JSON.stringify(body), { status: failure === 'http' ? 503 : 200, headers: { 'content-type': 'application/json' } })
        }
      })
      const report = await f.probe()
      assert.equal(report.ok, false)
      assert.equal(report.health.status, 'unavailable')
      assert.equal(report.code, failure === 'rpc' ? 'MCP_RPC_-32603' : failure === 'invalid' ? 'MCP_INVALID_RESPONSE' : 'MCP_HTTP_ERROR')
      assert.ok(f.requests.some(r => r.message.method === phase))
      assert.equal(f.requests.some(r => r.message.method === 'tools/call'), false)
    }
  }
})

test('QA250 #72 auth and server failures do not trigger a speculative POST handshake', async () => {
  for (const status of [401, 403, 429, 500]) {
    const f = await fixture({ status })
    const report = await f.probe()
    assert.equal(report.ok, false)
    assert.equal(report.code, 'MCP_HTTP_ERROR')
    assert.deepEqual(f.requests.map(r => r.message.method), ['GET'])
  }
  const normal = await fixture({ status: 200 })
  assert.equal((await normal.probe()).ok, true)
  assert.deepEqual(normal.requests.map(r => r.message.method), ['GET'])
})

test('QA250 #72 existing optional SSE GET keeps the verified POST and allowlist path', async () => {
  const f = await fixture({ status: 200, contentType: 'text/event-stream' })
  assert.equal((await f.probe()).ok, true)
  assert.deepEqual(f.requests.map(r => r.message.method), ['GET', 'initialize', 'notifications/initialized', 'tools/list'])
})

test('QA250 #72 rejected GET bodies are cancelled without reading or awaiting transport cleanup', async () => {
  for (const status of [400, 404, 405, 406]) {
    let reads = 0; let cancelled = false; let timer
    const f = await fixture({
      getResponse: () => new Response(new ReadableStream({
        pull (controller) { reads++; controller.enqueue(new Uint8Array(256 * 1024)) },
        cancel () { cancelled = true; return new Promise(() => {}) }
      }, { highWaterMark: 0 }), { status, headers: { 'content-type': 'application/json' } })
    })
    try {
      const report = await Promise.race([f.probe(), new Promise(resolve => { timer = setTimeout(() => resolve({ ok: false, code: 'TEST_DEADLINE' }), 500) })])
      assert.equal(report.ok, true, status + ' ' + report.code)
      assert.equal(reads, 0)
      assert.equal(cancelled, true)
    } finally { clearTimeout(timer) }
  }
})

test('QA250 #72 reachable protocol does not grant tools absent from its allowed discovery list', async () => {
  const f = await fixture({ status: 406, tools: ['write_contract'] })
  const report = await f.probe()
  assert.equal(report.ok, true)
  assert.deepEqual(report.health.safeTools, [])
  assert.deepEqual(report.health.blockedTools, ['write_contract'])
  const call = await f.call()
  assert.equal(call.ok, false)
  assert.equal(call.code, 'MCP_TOOL_NOT_FOUND')
  assert.equal(f.requests.some(r => r.message.method === 'tools/call'), false)
})
