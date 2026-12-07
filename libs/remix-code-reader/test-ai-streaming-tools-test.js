import assert from 'node:assert/strict'
import test from 'node:test'
import { normalizeStreamingChunk, streamAIWithTools } from './src/services/ai-streaming-tools.js'
import { openAICompatibleStreamingChatWithTools } from './src/services/toolsApi.js'

const stream = async function * (chunks) { for (const chunk of chunks) yield chunk }

test('stream parser normalizes Anthropic and OpenAI-compatible tool deltas', () => {
  assert.deepEqual(normalizeStreamingChunk('anthropic', { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'a', name: 'read_file' } }).toolDeltas[0], { index: 0, id: 'a', name: 'read_file', argumentsDelta: '' })
  assert.equal(normalizeStreamingChunk('anthropic', { type: 'content_block_delta', delta: { type: 'text_delta', text: 'hi' } }).text, 'hi')
  const openai = normalizeStreamingChunk('openai', { choices: [{ delta: { tool_calls: [{ index: 0, id: 'o', function: { name: 'read_file', arguments: '{"path":"' } }] } }] })
  assert.equal(openai.toolDeltas[0].name, 'read_file')
  assert.equal(openai.toolDeltas[0].argumentsDelta, '{"path":"')
})

test('streaming tool loop waits for complete JSON, emits progress and deduplicates exact calls', async () => {
  const calls = []
  const events = []
  let requests = 0
  const result = await streamAIWithTools({
    provider: 'openai',
    allowedTools: new Set(['read_file']),
    request: async () => {
      requests++
      return requests === 1
        ? stream([
          { choices: [{ delta: { content: 'Inspecting ' } }] },
          { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call-1', function: { name: 'read_file', arguments: '{"path":"' } }] } }] },
          { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'contracts/Token.sol"}' } }] }, finish_reason: 'tool_calls' }] }
        ])
        : stream([{ choices: [{ delta: { content: 'done' }, finish_reason: 'stop' }] }])
    },
    executeTool: async (name, input) => { calls.push({ name, input }); return { ok: true, summary: 'read complete' } },
    onProgress: (text) => events.push(text),
    onToolEvent: (event) => events.push(event)
  })
  assert.equal(result.ok, true)
  assert.equal(result.output.includes('Inspecting'), true)
  assert.equal(result.output.includes('read complete'), true)
  assert.deepEqual(calls, [{ name: 'read_file', input: { path: 'contracts/Token.sol' } }])
  assert.equal(requests, 2)
  assert.ok(events.some((event) => event.phase === 'started'))
})

test('streaming loop returns canonical malformed-argument result and stops on abort', async () => {
  const malformed = await streamAIWithTools({
    allowedTools: new Set(['read_file']),
    request: async () => stream([{ choices: [{
      delta: { tool_calls: [{ index: 0, id: 'bad', function: { name: 'read_file', arguments: '{broken' } }] },
      finish_reason: 'tool_calls'
    }] }]),
    executeTool: async () => { throw new Error('must not execute') }
  })
  assert.match(malformed.output, /Expected property|Streaming tool arguments/)

  const controller = new AbortController()
  const aborted = streamAIWithTools({
    allowedTools: new Set(['read_file']),
    signal: controller.signal,
    request: async () => { controller.abort(); return stream([{ choices: [{ delta: { content: 'late' } }] }]) },
    executeTool: async () => ({ ok: true, summary: 'unexpected' })
  })
  await assert.rejects(aborted, (error) => error.name === 'AbortError')
})

test('OpenAI-compatible adapter reports terminal provider usage around the shared loop', async () => {
  let calls = 0
  const providerEvents = []
  const fakeClient = {
    chat: {
      completions: {
        create: async () => {
          calls++
          return calls === 1
            ? stream([{ choices: [{ delta: { content: 'hello' } }] }, { choices: [{ delta: { tool_calls: [{ index: 0, id: 'x', function: { name: 'read_file', arguments: '{"path":"x.sol"}' } }] }, finish_reason: 'tool_calls' }] }, { usage: { prompt_tokens: 3, completion_tokens: 2 } }])
            : stream([{ choices: [{ delta: { content: 'done' }, finish_reason: 'stop' }] }])
        }
      }
    }
  }
  const result = await openAICompatibleStreamingChatWithTools({
    apiKey: 'local-only',
    model: 'fixture',
    aiModelVendor: 'OpenAI',
    userContent: 'read x',
    workspaceTools: [{ name: 'read_file', description: 'read', input_schema: { type: 'object' } }],
    executeTool: async () => ({ ok: true, summary: 'read complete' }),
    openAIClient: fakeClient,
    onProviderRequest: (event) => providerEvents.push(event)
  })
  assert.equal(typeof result, 'string')
  assert.match(result, /read complete/)
  assert.equal(providerEvents.filter((event) => event.status === 'started').length, 2)
  assert.equal(providerEvents.filter((event) => event.status === 'succeeded').length, 2)
  assert.deepEqual(providerEvents.find((event) => event.usage)?.usage, { protocol: 'openai', inputTokens: 3, outputTokens: 2, totalTokens: 5, source: 'provider' })
  assert.equal(providerEvents.filter((event) => event.status === 'succeeded')[1].usage, undefined)
})

