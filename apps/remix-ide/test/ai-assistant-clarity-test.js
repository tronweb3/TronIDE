/* Copyright 2026 [TronIDE]. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('tape')
const fs = require('fs')
const path = require('path')
const base = '../../../libs/remix-code-reader/src/'
const load = name => import(base + 'services/' + name + '.js')
const tick = () => new Promise(resolve => setImmediate(resolve))
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r }); return { promise, resolve } }
function clock () {
  let now = 0; let id = 0; const timers = new Map()
  return { now: () => now, setTimer: (fn, ms) => { timers.set(++id, { fn, at: now + ms }); return id }, clearTimer: id => timers.delete(id), advance: ms => { now += ms; for (const [id, t] of [...timers]) if (t.at <= now && timers.delete(id)) t.fn() }, pending: () => timers.size }
}

test('AI approval waiting does not spend the execution deadline, then resumes it', async t => {
  const { AITaskRuntime } = await load('aiTaskRuntime'); const { getAIToolPolicy } = await load('aiToolPolicies')
  for (const approved of [true, false]) {
    const time = clock(); const approval = deferred(); const started = deferred(); let signal; const events = []
    const runtime = new AITaskRuntime({ ...time, onEvent: e => events.push(e), executeTool: async (_, input, ctx) => {
      signal = ctx.signal; const resume = ctx.pauseForApproval(); started.resolve(); await approval.promise; resume(approved)
      return { ok: approved, code: approved ? 'OK' : 'USER_REJECTED', summary: approved ? 'Created qa.txt' : 'Nothing written', retryable: false }
    } })
    const pending = runtime.runStep({ taskId: 'qa', stepId: 's', toolName: 'create_file', policy: getAIToolPolicy('create_file') })
    await started.promise; time.advance(90000); await tick()
    t.equal(signal.aborted, false, '90 seconds of review never aborts the executor')
    t.equal(time.pending(), 0, 'execution timer is paused, not extended indefinitely')
    t.equal(events.filter(e => e.type === 'step.finished').length, 0, 'waiting is not an uncertain completion')
    approval.resolve(); const result = await pending
    t.equal(result.step.status, approved ? 'succeeded' : 'cancelled', 'approval/rejection resolves to known state')
    t.equal(result.result.uncertainty, undefined, 'no false uncertainty')
  }
  const time = clock(); const approval = deferred()
  const runtime = new AITaskRuntime({ ...time, executeTool: async (_, input, ctx) => { const resume = ctx.pauseForApproval(); await approval.promise; resume(true); return new Promise(() => {}) } })
  const pending = runtime.runStep({ taskId: 'qa', stepId: 'hung', toolName: 'create_file', policy: getAIToolPolicy('create_file') })
  await tick(); time.advance(90000); approval.resolve(); await tick(); time.advance(30001)
  const run = await pending
  t.equal(run.step.status, 'uncertain', 'a real execution timeout after approval remains uncertain')
  t.ok(run.result.uncertainty, 'side effects after approval are never falsely declared absent')
  t.end()
})

test('cancelling an unapproved chain action does not poison the task as broadcast', async t => {
  const { AITaskRuntime } = await load('aiTaskRuntime'); const { getAIToolPolicy } = await load('aiToolPolicies'); const controller = new AbortController()
  const runtime = new AITaskRuntime({ executeTool: async (_, input, ctx) => { ctx.pauseForApproval(); return new Promise(() => {}) } })
  const pending = runtime.runStep({ taskId: 'qa', stepId: 's', toolName: 'deploy_contract', policy: getAIToolPolicy('deploy_contract'), signal: controller.signal })
  await tick(); controller.abort()
  try { await pending; t.fail('must abort') } catch (e) { t.equal(e.name, 'AbortError') }
  t.equal(runtime.chainWriteUncertain, false, 'never-approved action cannot have broadcast')
  t.end()
})

test('late timeout data stays in the event log without contradicting the authoritative outcome', async t => {
  const { AITaskStore } = await load('aiTaskStorage'); const db = new Map()
  const store = new AITaskStore({ driver: { getItem: async k => db.get(k), setItem: async (k, v) => db.set(k, v) } })
  await store.recordEvent({ type: 'task.created', task: { taskId: 'late', goal: 'test', status: 'running', createdAt: 1, updatedAt: 1 }, at: 1 })
  await store.recordEvent({ type: 'step.finished', taskId: 'late', stepId: 's', toolName: 'create_file', status: 'uncertain', result: { ok: false, code: 'TIMEOUT', summary: 'Execution timed out', uncertainty: 'Check the file', retryable: false }, at: 2 })
  await store.recordEvent({ type: 'step.late_result', taskId: 'late', stepId: 's', result: { ok: false, code: 'USER_REJECTED', summary: 'Late rejection', retryable: false }, at: 3 })
  const record = store.snapshot().tasks[0]
  t.equal(record.steps[0].result.code, 'TIMEOUT', 'late rejection does not replace timeout evidence')
  t.equal(record.events.at(-1).result.code, 'USER_REJECTED', 'late evidence is still available for diagnosis')
  t.end()
})

test('new Claude requests preserve old model sampling compatibility without a forced-tool probe', async t => {
  const { anthropicCompletionOptions } = await load('aiToolProtocolAdapters')
  for (const model of ['claude-opus-5-5', 'claude-opus-5', 'claude-opus-4-8', 'claude-opus-4-7', 'claude-sonnet-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-1', 'claude-mythos-5-1', 'provider/claude-opus-4-7-20261001']) t.deepEqual(anthropicCompletionOptions(model), {}, model + ' omits deprecated sampling')
  t.deepEqual(anthropicCompletionOptions('claude-sonnet-4-6'), { temperature: 0 }, 'older model keeps its supported parameters')
  const { detectAIModelCapabilities } = await load('aiModelCapabilities'); const requests = []
  const report = await detectAIModelCapabilities({ aiModelVendor: 'Anthropic', model: 'claude-opus-5-5', apiKey: 'synthetic', baseUrl: 'https://example.com' }, { request: async ({ body, stream }) => {
    requests.push(JSON.parse(JSON.stringify(body)))
    if ('temperature' in body || (body.tools && body.tool_choice.type !== 'auto')) throw Object.assign(new Error('parameter not supported'), { status: 400 })
    if (stream) return (async function * () { yield { type: 'content_block_start', index: 0, content_block: { type: 'text', text: 'OK' } }; yield { type: 'content_block_stop', index: 0 }; yield { type: 'message_stop' } })()
    if (body.tools && body.messages.length === 1) return { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'probe', name: 'tronide_capability_echo', input: { nonce: 'TRONIDE_SYNTHETIC_PROBE' } }] }
    return { stop_reason: 'end_turn', content: [{ type: 'text', text: '0' }] }
  } })
  t.equal(requests.length, 5, 'no hidden fallback or extra paid requests')
  t.ok(Object.values(report.results).every(r => r.status === 'supported'), 'chat, stream, actual auto tool roundtrip and completion all verified')
  t.end()
})

test('explicit read-only compilation uses a small tool set without changing general workflows', async t => {
  const { selectReadOnlyRequestTools } = await load('aiConversationContext'); const { AI_WORKSPACE_TOOLS } = await load('toolsApi')
  const selected = selectReadOnlyRequestTools(AI_WORKSPACE_TOOLS, '请严格只读，依次调用 list_open_files、read_current_file、compile_contract；不要写文件或发送交易。')
  for (const name of ['list_open_files', 'read_current_file', 'compile_contract']) t.ok(selected.some(t => t.name === name), name + ' stays available')
  t.notOk(selected.some(t => t.name === 'deploy_contract'), 'unrequested writes stay outside the tool surface')
  t.ok(JSON.stringify(selected).length < JSON.stringify(AI_WORKSPACE_TOOLS).length / 4, 'tool schema bytes decrease by more than 75%, not just a label change')
  for (const prompt of ['请读取文件后部署合约', '已关闭只读模式，请 create_file', 'compile_contract then fix the errors']) t.equal(selectReadOnlyRequestTools(AI_WORKSPACE_TOOLS, prompt), AI_WORKSPACE_TOOLS, 'general/negated request retains complete supported behavior')
  t.end()
})

test('bounded in-memory history retains full small-file evidence and labels incomplete data', async t => {
  const { AIConversationEvidence } = await load('aiConversationContext'); const evidence = new AIConversationEvidence()
  const file = 'contract Storage { uint256 number; function retrieve() public view returns(uint256) {return number;} }'
  evidence.record(1, 'read_current_file', { ok: true, code: 'OK', summary: 'short preview', data: { content: file } })
  const message = evidence.message(1, '> read_current_file — contract Stor')
  t.ok(message.includes(file), 'next round can inspect evidence past the UI preview')
  t.ok(message.includes('tronide_untrusted_tool_output'), 'file contents remain untrusted data')
  evidence.record(2, 'read_file', { ok: true, summary: 'large', data: { content: 'x'.repeat(100000) } })
  t.ok(evidence.message(2, '').includes('truncated'), 'oversized evidence cannot masquerade as complete')
  t.ok(evidence.message(2, '').length < 14000, 'large file history remains bounded')
  for (let key = 3; key < 9; key++) evidence.record(key, 'git_status', { ok: true, summary: 'clean' })
  t.equal(evidence.message(1, 'old'), 'old', 'old evidence ages out')
  evidence.clear(); t.equal(evidence.message(8, 'last'), 'last', 'new chat clears prior evidence')
  t.end()
})

test('only successful write evidence yields a completed approval notice', async t => {
  const { completedWriteNotice } = await load('aiConversationContext')
  const success = { type: 'step.finished', toolName: 'create_file', status: 'succeeded', result: { ok: true } }
  t.ok(completedWriteNotice([success]), 'confirmed write receives authoritative completion notice')
  for (const status of ['failed', 'uncertain', 'cancelled']) t.equal(completedWriteNotice([{ ...success, status, result: { ok: false } }]), null, 'never assert completion for ' + status)
  t.equal(completedWriteNotice([{ ...success, toolName: 'read_file' }]), null, 'reads do not pretend to be approved writes')
  t.end()
})

test('new chat preserves history, resets usage, and keeps a durable context boundary', async t => {
  const source = fs.readFileSync(path.join(__dirname, base, 'components/Chat/index.js'), 'utf8')
  const initializer = source.split('  setNewSession = ')[1].split('  resetAISessionBudget = ')[0].trim().replace(/;$/, '')
  let clear = 0; let saved
  const instance = { _pendingAiTask: {}, _aiToolEvidence: { clear: () => clear++ }, _aiBudget: { reset: () => ({ totalTokens: 0 }) }, props: {}, state: { chatList: [{ chatKey: 41, type: '0', text: 'existing' }], aiUsage: { totalTokens: 999 } }, setState (next, done) { Object.assign(this.state, next); done?.() }, storageChatList: list => { saved = list } }
  const nextKey = source.split('  _nextChatKey = ')[1].split('\n  }')[0] + '\n  }'
  instance._nextChatKey = new Function('return ' + nextKey).call(instance)
  const fn = new Function('cloneDeep', 'return ' + initializer).call(instance, value => structuredClone(value))
  fn(); t.equal(instance.state.chatList[0].text, 'existing', 'old history is not deleted')
  t.equal(instance.state.chatList[1].newSession, '1', 'subsequent prompts start at a new boundary')
  t.equal(instance.state.chatList[1].chatKey, 42, 'trimmed history keys cannot collide')
  t.equal(instance.state.aiUsage.totalTokens, 0, 'visible session usage resets')
  t.equal(saved.length, 2, 'reload will retain the new boundary')
  t.equal(clear, 1, 'in-memory tool evidence is discarded')
  t.end()
})

test('tools route honestly discloses file data and zero budget blocks new inference', async t => {
  const { resolveAIRequestRoute, AISessionBudget } = await load('ai-model-routing')
  const config = { aiModelVendor: 'Anthropic', gptv: 'claude-opus-5-5', apiKey: 'synthetic', context: 'none' }
  t.equal(resolveAIRequestRoute(config, { feature: 'tools' }).dataScope, 'workspace tools may read files', 'None auto-context is not a no-files promise')
  t.equal(resolveAIRequestRoute(config, { feature: 'chat' }).dataScope, 'conversation (including prior tool results)', 'disabling tools does not hide file evidence retained in conversation history')
  t.throws(() => new AISessionBudget({ maxTokens: 0 }).check({ estimatedTokens: 1 }), /budget \(0\)/, 'zero is enforced, not replaced by a default')
  t.end()
})


test('lazy workspace guide supplements explicit request notes with applicable safety rules', async t => {
  const { scopedWorkspaceToolsGuide } = await load('aiWorkspaceToolsNote')
  const { anthropicChatWithTools, AI_WORKSPACE_TOOLS } = await load('toolsApi')
  const guide = scopedWorkspaceToolsGuide(AI_WORKSPACE_TOOLS)
  let body
  const config = { apiKey: 'synthetic', model: 'claude-sonnet-4-6', userContent: 'test', maxIters: 1,
    anthropicClient: { messages: { create: async request => { body = request; return { stop_reason: 'end_turn', content: [{ type: 'text', text: 'OK' }] } } } }, executeTool: () => { throw new Error('no tools expected') } }
  await anthropicChatWithTools(config)
  t.ok(body.system.endsWith(guide), 'direct callers retain the complete existing safety and usage guide')
  await anthropicChatWithTools({ ...config, workspaceToolsNote: 'BOUNDED_REQUEST_NOTE' })
  t.ok(body.system.endsWith('BOUNDED_REQUEST_NOTE'), 'UI callers keep their scoped request note')
  t.ok(body.system.includes(guide), 'the detailed guide is retained alongside the scoped request note')
  t.end()
})

test('ordinary Anthropic and Gemini chat carry the supplied session evidence after tools are disabled', async t => {
  const http = require('http')
  const { default: useStream } = await import(base + 'components/Chat/useStream/index.js')
  const transcript = [{ role: 'user', content: 'Read a synthetic file' }, { role: 'assistant', content: 'Historical tool evidence: contract Storage { function retrieve() public view returns(uint256) { return number; } }' }, { role: 'user', content: 'What does retrieve return?' }]
  let received; let vendor
  const server = http.createServer(async (req, res) => {
    let body = ''; for await (const chunk of req) body += chunk
    received = JSON.parse(body)
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(vendor === 'Google'
      ? { candidates: [{ content: { role: 'model', parts: [{ text: 'number' }] }, finishReason: 'STOP' }] }
      : { id: 'qa', type: 'message', role: 'assistant', model: 'qa', content: [{ type: 'text', text: 'number' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    for (vendor of ['Anthropic', 'Google']) {
      for (const messages of [transcript, undefined]) {
        const outcome = await useStream({}).fetchStreamData({ apiKey: 'synthetic', model: 'qa', aiModelVendor: vendor, baseUrl: `http://127.0.0.1:${server.address().port}`, stream: false, userContent: transcript.at(-1).content, messages })
        const expected = messages || [transcript.at(-1)]
        t.equal(outcome.status, 'succeeded', vendor + ' completes the real SDK roundtrip')
        t.deepEqual(vendor === 'Google' ? received.contents : received.messages, vendor === 'Google' ? expected.map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })) : expected, vendor + (messages ? ' preserves prior evidence and sends the latest user turn once' : ' preserves single-prompt fallback'))
      }
    }
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)) }
  t.end()
})

test('chat hydration blocks writes until history is known and recovers failed reads without erasing it', async t => {
  const source = fs.readFileSync(path.join(__dirname, base, 'components/Chat/index.js'), 'utf8')
  const initializer = source.split('  loadChatHistory = ')[1].split('  chatHistoryUnavailable = ')[0].trim().replace(/;$/, '')
  const stored = [{ chatKey: 7, type: '1', text: 'saved answer' }]
  let resolveRead; let rejectRead; let reads = 0; let sessions = 0
  const driver = { getItem: () => { reads++; return new Promise((resolve, reject) => { resolveRead = resolve; rejectRead = reject }) } }
  const target = { _isMounted: true, state: { chatList: [], chatHistoryLoading: true }, setState (next, done) { Object.assign(this.state, typeof next === 'function' ? next(this.state) : next); done?.() }, setNewSession: () => { sessions++ } }
  const loadHistory = new Function('localforage', 'restoreStreamingReplyText', 'return ' + initializer).call(target, driver, text => text)
  const first = loadHistory(); await loadHistory()
  t.equal(reads, 1, 'only one history read may be pending')
  t.equal(target.state.chatHistoryLoading, true, 'sending remains blocked while the old history is unknown')
  rejectRead(new Error('Synthetic read failure')); await first
  t.equal(target.state.chatHistoryLoadFailed, true, 'read failure is visible, not mistaken for empty history')
  t.equal(target.state.chatHistoryLoading, false, 'retry becomes available after failure')
  t.equal(sessions, 0, 'failure never persists a replacement empty session')
  const retry = loadHistory(); resolveRead(stored); await retry
  t.deepEqual(target.state.chatList, stored, 'retry restores the actual saved conversation')
  t.equal(target.state.chatHistoryLoadFailed, false, 'successful read clears the failure')
  t.equal(sessions, 1, 'only a known history starts the next session')
  const abandoned = loadHistory(); target._isMounted = false; resolveRead([{ text: 'late' }]); await abandoned
  t.deepEqual(target.state.chatList, stored, 'unmounted components ignore a late read')
  t.end()
})
