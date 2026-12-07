/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const api = () => import('../../../libs/remix-code-reader/src/services/ai-mcp-connection-manager.js')
const limit = 256 * 1024
const chunkSize = 64 * 1024
async function fixture (reply, phase = 'tools/call', timeoutMs = 5000) {
  const { MCPConnectionManager } = await api()
  const manager = new MCPConnectionManager({
    storage: null,
    timeoutMs,
    fetchFn: async (_, options) => {
      const message = options.body ? JSON.parse(options.body) : { method: 'GET' }
      if (message.method === phase) return reply(message, options.signal)
      if (message.method === 'notifications/initialized') return new Response(null, { status: 202 })
      const result = message.method === 'initialize' ? { protocolVersion: '2025-06-18' }
        : message.method === 'tools/list' ? { tools: [{ name: 'search_tron_docs' }] } : { content: [{ type: 'text', text: 'small' }] }
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }), { headers: { 'content-type': 'application/json' } })
    }
  })
  manager.saveConnection({ id: 'docs', name: 'Docs', url: 'https://synthetic.invalid/mcp', serviceId: 'tron-docs' })
  return { manager, call: (options) => phase === 'GET' ? manager.probeConnection('docs', options) : manager.callReadonlyTool('docs', 'search_tron_docs', { query: 'synthetic' }, options) }
}
const jsonResponse = (message, result) => new Response(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }), { headers: { 'content-type': 'application/json' } })
function stream (total, headers, payload) {
  const state = { produced: 0, cancelled: false }
  const response = new Response(new ReadableStream({
    pull (controller) {
      if (state.produced >= total) return controller.close()
      const end = Math.min(state.produced + chunkSize, total)
      const chunk = payload ? payload.subarray(state.produced, end) : new Uint8Array(end - state.produced).fill(32)
      state.produced = end
      controller.enqueue(chunk)
    },
    cancel () { state.cancelled = true }
  }, { highWaterMark: 0 }), { headers })
  return { state, response }
}

test('QA250 #71 serialized model-result boundary preserves exact small data and bounds truncation', async () => {
  for (const isError of [false, true]) {
    for (const size of [19999, 20000, 20001]) {
      const result = { content: [{ type: 'text', text: '' }], isError }
      result.content[0].text = 'x'.repeat(size - JSON.stringify(result).length)
      assert.equal(JSON.stringify(result).length, size)
      const f = await fixture(message => jsonResponse(message, result))
      const called = await f.call()
      assert.equal(called.ok, !isError)
      assert.ok(JSON.stringify(called.result).length <= 20000)
      if (size <= 20000) assert.deepEqual(called.result, result)
      else { assert.equal(called.result.truncated, true); assert.equal(called.result.originalChars, size) }
    }
  }
})

test('QA250 #71 escaped and Unicode results stay bounded after the second serialization', async () => {
  for (const character of ['\\', '"', '\n', '\u0000', '漢', '😀']) {
    for (const isError of [false, true]) {
      const result = { content: [{ type: 'text', text: character.repeat(21000) }], isError }
      const original = JSON.stringify(result)
      const f = await fixture(message => jsonResponse(message, result))
      const called = await f.call()
      assert.equal(called.ok, !isError)
      assert.equal(called.result.isError, isError)
      assert.equal(called.result.truncated, true)
      assert.equal(called.result.originalChars, original.length)
      assert.match(called.result.content[0].text, /MCP result truncated/)
      assert.ok(JSON.stringify(called.result).length <= 20000, JSON.stringify(character))
      assert.ok(JSON.stringify(called).length < 21000)
      assert.equal(JSON.stringify(result), original)
    }
  }
})

test('QA250 #71 streamed response byte boundaries include SSE framing and multibyte text', async () => {
  for (const contentType of ['application/json', 'text/event-stream']) {
    for (const bytes of [limit - 1, limit, limit + 1]) {
      const f = await fixture(message => {
        const empty = JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: '' }] } })
        const frame = json => contentType === 'application/json' ? json : 'data: ' + json + '\n\n'
        const remaining = bytes - Buffer.byteLength(frame(empty))
        const text = '中'.repeat(Math.floor(remaining / 3)) + 'x'.repeat(remaining % 3)
        const body = Buffer.from(frame(empty.replace('"text":""', '"text":' + JSON.stringify(text))))
        assert.equal(body.length, bytes)
        return stream(bytes, { 'content-type': contentType }, body).response
      })
      const result = await f.call()
      assert.equal(result.ok, bytes <= limit, contentType + ' ' + bytes)
      if (bytes > limit) assert.equal(result.code, 'MCP_RESPONSE_TOO_LARGE')
      else assert.ok(result.result.content[0].text.includes('中'))
    }
  }
})

