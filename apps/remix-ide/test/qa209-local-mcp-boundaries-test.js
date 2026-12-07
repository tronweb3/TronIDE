/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
test('QA209 Ollama rejects remote and IPv6 URLs before discovery, chat, tools or completion', async () => {
  const config = await import('../../../libs/remix-code-reader/src/services/aiProviderConfig.js')
  const discovery = await import('../../../libs/remix-code-reader/src/services/aiModelDiscovery.js')
  const local = await import('../../../libs/remix-code-reader/src/services/ai-local-provider.js')
  const tools = await import('../../../libs/remix-code-reader/src/services/toolsApi.js')
  for (const baseUrl of ['https://qa.invalid/v1', 'http://[::1]:11434/v1', 'https://[::1]:11434/v1', 'https://localhost:11434/v1?secret=fixture']) {
    assert.equal(config.isSafeAIBaseUrl(baseUrl, 'Ollama'), false)
    assert.equal(discovery.modelDiscoveryEndpoint({ aiModelVendor: 'Ollama', baseUrl }), null)
    assert.equal(local.normalizeLocalAIEndpoint(baseUrl), null)
    const args = { aiModelVendor: 'Ollama', apiKey: '', baseUrl, model: 'qa', prefix: '', messages: [], workspaceToolsNote: '' }
    for (const fn of [tools.complete, tools.getOpenaiChatByInstantiation, tools.openAICompatibleChatWithTools, tools.openAICompatibleStreamingChatWithTools, tools.createAICapabilityTransport]) await assert.rejects(fn(args), /Ollama requests require|UnsafeBaseUrl/)
  }
  assert.equal(config.isSafeAIBaseUrl('https://gateway.example/v1', 'OpenAI-compatible'), true)
  for (const baseUrl of ['http://localhost:11434/v1', 'http://127.0.0.1:11434/v1']) {
    assert.equal(config.isSafeAIBaseUrl(baseUrl, 'Ollama'), true)
    assert.ok(discovery.modelDiscoveryEndpoint({ aiModelVendor: 'Ollama', baseUrl }))
  }
})
test('QA209 MCP arguments have byte/value limits and an immutable approved snapshot', async () => {
  const { prepareMCPArguments, isSafeMCPUrl } = await import('../../../libs/remix-code-reader/src/services/ai-mcp-connection-manager.js')
  for (const args of [{ query: '中'.repeat(3000) }, { query: 'api_key = "qa-marker-private-value"' }, { nested: { apiKey: 'fixture' } }, []]) assert.throws(() => prepareMCPArguments(args))
  const original = { query: 'TRC20 public documentation' }
  const prepared = prepareMCPArguments(original); original.query = 'changed after preview'
  assert.equal(prepared.arguments.query, 'TRC20 public documentation')
  assert.equal(prepared.bytes, Buffer.byteLength(prepared.preview))
  assert.equal(isSafeMCPUrl('https://[::1]:3000'), true)
  assert.equal(isSafeMCPUrl('http://[::1]:3000'), false)
  assert.equal(isSafeMCPUrl('http://127.0.0.1:3000'), true)
})
test('QA209 MCP normal, oversized-context and error results preserve protocol semantics with bounded model data', async () => {
  const { MCPConnectionManager } = await import('../../../libs/remix-code-reader/src/services/ai-mcp-connection-manager.js')
  const sent = []; let text = 'public result'; let isError = false
  const manager = new MCPConnectionManager({
    storage: null,
    fetchFn: async (_, options) => {
      const message = JSON.parse(options.body); sent.push(message)
      if (message.method === 'notifications/initialized') return new Response(null, { status: 202 })
      const result = message.method === 'initialize' ? { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } }
        : message.method === 'tools/list' ? { tools: [{ name: 'search_tron_docs' }] } : { content: [{ type: 'text', text }], isError }
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }), { headers: { 'content-type': 'application/json' } })
    }
  })
  manager.saveConnection({ id: 'docs', name: 'Docs', serviceId: 'tron-docs', url: 'https://mcp.example.test/docs', allowedTools: ['search_tron_docs'] })
  const call = args => manager.callReadonlyTool('docs', 'search_tron_docs', args || { query: 'TRC20' })
  assert.equal((await call()).result.content[0].text, text)
  text = 'x'.repeat(200000)
  for (isError of [false, true]) {
    const result = await call(); assert.equal(result.ok, !isError); assert.equal(result.result.truncated, true)
    assert.ok(JSON.stringify(result).length < 21000); assert.equal(result.result.isError, isError)
  }
  const before = sent.length
  assert.equal((await call({ query: 'x'.repeat(9000) })).code, 'MCP_INPUT_REJECTED')
  assert.equal(sent.length, before)
  text = 'recovered'; isError = false; assert.equal((await call()).result.content[0].text, text)
})
