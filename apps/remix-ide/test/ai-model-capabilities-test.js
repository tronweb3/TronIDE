/* Copyright 2026 [TronIDE]. Licensed under the Apache License, Version 2.0. */
'use strict'
var test = require('tape')
var modulePromise = import('../../../libs/remix-code-reader/src/services/aiModelCapabilities.js')
var configurations = [
  { aiModelVendor: 'Anthropic', model: 'synthetic-native', protocol: 'anthropic' },
  { aiModelVendor: 'Google', model: 'synthetic-google', protocol: 'google' },
  { aiModelVendor: 'OpenAI', model: 'synthetic-openai', protocol: 'openai' },
  { aiModelVendor: 'DeepSeek', model: 'synthetic-compatible', protocol: 'openai' },
  { aiModelVendor: 'Bank of AI', endpointType: 'anthropic', model: 'synthetic-bank', protocol: 'anthropic' },
  { aiModelVendor: 'Bank of AI', endpointType: 'openai', model: 'synthetic-bank', protocol: 'openai' }
]
var configFor = config => ({ ...config, apiKey: 'synthetic-in-memory-only', baseUrl: 'https://gateway.example/v1' })
function textResponse (protocol, text = 'PROBE-OK') {
  if (protocol === 'anthropic') return { content: [{ type: 'text', text }], stop_reason: 'end_turn' }
  if (protocol === 'google') return { candidates: [{ content: { parts: [{ text }] }, finishReason: 'STOP' }] }
  return { choices: [{ message: { role: 'assistant', content: text }, finish_reason: 'stop' }] }
}
function toolResponse (protocol, name = 'tronide_capability_echo') {
  var args = { nonce: 'TRONIDE_SYNTHETIC_PROBE' }
  if (protocol === 'anthropic') return { content: [{ type: 'tool_use', id: 'probe-call', name, input: args }], stop_reason: 'tool_use' }
  if (protocol === 'google') return { candidates: [{ content: { parts: [{ functionCall: { name, args } }] }, finishReason: 'STOP' }] }
  return { choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'probe-call', type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: 'tool_calls' }] }
}
async function * streamResponse (protocol, complete = true) {
  if (protocol === 'anthropic') {
    yield { type: 'content_block_start', index: 0, content_block: { type: 'text', text: 'PROBE-' } }
    yield { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'OK' } }
    if (complete) { yield { type: 'content_block_stop', index: 0 }; yield { type: 'message_stop' } }
  } else if (protocol === 'google') {
    yield { candidates: [{ content: { parts: [{ text: 'PROBE-OK' }] }, ...(complete ? { finishReason: 'STOP' } : {}) }] }
  } else {
    yield { choices: [{ delta: { content: 'PROBE-OK' }, finish_reason: null }] }
    if (complete) yield { choices: [{ delta: {}, finish_reason: 'stop' }] }
  }
}
function responder (protocol, captures) {
  return async ({ body, stream, signal }) => {
    if (signal.aborted) throw new Error('unexpected request after abort')
    captures.push(JSON.parse(JSON.stringify(body)))
    if (stream) return streamResponse(protocol)
    if ((protocol === 'anthropic' && body.tools && body.messages.length === 1) || body.tool_choice?.type === 'function' || body.config?.toolConfig?.functionCallingConfig?.mode === 'ANY') return toolResponse(protocol)
    return textResponse(protocol)
  }
}
for (var configuration of configurations) (function (configuration) {
  test('capability round trip: ' + configuration.aiModelVendor + '/' + configuration.protocol, async function (t) {
    var api = await modulePromise; var captures = []
    var result = await api.detectAIModelCapabilities(configFor(configuration), { request: responder(configuration.protocol, captures) })
    t.deepEqual(Object.values(result.results).map(entry => entry.status), ['supported', 'supported', 'supported', 'supported'], 'all modes require actual protocol evidence')
    t.equal(captures.length, 5, 'tool check requires two round-trip requests, five calls total')
    t.ok(captures.every(body => body.model === configuration.model), 'custom ID reaches every request unchanged')
    var payloads = JSON.stringify(captures)
    t.notOk(/read_file|edit_file|deploy_contract|search_tron_docs/.test(payloads), 'no real workspace tools offered')
    t.notOk(payloads.includes('synthetic-in-memory-only'), 'key never enters a prompt')
    t.notOk(JSON.stringify(result).includes('synthetic-in-memory-only'), 'key never enters results')
    t.ok(payloads.includes('TRONIDE_PROBE_DONE'), 'synthetic result is returned to the model')
    if (configuration.aiModelVendor === 'OpenAI') {
      t.equal(captures[4].max_completion_tokens, 512, 'completion shares real OpenAI output parameter')
      t.notOk('max_tokens' in captures[4], 'legacy output parameter is not mixed in')
    }
    t.end()
  })
})(configuration)

