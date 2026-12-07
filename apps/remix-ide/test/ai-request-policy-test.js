/* Copyright 2026 [TronIDE]. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const services = '../../../libs/remix-code-reader/src/services/'

async function fixture (handler, run) {
  let calls = 0
  const server = http.createServer(async (req, res) => {
    for await (const _ of req) {} // synthetic bodies only; never record keys/prompts
    handler(req, res, ++calls)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  try { await run(`http://127.0.0.1:${server.address().port}`, () => calls) } finally {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  }
}
const json = (res, status, body, headers = {}) => { res.writeHead(status, { 'Content-Type': 'application/json', ...headers }); res.end(JSON.stringify(body)) }
const options = (baseUrl, protocol) => ({ baseUrl, apiKey: 'qa-synthetic-not-a-credential', model: 'qa-model', aiModelVendor: protocol === 'google' ? 'Google' : 'Bank of AI', endpointType: protocol, stream: false, userContent: 'synthetic question', messages: [{ role: 'user', content: 'synthetic question' }] })
const reply = protocol => protocol === 'anthropic'
  ? { id: 'qa', type: 'message', role: 'assistant', content: [{ type: 'text', text: 'QA recovered' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }
  : protocol === 'openai' ? { choices: [{ message: { role: 'assistant', content: 'QA recovered' }, finish_reason: 'stop' }] }
    : { candidates: [{ content: { role: 'model', parts: [{ text: 'QA recovered' }] }, finishReason: 'STOP' }] }
const streamReply = (res, protocol) => {
  const chunks = protocol === 'anthropic' ? [
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'QA recovered' } }, { type: 'message_stop' }
  ] : protocol === 'openai' ? [{ choices: [{ index: 0, delta: { content: 'QA recovered' }, finish_reason: 'stop' }] }] : [reply(protocol)]
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  res.end(chunks.map(chunk => `${chunk.type ? `event: ${chunk.type}\n` : ''}data: ${JSON.stringify(chunk)}\n\n`).join('') + (protocol === 'openai' ? 'data: [DONE]\n\n' : ''))
}

test('AI failure classification distinguishes quota, throttling, auth and opaque network errors', async () => {
  const { classifyAIRequestError, aiRequestRetryDelay } = await import(services + 'aiRequestPolicy.js')
  const cases = [
    [{ status: 429, error: { type: 'insufficient_quota', message: 'Balance exhausted' } }, 'aiQuota', false],
    [{ status: 429, error: { type: 'budget_exceeded' } }, 'aiQuota', false],
    [{ status: 429, error: { type: 'invalid_request_error', code: 'insufficient_quota', message: 'Billing required' } }, 'aiQuota', false],
    [{ status: 429, message: 'ExceededBudget: User over budget' }, 'aiQuota', false],
    [{ status: 503, message: 'Budget has been exceeded! Current cost: 20; Max budget: 10' }, 'aiQuota', false],
    [{ status: 400, message: 'Your credit balance is too low to access the Anthropic API.' }, 'aiQuota', false],
    [{ status: 429, error: { type: 'throttling_error', message: 'Max budget limit reached.' } }, 'aiQuota', false],
    [{ status: 429, message: 'Requests per minute exceeded' }, 'aiRateLimit', true],
    [{ status: 429, message: '{"error":{"code":429,"status":"RESOURCE_EXHAUSTED","message":"Rate limit exceeded"}}' }, 'aiRateLimit', true],
    [{ status: 401 }, 'aiAuthentication', false], [{ status: 403 }, 'aiPermission', false],
    [{ status: 404 }, 'aiModelUnavailable', false],
    [{ status: 400, error: { code: 'context_length_exceeded' } }, 'aiContextLimit', false],
    [{ status: 400, message: 'Invalid request' }, undefined, false],
    [{ status: 501 }, undefined, false], [{ status: 503, message: '<html>Service Unavailable</html>' }, 'aiUnavailable', true],
    [{ type: 'overloaded_error', message: 'Overloaded' }, 'aiUnavailable', true],
    [{ name: 'APIConnectionError', message: 'Connection error.' }, 'aiConnection', true],
    [new TypeError('Failed to fetch'), 'aiConnection', true],
    [{ name: 'APIConnectionTimeoutError', message: 'Request timed out.' }, 'aiTimeout', true],
    [{ name: 'APIUserAbortError' }, undefined, false]
  ]
  for (const [error, id, retryable] of cases) {
    assert.equal(classifyAIRequestError(error), id, JSON.stringify(error))
    assert.equal(aiRequestRetryDelay(error) !== null, retryable, JSON.stringify(error))
  }
})

test('Retry-After seconds/dates/ms are respected; long cooldowns and explicit no-retry stop', async () => {
  const { aiRequestRetryDelay } = await import(services + 'aiRequestPolicy.js')
  const now = Date.UTC(2026, 8, 9)
  const delay = headers => aiRequestRetryDelay({ status: 429, headers }, now, 0)
  assert.equal(delay({ 'Retry-After': '3' }), 3000)
  assert.equal(delay(new Headers({ 'retry-after': new Date(now + 7000).toUTCString() })), 7000)
  assert.equal(delay({ 'retry-after-ms': '2000', 'retry-after': '5' }), 5000)
  assert.equal(delay({ 'retry-after': '60' }), null, 'do not clamp to an earlier retry')
  assert.equal(delay({ 'retry-after-ms': '10001' }), null)
  assert.equal(delay({ 'retry-after': 'invalid' }), 1000)
  assert.equal(delay({ 'retry-after': '0' }), 1000, 'avoid immediate bursts')
  assert.equal(delay({ 'x-should-retry': 'false' }), null)
  assert.equal(aiRequestRetryDelay({ status: 429, error: { type: 'insufficient_quota' }, headers: { 'x-should-retry': 'true' } }), null)
})

test('Retry backoff is cancellable and a pre-aborted request is never sent', async () => {
  const { requestAIWithRetry } = await import(services + 'aiRequestPolicy.js')
  const controller = new AbortController()
  let calls = 0
  const request = () => { calls++; throw Object.assign(new Error('busy'), { status: 503 }) }
  const pending = requestAIWithRetry(request, { signal: controller.signal })
  setTimeout(() => controller.abort(), 30)
  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal(calls, 1)
  await assert.rejects(requestAIWithRetry(request, { signal: controller.signal }), { name: 'AbortError' })
  assert.equal(calls, 1)
  const late = new AbortController()
  await assert.rejects(requestAIWithRetry(async () => { late.abort(); return 'late reply' }, { signal: late.signal }), { name: 'AbortError' })
})

for (const protocol of ['anthropic', 'openai', 'google']) {
  test(`${protocol}: 503 recovers with one retry and one logical success metric`, async () => {
    const { default: useStream } = await import('../../../libs/remix-code-reader/src/components/Chat/useStream/index.js')
    for (const stream of [false, true]) {
      await fixture((req, res, n) => n === 1 ? json(res, 503, { error: { message: 'busy' } }) : stream ? streamReply(res, protocol) : json(res, 200, reply(protocol)), async (baseUrl, count) => {
        const text = []; const metrics = []
        const result = await useStream({ setStreamData: value => text.push(value) }).fetchStreamData({ ...options(baseUrl, protocol), stream, onProviderRequest: e => metrics.push(e.status) })
        assert.equal(result.status, 'succeeded'); assert.equal(count(), 2)
        assert.deepEqual(text, ['QA recovered']); assert.deepEqual(metrics, ['succeeded'])
      })
    }
  })

  if (protocol !== 'google') {
    test(`${protocol}: real SDK exposes a long Retry-After and no early retry is sent`, async () => {
      const { default: useStream } = await import('../../../libs/remix-code-reader/src/components/Chat/useStream/index.js')
      await fixture((req, res) => json(res, 429, { error: { type: 'rate_limit_error', message: 'Wait' } }, { 'Retry-After': '60' }), async (baseUrl, count) => {
        const result = await useStream({}).fetchStreamData(options(baseUrl, protocol))
        assert.equal(result.status, 'failed'); assert.equal(count(), 1)
      })
    })
  }

  test(`${protocol}: persistent failures are bounded; quota/auth never use SDK retries`, async () => {
    const { default: useStream } = await import('../../../libs/remix-code-reader/src/components/Chat/useStream/index.js')
    const { aiResponseErrorId } = await import(services + 'aiResponseErrors.js')
    for (const [status, type, id, expectedCalls] of [[503, 'server_error', 'aiUnavailable', 2], [429, 'insufficient_quota', 'aiQuota', 1], [401, 'authentication_error', 'aiAuthentication', 1]]) {
      await fixture((req, res) => json(res, status, { error: { code: type, type, message: 'Synthetic failure' } }), async (baseUrl, count) => {
        const errors = []; const metrics = []
        const result = await useStream({ setError: error => errors.push(error) }).fetchStreamData({ ...options(baseUrl, protocol), onProviderRequest: e => metrics.push(e.status) })
        assert.equal(result.status, 'failed'); assert.equal(count(), expectedCalls)
        assert.equal(aiResponseErrorId(errors[0]), id); assert.deepEqual(metrics, ['failed'])
      })
    }
  })

  test(`${protocol}: inline completion does not retry stale suggestions`, async () => {
    const { complete } = await import(services + 'toolsApi.js')
    await fixture((req, res) => json(res, 503, { error: { message: 'busy' } }), async (baseUrl, count) => {
      await assert.rejects(complete({ ...options(baseUrl, protocol), prefix: 'contract ' }))
      assert.equal(count(), 1)
    })
  })

  test(`${protocol}: retrying a model follow-up never replays an executed workspace write`, async () => {
    const { anthropicChatWithTools, openAICompatibleChatWithTools, geminiChatWithTools } = await import(services + 'toolsApi.js')
    let calls = 0; let writes = 0
    const metrics = []
    const create = async () => {
      calls++
      if (calls === 2) throw Object.assign(new Error('temporary outage after tool result'), { status: 503 })
      if (calls > 2) return reply(protocol)
      return protocol === 'anthropic' ? { ...reply(protocol), stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'qa-write', name: 'create_file', input: { path: 'qa.sol', content: 'fixture' } }] }
        : protocol === 'openai' ? { choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'qa-write', type: 'function', function: { name: 'create_file', arguments: '{"path":"qa.sol","content":"fixture"}' } }] }, finish_reason: 'tool_calls' }] }
          : { candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'create_file', args: { path: 'qa.sol', content: 'fixture' } } }] } }] }
    }
    const params = { ...options('', protocol), executeTool: async () => { writes++; return 'write confirmed' }, onProviderRequest: e => metrics.push(e.status) }
    const result = protocol === 'anthropic' ? await anthropicChatWithTools({ ...params, anthropicClient: { messages: { create } } })
      : protocol === 'openai' ? await openAICompatibleChatWithTools({ ...params, openAIClient: { chat: { completions: { create } } } })
        : await geminiChatWithTools({ ...params, googleClient: { models: { generateContent: create } } })
    assert.match(result, /QA recovered/); assert.equal(calls, 3); assert.equal(writes, 1)
    assert.deepEqual(metrics, ['succeeded', 'succeeded'])
  })
}

test('An error inside an accepted stream preserves partial text and never resends the request', async () => {
  const { default: useStream } = await import('../../../libs/remix-code-reader/src/components/Chat/useStream/index.js')
  const { aiResponseErrorId } = await import(services + 'aiResponseErrors.js')
  await fixture((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end('event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"QA partial"}}\n\nevent: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}\n\n')
  }, async (baseUrl, count) => {
    const text = []; const errors = []
    const result = await useStream({ setStreamData: t => text.push(t), setError: e => errors.push(e) }).fetchStreamData({ ...options(baseUrl, 'anthropic'), stream: true })
    assert.equal(result.status, 'failed'); assert.equal(count(), 1); assert.deepEqual(text, ['QA partial'])
    assert.equal(aiResponseErrorId(errors[0]), 'aiUnavailable')
  })
})

test('The legacy fetch adapter shares bounded retries and preserves structured quota errors', async () => {
  const { getOpenaiChat } = await import(services + 'toolsApi.js')
  const { aiResponseErrorId } = await import(services + 'aiResponseErrors.js')
  for (const quota of [false, true]) {
    await fixture((req, res, n) => json(res, quota ? 429 : n === 1 ? 503 : 200, quota ? { error: { type: 'insufficient_quota', message: 'Billing required' } } : reply('openai')), async (baseUrl, count) => {
      const originalFetch = global.fetch
      global.fetch = (url, init) => {
        assert.equal(url, 'https://api.openai.com/v1/chat/completions')
        return originalFetch(baseUrl, init) // loopback fixture only, never the public endpoint
      }
      try {
        const request = () => getOpenaiChat({ messages: [], apiKey: 'qa-synthetic-not-a-credential', model: 'qa', stream: false })
        if (quota) await assert.rejects(request(), error => aiResponseErrorId(error) === 'aiQuota')
        else assert.equal((await request()).status, 200)
        assert.equal(count(), quota ? 1 : 2)
      } finally { global.fetch = originalFetch }
    })
  }
})

test('Classified errors retain only trusted, translated IDs through redaction and wrapping', async () => {
  const { withAIRequestErrorDisplay } = await import(services + 'aiRequestPolicy.js')
  const { aiResponseErrorId, aiResponseErrorMessage } = await import(services + 'aiResponseErrors.js')
  const { sanitizeAIError } = await import(services + 'aiProviderConfig.js')
  const raw = Object.assign(new Error('sk-synthetic-secret-123456789 Authorization: Bearer synthetic-secret'), { status: 503, request: { headers: { authorization: 'private' } }, headers: { 'retry-after': '5' } })
  const safe = sanitizeAIError(withAIRequestErrorDisplay(raw, sanitizeAIError(raw)))
  assert.equal(aiResponseErrorId(safe), 'aiUnavailable')
  assert.equal(safe.request, undefined); assert.equal(safe.headers, undefined)
  assert.doesNotMatch(safe.message, /synthetic-secret/)
  for (const locale of ['zh-CN', 'zh-TW']) {
    for (const id of ['aiQuota', 'aiAuthentication', 'aiPermission', 'aiContextLimit', 'aiModelUnavailable', 'aiRateLimit', 'aiUnavailable', 'aiTimeout', 'aiConnection']) {
      const message = aiResponseErrorMessage(id)
      const catalog = require(`../../../libs/remix-ui/i18n/locales/${locale}.json`)
      assert.equal(typeof catalog[message], 'string'); assert.notEqual(catalog[message], message)
    }
  }
})