test('previously stored streaming envelopes recover model text without stringifying tool internals', async () => {
  const { restoreStreamingReplyText } = await import('./src/services/aiResponseValidation.js')
  const stored = JSON.parse(JSON.stringify({ ok: true, output: 'Exact answer', messages: [{ role: 'tool', content: 'private workspace context' }], iterations: 1 }))
  assert.equal(restoreStreamingReplyText(stored), 'Exact answer')
  assert.equal(restoreStreamingReplyText('normal control'), 'normal control')
  const unknown = { user: 'data' }
  assert.equal(restoreStreamingReplyText(unknown), unknown)
})

test('streaming Workspace Actions reject EOF and never execute length-truncated tool calls', async () => {
  for (const mode of ['eof', 'length', 'complete', 'empty']) {
    let requests = 0; let actions = 0
    const events = []; const notices = []; const progress = []
    const run = openAICompatibleStreamingChatWithTools({
      apiKey: 'local-only', model: 'fixture', aiModelVendor: 'OpenAI', userContent: 'read x',
      workspaceTools: [{ name: 'read_file', description: 'read', input_schema: { type: 'object' } }],
      executeTool: async () => { actions++; return { ok: true, summary: 'read complete' } },
      openAIClient: { chat: { completions: { create: async () => {
        requests++
        if (requests > 1) return stream([{ choices: [{ delta: { content: 'Complete answer' }, finish_reason: 'stop' }] }])
        if (mode === 'empty') return stream([{ choices: [{ delta: {}, finish_reason: 'stop' }] }])
        return stream([{ choices: [{ delta: { content: 'Partial answer', tool_calls: [{ index: 0, id: 'x', function: { name: 'read_file', arguments: '{"path":"x.sol"}' } }] }, finish_reason: mode === 'eof' ? null : mode === 'length' ? 'length' : 'tool_calls' }] }])
      } } } },
      onProviderRequest: e => events.push(e), onResponseNotice: id => notices.push(id), onProgress: value => progress.push(value)
    })
    if (mode === 'eof' || mode === 'empty') {
      await assert.rejects(run, /complete|valid assistant/)
      assert.deepEqual(events.map(e => e.status), ['started', 'failed'])
    } else {
      const text = await run
      assert.equal(typeof text, 'string')
      assert.ok(text.includes('Partial answer'))
      assert.deepEqual(notices, mode === 'length' ? ['tokenLimit'] : [])
    }
    assert.equal(actions, mode === 'complete' ? 1 : 0)
    assert.equal(requests, mode === 'complete' ? 2 : 1)
    if (mode !== 'empty') assert.ok(progress[0].includes('Partial answer'))
  }
})

test('streaming tool-turn limit is incomplete and cancellation or broken transport emits one failure outcome', async () => {
  const notices = []
  const limited = await streamAIWithTools({ maxIterations: 1, allowedTools: new Set(['read_file']), executeTool: async () => ({ ok: true }), onResponseNotice: id => notices.push(id), request: async () => stream([{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'x', function: { name: 'read_file', arguments: '{}' } }] }, finish_reason: 'tool_calls' }] }]) })
  assert.equal(limited.ok, false)
  assert.deepEqual(notices, ['toolTurnLimit'])
  for (const cancelled of [false, true]) {
    const outcomes = []; const controller = new AbortController()
    await assert.rejects(streamAIWithTools({ executeTool: async () => assert.fail('no tool execution'), signal: controller.signal, onResponseComplete: value => outcomes.push(value.status), request: async () => (async function * () {
      yield { choices: [{ delta: { content: 'partial' } }] }
      if (cancelled) controller.abort()
      throw new Error('Fixture transport failed')
    })() }))
    assert.deepEqual(outcomes, [cancelled ? 'cancelled' : 'failed'])
  }
})