test('stream EOF and plain-text tool answers are inconclusive, not supported', async function (t) {
  var api = await modulePromise
  for (var protocol of ['anthropic', 'openai', 'google']) {
    var vendor = protocol === 'anthropic' ? 'Anthropic' : protocol === 'google' ? 'Google' : 'OpenAI'
    var result = await api.detectAIModelCapabilities(configFor({ aiModelVendor: vendor, model: 'synthetic' }), {
      request: async args => args.stream ? streamResponse(protocol, false) : textResponse(protocol)
    })
    t.equal(result.results.streaming.status, 'inconclusive', protocol + ' partial stream is not verified')
    t.equal(result.results.tools.status, 'inconclusive', protocol + ' text is not tool evidence')
  }
  t.end()
})

test('an unexpected tool is never executed or returned as a successful echo', async function (t) {
  var api = await modulePromise; var captures = []
  var result = await api.detectAIModelCapabilities(configFor(configurations[0]), { request: async args => {
    captures.push(args.body)
    if (args.stream) return streamResponse('anthropic')
    return args.body.tools ? toolResponse('anthropic', 'delete_file') : textResponse('anthropic')
  } })
  t.equal(result.results.tools.status, 'inconclusive', 'unexpected function is not accepted')
  t.equal(captures.length, 4, 'no result is submitted for an unexpected function')
  t.end()
})

test('environment errors stop probes without claiming lack of model capability', async function (t) {
  var api = await modulePromise
  for (var pair of [[401, 'authorization'], [403, 'authorization'], [429, 'rate_limit'], [503, 'unavailable'], [404, 'unavailable'], [0, 'connection']]) {
    var calls = 0
    var result = await api.detectAIModelCapabilities(configFor(configurations[0]), { request: async () => { calls++; throw Object.assign(new Error('Bearer synthetic-private-error'), { status: pair[0] }) } })
    t.equal(calls, 1, 'environment error stops subsequent requests without retry')
    t.deepEqual(result.results.chat, { status: 'inconclusive', reason: pair[1] }, 'bounded reason for ' + pair[0])
    t.equal(result.results.tools.status, 'untested', 'unrun tool probe is not classified')
    t.notOk(JSON.stringify(result).includes('synthetic-private-error'), 'raw provider errors are omitted')
  }
  t.end()
})

test('explicit capability rejection blocks just that mode without a silent fallback', async function (t) {
  var api = await modulePromise; var config = configFor(configurations[2]); var capture = []
  var normal = responder('openai', capture)
  var report = await api.detectAIModelCapabilities(config, { request: args => {
    if (args.body.tools) throw Object.assign(new Error('Tool calling is not supported by this model'), { status: 400 })
    return normal(args)
  } })
  t.equal(report.results.tools.status, 'unsupported', 'explicit rejection distinguished from no evidence')
  t.equal(report.results.chat.status, 'supported', 'chat has separate evidence')
  t.ok(api.modelRequestIssue({ ...config, modelCapabilities: report }, 'workspace'), 'workspace entry blocked')
  t.equal(api.modelRequestIssue({ ...config, modelCapabilities: report }, 'chat'), null, 'explicit normal chat remains available')
  t.equal(api.modelRequestIssue({ ...config, modelCapabilities: report }, 'completion'), null, 'independent completion remains available')
  for (var patch of [{ model: 'different' }, { baseUrl: config.baseUrl + '/different-path' }, { aiModelVendor: 'Qwen' }, { endpointType: 'openai' }]) {
    t.equal(api.capabilityStatus(report, { ...config, ...patch }, 'tools'), 'untested', 'changed context rejects stale evidence')
  }
  t.equal(api.capabilityStatus(null, config, 'tools'), 'untested', 'cleared report never reuses prior key evidence')
  t.end()
})