test('QA250 #71 every health and protocol phase cancels oversized JSON and SSE streams early', async () => {
  for (const phase of ['GET', 'initialize', 'tools/list', 'tools/call']) {
    for (const type of ['application/json', 'text/event-stream', 'text/plain']) {
      // GET SSE is an optional open stream, so its bounded POST fallback is
      // covered by initialize/list rather than asserting it is a JSON probe.
      if (phase === 'GET' && type === 'text/event-stream') continue
      let state
      const f = await fixture(() => {
        const wire = stream(20 * 1024 * 1024, { 'content-type': type }); state = wire.state
        return wire.response
      }, phase)
      const result = await f.call()
      assert.equal(result.code, 'MCP_RESPONSE_TOO_LARGE', phase + ' ' + type)
      assert.equal(state.cancelled, true)
      assert.ok(state.produced <= limit + chunkSize, 'do not drain the 20 MiB response')
    }
  }
})

test('QA250 #71 size headers cannot bypass the stream budget and oversized declarations cancel before reading', async () => {
  for (const contentType of ['application/json', 'text/event-stream']) {
    for (const contentLength of [undefined, '1', 'invalid', String(limit + 1)]) {
      let state
      const f = await fixture(() => {
        const wire = stream(20 * 1024 * 1024, { 'content-type': contentType, ...(contentLength ? { 'content-length': contentLength } : {}) })
        state = wire.state
        return wire.response
      })
      assert.equal((await f.call()).code, 'MCP_RESPONSE_TOO_LARGE')
      assert.equal(state.cancelled, true)
      assert.ok(state.produced <= limit + chunkSize)
      if (contentLength === String(limit + 1)) assert.equal(state.produced, 0)
    }
  }
})

test('QA250 #71 lightweight injected response doubles retain JSON compatibility but not a size bypass', async () => {
  for (const kind of ['text', 'json']) {
    let large = false
    const f = await fixture(message => {
      const payload = { jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: large ? '中'.repeat(limit) : 'small' }] } }
      return { ok: true, status: 200, [kind]: async () => kind === 'text' ? JSON.stringify(payload) : payload }
    })
    assert.equal((await f.call()).result.content[0].text, 'small')
    large = true
    assert.equal((await f.call()).code, 'MCP_RESPONSE_TOO_LARGE')
  }
})

test('QA250 #71 interrupted readers never become successful health and release their locks', async () => {
  for (const phase of ['GET', 'tools/call']) {
    for (const cancelled of [true, false]) {
      let response; let started
      const ready = new Promise(resolve => { started = resolve })
      const f = await fixture((message, signal) => {
        response = new Response(new ReadableStream({
          start (controller) {
            signal.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')), { once: true })
          },
          pull () { started() }
        }, { highWaterMark: 0 }), { headers: { 'content-type': 'application/json' } })
        return response
      }, phase, 250)
      const controller = new AbortController()
      const pending = f.call({ signal: controller.signal })
      await ready
      if (cancelled) controller.abort()
      const result = await pending
      assert.equal(result.ok, false)
      assert.equal(result.code, phase === 'tools/call' && cancelled ? 'MCP_CANCELLED' : 'MCP_TIMEOUT')
      assert.equal(response.body.locked, false)
    }
  }
})

test('QA250 #71 size refusal preserves HTTP precedence and same-session small-result recovery', async () => {
  let status = 200; let large = true
  const f = await fixture(message => {
    if (!large) return jsonResponse(message, { content: [{ type: 'text', text: 'recovered' }] })
    return new Response(new Uint8Array(limit + 1), { status, headers: { 'content-type': 'application/json' } })
  })
  assert.equal((await f.call()).code, 'MCP_RESPONSE_TOO_LARGE')
  const session = f.manager._protocolSession('docs')
  large = false
  assert.equal((await f.call()).result.content[0].text, 'recovered')
  assert.equal(f.manager._protocolSession('docs').initializedAt, session.initializedAt)
  large = true; status = 503
  assert.equal((await f.call()).code, 'MCP_HTTP_ERROR')
})

test('QA250 #71 local size refusal does not wait for an injected transport cancellation promise', async () => {
  for (const declared of [false, true]) {
    let cancelled = false; let response
    const f = await fixture(() => {
      response = new Response(new ReadableStream({
        pull (controller) { controller.enqueue(new Uint8Array(limit + 1)) },
        cancel () { cancelled = true; return new Promise(() => {}) }
      }, { highWaterMark: 0 }), { headers: { 'content-type': 'application/json', ...(declared ? { 'content-length': String(limit + 1) } : {}) } })
      return response
    })
    let timer
    try {
      const result = await Promise.race([f.call(), new Promise(resolve => { timer = setTimeout(() => resolve({ code: 'TEST_DEADLINE' }), 1000) })])
      assert.equal(result.code, 'MCP_RESPONSE_TOO_LARGE')
      assert.equal(cancelled, true)
      assert.equal(response.body.locked, false)
    } finally { clearTimeout(timer) }
  }
})
