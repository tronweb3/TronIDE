'use strict'
// QA215 requirements-derived baseline. Actual Chat AST, Runtime/event reducer and
// model discovery; React state, IDE bridge and model transport are synthetic.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { createRequire } = require('node:module')
const { compileFunction } = require('node:vm')
const { pathToFileURL } = require('node:url')
const root = require('node:path').resolve(__dirname, '../../..')
const req = createRequire(root + '/package.json')
const ts = req('typescript')
const source = fs.readFileSync(root + '/libs/remix-code-reader/src/components/Chat/index.js', 'utf8')
const ast = ts.createSourceFile('Chat.jsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JSX)
let chatClass
function visit (node) { if (ts.isClassDeclaration(node) && node.name?.text === 'Chat') chatClass = node; ts.forEachChild(node, visit) }
visit(ast)
assert.ok(chatClass)
const service = name => import(pathToFileURL(root + '/libs/remix-code-reader/src/services/' + name + '.js').href)
const deps = Promise.all(['aiTaskProtocol', 'aiTaskRuntime', 'aiTaskStepIdentity', 'aiToolPolicies', 'ai-model-routing', 'aiTaskEntries', 'aiGoldenWorkflows', 'aiConversationContext', 'aiProviderConfig', 'aiWriteLock'].map(service)).then(xs => Object.assign({}, ...xs))
function bind (chat, name, dependencies) {
  const member = chatClass.members.find(m => m.name?.getText(ast) === name)
  assert.ok(member, name)
  return compileFunction(`return (${member.initializer.getText(ast)})`, Object.keys(dependencies)).call(chat, ...Object.values(dependencies))
}
async function fixture ({ workspace = 'qa215', result = 'failed', tool = 'read_file', noTool = false, providerThrows = false, tools = ['read_file', 'create_file'] } = {}) {
  const d = await deps; const requests = []; const emitted = []; const notices = []; let key = 0
  const chat = {
    props: { plugin: { events: { emit: (_, event) => emitted.push(event) } } },
    state: { chatList: [], myIssueList: [], value: '', loading: false, loadingCompleted: false, reviewMode: { enabled: false } },
    _isMounted: true,
    _aiRequestConfigRevision: 0,
    _agentWorkspaceSessionId: 'qa215-session',
    _aiToolEvidence: new d.AIConversationEvidence(),
    _nextChatKey: () => ++key,
    _wsName: async () => workspace,
    handleState (name, value) { this.state[name] = value },
    setState (update, callback) { this.state = { ...this.state, ...(typeof update === 'function' ? update(this.state) : update) }; callback?.() },
    _setToolProgress (text, chatKey) { const item = this.state.chatList.find(i => i.chatKey === chatKey); if (item) item.content = text; else this.state.chatList.push({ content: text, chatKey }) },
    storageChatList () {},
    getSessionMessages: () => [],
    _checkAIRequestBudget: () => true,
    _createProviderRequestObserver: () => () => {},
    _recordBankOfAIToolCall () {},
    _recordGoldenWorkflowResult () {},
    _taskWorkspaceNotice: () => null,
    _prepareMcpTool: async () => false,
    _setResponseNotice: (...args) => notices.push(args),
    handleErrorMessage (e) { this.error = e },
    executeAiTool: async () => result === 'failed' ? d.createToolErrorResult({ code: d.AI_TOOL_ERROR_CODE.INVALID_INPUT, summary: 'QA failure', retryable: false }) : d.createToolSuccessResult({ summary: 'QA successful result' })
  }
  const lock = new d.AITaskWriteLock(); chat._getAiWriteLock = () => lock
  const model = async options => { requests.push(options); options.onProgress('QA pending'); if (!noTool) await options.executeTool(tool, { path: 'qa.txt' }); if (providerThrows) throw new Error('Synthetic provider failure'); return 'QA model reply' }
  const dependencies = { ...d, AI_WORKSPACE_TOOLS: tools.map(name => ({ name, input_schema: { type: 'object', properties: {} } })), anthropicChatWithTools: model, openAICompatibleChatWithTools: model, openAICompatibleStreamingChatWithTools: model, geminiChatWithTools: model, englishMessage: x => x }
  chat._recordAiTaskEvent = bind(chat, '_recordAiTaskEvent', dependencies)
  chat.runWorkspaceToolChat = bind(chat, 'runWorkspaceToolChat', dependencies)
  const config = { route: { mode: 'manual' }, aiModelVendor: 'Anthropic', gptv: 'synthetic', apiKey: 'synthetic-not-a-key', allowUnverifiedWorkspaceWrites: true, revision: 0 }
  return { chat, requests, emitted, notices, config, d }
}

test('QA251 #27 Review tool list retains explicit mode approval but excludes writes', async () => {
  const f = await fixture({ noTool: true, tools: ['read_file', 'create_file', 'set_review_mode'] })
  f.chat.state.reviewMode = { enabled: true }
  const entry = f.d.createAITaskEntry({ entryId: 'deploy-next-explain-receipt', source: 'deploy' })
  await f.chat.runWorkspaceToolChat('Inspect the receipt in Review mode.', entry, f.config)
  assert.equal(f.requests.length, 1)
  assert.deepEqual(f.requests[0].workspaceTools.map(tool => tool.name).sort(), ['read_file', 'set_review_mode'])
  assert.equal(f.chat.state.reviewMode.enabled, true, 'advertising the approval tool does not itself change the mode')
})

for (const count of [0, 499, 500, 501]) {
  for (const result of ['failed', 'succeeded']) {
    for (const guided of [false, true]) {
      test(`QA215 #1 actual Chat ${count} prior events / ${result} / guided=${guided}`, async () => {
        const f = await fixture({ result })
        for (let i = 0; i < count; i++) f.chat._recordAiTaskEvent({ type: 'task.finished', taskId: 'prior-' + i, runId: 'prior-run-' + i })
        const entry = guided ? f.d.createAITaskEntry({ entryId: 'deploy-next-explain-receipt', source: 'deploy' }) : null
        await f.chat.runWorkspaceToolChat('Read test file', entry, f.config)
        assert.equal(f.emitted.filter(e => e.type === 'step.finished').length, 1)
        assert.equal(f.chat._activeAiTask.status, result)
        assert.ok(!f.notices.some(n => n[0] === 'taskNotExecuted'), 'executed tool cannot be reported absent')
        assert.equal(f.chat.state.loading, false)
      })
    }
  }
}
test('QA215 #1 bounded-history continuation excludes a previous failed run', async () => {
  const f = await fixture({ result: 'succeeded' })
  const task = f.d.transitionTaskStatus(f.d.transitionTaskStatus(f.d.createAITask({ taskId: 'resumed', goal: 'Continue', workspace: 'qa215' }), 'running'), 'failed')
  f.chat._pendingAiTask = { task, taskEntry: null }
  for (let i = 0; i < 501; i++) f.chat._recordAiTaskEvent({ type: 'step.finished', taskId: task.taskId, runId: 'old', status: 'failed', result: { ok: false } })
  await f.chat.runWorkspaceToolChat('Continue with new input', null, f.config)
  assert.equal(f.chat._activeAiTask.status, 'succeeded')
  assert.equal(f.chat._activeAiTask.taskId, task.taskId)
})

for (const status of ['waiting_for_user', 'failed']) {
  test('QA251 guided continuation preserves the latest user message from ' + status, async () => {
    const f = await fixture({ noTool: true })
    const entry = f.d.createAITaskEntry({ entryId: 'deploy-next-explain-receipt', source: 'deploy' })
    const task = f.d.transitionTaskStatus(f.d.transitionTaskStatus(f.d.createAITask({ taskId: 'qa251-resume', goal: entry.prompt, workspace: 'qa215' }), 'running'), status)
    f.chat._pendingAiTask = { task, taskEntry: entry }
    const latest = 'Only inspect the existing receipt.\nDo not deploy again. 保留原交易。'
    await f.chat.runWorkspaceToolChat(latest, null, f.config)
    assert.equal(f.requests.length, 1)
    assert.equal(f.requests[0].userContent, entry.prompt + '\n\nLatest user message for this task:\n' + latest)
    assert.equal(f.chat._activeAiTask.taskId, task.taskId, 'the continuation keeps the original task identity')
  })
}

test('QA251 a new guided task sends its first input without a stale continuation prefix', async () => {
  const f = await fixture({ noTool: true })
  const entry = f.d.createAITaskEntry({ entryId: 'deploy-next-explain-receipt', source: 'deploy' })
  const first = 'Explain this receipt without sending a new transaction.'
  await f.chat.runWorkspaceToolChat(first, entry, f.config)
  assert.equal(f.requests.length, 1)
  assert.equal(f.requests[0].userContent, first)
})
test('QA215 #1 write completion notice survives capped events and provider summary failure', async () => {
  const f = await fixture({ result: 'succeeded', tool: 'create_file', providerThrows: true })
  for (let i = 0; i < 500; i++) f.chat._recordAiTaskEvent({ type: 'task.finished', taskId: 'old' })
  await f.chat.runWorkspaceToolChat('Create qa file', null, f.config)
  assert.equal(f.emitted.find(e => e.type === 'step.finished').result.ok, true)
  assert.equal(f.chat.state.chatList[0]?.toolOutcomeNotice, 'Approved changes are complete. No further approval is needed.')
})
for (const size of [999, 1000, 1001, 4520]) {
  test(`QA215 #5 current-file context ${size} chars does not become task goal`, async () => {
    const f = await fixture({ noTool: true }); const question = 'Explain the QA sentinel function'; const content = 'x'.repeat(size) + ' ' + question
    await f.chat.runWorkspaceToolChat(content, null, f.config, { text: question, chatKey: 'question' })
    assert.equal(f.requests[0].userContent, content, 'model still receives context once')
    assert.equal(f.chat._activeAiTask.goal, question, 'durable/search/continue goal is only the original question')
  })
}
for (const workspace of ['', null, 'qa215']) {
  test(`QA215 #6 startup workspace ${JSON.stringify(workspace)} always clears busy`, async () => {
    const f = await fixture({ workspace, noTool: true }); let error
    try { await f.chat.runWorkspaceToolChat('Read the current project', null, f.config) } catch (e) { error = e }
    assert.equal(f.chat.state.loading, false, 'loading is released even if task initialization fails')
    assert.equal(f.chat.state.loadingCompleted, false)
    assert.equal(error, undefined, 'a missing workspace is handled inside the task boundary')
    assert.equal(f.chat._activeAiTask.workspace, workspace || null)
  })
}
const retired = ['claude-sonnet-4-5', 'claude-sonnet-4-5-20250929', 'claude-sonnet-4.5', 'anthropic/claude-sonnet-4-5', 'ANTHROPIC/CLAUDE-SONNET-4.5-20250929']
const kept = ['claude-sonnet-4', 'claude-sonnet-4-6', 'claude-sonnet-4-50', 'qa/claude-sonnet-4-5x', 'qa-model']
for (const vendor of ['Bank of AI', 'Anthropic', 'OpenAI-compatible']) {
  test(`QA215 #2 retired IDs filtered from ${vendor} discovery`, async () => {
    const d = await service('aiModelDiscovery'); const body = { data: [...retired, ...kept].map(id => ({ id, supported_endpoint_types: ['anthropic'] })) }
    const fetchImpl = async () => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
    const models = vendor === 'Bank of AI' ? await d.fetchBankOfAIModels({ apiKey: 'qa-synthetic-list-key', fetchImpl }) : (await d.fetchAIProviderModels({ aiModelVendor: vendor, apiKey: 'qa-synthetic-list-key', ...(vendor === 'OpenAI-compatible' ? { baseUrl: 'https://qa.invalid/v1' } : {}) }, { fetchImpl })).models
    assert.deepEqual(models.map(m => m.value), kept)
  })
}

test('QA215 #3 compiler version changes are R1 local writes, not read-only', async () => {
  const { getAIToolPolicy } = await deps; const p = getAIToolPolicy('set_compiler_version')
  assert.equal(p.riskLevel, 'R1'); assert.equal(p.sideEffect, 'local')
})
for (const initial of [{ optimize: true, runs: 1000 }, { optimize: true, runs: 0 }, { optimize: false, runs: 200 }]) {
  test(`QA215 #3 version request preserves ${JSON.stringify(initial)} and requires approval`, async () => {
    const approvals = []; const writes = []; let current = '0.8.24+qa'
    const chat = {
      props: {
        plugin: {
          call: async (target, method, data) => {
            if (method === 'getCompilerVersion') return current
            if (method === 'getCurrentCompilerConfig') return { ...initial, currentVersion: current }
            if (method === 'setCompilerConfig') { writes.push(data); current = '0.8.25+qa'; return }
            throw new Error('Unexpected bridge method ' + method)
          }
        }
      },
      _knownSolcVersions: async () => ['0.8.24', '0.8.25'],
      _revealPlugin: async () => {},
      _confirmToolAction: async options => { approvals.push(options); return true },
      _aiAbort: new AbortController()
    }
    const execute = bind(chat, '_executeAiTool', { ...await deps, uiMessage: s => s })
    await execute('set_compiler_version', { version: '0.8.25' })
    assert.equal(writes.length, 1)
    const patch = writes[0]
    assert.deepEqual({ optimize: patch.optimize ?? initial.optimize, runs: patch.runs ?? initial.runs }, initial)
    assert.equal(approvals.length, 1, 'exactly one explicit approval before mutation')
  })
}

test('QA215 #5 actual current-file producer passes the raw question even without a submitted bubble', async () => {
  const f = await fixture({ noTool: true }); const question = 'Explain this function'; const content = 'contract Sentinel {}\n'.repeat(80)
  f.config.context = 'currentFile'; f.config.enableWorkspaceActions = true
  f.chat._captureAiRequestConfig = () => f.config; f.chat._resolveAiRoute = c => c; f.chat.chatHistoryUnavailable = () => false
  f.chat.props.maxCodeLength = 10000
  f.chat.props.plugin.config = { get: () => 'contracts/Sentinel.sol' }
  f.chat.props.plugin.app = { fileManager: { readFile: async () => content } }
  const privacy = await service('aiFilePrivacy')
  const getAnswer = bind(f.chat, 'getChatGPTAnswer', { ...f.d, ...privacy, modelRequestIssue: () => null, WORKSPACE_ACTION_VENDORS: ['Anthropic'] })
  await getAnswer(question)
  assert.equal(f.requests[0].userContent, content + ' ' + question)
  assert.equal(f.chat._activeAiTask.goal, question)
})
test('QA215 #6 invalid task initialization recovers without starting a model request', async () => {
  const f = await fixture({ noTool: true })
  await f.chat.runWorkspaceToolChat('QA', { entryId: 'invalid-synthetic-entry', source: 'home', goal: 'QA' }, f.config)
  assert.equal(f.chat.state.loading, false); assert.equal(f.chat.state.loadingCompleted, false)
  assert.equal(f.requests.length, 0); assert.match(f.chat.error.message, /Unknown AI task entry/)
})
test('QA215 #1 guided no-tool control still fails after 500 retained events', async () => {
  const f = await fixture({ noTool: true })
  for (let i = 0; i < 500; i++) f.chat._recordAiTaskEvent({ type: 'task.finished', taskId: 'prior' })
  await f.chat.runWorkspaceToolChat('Explain receipt', f.d.createAITaskEntry({ entryId: 'deploy-next-explain-receipt' }), f.config)
  assert.equal(f.chat._activeAiTask.status, 'failed')
  assert.ok(f.notices.some(n => n[0] === 'taskNotExecuted'))
})

for (const mode of ['already', 'rejected', 'aborted', 'review']) {
  test(`QA215 #3 ${mode} compiler change makes no configuration write`, async () => {
    const d = { ...await deps, ...await service('aiToolExecutionResult'), ...await service('aiFilePrivacy') }; let writes = 0; let approvals = 0
    const lock = new d.AITaskWriteLock()
    const controller = new AbortController()
    const chat = {
      props: {
        plugin: {
          call: async (_, method) => {
            if (method === 'getReviewMode') return { enabled: mode === 'review' }
            if (method === 'getCompilerVersion') return mode === 'already' ? '0.8.25+qa' : '0.8.24+qa'
            if (method === 'setCompilerConfig') { writes++; throw new Error('No settings write expected') }
            throw new Error('Unexpected compiler call ' + method)
          }
        }
      },
      _prepareMcpTool: async () => {},
      _knownSolcVersions: async () => ['0.8.24', '0.8.25'],
      _revealPlugin: async () => {},
      _confirmToolAction: async () => { approvals++; if (mode === 'aborted') controller.abort(); return mode !== 'rejected' },
      _captureAiWriteContext: async () => ({ ok: true, context: { workspace: 'qa215' } }),
      _getAiWriteLock: () => lock
    }
    chat._executeAiTool = bind(chat, '_executeAiTool', { ...d, uiMessage: s => s })
    const execute = bind(chat, 'executeAiTool', d)
    const result = await execute('set_compiler_version', { version: '0.8.25' }, { signal: controller.signal })
    assert.equal(writes, 0)
    assert.equal(approvals, ['already', 'review'].includes(mode) ? 0 : 1)
    assert.equal(result.ok, mode === 'already')
    if (mode === 'review') assert.equal(result.code, 'REVIEW_MODE')
    assert.equal(lock.snapshot(), null, 'standalone write lock is released on all exits')
  })
}

// Execute the actual React compiler settings consumer, not a patch-merging
// stand-in. Only its host callbacks are replaced with an observable recorder.
test('QA215 #3 compiler UI applies only explicit fields, retaining false and zero', () => {
  const filename = root + '/libs/remix-ui/solidity-compiler/src/lib/compiler-container.tsx'
  const text = fs.readFileSync(filename, 'utf8'); const tree = ts.createSourceFile(filename, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  let setter
  const find = n => { if (ts.isVariableDeclaration(n) && n.name.getText(tree) === 'setConfiguration') setter = n.initializer; ts.forEachChild(n, find) }; find(tree)
  assert.ok(setter)
  const js = ts.transpileModule('const fn = ' + setter.getText(tree), { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText
  for (const input of [{ version: '0.8.25' }, { optimize: false, runs: 0 }, { language: 'Yul' }, { version: '0.8.25', language: 'Solidity', optimize: true, runs: 1000 }]) {
    const calls = []; const handlers = { resolveVersionSpec: x => x, handleLoadVersion: x => calls.push(['version', x]), handleLanguageChange: x => calls.push(['language', x]), handleOptimizeChange: x => calls.push(['optimize', x]), onChangeRuns: x => calls.push(['runs', x]) }
    const fn = compileFunction(js + '; return fn', Object.keys(handlers))(...Object.values(handlers)); fn(input)
    const expected = Object.entries(input).map(([k, v]) => [k, k === 'version' ? 'soljson-v' + v + '.js' : v])
    assert.deepEqual(calls, expected)
  }
})

for (const scenario of ['missing-input', 'builder-refusal', 'no-safe-files', 'workspace-root', 'protected-edit', 'missing-manifest', 'edit-growth']) {
  test(`QA215 #4 DApp ${scenario} is a failure before approval or writing`, async () => {
    const d = { ...await deps, ...await service('aiToolExecutionResult'), ...await service('aiFilePrivacy') }; let approvals = 0; let writes = 0
    const lock = new d.AITaskWriteLock(); const input = { address: 'TQaSynthetic', network: 'nile', contract_name: 'QA' }
    const plugin = {
      call: async (_, method) => {
        if (method === 'getReviewMode') return { enabled: false }
        if (method === 'aiBuildDappProject') return scenario === 'builder-refusal' ? { ok: false, message: 'Synthetic ABI rejected' } : { ok: true, project: { files: {} } }
        if (method === 'aiInspectDappProject') return { validation: scenario === 'missing-manifest' ? {} : { manifest: {} } }
        if (method === 'exists') return true
        if (method === 'readFile') return 'x'
        if (/write|apply/i.test(method)) writes++
        throw new Error('Unexpected DApp bridge method ' + method)
      }
    }
    const chat = {
      props: { plugin },
      _prepareMcpTool: async () => {},
      _revealPlugin: async () => {},
      _safeWorkspaceDir: () => scenario === 'workspace-root' ? '/' : 'dapp',
      _safeWorkspacePath: x => x,
      _captureFileMutationContext: async () => ({ workspace: 'qa' }),
      _captureAiWriteContext: async () => ({ ok: true, context: { workspace: 'qa' } }),
      _getAiWriteLock: () => lock,
      _confirmToolAction: async () => { approvals++; return false }
    }
    chat._executeAiTool = bind(chat, '_executeAiTool', d)
    const execute = bind(chat, 'executeAiTool', { ...d, ...await service('aiDappWriteCancellation') })
    const edit = ['protected-edit', 'missing-manifest', 'edit-growth'].includes(scenario)
    const args = scenario === 'missing-input' ? {} : edit ? { path: scenario === 'protected-edit' ? 'preview.html' : 'app.js', old_string: 'x', new_string: 'z'.repeat(200001) } : input
    const result = await execute(edit ? 'edit_dapp_project' : 'generate_dapp_project', args)
    assert.equal(approvals, 0); assert.equal(writes, 0)
    assert.equal(result.ok, false)
    assert.equal(d.completedWriteNotice([{ type: 'step.finished', toolName: edit ? 'edit_dapp_project' : 'generate_dapp_project', status: result.ok ? 'succeeded' : 'failed', result }]), null)
  })
}

test('QA215 #7 panel-local onboarding does not steal focus from the rest of the IDE', () => {
  const { JSDOM } = req(req.resolve('jsdom', { paths: [require('node:path').dirname(req.resolve('nightwatch/package.json'))] }))
  const dom = new JSDOM('<body><input id="editor"><div id="ai-panel"><input id="panel-input"><div class="ant-modal"><button id="understand">I Understand</button><button id="close">Close</button></div></div></body>')
  const document = dom.window.document
  const filename = root + '/libs/remix-code-reader/src/components/UsageIntroductionModal/index.js'
  const text = fs.readFileSync(filename, 'utf8'); const tree = ts.createSourceFile(filename, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JSX)
  let definition
  const find = n => { if (ts.isClassDeclaration(n) && n.name?.text === 'UsageIntroductionModal') definition = n; ts.forEachChild(n, find) }; find(tree)
  const callbacks = []; const window = { setTimeout: callback => { callbacks.push(callback); return callbacks.length }, clearTimeout () {} }
  const modal = { understandButton: document.getElementById('understand'), focusTimers: [] }
  for (const name of ['keepFocusInDialog', 'scheduleDialogFocus']) {
    const member = definition.members.find(m => m.name?.getText(tree) === name)
    modal[name] = compileFunction(`return (${member.initializer.getText(tree)})`, ['document', 'window']).call(modal, document, window)
  }
  try {
    const editor = document.getElementById('editor'); editor.focus(); modal.keepFocusInDialog({ target: editor })
    assert.equal(document.activeElement, editor, 'editor is outside the panel mask and must remain usable')
    modal.scheduleDialogFocus(); callbacks.splice(0).forEach(fn => fn())
    assert.equal(document.activeElement, editor, 'delayed first-use focus retries cannot steal outside input either')
    const panelInput = document.getElementById('panel-input'); panelInput.focus(); modal.keepFocusInDialog({ target: panelInput })
    assert.equal(document.activeElement, modal.understandButton, 'masked controls inside the panel cannot take focus')
    const close = document.getElementById('close'); close.focus(); modal.keepFocusInDialog({ target: close })
    assert.equal(document.activeElement, close, 'dialog close control remains keyboard-accessible')
    const higher = document.createElement('div'); higher.setAttribute('data-id', 'modalDialogContainer'); document.body.append(higher)
    panelInput.focus(); modal.keepFocusInDialog({ target: panelInput }); modal.scheduleDialogFocus(); callbacks.splice(0).forEach(fn => fn())
    assert.equal(document.activeElement, panelInput, 'higher workbench modal retains precedence')
  } finally { dom.window.close() }
})

for (const adapter of ['anthropicChatWithTools', 'geminiChatWithTools', 'openAICompatibleChatWithTools', 'openAICompatibleStreamingChatWithTools']) {
  test('QA215 #12 actual provider request retains detailed rules and active scope: ' + adapter, async () => {
    const api = await service('toolsApi'); const routing = await service('ai-model-routing'); let system
    const active = api.AI_WORKSPACE_TOOLS.filter(tool => ['read_file', 'create_file'].includes(tool.name))
    const request = {
      apiKey: 'synthetic-not-a-key',
      model: 'synthetic',
      userContent: 'Read the file',
      maxIters: 1,
      workspaceTools: active,
      workspaceToolsNote: routing.buildAIWorkspaceToolsNote(active) + '\nQA215_SCOPE_SENTINEL',
      executeTool: () => assert.fail('No tool requested'),
      anthropicClient: { messages: { create: async body => { system = body.system; return { stop_reason: 'end_turn', content: [{ type: 'text', text: 'OK' }] } } } },
      googleClient: { models: { generateContent: async body => { system = body.config.systemInstruction; return { candidates: [{ content: { role: 'model', parts: [{ text: 'OK' }] }, finishReason: 'STOP' }] } } } },
      openAIClient: {
        chat: {
          completions: {
            create: async body => {
              system = body.messages[0].content
              if (body.stream) return (async function * () { yield { choices: [{ delta: { content: 'OK' }, finish_reason: null }] }; yield { choices: [{ delta: {}, finish_reason: 'stop' }] } })()
              return { choices: [{ message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }] }
            }
          }
        }
      }
    }
    await api[adapter](request)
    assert.match(system, /do not retry the same write/)
    assert.match(system, /Never invent a contract address/)
    assert.match(system, /do NOT switch networks/)
    assert.match(system, /continue from THAT offset/)
    assert.match(system, /QA215_SCOPE_SENTINEL/)
    assert.match(system, /- read_file:/)
    assert.match(system, /- create_file:/)
    assert.doesNotMatch(system, /^- (?:deploy_contract|write_contract|git_push|replay_recording)[: /]/m, 'unavailable tool instructions are not advertised')
    assert.equal(system.split('do not retry the same write').length - 1, 1, 'guide is included once')
  })
}

test('QA215 #9 provider-prefix warning does not expose keys or reject deliberate custom gateways', async () => {
  const { hasAIProviderKeyMismatch } = await service('aiProviderConfig')
  assert.equal(typeof hasAIProviderKeyMismatch, 'function')
  const key = 'sk-ant-' + 'synthetic'.repeat(8)
  for (const baseUrl of ['', 'https://api.bankofai.io', 'https://api.bankofai.io/v1']) {
    assert.equal(hasAIProviderKeyMismatch({ vendor: 'Bank of AI', baseUrl, apiKey: key }), true)
  }
  for (const [vendor, baseUrl, apiKey] of [
    ['Anthropic', '', key], ['Anthropic', 'https://api.anthropic.com/v1', key],
    ['Bank of AI', 'https://gateway.example.test/anthropic', key],
    ['Bank of AI', 'https://api.bankofai.io.example.test', key],
    ['Bank of AI', '', 'sk-' + 'synthetic'.repeat(8)], ['Bank of AI', '', '']
  ]) assert.equal(hasAIProviderKeyMismatch({ vendor, baseUrl, apiKey }), false)
  assert.equal(hasAIProviderKeyMismatch({ vendor: 'OpenAI', apiKey: key }), true)
})

for (const tool of ['write_contract', 'replay_recording', 'deploy_contract']) {
  for (const [expected, actual, blocked] of [['nile', 'main', true], ['nile', 'nile', false], ['shasta', 'nile', true], ['vm', 'nile', true], ['vm', 'vm', false], ['deployment', 'nile', true], [null, 'nile', false]]) {
    test(`QA215 #15 ${tool} task ${expected} / environment ${actual} blocks before approval=${blocked}`, async () => {
      const d = await deps; let approvals = 0; let sends = 0
      const environment = { provider: actual === 'vm' ? 'vm' : 'injected', network: { id: actual, name: actual, known: true, stale: false }, selectedAccount: 'synthetic-account', walletState: 'connected' }
      const chat = {
        _activeAiToolContext: { expectedNetwork: expected },
        props: {
          plugin: {
            call: async (_, method) => {
              if (method === 'aiPreflightTransaction') return { ready: true, environment, approvalSnapshot: { synthetic: true } }
              if (method === 'aiGetEnvironment') return environment
              if (method === 'readFile') return JSON.stringify({ transactions: [{}] })
              if (method === 'aiRecordingInfo') return { txCount: 0 }
              if (['aiDeploy', 'aiCallMethod', 'aiRunScenario'].includes(method)) sends++
              throw new Error('Unexpected bridge call ' + method)
            }
          }
        },
        _revealPlugin: async () => {},
        _safeWorkspacePath: x => x,
        _captureFileMutationContext: async () => ({ workspace: 'qa215' }),
        _aiEnvLabel: x => x,
        _confirmToolAction: async () => { approvals++; return false }
      }
      const execute = bind(chat, '_executeAiTool', { ...d, uiMessage: s => s })
      const result = await execute(tool, { address: 'synthetic-address', contract_name: 'Counter', method: 'set', args: ['1'], path: 'scenario.json' })
      assert.equal(approvals, blocked ? 0 : 1)
      assert.equal(sends, 0)
      if (blocked) { assert.equal(result.ok, false); assert.equal(result.code, 'NOT_READY'); assert.doesNotMatch(result.uncertainty || '', /.+/) }
    })
  }
}
test('QA215 #15 deploy-next binds and persists exact deployment network, not current selection', async () => {
  const d = await deps
  for (const [context, expected] of [
    [{ network: 'Nile' }, 'nile'], [{ network: 'Mainnet' }, 'main'], [{ network: 'Shasta' }, 'shasta'],
    [{ network: 'JavaScript VM (Tron)', networkId: 'vm' }, 'vm'],
    [{ network: 'display label', networkId: 'nile' }, 'nile'],
    [{ network: 'Testnet' }, 'deployment'], [{}, 'deployment']
  ]) {
    const entry = d.createAITaskEntry({ entryId: 'deploy-next-interact', context })
    assert.equal(entry.expectedNetwork, expected)
    const restored = d.restoreAITaskEntry({ entry: d.createAITaskEntrySnapshot(entry) })
    assert.equal(restored.expectedNetwork, expected, 'same immutable network after history restore')
  }
})

test('QA215 #15 real task protocol and durable history preserve the deployment network ID', async () => {
  const d = await deps; const { AITaskStore } = await service('aiTaskStorage'); const db = new Map()
  const driver = { getItem: async key => structuredClone(db.get(key) ?? null), setItem: async (key, value) => db.set(key, structuredClone(value)) }
  const entry = d.createAITaskEntry({ entryId: 'deploy-next-interact', context: { network: 'Custom display label', networkId: 'nile' } })
  const task = d.createAITask({ taskId: 'network-bound', goal: 'Check original deployment', entry: d.createAITaskEntrySnapshot(entry) })
  await new AITaskStore({ driver }).recordEvent({ type: 'task.created', task })
  const reloaded = await new AITaskStore({ driver }).initialize()
  assert.equal(d.restoreAITaskEntry(reloaded.tasks[0].task).expectedNetwork, 'nile')
})

// #14: independently configured destinations must use their own model, protocol,
// key and capability report. Metadata/history must never contain credentials.
function routingConfig (overrides = {}) {
  return { aiModelVendor: 'OpenAI-compatible', aiEndpointType: 'openai', gptv: 'qa-primary', baseUrl: 'https://primary.example/v1', apiKey: 'synthetic-primary-secret', enableWorkspaceActions: true, ...overrides }
}
async function routingChat (config = routingConfig()) {
  const d = await deps
  const chat = {
    state: { ...config, aiRouteMode: 'auto', aiRouteScope: 'any-configured', aiRouteCandidates: [] },
    _isMounted: true,
    revisions: 0,
    setState (next) { this.state = { ...this.state, ...(typeof next === 'function' ? next(this.state) : next) } },
    _bumpAiRequestConfigRevision () { this.revisions++ }
  }
  for (const name of ['_captureAiRequestConfig', '_resolveAiRoute']) chat[name] = bind(chat, name, d)
  return { chat, d }
}
const alternateConfig = () => routingConfig({ aiModelVendor: 'Anthropic', aiEndpointType: 'anthropic', gptv: 'qa-alternate', baseUrl: 'https://alternate.example/v1', apiKey: 'synthetic-alternate-secret', modelCapabilities: { context: JSON.stringify(['Anthropic', 'anthropic', 'qa-alternate', 'https://alternate.example/v1']), results: { tools: { status: 'supported' } } } })

test('QA215 #14 actual Chat route uses the chosen candidate credential, protocol and capability', async () => {
  const { chat } = await routingChat()
  const candidate = alternateConfig()
  const routed = chat._resolveAiRoute({ ...routingConfig(), routeMode: 'auto', routeScope: 'any-configured', routeCandidates: [candidate] }, 'tools')
  assert.equal(routed.aiModelVendor, 'Anthropic')
  assert.equal(routed.gptv, 'qa-alternate')
  assert.equal(routed.aiEndpointType, 'anthropic')
  assert.equal(routed.apiKey, candidate.apiKey)
  assert.equal(routed.baseUrl, candidate.baseUrl)
  assert.deepEqual(routed.modelCapabilities, candidate.modelCapabilities)
  assert.ok(!JSON.stringify(chat.state.aiRoute).includes('secret'))
})
for (const change of [{ aiModelVendor: 'Anthropic', aiEndpointType: 'anthropic' }, { baseUrl: 'https://unapproved.example/v1' }]) {
  test('QA215 #14 candidate without its own key cannot borrow another destination credential ' + JSON.stringify(change), async () => {
    const { chat } = await routingChat()
    const routed = chat._resolveAiRoute({ ...routingConfig(), routeMode: 'auto', routeScope: 'any-configured', routeCandidates: [{ ...change, gptv: 'qa-unconfigured' }] })
    assert.equal(routed.gptv, 'qa-primary')
    assert.equal(routed.route.candidateCount, 1)
  })
}
test('QA215 #14 manual ignores prior Auto local-only scope and explicit candidate', async () => {
  const { chat } = await routingChat()
  const routed = chat._resolveAiRoute({ ...routingConfig(), routeMode: 'manual', routeScope: 'local-only', routeCandidates: [alternateConfig()] })
  assert.equal(routed.gptv, 'qa-primary')
  assert.equal(routed.apiKey, 'synthetic-primary-secret')
})
for (const feature of ['chat', 'streaming', 'completion', 'tools']) {
  test('QA215 #14 explicit add, replace, remove, clear and capture for ' + feature, async () => {
    const { chat, d } = await routingChat(alternateConfig())
    for (const name of ['aiRouteCandidateAdd', 'aiRouteCandidateRemove', 'clearAIRouteCandidates']) chat[name] = bind(chat, name, d)
    chat.aiRouteCandidateAdd()
    assert.equal(chat.state.aiRouteCandidates.length, 1)
    assert.ok(!JSON.stringify(chat.state.aiRouteCandidates).includes('secret'))
    chat.aiRouteCandidateAdd()
    assert.equal(chat.state.aiRouteCandidates.length, 1, 'adding same destination/model replaces, not duplicates')
    chat.setState(routingConfig())
    const captured = chat._captureAiRequestConfig()
    assert.equal(captured.routeCandidates.length, 1)
    assert.equal(chat._resolveAiRoute(captured, feature).apiKey, 'synthetic-alternate-secret')
    chat.aiRouteCandidateRemove(chat.state.aiRouteCandidates[0].id)
    assert.equal(chat._resolveAiRoute(chat._captureAiRequestConfig(), feature).gptv, 'qa-primary')
    chat.aiRouteCandidateAdd()
    chat.clearAIRouteCandidates()
    assert.deepEqual(chat._captureAiRequestConfig().routeCandidates, [])
    assert.deepEqual(chat.state.aiRouteCandidates, [])
    assert.ok(chat.revisions >= 4, 'editing configured candidates invalidates/aborts an in-flight request')
  })
}
test('QA215 #14 scopes constrain actual configured candidates, including local no-key provider', async () => {
  const { chat } = await routingChat()
  const local = routingConfig({ aiModelVendor: 'Ollama', baseUrl: 'http://127.0.0.1:11434/v1', gptv: 'qa-local', apiKey: '' })
  const config = { ...routingConfig(), routeMode: 'auto', routeCandidates: [alternateConfig(), local] }
  assert.equal(chat._resolveAiRoute({ ...config, routeScope: 'selected-provider' }).gptv, 'qa-primary')
  assert.equal(chat._resolveAiRoute({ ...config, routeScope: 'local-only' }).gptv, 'qa-local')
  assert.equal(chat._resolveAiRoute({ ...config, routeScope: 'local-only' }).apiKey, '')
})

test('QA215 #14 actual submit accepts a configured Auto candidate when current key is empty', async () => {
  const { chat, d } = await routingChat(routingConfig({ apiKey: '' }))
  chat._aiRouteCandidates = [alternateConfig()]
  chat.chatHistoryUnavailable = () => false
  chat.props = { maxCodeLength: 100000 }
  chat.handleState = (name, value) => { chat.state[name] = value }
  chat.runWorkspaceToolChat = async (...args) => { chat.submitted = args }
  chat.getChatGPTAnswer = bind(chat, 'getChatGPTAnswer', { ...d, ...(await service('aiModelCapabilities')), WORKSPACE_ACTION_VENDORS: ['Anthropic', 'OpenAI-compatible'] })
  await chat.getChatGPTAnswer('Run a QA test')
  assert.ok(chat.submitted, 'the configured Auto route reaches the normal workspace request path')
  assert.equal(chat.submitted[2].apiKey, 'synthetic-alternate-secret')
  assert.equal(chat.submitted[2].aiEndpointType, 'anthropic')
})

test('QA215 #14 manual readiness does not mistake rejected tools for a missing key', async () => {
  const { chat, d } = await routingChat(alternateConfig())
  chat.state.aiRouteMode = 'manual'
  chat.state.modelCapabilities.results.tools.status = 'unsupported'
  chat.getAITaskReadiness = bind(chat, 'getAITaskReadiness', { ...d, WORKSPACE_ACTION_VENDORS: ['Anthropic'] })
  const ready = chat.getAITaskReadiness()
  assert.equal(ready.hasKey, true)
  assert.equal(ready.writeToolsAvailable, false)
})
test('QA215 #14 streaming Auto skips a candidate with explicitly rejected chat capability', async () => {
  const { chat } = await routingChat()
  const candidate = alternateConfig()
  candidate.modelCapabilities.results = { streaming: { status: 'supported' }, chat: { status: 'unsupported' } }
  const routed = chat._resolveAiRoute({ ...routingConfig(), routeMode: 'auto', routeScope: 'any-configured', routeCandidates: [candidate] }, 'streaming')
  assert.equal(routed.gptv, 'qa-primary')
})

test('QA215 #14 Auto task-entry readiness reports an unavailable route rather than a missing key', async () => {
  const { chat, d } = await routingChat(routingConfig())
  chat.state.aiRouteScope = 'local-only'
  chat.getAITaskReadiness = bind(chat, 'getAITaskReadiness', { ...d, WORKSPACE_ACTION_VENDORS: ['OpenAI-compatible'] })
  const ready = chat.getAITaskReadiness()
  assert.equal(ready.routeUnavailable, true)
  assert.equal(d.getAITaskEntryReadinessIssue('home-code-test', ready).code, 'AI_ROUTE_UNAVAILABLE')
})

test('QA215 #14 allowed candidate snapshots exclude URL credentials and invalid destinations', async () => {
  const { createAIRouteCandidate } = await deps
  for (const baseUrl of ['https://user:password@qa.invalid/v1', 'https://qa.invalid/v1?apiKey=synthetic', 'https://qa.invalid/v1#synthetic', 'http://remote.invalid/v1']) {
    assert.equal(createAIRouteCandidate(routingConfig({ baseUrl })), null)
  }
  assert.ok(createAIRouteCandidate(routingConfig({ baseUrl: 'http://127.0.0.1:11434/v1' })))
})