test('cancellation and deadlines abort pending work without more requests', async function (t) {
  var api = await modulePromise
  for (var cancel of [false, true]) {
    var controller = new AbortController(); var capturedSignal; var calls = 0
    var result = await api.detectAIModelCapabilities(configFor(configurations[0]), { signal: controller.signal, timeoutMs: 15, request: async args => {
      calls++; capturedSignal = args.signal
      if (cancel) controller.abort()
      return new Promise(() => {})
    } })
    t.equal(calls, 1, 'no follow-up after interruption')
    t.equal(capturedSignal.aborted, true, 'underlying request receives abort')
    t.equal(result.results.chat.reason, cancel ? 'cancelled' : 'timeout', 'reason does not misclassify model ability')
  }
  t.end()
})

test('invalid model IDs and unsafe URLs cause zero credential-bearing requests', async function (t) {
  var api = await modulePromise
  for (var patch of [{ model: '' }, { model: 'bad model' }, { model: 'sk-not-a-model' }, { baseUrl: 'http://not-local.example' }, { baseUrl: 'https://user:synthetic-secret@gateway.example' }, { baseUrl: 'https://gateway.example?key=synthetic-secret' }, { apiKey: '' }, { aiModelVendor: 'OpenAI-compatible', baseUrl: '' }]) {
    var calls = 0
    var report = await api.detectAIModelCapabilities({ ...configFor(configurations[0]), ...patch }, { request: () => { calls++; throw new Error('must not request') } })
    t.equal(calls, 0, 'invalid configuration prevents credential transmission')
    t.equal(report.results.chat.reason, 'configuration', 'configuration is not a capability failure')
    t.notOk(JSON.stringify(report).includes('synthetic-secret'), 'URL credentials never enter capability metadata')
  }
  t.ok(api.modelRequestIssue({ model: '' }, 'chat'), 'empty custom entry cannot send the previous preset')
  t.end()
})

test('completion refusals and unfinished tool loops do not certify capabilities', async function (t) {
  var api = await modulePromise
  var report = await api.detectAIModelCapabilities(configFor(configurations[2]), { request: async args => {
    if (args.stream) return streamResponse('openai')
    if (args.body.tools) return toolResponse('openai')
    if (args.body.temperature === 0) return { choices: [{ message: { role: 'assistant', refusal: 'Synthetic refusal only' }, finish_reason: 'stop' }] }
    return textResponse('openai')
  } })
  t.equal(report.results.chat.status, 'supported', 'normal conversation remains independently verified')
  t.equal(report.results.tools.status, 'inconclusive', 'another tool call after echo does not complete the check')
  t.equal(report.results.completion.status, 'inconclusive', 'a refusal is not usable completion text')
  t.end()
})


test('stream-only connection failures retain independently verified nonstreaming capabilities', async function (t) {
  var api = await modulePromise; var capture = []; var normal = responder('anthropic', capture)
  var calls = 0
  var report = await api.detectAIModelCapabilities(configFor(configurations[0]), { request: args => {
    calls++
    if (args.stream) throw new Error('Synthetic missing CORS response header')
    return normal(args)
  } })
  t.equal(calls, 5, 'same five-request ceiling, no hidden retry')
  for (var feature of ['chat', 'tools', 'completion']) t.equal(report.results[feature].status, 'supported', feature + ' has independent successful evidence')
  t.deepEqual(report.results.streaming, { status: 'inconclusive', reason: 'connection' }, 'stream failure is still reported, never bypassed')
  t.end()
})
