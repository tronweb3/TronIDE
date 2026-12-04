/* Copyright 2026 [TronIDE]. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const load = name => import(`../../../libs/remix-code-reader/src/services/${name}.js`)
const reported = ['us.anthropic.claude-opus-5-v1:0', 'claude-opus-5@20260101']

const policyCases = [
  ['claude-opus-4-6', false], ['claude-opus-4-7', true], ['claude-opus-4-8', true],
  ['claude-opus-4-1', false], ['claude-opus-5', true], ['claude-opus-6', true],
  ['claude-sonnet-4-6', false], ['claude-sonnet-5', true], ['claude-sonnet-6', true],
  ['claude-haiku-4-5', false], ['claude-haiku-5', true], ['claude-haiku-6', true],
  ['claude-fable-5-1', true], ['claude-mythos-5-1', true]
]

test('QA250 #60 literal Bedrock and Vertex-shaped custom IDs omit sampling', async () => {
  const { anthropicCompletionOptions } = await load('aiToolProtocolAdapters')
  for (const model of reported) assert.deepEqual(anthropicCompletionOptions(model), {}, model)
})

test('QA250 #60 provider qualification and version envelopes preserve explicit family boundaries', async () => {
  const { anthropicCompletionOptions } = await load('aiToolProtocolAdapters')
  // Bounded metamorphic enumeration, not a duplicate regex implementation.
  const prefixes = ['', 'provider/', 'anthropic.', 'us.anthropic.', 'eu.anthropic.', 'apac.anthropic.', 'global.anthropic.', 'provider/us.anthropic.', 'arn:aws:bedrock:us-east-1:123456789012:inference-profile/us.anthropic.']
  const suffixes = ['', '-20260101', '-v1:0', '@20260101']
  let checked = 0
  for (const [bare, adaptive] of policyCases) {
    const expected = adaptive ? {} : { temperature: 0 }
    assert.deepEqual(anthropicCompletionOptions(bare), expected)
    for (const prefix of prefixes) {
      for (const suffix of suffixes) {
        const model = prefix + bare + suffix
        assert.deepEqual(anthropicCompletionOptions(model), expected, model)
        checked++
      }
    }
  }
  assert.equal(checked, 504)
})

test('QA250 #60 unknown and lookalike identifiers retain the legacy default', async () => {
  const { anthropicCompletionOptions } = await load('aiToolProtocolAdapters')
  for (const model of ['', null, undefined, 'qa-model', 'claude-opus-x', 'claude-opus-5extra', 'claude-opus-4-7extra', 'notclaude-opus-5', 'not-claude-opus-5', 'provider/notclaude-opus-5', 'claude-other-5']) assert.deepEqual(anthropicCompletionOptions(model), { temperature: 0 }, String(model))
})

test('QA250 #60 actual completion SDK preserves custom IDs and supported sampling across vendors', async t => {
  const { complete } = await load('toolsApi')
  const requests = []
  const server = http.createServer(async (req, res) => {
    let text = ''; for await (const chunk of req) text += chunk
    const body = JSON.parse(text); requests.push({ path: req.url, body })
    const legacy = body.model === 'anthropic.claude-sonnet-4-6'
    const correct = legacy ? body.temperature === 0 : !Object.hasOwn(body, 'temperature')
    res.writeHead(correct ? 200 : 400, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(correct
      ? { id: 'qa-completion', type: 'message', role: 'assistant', model: body.model, content: [{ type: 'text', text: 'uint256 qaModelAnswer = 42;' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }
      : { type: 'error', error: { type: 'invalid_request_error', message: 'temperature not supported' } }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); server.close() })
  for (const aiModelVendor of ['Anthropic', 'Bank of AI']) {
    for (const model of [...reported, 'anthropic.claude-sonnet-4-6']) {
      const before = requests.length
      const result = await complete({ aiModelVendor, model, apiKey: 'qa-synthetic-only', baseUrl: `http://127.0.0.1:${server.address().port}`, prefix: 'contract Model {', suffix: '}' })
      assert.equal(result, 'uint256 qaModelAnswer = 42;')
      assert.equal(requests.length, before + 1, 'one request, no retries')
      assert.equal(requests.at(-1).path, '/v1/messages')
      assert.equal(requests.at(-1).body.model, model, 'provider ID is not normalized or rewritten')
    }
  }
})

test('QA250 #60 capability completion uses the same custom-model parameter contract', async () => {
  const { detectAIModelCapabilities } = await load('aiModelCapabilities')
  for (const model of [...reported, 'anthropic.claude-sonnet-4-6']) {
    const requests = []
    const report = await detectAIModelCapabilities({ aiModelVendor: 'Anthropic', model, apiKey: 'qa-synthetic-only', baseUrl: 'https://qa-models.invalid' }, {
      request: async ({ body, stream }) => {
        requests.push(body)
        const completion = body.messages[0].content.startsWith('Synthetic Solidity completion:')
        if (completion) assert.deepEqual(Object.hasOwn(body, 'temperature') ? { temperature: body.temperature } : {}, model.includes('sonnet-4-6') ? { temperature: 0 } : {})
        if (stream) return (async function * () { yield { type: 'content_block_start', index: 0, content_block: { type: 'text', text: 'OK' } }; yield { type: 'content_block_stop', index: 0 }; yield { type: 'message_stop' } })()
        if (body.tools && body.messages.length === 1) return { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'probe', name: 'tronide_capability_echo', input: { nonce: 'TRONIDE_SYNTHETIC_PROBE' } }] }
        return { stop_reason: 'end_turn', content: [{ type: 'text', text: '0' }] }
      }
    })
    assert.equal(requests.length, 5)
    assert.ok(requests.every(body => body.model === model))
    assert.ok(Object.values(report.results).every(result => result.status === 'supported'), JSON.stringify(report))
  }
})
