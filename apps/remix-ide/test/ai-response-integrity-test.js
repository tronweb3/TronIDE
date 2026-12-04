/* Copyright 2026 [TronIDE]. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')

// Exercise the real SDK adapters against a loopback-only fixture server. No
// provider credentials or remote requests are used; product logic is not stubbed.
async function fixture (handler, run) {
  const server = http.createServer(async (req, res) => {
    for await (const _ of req) {} // consume, never log prompt/key-bearing bodies
    handler(req, res)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  try { await run(`http://127.0.0.1:${server.address().port}`) } finally {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  }
}
const json = (res, body) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)) }
const anthropicMessage = content => ({ id: 'qa-response', type: 'message', role: 'assistant', model: 'qa-model', content, stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 2 } })
const params = baseUrl => ({ baseUrl, apiKey: 'qa-synthetic-not-a-credential', model: 'qa-model', aiModelVendor: 'Bank of AI', endpointType: 'anthropic', stream: false, userContent: 'synthetic QA question' })

test('R2-02: ordinary chat preserves every text block and never reveals thinking blocks', async () => {
  const { default: useStream } = await import('../../../libs/remix-code-reader/src/components/Chat/useStream/index.js')
  for (const blocks of [
    [{ type: 'text', text: 'First' }, { type: 'text', text: 'Second' }],
    [{ type: 'thinking', thinking: 'synthetic hidden marker' }, { type: 'text', text: 'First' }, { type: 'text', text: 'Second' }]
  ]) {
    await fixture((req, res) => json(res, anthropicMessage(blocks)), async baseUrl => {
      const text = []; const events = []; const errors = []
      const outcome = await useStream({ setStreamData: value => text.push(value), setError: error => errors.push(error) })
        .fetchStreamData({ ...params(baseUrl), onProviderRequest: event => events.push(event) })
      assert.equal(text.join(''), 'First\nSecond')
      assert.equal(outcome.status, 'succeeded')
      assert.deepEqual(events.map(event => event.status), ['succeeded'])
      assert.deepEqual(errors, [])
    })
  }
})

test('R2-02: inline completion combines text blocks without injecting characters into code', async () => {
  const { complete } = await import('../../../libs/remix-code-reader/src/services/toolsApi.js')
  await fixture((req, res) => json(res, anthropicMessage([
    { type: 'thinking', thinking: 'synthetic hidden marker' }, { type: 'text', text: 'contract ' }, { type: 'text', text: 'Complete {}' }
  ])), async baseUrl => {
    assert.equal(await complete({ ...params(baseUrl), prefix: '// synthetic' }), 'contract Complete {}')
  })
})

const sse = (res, chunks, done = '') => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  for (const chunk of chunks) res.write(`${chunk.type ? `event: ${chunk.type}\n` : ''}data: ${JSON.stringify(chunk)}\n\n`)
  res.end(done)
}

test('R2-03: empty replies fail once in ordinary chat and inline completion', async () => {
  const { default: useStream } = await import('../../../libs/remix-code-reader/src/components/Chat/useStream/index.js')
  const { complete } = await import('../../../libs/remix-code-reader/src/services/toolsApi.js')
  for (const content of [[], [{ type: 'text', text: '   ' }]]) {
    await fixture((req, res) => json(res, anthropicMessage(content)), async baseUrl => {
      const errors = []; const events = []
      const result = await useStream({ setError: e => errors.push(e) }).fetchStreamData({ ...params(baseUrl), onProviderRequest: e => events.push(e) })
      assert.equal(result.status, 'failed')
      assert.equal(errors.length, 1)
      assert.deepEqual(events.map(e => e.status), ['failed'])
      events.length = 0
      await assert.rejects(complete({ ...params(baseUrl), prefix: '// fixture', onProviderRequest: e => events.push(e) }))
      assert.deepEqual(events.map(e => e.status), ['failed'])
    })
  }
})

test('R2-03: OpenAI and Google empty nonstreaming chat/completion responses are also rejected', async () => {
  const { default: useStream } = await import('../../../libs/remix-code-reader/src/components/Chat/useStream/index.js')
  const { complete } = await import('../../../libs/remix-code-reader/src/services/toolsApi.js')
  for (const protocol of ['openai', 'google']) {
    const response = protocol === 'openai'
      ? { choices: [{ message: { role: 'assistant', content: '' } }] }
      : { candidates: [{ content: { role: 'model', parts: [] } }] }
    await fixture((req, res) => json(res, response), async baseUrl => {
      const options = { ...params(baseUrl), endpointType: protocol, aiModelVendor: protocol === 'google' ? 'Google' : 'Bank of AI', messages: [] }
      const events = []
      const result = await useStream({}).fetchStreamData({ ...options, onProviderRequest: e => events.push(e) })
      assert.equal(result.status, 'failed')
      assert.deepEqual(events.map(e => e.status), ['failed'])
      events.length = 0
      await assert.rejects(complete({ ...options, prefix: '// fixture', onProviderRequest: e => events.push(e) }))
      assert.deepEqual(events.map(e => e.status), ['failed'])
    })
  }
})

for (const protocol of ['anthropic', 'openai', 'google']) test(`R2-03: ${protocol} premature EOF fails, terminal events succeed, and cancellation stays distinct`, async () => {
  const { default: useStream } = await import('../../../libs/remix-code-reader/src/components/Chat/useStream/index.js')
  let mode = 'truncated'
  const delta = protocol === 'anthropic'
    ? { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'QA partial' } }
    : protocol === 'openai' ? { choices: [{ index: 0, delta: { content: 'QA partial' }, finish_reason: null }] }
      : { candidates: [{ index: 0, content: { role: 'model', parts: [{ text: 'QA partial' }] } }] }
  const terminal = protocol === 'anthropic' ? { type: 'message_stop' }
    : protocol === 'openai' ? { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }
      : { candidates: [{ index: 0, finishReason: 'STOP' }] }
  await fixture((req, res) => sse(res, mode === 'complete' ? [delta, terminal] : [delta], protocol === 'openai' && mode === 'complete' ? 'data: [DONE]\n\n' : ''), async baseUrl => {
    for (mode of ['truncated', 'complete', 'cancelled']) {
      const errors = []; const events = []; const text = []; const controller = new AbortController()
      const stream = useStream({ setError: e => errors.push(e), setStreamData: value => {
        text.push(value)
        if (mode === 'cancelled') controller.abort()
      } })
      const result = await stream.fetchStreamData({ ...params(baseUrl), endpointType: protocol, aiModelVendor: protocol === 'google' ? 'Google' : 'Bank of AI', stream: true, messages: [], signal: controller.signal, onProviderRequest: e => events.push(e) })
      const expected = mode === 'truncated' ? 'failed' : mode === 'complete' ? 'succeeded' : 'cancelled'
      assert.equal(result.status, expected, mode)
      assert.deepEqual(events.map(e => e.status), [expected], 'one terminal metric')
      assert.ok(text.join('').includes('QA partial'), 'partial output is retained')
      assert.equal(errors.length, mode === 'truncated' ? 1 : 0)
    }
  })
})

test('R2-03: tool-only responses remain valid but empty tool-loop responses are not success', async () => {
  const { anthropicChatWithTools, openAICompatibleChatWithTools, geminiChatWithTools } = await import('../../../libs/remix-code-reader/src/services/toolsApi.js')
  for (const protocol of ['anthropic', 'openai', 'google']) {
    const events = []
    const empty = protocol === 'anthropic' ? anthropicMessage([])
      : protocol === 'openai' ? { choices: [{ message: { role: 'assistant', content: '' } }] }
        : { candidates: [{ content: { parts: [] } }] }
    let replies = [empty]
    let toolCalls = 0
    const client = { create: async () => replies.shift() }
    const options = { ...params(''), onProviderRequest: e => events.push(e), executeTool: async () => { toolCalls++; return 'fixture result' } }
    const request = () => protocol === 'anthropic' ? anthropicChatWithTools({ ...options, anthropicClient: { messages: client } })
      : protocol === 'openai' ? openAICompatibleChatWithTools({ ...options, openAIClient: { chat: { completions: client } } })
        : geminiChatWithTools({ ...options, googleClient: { models: { generateContent: client.create } } })
    await assert.rejects(request())
    assert.deepEqual(events.map(e => e.status), ['failed'])
    events.length = 0
    replies = protocol === 'anthropic'
      ? [{ ...anthropicMessage([{ type: 'tool_use', id: 'qa-call', name: 'list_files', input: {} }]), stop_reason: 'tool_use' }, anthropicMessage([{ type: 'text', text: 'Done' }])]
      : protocol === 'openai'
        ? [{ choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'qa-call', type: 'function', function: { name: 'list_files', arguments: '{}' } }] } }] }, { choices: [{ message: { role: 'assistant', content: 'Done' } }] }]
        : [{ candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'list_files', args: {} } }] } }] }, { candidates: [{ content: { role: 'model', parts: [{ text: 'Done' }] } }] }]
    assert.match(await request(), /Done/)
    assert.equal(toolCalls, 1)
    assert.deepEqual(events.map(e => e.status), ['succeeded', 'succeeded'])
  }
})

test('R2-04: owned diagnostics retain English technical data and trusted display IDs through sanitizing/wrapping', async () => {
  const errors = await import('../../../libs/remix-code-reader/src/services/aiResponseErrors.js')
  const { sanitizeAIError } = await import('../../../libs/remix-code-reader/src/services/aiProviderConfig.js')
  const catalogs = ['zh-CN', 'zh-TW'].map(locale => require(`../../../libs/remix-ui/i18n/locales/${locale}.json`))
  for (const id of ['invalidAssistantMessage', 'invalidResponse', 'incompleteResponse', 'noResponse', 'missingAssistantMessage']) {
    const original = errors.createAIResponseError(id)
    const safe = sanitizeAIError(original)
    assert.notEqual(safe, original)
    assert.equal(safe.message, original.message)
    assert.equal(errors.aiResponseErrorId(safe), id)
    for (const catalog of catalogs) {
      assert.equal(typeof catalog[errors.aiResponseErrorMessage(id)], 'string')
      assert.notEqual(catalog[errors.aiResponseErrorMessage(id)], safe.message)
    }
    const upstreamLookalike = Object.assign(new Error(original.message), { code: id, errorMessageId: id, cause: { request: 'sensitive fixture' } })
    const upstreamSafe = sanitizeAIError(upstreamLookalike)
    assert.equal(errors.aiResponseErrorId(upstreamSafe), undefined, 'upstream text/code cannot forge authored UI metadata')
    assert.equal(upstreamSafe.message, original.message)
    assert.equal(upstreamSafe.cause, undefined)
  }
  assert.equal(errors.aiResponseErrorMessage('__proto__'), undefined)
  const { complete } = await import('../../../libs/remix-code-reader/src/services/toolsApi.js')
  await fixture((req, res) => json(res, anthropicMessage([])), async baseUrl => {
    await assert.rejects(complete({ ...params(baseUrl), prefix: 'fixture' }), error => {
      assert.equal(errors.aiResponseErrorId(error), 'invalidResponse', 'vendor wrapper preserves only trusted ID')
      assert.match(error.message, /Bank of AI request failed:/)
      return true
    })
  })
})

test('R3-01: refusals remain visible in chat but never become insertable code', async () => {
  const { complete } = await import('../../../libs/remix-code-reader/src/services/toolsApi.js')
  const { default: useStream } = await import('../../../libs/remix-code-reader/src/components/Chat/useStream/index.js')
  for (const content of [null, 'partial code']) {
    await fixture((req, res) => json(res, { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content, refusal: 'I cannot assist with that request.' } }] }), async baseUrl => {
      const options = { ...params(baseUrl), endpointType: 'openai', messages: [] }
      assert.equal(await complete({ ...options, prefix: '// fixture' }), '')
      const text = []
      assert.equal((await useStream({ setStreamData: value => text.push(value) }).fetchStreamData(options)).status, 'succeeded')
      assert.ok(text.join('').length, 'ordinary chat still displays the provider response')
    })
  }
  await fixture((req, res) => json(res, { choices: [{ finish_reason: 'length', message: { content: 'uint256 public answer = 42;', refusal: null } }] }), async baseUrl => {
    assert.equal(await complete({ ...params(baseUrl), endpointType: 'openai', prefix: '// fixture' }), 'uint256 public answer = 42;')
  })
})

for (const protocol of ['anthropic', 'openai', 'google']) test(`R3-03: ${protocol} token limit preserves text and reports a separate notice, not a transport failure`, async () => {
  const { default: useStream } = await import('../../../libs/remix-code-reader/src/components/Chat/useStream/index.js')
  for (const stream of [false, true]) for (const limited of [false, true]) {
    const text = 'contract Audit { uint256'
    const reason = protocol === 'anthropic' ? (limited ? 'max_tokens' : 'end_turn') : protocol === 'openai' ? (limited ? 'length' : 'stop') : (limited ? 'MAX_TOKENS' : 'STOP')
    const response = protocol === 'anthropic' ? { ...anthropicMessage([{ type: 'text', text }]), stop_reason: reason }
      : protocol === 'openai' ? { choices: [{ message: { content: text }, finish_reason: reason }] }
        : { candidates: [{ content: { parts: [{ text }] }, finishReason: reason }] }
    const chunks = protocol === 'anthropic' ? [
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text } },
      { type: 'content_block_stop', index: 0 }, { type: 'message_delta', delta: { stop_reason: reason } }, { type: 'message_stop' }
    ] : protocol === 'openai' ? [{ choices: [{ index: 0, delta: { content: text }, finish_reason: reason }] }] : [response]
    await fixture((req, res) => stream ? sse(res, chunks, protocol === 'openai' ? 'data: [DONE]\n\n' : '') : json(res, response), async baseUrl => {
      const output = []; const notices = []; const metrics = []; const errors = []
      const result = await useStream({ setStreamData: value => output.push(value), setResponseNotice: value => notices.push(value), setError: value => errors.push(value) }).fetchStreamData({ ...params(baseUrl), endpointType: protocol, aiModelVendor: protocol === 'google' ? 'Google' : 'Bank of AI', messages: [], stream, onProviderRequest: value => metrics.push(value) })
      assert.equal(output.join(''), text)
      assert.deepEqual(notices, limited ? ['tokenLimit'] : [])
      assert.equal(result.noticeId, limited ? 'tokenLimit' : undefined)
      assert.equal(result.status, 'succeeded')
      assert.deepEqual(metrics.map(value => value.status), ['succeeded'])
      assert.deepEqual(errors, [])
    })
  }
})

test('R3-03: truncated tool turns stop without executing partial calls or retrying completed side effects', async () => {
  const { anthropicChatWithTools, openAICompatibleChatWithTools, geminiChatWithTools } = await import('../../../libs/remix-code-reader/src/services/toolsApi.js')
  for (const protocol of ['anthropic', 'openai', 'google']) {
    let requests = 0; let calls = 0; const notices = []
    const response = limited => protocol === 'anthropic'
      ? { ...anthropicMessage([{ type: 'text', text: limited ? 'Partial summary' : 'Starting' }, { type: 'tool_use', id: 'qa-call', name: 'create_file', input: {} }]), stop_reason: limited ? 'max_tokens' : 'tool_use' }
      : protocol === 'openai' ? { choices: [{ finish_reason: limited ? 'length' : 'tool_calls', message: { content: limited ? 'Partial summary' : 'Starting', tool_calls: [{ id: 'qa-call', type: 'function', function: { name: 'create_file', arguments: '{}' } }] } }] }
        : { candidates: [{ finishReason: limited ? 'MAX_TOKENS' : 'STOP', content: { role: 'model', parts: [{ text: limited ? 'Partial summary' : 'Starting' }, { functionCall: { name: 'create_file', args: {} } }] } }] }
    const create = async () => response(++requests > 1)
    const options = { ...params(''), executeTool: async () => { calls++; return 'done' }, onResponseNotice: value => notices.push(value) }
    const out = await (protocol === 'anthropic' ? anthropicChatWithTools({ ...options, anthropicClient: { messages: { create } } })
      : protocol === 'openai' ? openAICompatibleChatWithTools({ ...options, openAIClient: { chat: { completions: { create } } } })
        : geminiChatWithTools({ ...options, googleClient: { models: { generateContent: create } } }))
    assert.equal(requests, 2)
    assert.equal(calls, 1)
    assert.deepEqual(notices, ['tokenLimit'])
    assert.ok(out.includes('Partial summary'))
  }
})

for (const asynchronous of [false, true]) {
  test(`AI19-004 ordinary chat: ${asynchronous ? 'async' : 'sync'} local budget refusal never reaches the SDK transport or provider metrics`, async () => {
    const { default: createChatStream } = await import('../../../libs/remix-code-reader/src/components/Chat/useStream/index.js')
    const { AISessionBudget } = await import('../../../libs/remix-code-reader/src/services/ai-model-routing.js')
    const { aiResponseErrorId } = await import('../../../libs/remix-code-reader/src/services/aiResponseErrors.js')
    let requests = 0
    await fixture((req, res) => { requests++; json(res, anthropicMessage([{ type: 'text', text: 'must not arrive' }])) }, async baseUrl => {
      const budget = new AISessionBudget({ maxTokens: 1 })
      const errors = []; const events = []; const text = []
      const result = await createChatStream({ setError: error => errors.push(error), setStreamData: value => text.push(value) }).fetchStreamData({
        ...params(baseUrl),
        onProviderRequest: event => events.push(event),
        beforeProviderRequest: () => {
          if (!asynchronous) return budget.check({ estimatedTokens: 2 })
          const pending = Promise.resolve().then(() => budget.check({ estimatedTokens: 2 }))
          pending.catch(() => {}) // keep the baseline failure local to observable dispatch
          return pending
        }
      })
      assert.equal(requests, 0, 'actual SDK sent no loopback HTTP request')
      assert.equal(result.status, 'failed')
      assert.deepEqual(events, [], 'local refusal is not a provider metric')
      assert.deepEqual(text, [])
      assert.equal(errors.length, 1)
      assert.equal(aiResponseErrorId(errors[0]), 'aiSessionBudget')
    })
  })
}

for (const cancelled of [false, true]) {
  test(`AI19-004 ordinary chat: pending async guard ${cancelled ? 'cancelled' : 'fulfilled'} before SDK dispatch`, async () => {
    const { default: createChatStream } = await import('../../../libs/remix-code-reader/src/components/Chat/useStream/index.js')
    let requests = 0
    await fixture((req, res) => { requests++; json(res, anthropicMessage([{ type: 'text', text: 'allowed' }])) }, async baseUrl => {
      let enter; let release
      const entered = new Promise(resolve => { enter = resolve })
      const pending = new Promise(resolve => { release = resolve })
      const controller = new AbortController()
      const errors = []; const events = []; const text = []; const notices = []
      const result = createChatStream({ setError: error => errors.push(error), setStreamData: value => text.push(value), setResponseNotice: notice => notices.push(notice) }).fetchStreamData({
        ...params(baseUrl),
        signal: controller.signal,
        onProviderRequest: event => events.push(event),
        beforeProviderRequest: () => { enter(); return pending }
      })
      await entered
      // Give the actual loopback transport a bounded opportunity to arrive while
      // authorization is still pending; this is not an external network wait.
      await new Promise(resolve => setTimeout(resolve, 30))
      const callsWhileWaiting = requests
      const eventsWhileWaiting = events.slice()
      if (cancelled) controller.abort()
      release()
      const outcome = await result
      assert.equal(callsWhileWaiting, 0, 'no loopback dispatch before the guard settles')
      assert.deepEqual(eventsWhileWaiting, [], 'no terminal request metrics before the guard settles')
      assert.equal(outcome.status, cancelled ? 'cancelled' : 'succeeded')
      assert.equal(requests, cancelled ? 0 : 1)
      assert.deepEqual(events.map(event => event.status), cancelled ? [] : ['succeeded'])
      assert.deepEqual(text, cancelled ? [] : ['allowed'])
      assert.deepEqual(notices, cancelled ? ['stopped'] : [])
      assert.deepEqual(errors, [])
      if (!cancelled) assert.equal(events[0].usage.totalTokens, 3)
    })
  })
}

for (const protocol of ['anthropic', 'openai', 'google']) {
  test(`AI19-004 ${protocol} completion: async local budget refusal has zero SDK requests and provider metrics`, async () => {
    const { complete } = await import('../../../libs/remix-code-reader/src/services/toolsApi.js')
    const { AISessionBudget } = await import('../../../libs/remix-code-reader/src/services/ai-model-routing.js')
    const { aiResponseErrorId } = await import('../../../libs/remix-code-reader/src/services/aiResponseErrors.js')
    const response = protocol === 'anthropic' ? anthropicMessage([{ type: 'text', text: 'blocked' }])
      : protocol === 'openai' ? { choices: [{ message: { role: 'assistant', content: 'blocked' } }] }
        : { candidates: [{ content: { role: 'model', parts: [{ text: 'blocked' }] } }] }
    let requests = 0
    await fixture((req, res) => { requests++; json(res, response) }, async baseUrl => {
      const budget = new AISessionBudget({ maxTokens: 1 })
      const events = []
      const failure = await complete({
        ...params(baseUrl),
        endpointType: protocol,
        aiModelVendor: protocol === 'google' ? 'Google' : 'Bank of AI',
        prefix: '// synthetic',
        onProviderRequest: event => events.push(event),
        beforeProviderRequest: () => {
          const pending = Promise.resolve().then(() => budget.check({ estimatedTokens: 2 }))
          pending.catch(() => {})
          return pending
        }
      }).catch(error => error)
      assert.equal(requests, 0)
      assert.deepEqual(events, [])
      assert.equal(aiResponseErrorId(failure), 'aiSessionBudget')
    })
  })
}