test('QA100-I14 streaming usage tail reconciles the real budget before another tool turn', async () => {
  const { AISessionBudget } = await import('./src/services/ai-model-routing.js')
  const budget = new AISessionBudget({ maxTokens: 9000 })
  let requests = 0
  const events = []
  await assert.rejects(openAICompatibleStreamingChatWithTools({
    apiKey: 'synthetic', model: 'fixture', aiModelVendor: 'OpenAI', userContent: 'read fixture',
    workspaceTools: [{ name: 'read_file', description: 'read', input_schema: { type: 'object' } }],
    executeTool: async () => ({ ok: true, summary: 'fixture source' }),
    beforeProviderRequest: () => budget.check({ estimatedTokens: 8192 }),
    onProviderRequest: event => { events.push(event); budget.record(event) },
    openAIClient: { chat: { completions: { create: async () => {
      requests++
      if (requests > 1) return stream([{ choices: [{ delta: { content: 'must not be requested' }, finish_reason: 'stop' }] }])
      return stream([
        { choices: [{ delta: { tool_calls: [{ index: 0, id: 'fixture-read', function: { name: 'read_file', arguments: '{}' } }] }, finish_reason: 'tool_calls' }] },
        { choices: [], usage: { prompt_tokens: 1000, completion_tokens: 500, total_tokens: 1500 } }
      ])
    } } } }
  }), /budget/)
  assert.equal(requests, 1)
  assert.equal(budget.snapshot().totalTokens, 1500)
  assert.equal(budget.snapshot().usageUnknownRequests, 0)
  assert.deepEqual(events.map(event => event.status), ['started', 'succeeded'])
})

test('QA100-I14 repeated and partial provider usage remains cumulative', async () => {
  const events = []
  await openAICompatibleStreamingChatWithTools({
    apiKey: 'synthetic', model: 'fixture', aiModelVendor: 'OpenAI', userContent: 'hello', workspaceTools: [],
    executeTool: async () => assert.fail('no tool'), onProviderRequest: event => events.push(event),
    openAIClient: { chat: { completions: { create: async () => stream([
      { choices: [{ delta: { content: 'hello' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1000 } },
      { choices: [], usage: { completion_tokens: 500 } },
      { choices: [], usage: { prompt_tokens: 1000, completion_tokens: 500 } }
    ]) } } }
  })
  assert.deepEqual(events.find(event => event.status === 'succeeded').usage, { protocol: 'openai', inputTokens: 1000, outputTokens: 500, totalTokens: 1500, source: 'provider' })
})

test('QA100-I18 new model turns always re-read and re-apply writes even when provider IDs repeat', async () => {
  for (const withIds of [true, false]) {
    const sequence = [
      { id: 'read-a', name: 'read_file', input: { path: 'state.txt' } },
      { id: 'write-b', name: 'edit_file', input: { path: 'state.txt', value: 'B' } },
      { id: 'write-b', name: 'edit_file', input: { path: 'state.txt', value: 'B' } },
      { id: 'write-b-again', name: 'edit_file', input: { path: 'state.txt', value: 'B' } },
      { id: 'read-b', name: 'read_file', input: { path: 'state.txt' } },
      { id: 'read-b', name: 'read_file', input: { path: 'state.txt' } }
    ]
    let requestIndex = 0
    let contents = 'A'
    let reads = 0
    let writes = 0
    const results = []
    await streamAIWithTools({
      allowedTools: new Set(['read_file', 'edit_file']),
      request: async () => {
        const call = sequence[requestIndex++]
        return stream([{ choices: [{
          delta: call ? { tool_calls: [{ index: 0, ...(withIds ? { id: call.id } : {}), function: { name: call.name, arguments: JSON.stringify(call.input) } }] } : { content: 'done' },
          finish_reason: call ? 'tool_calls' : 'stop'
        }] }])
      },
      executeTool: async name => {
        if (name === 'edit_file') { writes++; contents = 'B' } else reads++
        return { ok: true, summary: contents }
      },
      onToolEvent: event => { if (event.phase === 'finished') results.push(event.result.summary) }
    })
    assert.deepEqual(results, ['A', 'B', 'B', 'B', 'B', 'B'])
    assert.equal(writes, 3, 'each new model turn is a fresh operation, even when its arguments repeat')
    assert.equal(reads, 3, 'new turns always observe current state')
  }
})


test('QA191 full tool content reaches only the current model exchange, not progress or saved output', async () => {
  const content = 'ordinary '.repeat(1000) + 'LAST-LINE'
  const requests = []; const progress = []
  const result = await streamAIWithTools({
    allowedTools: new Set(['read_file']),
    request: async messages => {
      requests.push(structuredClone(messages))
      return requests.length === 1
        ? stream([{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'read-once', function: { name: 'read_file', arguments: '{}' } }] }, finish_reason: 'tool_calls' }] }])
        : stream([{ choices: [{ delta: { content: 'Done' }, finish_reason: 'stop' }] }])
    },
    executeTool: async () => ({ ok: true, summary: content }),
    onProgress: value => progress.push(value)
  })
  assert.ok(JSON.stringify(requests[1]).includes('LAST-LINE'))
  assert.ok(!result.output.includes('LAST-LINE'))
  assert.ok(progress.every(value => !value.includes('LAST-LINE')))
  assert.ok(result.output.length < 220)
})


