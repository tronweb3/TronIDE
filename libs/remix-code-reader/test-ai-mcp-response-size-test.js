/* Copyright 2026 [TronIDE]. Licensed under the Apache License, Version 2.0. */
import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import { MCPConnectionManager, MCP_REQUEST_MAX_BYTES, prepareMCPArguments } from './src/services/ai-mcp-connection-manager.js'
import { AI_TOOL_ERROR_CODE, createToolErrorResult } from './src/services/aiTaskProtocol.js'
import { uiMessage } from '../remix-ui/i18n/runtime.js'
import { canonicalizeAIToolExecutionResult } from './src/services/aiToolExecutionResult.js'
import { ownedToolResultMessages } from './src/components/Chat/AITaskTimeline/ownedToolResultMessages.js'

const summary = 'MCP response exceeds the 256 KiB limit.'
const userAction = 'Narrow the query or ask the MCP server for fewer results, then try again.'
const config = { id: 'docs', name: 'Docs', serviceId: 'tron-docs', url: 'https://mcp.example.test/docs', allowedTools: ['search_tron_docs'] }
const fixture = () => {
  let reply = null
  const requests = []
  const manager = new MCPConnectionManager({
    storage: null,
    fetchFn: async (_url, options) => {
      const message = options.body ? JSON.parse(options.body) : { method: 'GET' }
      requests.push(message.method)
      if (reply && (message.method === 'tools/call' || message.method === 'GET')) return reply(message)
      if (message.method === 'notifications/initialized') return new Response(null, { status: 202 })
      const result = message.method === 'initialize' ? { protocolVersion: '2025-06-18' }
        : message.method === 'tools/list' ? { tools: [{ name: 'search_tron_docs' }] }
          : { content: [{ type: 'text', text: 'SMALL-OK' }] }
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }), { headers: { 'content-type': 'application/json' } })
    }
  })
  manager.saveConnection(config)
  return { manager, requests, setReply: value => { reply = value }, call: () => manager.callReadonlyTool('docs', 'search_tron_docs', { query: 'synthetic' }) }
}
const sizedJSON = (id, bytes, character = 'x') => {
  const skeleton = JSON.stringify({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: '' }] } })
  const remaining = bytes - Buffer.byteLength(skeleton)
  const value = character.repeat(Math.floor(remaining / Buffer.byteLength(character))) + 'x'.repeat(remaining % Buffer.byteLength(character))
  const text = skeleton.replace('"text":""', '"text":' + JSON.stringify(value))
  assert.equal(Buffer.byteLength(text), bytes)
  return text
}

for (const contentType of ['application/json', 'text/event-stream']) {
  for (const contentLength of [true, false]) {
    test(`MCP oversized ${contentType} response has a distinct safe error (Content-Length ${contentLength})`, async () => {
      const f = fixture()
      assert.equal((await f.call()).ok, true)
      f.setReply(message => {
        const json = sizedJSON(message.id, MCP_REQUEST_MAX_BYTES + 1, '中')
        const body = contentType === 'text/event-stream' ? `data: ${json}\n\n` : json
        return new Response(body, { headers: { 'content-type': contentType, ...(contentLength ? { 'content-length': String(Buffer.byteLength(body)) } : {}) } })
      })
      const result = await f.call()
      assert.equal(result.ok, false)
      assert.equal(result.code, 'MCP_RESPONSE_TOO_LARGE')
      assert.equal(result.summary, summary)
      assert.ok(JSON.stringify(result).length < 500)
      assert.doesNotMatch(JSON.stringify(result), /中/)
      f.setReply(null)
      assert.equal((await f.call()).ok, true, 'same session must remain usable for a small result')
    })
  }
}

test('MCP exact byte limit still succeeds and malformed or HTTP failures stay distinct', async () => {
  const f = fixture()
  f.setReply(message => new Response(sizedJSON(message.id, MCP_REQUEST_MAX_BYTES), { headers: { 'content-type': 'application/json' } }))
  assert.equal((await f.call()).ok, true)
  f.setReply(() => new Response('{not-json', { headers: { 'content-type': 'application/json' } }))
  assert.equal((await f.call()).code, 'MCP_INVALID_RESPONSE')
  f.setReply(message => new Response(sizedJSON(message.id, MCP_REQUEST_MAX_BYTES + 1), { status: 503, headers: { 'content-type': 'application/json' } }))
  assert.equal((await f.call()).code, 'MCP_HTTP_ERROR')
})

test('MCP oversized health response reports the local limit, not a network failure or empty success', async () => {
  const f = fixture()
  f.setReply(() => new Response(JSON.stringify({ tools: [], note: 'x'.repeat(MCP_REQUEST_MAX_BYTES) }), { headers: { 'content-type': 'application/json' } }))
  const result = await f.manager.inspectConnection('docs')
  assert.equal(result.ok, false)
  assert.equal(result.code, 'MCP_RESPONSE_TOO_LARGE')
  assert.equal(result.summary, summary)
  assert.deepEqual(result.health.safeTools, [])
})

