import assert from 'node:assert/strict'
import test from 'node:test'
import { MCPConnectionManager } from './src/services/ai-mcp-connection-manager.js'

const fixture = (encode, phase = 'tools/call') => {
  const manager = new MCPConnectionManager({
    storage: null,
    fetchFn: async (_url, options) => {
      const message = JSON.parse(options.body)
      if (message.method === 'notifications/initialized') return new Response(null, { status: 202 })
      const result = message.method === 'initialize'
        ? { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'test', version: '1' } }
        : message.method === 'tools/list'
          ? { tools: [{ name: 'search_tron_docs', inputSchema: { type: 'object' } }] }
          : { content: [{ type: 'text', text: 'Expected docs\n第二行' }] }
      const payload = { jsonrpc: '2.0', id: message.id, result }
      return message.method === phase
        ? new Response(encode(payload), { headers: { 'content-type': 'text/event-stream' } })
        : new Response(JSON.stringify(payload), { headers: { 'content-type': 'application/json' } })
    }
  })
  manager.saveConnection({ id: 'qa-docs', name: 'QA Docs', serviceId: 'tron-docs', url: 'https://synthetic.invalid/mcp' })
  return () => manager.callReadonlyTool('qa-docs', 'search_tron_docs', { query: 'docs' })
}
const frame = payload => `data: ${JSON.stringify(payload)}\n\n`

// The producer is a valid SSE wire representation, not a copy of the parser.
// Each phase goes through the actual initialize/list/call consumer lifecycle.
for (const phase of ['initialize', 'tools/list', 'tools/call']) {
  for (const eol of ['\n', '\r\n', '\r']) {
    test(`MCP accepts multiline SSE in ${phase} with ${JSON.stringify(eol)} lines`, async () => {
      const call = fixture(payload => '\uFEFF: keepalive' + eol + 'event: message' + eol + 'id: event-1' + eol + JSON.stringify(payload, null, 2).split('\n').map(line => 'data: ' + line + eol).join('') + eol, phase)
      const response = await call()
      assert.equal(response.ok, true)
      assert.equal(response.result.content[0].text, 'Expected docs\n第二行')
    })
  }
}

test('MCP selects its response event rather than a later notification or another request ID', async () => {
  const call = fixture(payload => frame({ ...payload, id: 'other-request' }) + frame(payload) + frame({ jsonrpc: '2.0', method: 'notifications/message', params: { level: 'info', data: 'done' } }))
  assert.equal((await call()).ok, true)
})

test('MCP does not confuse a server request with a response sharing its ID', async () => {
  const call = fixture(payload => frame({ jsonrpc: '2.0', id: payload.id, method: 'ping' }) + frame(payload))
  const response = await call()
  assert.equal(response.ok, true)
  assert.equal(response.result.content[0].text, 'Expected docs\n第二行')
})

test('MCP requires a completed event and matching request ID; normal one-line SSE remains valid', async () => {
  assert.equal((await fixture(frame)()).ok, true)
  for (const encode of [payload => `data: ${JSON.stringify(payload)}\n`, payload => frame({ ...payload, id: 'wrong' }), () => 'data: {not-json}\n\n']) {
    assert.equal((await fixture(encode)()).code, 'MCP_INVALID_RESPONSE')
  }
})