test('QA191 returned: every new write turn executes A-B-A-B and disabled tools remain step errors', async () => {
  for (const disabled of [false, true]) {
    let requests = 0; let contents = ''; const observed = []; const transcript = []
    const values = disabled ? ['disabled', 'A'] : ['A', 'B', 'A', 'B']
    const result = await streamAIWithTools({
      allowedTools: new Set(['edit_file']),
      request: async messages => {
        transcript.push(structuredClone(messages))
        const value = values[requests++]
        return stream([{ choices: [{ delta: value ? { tool_calls: [{ index: 0, id: 'turn-' + requests, function: { name: value === 'disabled' ? 'create_file' : 'edit_file', arguments: JSON.stringify({ path: 'qa.txt', value }) } }] } : { content: 'Finished normally' }, finish_reason: value ? 'tool_calls' : 'stop' }] }])
      },
      executeTool: async (name, input) => { assert.equal(name, 'edit_file'); contents = input.value; observed.push(contents); return { ok: true, summary: contents } }
    })
    assert.equal(result.ok, true)
    assert.equal(contents, disabled ? 'A' : 'B')
    assert.deepEqual(observed, disabled ? ['A'] : values)
    if (disabled) { assert.match(result.output, /not available for this request/); assert.match(JSON.stringify(transcript[1]), /INVALID_INPUT/) }
  }
})


test('QA191 same-turn delivery duplicates are deduplicated by identity, not across distinct writes', async () => {
  let requests = 0; let writes = 0
  await streamAIWithTools({ allowedTools: new Set(['create_file']), executeTool: async () => { writes++; return { ok: true, summary: 'written' } }, request: async () => stream([{ choices: [{ delta: ++requests === 1 ? { tool_calls: [0, 1, 2].map(index => ({ index, id: index === 2 ? 'distinct-call' : 'duplicate-delivery', function: { name: 'create_file', arguments: '{"path":"qa.txt","content":"A"}' } })) } : { content: 'done' }, finish_reason: requests === 1 ? 'tool_calls' : 'stop' }] }]) })
  assert.equal(writes, 2)
})

test('QA250 unoffered tools return identical errors with a separate reply line in streaming and nonstreaming', async () => {
  const { openAICompatibleChatWithTools } = await import('./src/services/toolsApi.js')
  const results = []
  for (const streaming of [false, true]) {
    let calls = 0; let executions = 0
    const adapter = streaming ? openAICompatibleStreamingChatWithTools : openAICompatibleChatWithTools
    const output = await adapter({
      apiKey: 'synthetic', model: 'fixture', userContent: 'test', workspaceTools: [],
      executeTool: async () => { executions++; return { ok: true } },
      openAIClient: { chat: { completions: { create: async request => {
        calls++
        if (calls === 2) { const envelope = JSON.parse(request.messages.at(-1).content); results.push(envelope.result || envelope) }
        const message = calls === 1 ? { tool_calls: [{ id: 'qa-unoffered', index: 0, type: 'function', function: { name: 'create_file', arguments: '{}' } }] } : { content: 'NEXT_REPLY' }
        return streaming ? stream([{ choices: [{ delta: message, finish_reason: calls === 1 ? 'tool_calls' : 'stop' }] }]) : { choices: [{ message: { role: 'assistant', ...message }, finish_reason: calls === 1 ? 'tool_calls' : 'stop' }] }
      } } } }
    })
    assert.equal(executions, 0)
    assert.match(output, /No action was performed\.\n+NEXT_REPLY/)
  }
  assert.deepEqual(results[0], results[1])
  assert.equal(results[0].ok, false)
  assert.equal(results[0].code, 'INVALID_INPUT')
})