// Execute the real Chat producer branches and their canonicalizer without a
// React fixture. The independent public browser regression checks UI wiring.
const source = fs.readFileSync(new URL('./src/components/Chat/index.js', import.meta.url), 'utf8')
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
const producer = async (tool, manager) => {
  const start = source.indexOf(`    if (name === '${tool}') {`, source.indexOf('  _executeAiTool ='))
  const end = source.indexOf("    if (name === '", start + 8)
  assert.ok(start > 0 && end > start)
  const execute = new AsyncFunction('name', 'input', 'createToolErrorResult', 'AI_TOOL_ERROR_CODE', 'uiMessage', source.slice(start, end))
  const value = await execute.call({ _mcpConnectionManager: manager, _confirmToolAction: async () => true }, tool, { id: 'docs', tool: 'search_tron_docs' }, createToolErrorResult, AI_TOOL_ERROR_CODE, uiMessage)
  return canonicalizeAIToolExecutionResult(tool, value)
}
for (const phase of ['inspect', 'list', 'call']) {
  test(`Chat preserves the bounded MCP size diagnostic from ${phase} without remote payloads`, async () => {
    const tooLarge = { ok: false, code: 'MCP_RESPONSE_TOO_LARGE', summary, result: { remote: 'DO-NOT-ECHO' } }
    const connection = { url: config.url }
    const manager = {
      getConnection: () => connection,
      prepareArguments: prepareMCPArguments,
      inspectConnection: async () => tooLarge,
      listTools: async () => phase === 'list' ? tooLarge : { ok: true, tools: [{ name: 'search_tron_docs' }] },
      callReadonlyTool: async () => tooLarge
    }
    const result = await producer(phase === 'inspect' ? 'inspect_mcp_connection' : 'call_mcp_readonly', manager)
    assert.deepEqual(result, { ok: false, code: 'MCP_RESPONSE_TOO_LARGE', summary, retryable: false, artifacts: [], userAction })
    assert.doesNotMatch(JSON.stringify(result), /DO-NOT-ECHO/)
    assert.deepEqual(ownedToolResultMessages({ toolName: phase === 'inspect' ? 'inspect_mcp_connection' : 'call_mcp_readonly', result }), { summary, userAction })
  })
}

test('Timeline recognizes only the exact locally owned MCP size diagnostic', () => {
  const result = { ok: false, code: 'MCP_RESPONSE_TOO_LARGE', summary, userAction }
  for (const toolName of ['inspect_mcp_connection', 'call_mcp_readonly']) {
    assert.deepEqual(ownedToolResultMessages({ toolName, result }), { summary, userAction })
    for (const mismatch of [
      { ok: true }, { ok: undefined }, { code: 'MCP_TOOL_ERROR' }, { code: 'NOT_READY' },
      { summary: summary + ' Provider detail.' }, { summary: 'Copied' }, { summary: undefined },
      { userAction: userAction + ' Provider detail.' }, { userAction: undefined }
    ]) {
      assert.equal(ownedToolResultMessages({ toolName, result: { ...result, ...mismatch } }), null)
    }
  }
  for (const toolName of ['read_file', 'add_mcp_connection', 'unknown', undefined]) {
    assert.equal(ownedToolResultMessages({ toolName, result }), null)
  }
  assert.equal(ownedToolResultMessages(null), null)
  assert.equal(ownedToolResultMessages({ toolName: 'call_mcp_readonly' }), null)
})

test('Timeline message projection never changes canonical English or unknown provider text', () => {
  const toolName = 'call_mcp_readonly'
  const canonical = Object.freeze(canonicalizeAIToolExecutionResult(toolName, { ok: false, code: 'MCP_RESPONSE_TOO_LARGE', summary, userAction }))
  const step = Object.freeze({ toolName, result: canonical })
  const original = JSON.stringify(step)
  const messages = ownedToolResultMessages(step)
  assert.ok(Object.isFrozen(messages))
  assert.notEqual(messages, canonical)
  assert.equal(JSON.stringify(step), original)
  assert.equal(canonical.summary, summary)
  assert.equal(canonical.userAction, userAction)
  const provider = Object.freeze({ toolName, result: Object.freeze({ ...canonical, code: 'MCP_TOOL_ERROR', summary: 'Copied', userAction: 'Next:' }) })
  const providerBytes = JSON.stringify(provider)
  assert.equal(ownedToolResultMessages(provider), null)
  assert.equal(JSON.stringify(provider), providerBytes)
})
