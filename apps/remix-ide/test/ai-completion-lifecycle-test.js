'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')
const { compileFunction } = require('node:vm')
const source = fs.readFileSync(path.resolve(__dirname, '../../../libs/remix-code-reader/src/components/Chat/index.js'), 'utf8')
const ast = ts.createSourceFile('Chat.jsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JSX)
let completion
let keyAvailability
let chatClass
function visit (node) {
  if (ts.isClassDeclaration(node) && node.name?.text === 'Chat') chatClass = node
  if (ts.isBinaryExpression(node) && ts.isPropertyAccessExpression(node.left) && node.left.name.text === '_aiCompleteFn' && ts.isArrowFunction(node.right)) completion = node.right
  if (ts.isBinaryExpression(node) && ts.isPropertyAccessExpression(node.left) && node.left.name.text === '_hasAiKeyFn' && ts.isArrowFunction(node.right)) keyAvailability = node.right
  ts.forEachChild(node, visit)
}
visit(ast)
assert.ok(chatClass && completion, 'Use the shipped Chat completion producer, not a copy')

function fixture (implementation, policies = {}) {
  const calls = []
  const plugin = {}
  const chat = {
    props: { plugin },
    state: { apiKey: 'synthetic-only', aiModelVendor: 'Anthropic', gptv: 'model-a', loading: false, loadingCompleted: false },
    _isMounted: true,
    _aiRequestConfigRevision: 0,
    _aiCompletionAborts: new Set(),
    _aiToolEvidence: { clear () {} },
    _resolveAiRoute: config => config,
    _checkAIRequestBudget: () => true,
    // Privacy integration is covered by qa197-editor-disclosure-test; this suite
    // controls provider timing after the source gate has settled.
    _prepareAIEditorDisclosure: async () => async () => {},
    _createProviderRequestObserver: () => () => {},
    setState (update) { this.state = { ...this.state, ...update } },
    stopAi () {}
  }
  // Evaluate actual AST members. The provider is deferred so it can represent
  // SDKs which respect AbortSignal and late results which ignore cancellation.
  for (const name of ['_captureAiRequestConfig', '_cancelAiCompletions', '_bumpAiRequestConfigRevision', '_onReviewModeChanged', '_withApprovedWorkspaceTransition', 'componentWillUnmount']) {
    const member = chatClass.members.find(member => member.name?.getText(ast) === name)
    if (!member) continue
    chat[name] = ts.isMethodDeclaration(member)
      ? compileFunction(member.body.getText(ast).slice(1, -1), []).bind(chat)
      : compileFunction(`return (${member.initializer.getText(ast)})`, []).call(chat)
  }
  plugin._aiCompleteFn = compileFunction(`return (${completion.getText(ast)})`, ['complete', 'isLocalAIProvider', 'modelRequestIssue', 'uiMessage', 'sanitizeAIError']).call(
    chat,
    options => { calls.push(options); return implementation(options) },
    policies.isLocalAIProvider || (() => false),
    policies.modelRequestIssue || (() => null),
    (message, args) => message.replace('{value0}', args.value0),
    error => error
  )
  return { chat, plugin, calls }
}

test('QA251 #27 actual key availability and completion preserve configured keyless local routing', async () => {
  const provider = await import('../../../libs/remix-code-reader/src/services/aiProviderConfig.js')
  const routing = await import('../../../libs/remix-code-reader/src/services/ai-model-routing.js')
  const capabilities = await import('../../../libs/remix-code-reader/src/services/aiModelCapabilities.js')
  assert.ok(keyAvailability, 'load the actual has-key hook')
  for (const [local, apiKey, expected] of [[true, '', true], [false, '', false], [false, 'synthetic-only', true]]) {
    const { chat, plugin, calls } = fixture(async () => 'uint256 value;', { ...provider, ...capabilities })
    Object.assign(chat.state, {
      apiKey,
      aiModelVendor: local ? provider.LOCAL_AI_VENDOR : 'Anthropic',
      aiEndpointType: local ? 'openai' : 'anthropic',
      gptv: 'qa-model',
      baseUrl: local ? provider.LOCAL_AI_DEFAULT_BASE_URL : 'https://api.anthropic.com',
      aiRouteMode: routing.AI_ROUTE_MODE.MANUAL
    })
    const resolve = chatClass.members.find(member => member.name?.getText(ast) === '_resolveAiRoute')
    chat._resolveAiRoute = compileFunction(`return (${resolve.initializer.getText(ast)})`, ['resolveAIRequestConfig']).call(chat, routing.resolveAIRequestConfig)
    plugin._hasAiKeyFn = compileFunction(`return (${keyAvailability.getText(ast)})`, ['resolveAIRequestConfig']).call(chat, routing.resolveAIRequestConfig)
    assert.equal(plugin._hasAiKeyFn(), expected, 'availability local=' + local + ', keyed=' + Boolean(apiKey))
    assert.equal(await plugin._aiCompleteFn({ prefix: 'uint256', suffix: ';' }), expected ? 'uint256 value;' : '')
    assert.equal(calls.length, expected ? 1 : 0, 'only usable configured route reaches synthetic transport')
    if (expected) assert.equal(calls[0].apiKey, apiKey)
    assert.equal(chat._aiCompletionAborts.size, 0)
  }
})
function deferred () {
  const controls = {}
  const promise = new Promise((resolve, reject) => { controls.resolve = resolve; controls.reject = reject })
  return { promise, ...controls }
}

test('unchanged completion returns the original code and releases its request controller', async () => {
  const result = deferred()
  const { chat, plugin, calls } = fixture(() => result.promise)
  const pending = plugin._aiCompleteFn({ prefix: '// add value', suffix: '}', maxTokens: 512 })
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(calls[0].signal instanceof AbortSignal)
  assert.equal(calls[0].model, 'model-a')
  assert.equal(calls[0].maxTokens, 512)
  assert.equal(chat._aiCompletionAborts.size, 1)
  await calls[0].beforeProviderRequest()
  result.resolve('uint256 answer = 42;')
  assert.equal(await pending, 'uint256 answer = 42;')
  assert.equal(chat._aiCompletionAborts.size, 0)
})

test('QA192 current completion failures show a notice while cancelled requests stay silent', async () => {
  for (const cancelled of [false, true]) {
    const result = deferred()
    const { chat, plugin } = fixture(() => result.promise)
    const pending = plugin._aiCompleteFn({ prefix: 'function value' })
    await new Promise(resolve => setImmediate(resolve))
    const rejected = assert.rejects(pending, /synthetic endpoint failure/)
    if (cancelled) chat._bumpAiRequestConfigRevision()
    result.reject(new Error('synthetic endpoint failure'))
    await rejected
    assert.equal(chat.state.reminder, cancelled ? undefined : 'Code completion failed: synthetic endpoint failure')
    assert.equal(chat._aiCompletionAborts.size, 0)
  }
})

test('configuration changes cancel completion even after switching back and ignore late SDK results', async () => {
  const result = deferred()
  const { chat, plugin, calls } = fixture(() => result.promise)
  const pending = plugin._aiCompleteFn({ prefix: '// add value' })
  await new Promise(resolve => setImmediate(resolve))
  const rejected = assert.rejects(pending, { name: 'AbortError' })
  chat._bumpAiRequestConfigRevision()
  chat.state.gptv = 'model-b'
  chat._bumpAiRequestConfigRevision()
  chat.state.gptv = 'model-a'
  result.resolve('uint256 stale = 41;')
  await rejected
  assert.equal(calls[0].signal.aborted, true)
  assert.equal(chat._aiCompletionAborts.size, 0)
})

test('configuration invalidation cancels every completion and prevents delayed provider dispatch', async () => {
  const result = deferred()
  const { chat, plugin, calls } = fixture(() => result.promise)
  const pending = [plugin._aiCompleteFn({ prefix: 'one' }), plugin._aiCompleteFn({ prefix: 'two' })]
  await new Promise(resolve => setImmediate(resolve))
  const rejected = pending.map(promise => assert.rejects(promise, { name: 'AbortError' }))
  chat._bumpAiRequestConfigRevision()
  result.resolve('late')
  await Promise.all(rejected)
  assert.equal(calls.length, 2)
  for (const call of calls) {
    assert.equal(call.signal.aborted, true)
    await assert.rejects(call.beforeProviderRequest(), { name: 'AbortError' })
  }
  assert.equal(chat._aiCompletionAborts.size, 0)
})

test('unmount cancels completion and prevents retained callbacks from starting another request', async () => {
  const result = deferred()
  const { chat, plugin, calls } = fixture(() => result.promise)
  const retained = plugin._aiCompleteFn
  const pending = retained({ prefix: 'one' })
  await new Promise(resolve => setImmediate(resolve))
  const rejected = assert.rejects(pending, { name: 'AbortError' })
  chat.componentWillUnmount()
  result.resolve('late')
  await rejected
  assert.equal(chat._isMounted, false)
  assert.equal(plugin._aiCompleteFn, null)
  assert.equal(calls[0].signal.aborted, true)
  assert.equal(chat._aiCompletionAborts.size, 0)
  await assert.rejects(retained({ prefix: 'two' }), { name: 'AbortError' })
  assert.equal(calls.length, 1)
})

test('provider failures release completion state without changing plain-chat cancellation', async () => {
  const error = new Error('synthetic provider failure')
  const { chat, plugin } = fixture(() => Promise.reject(error))
  await assert.rejects(plugin._aiCompleteFn({ prefix: 'one' }), error)
  assert.equal(chat._aiCompletionAborts.size, 0)
  chat._aiAbort = new AbortController()
  chat.state.loading = true
  chat._bumpAiRequestConfigRevision()
  assert.equal(chat._aiAbort.signal.aborted, true)
})

function workspaceFixture (implementation = () => Promise.resolve('completion')) {
  const { chat, plugin, calls } = fixture(implementation)
  chat.state.loading = true
  chat.state.reviewMode = { enabled: false, provider: 'browser', workspace: 'source', generation: 4 }
  chat._aiAbort = new AbortController()
  chat._activeAiToolContext = { signal: chat._aiAbort.signal, requestSignal: chat._aiAbort.signal, toolName: 'create_workspace' }
  plugin.call = async (target, method) => {
    assert.equal(target, 'fileManager'); assert.equal(method, 'getReviewMode')
    return { ...chat.state.reviewMode }
  }
  const changed = { enabled: false, provider: 'browser', workspace: 'approved', generation: 5, workspaceMutationSource: 'aiPanel' }
  return { chat, plugin, calls, changed }
}

test('an approved native workspace transition preserves the chat request but cancels old-editor completion', async () => {
  const { chat, changed } = workspaceFixture()
  const completion = new AbortController()
  chat._aiCompletionAborts.add(completion)
  const revision = chat._captureAiRequestConfig().revision
  // Preserve batched React semantics: no rendered state update between events.
  chat.setState = () => {}
  await chat._withApprovedWorkspaceTransition('approved', async () => {
    chat._onReviewModeChanged({ detail: changed })
    chat._onReviewModeChanged({ detail: changed })
    assert.equal(chat._approvedWorkspaceTransition.consumed, true)
    assert.equal(chat._aiAbort.signal.aborted, false)
    assert.equal(chat._captureAiRequestConfig().revision, revision)
    assert.equal(completion.signal.aborted, true)
    assert.equal(chat._aiCompletionAborts.size, 0)
  })
  assert.equal(chat._approvedWorkspaceTransition, null)
})

test('an owned workspace transition rejects an old completion even if the SDK ignores cancellation', async () => {
  const result = deferred()
  const { chat, plugin, calls, changed } = workspaceFixture(() => result.promise)
  const pending = plugin._aiCompleteFn({ prefix: 'source-workspace code' })
  await new Promise(resolve => setImmediate(resolve))
  const rejected = assert.rejects(pending, { name: 'AbortError' })
  await chat._withApprovedWorkspaceTransition('approved', async () => chat._onReviewModeChanged({ detail: changed }))
  assert.equal(chat._aiRequestConfigRevision, 0)
  assert.equal(chat._aiAbort.signal.aborted, false)
  assert.equal(calls[0].signal.aborted, true)
  await assert.rejects(calls[0].beforeProviderRequest(), { name: 'AbortError' })
  result.resolve('stale source-workspace completion')
  await rejected
  assert.equal(chat._aiCompletionAborts.size, 0)
})

test('manual navigation, Review mode, wrong destination, provider and generation changes still stop the chat', async (t) => {
  const variations = [
    ['manual switch to the same approved destination', { workspaceMutationSource: null }],
    ['another plugin', { workspaceMutationSource: 'filePanel' }],
    ['Review mode enabled', { enabled: true }],
    ['another destination', { workspace: 'other' }],
    ['another provider', { provider: 'localhost' }],
    ['extra generation change', { generation: 6 }],
    ['same generation', { generation: 4 }]
  ]
  for (const [label, patch] of variations) {
    await t.test(label, async () => {
      const { chat, changed } = workspaceFixture()
      await chat._withApprovedWorkspaceTransition('approved', async () => {
        chat._onReviewModeChanged({ detail: { ...changed, ...patch } })
        assert.equal(chat._aiAbort.signal.aborted, true)
        assert.equal(chat._aiRequestConfigRevision, 1)
      })
    })
  }
})

test('workspace approval is one-transition and one-request only', async (t) => {
  await t.test('a later manual switch cancels even while the approved call is settling', async () => {
    const { chat, changed } = workspaceFixture()
    await chat._withApprovedWorkspaceTransition('approved', async () => {
      chat._onReviewModeChanged({ detail: changed })
      assert.equal(chat._aiAbort.signal.aborted, false)
      chat._onReviewModeChanged({ detail: { ...changed, workspace: 'source', generation: 6 } })
      assert.equal(chat._aiAbort.signal.aborted, true)
    })
  })
  await t.test('a new task cannot inherit another task approval', async () => {
    const { chat, changed } = workspaceFixture()
    await chat._withApprovedWorkspaceTransition('approved', async () => {
      chat._activeAiToolContext = { ...chat._activeAiToolContext }
      chat._onReviewModeChanged({ detail: changed })
      assert.equal(chat._aiAbort.signal.aborted, true)
    })
  })
  await t.test('a stopped request cannot start its workspace change', async () => {
    const { chat } = workspaceFixture()
    chat._aiAbort.abort()
    await assert.rejects(chat._withApprovedWorkspaceTransition('approved', () => assert.fail('no side effect')), { name: 'AbortError' })
    assert.equal(chat._approvedWorkspaceTransition, undefined)
  })
  await t.test('a failed call clears its allowance before a later event', async () => {
    const { chat, changed } = workspaceFixture()
    await assert.rejects(chat._withApprovedWorkspaceTransition('approved', () => { throw new Error('synthetic persistence failure') }), /synthetic persistence failure/)
    assert.equal(chat._approvedWorkspaceTransition, null)
    chat._onReviewModeChanged({ detail: changed })
    assert.equal(chat._aiAbort.signal.aborted, true)
  })
  await t.test('a missing Review snapshot never grants a transition allowance', async () => {
    const { chat, plugin, changed } = workspaceFixture()
    plugin.call = async () => null
    await chat._withApprovedWorkspaceTransition('approved', async () => chat._onReviewModeChanged({ detail: changed }))
    assert.equal(chat._aiAbort.signal.aborted, true)
    assert.equal(chat._approvedWorkspaceTransition, null)
  })
})

test('actual create/switch producers authorize a transition only after their own approval', async (t) => {
  const member = chatClass.members.find(member => member.name?.getText(ast) === '_executeAiTool')
  for (const tool of ['create_workspace', 'switch_workspace']) {
    for (const approved of [true, false]) {
      await t.test(`${tool}: ${approved ? 'approved' : 'rejected'}`, async () => {
        const { chat, plugin, changed } = workspaceFixture()
        let writes = 0
        let confirmed = false
        chat._revealPlugin = async () => {}
        chat._confirmToolAction = async () => {
          assert.equal(chat._approvedWorkspaceTransition, undefined)
          confirmed = true
          return approved
        }
        plugin.call = async (target, method) => {
          if (method === 'getWorkspaces') return [{ name: 'source' }, { name: 'approved' }]
          if (method === 'getCurrentWorkspace') return { name: 'source' }
          assert.equal(confirmed, true, 'no transition allowance is captured before approval')
          if (method === 'getReviewMode') return { ...chat.state.reviewMode }
          assert.equal(target, 'filePanel')
          assert.equal(method, tool === 'create_workspace' ? 'createWorkspace' : 'setWorkspace')
          writes++
          assert.equal(chat._approvedWorkspaceTransition.workspace, 'approved')
          chat._onReviewModeChanged({ detail: changed })
        }
        const execute = compileFunction(`return (${member.initializer.getText(ast)})`, ['uiMessage']).call(chat, message => message)
        const result = await execute(tool, { name: 'approved', empty: true })
        assert.equal(writes, approved ? 1 : 0)
        assert.equal(chat._aiAbort.signal.aborted, false)
        assert.equal(chat._aiRequestConfigRevision, 0)
        assert.ok(!chat._approvedWorkspaceTransition)
        assert.match(result, approved ? /(?:Created|Switched)/ : /User rejected/)
      })
    }
  }
})

// Consume the actual Runtime child-signal boundary plus Chat's callback and
// public executor. Native navigation/approval are fixture services; Runtime,
// write-lock rebinding, execution-result canonicalization and guards are real.
async function runtimeWorkspaceFixture ({ beforeNavigation, afterNavigation, timers } = {}) {
  const [{ AITaskRuntime }, protocol, { getAIToolPolicy }, { canonicalizeAIToolExecutionResult }, { AITaskWriteLock }] = await Promise.all([
    import('../../../libs/remix-code-reader/src/services/aiTaskRuntime.js'),
    import('../../../libs/remix-code-reader/src/services/aiTaskProtocol.js'),
    import('../../../libs/remix-code-reader/src/services/aiToolPolicies.js'),
    import('../../../libs/remix-code-reader/src/services/aiToolExecutionResult.js'),
    import('../../../libs/remix-code-reader/src/services/aiWriteLock.js')
  ])
  const f = workspaceFixture()
  const { chat, plugin } = f
  const parent = chat._aiAbort
  const lock = new AITaskWriteLock()
  const contexts = []
  const approvals = []
  const events = []
  chat._activeAiToolContext = undefined
  chat._prepareMcpTool = async () => false
  chat._revealPlugin = async () => {}
  chat._getAiWriteLock = () => lock
  chat._recordAiTaskEvent = () => {}
  chat._captureAiWriteContext = async () => ({ ok: true, context: { workspace: chat.state.reviewMode.workspace } })
  chat._confirmToolAction = async options => { approvals.push(options); return true }
  const bind = (name, dependencies) => {
    const member = chatClass.members.find(member => member.name?.getText(ast) === name)
    return compileFunction(`return (${member.initializer.getText(ast)})`, Object.keys(dependencies)).call(chat, ...Object.values(dependencies))
  }
  chat.executeAiTool = bind('executeAiTool', { getAIToolPolicy, canonicalizeAIToolExecutionResult, ...protocol })
  chat._executeAiTool = bind('_executeAiTool', { uiMessage: message => message })
  plugin.call = async (target, method, workspace) => {
    if (method === 'getReviewMode') return { ...chat.state.reviewMode }
    if (method === 'getWorkspaces') return [{ name: 'source' }, { name: 'approved' }]
    if (method === 'getCurrentWorkspace') return { name: chat.state.reviewMode.workspace }
    assert.equal(target, 'filePanel')
    assert.ok(['createWorkspace', 'setWorkspace'].includes(method))
    const context = chat._activeAiToolContext
    contexts.push(context)
    const changed = { ...chat.state.reviewMode, workspace, generation: chat.state.reviewMode.generation + 1, workspaceMutationSource: 'aiPanel' }
    await beforeNavigation?.({ chat, context, changed })
    chat._onReviewModeChanged({ detail: changed })
    chat._onReviewModeChanged({ detail: changed })
    await afterNavigation?.({ chat, context, changed })
  }
  const producer = chatClass.members.find(member => member.name?.getText(ast) === 'runWorkspaceToolChat')
  let callback
  const findRuntime = node => {
    if (ts.isNewExpression(node) && node.expression.getText(ast) === 'AITaskRuntime') {
      callback = node.arguments[0].properties.find(property => property.name?.getText(ast) === 'executeTool').initializer
    }
    ts.forEachChild(node, findRuntime)
  }
  findRuntime(producer)
  assert.ok(callback, 'Use the shipped Chat-to-Runtime callback, not a copied adapter')
  const executeTool = compileFunction(`return (${callback.getText(ast)})`, ['pendingTask', 'requestSignal']).call(chat, null, parent.signal)
  const runtime = new AITaskRuntime({ executeTool, onEvent: event => events.push(event), ...timers })
  let step = 0
  return {
    ...f,
    parent,
    contexts,
    approvals,
    events,
    lock,
    run: (toolName = 'create_workspace', name = 'approved') => runtime.runStep({
      taskId: 'workspace-runtime',
      stepId: `step-${++step}`,
      toolName,
      input: typeof name === 'object' ? name : { name, empty: true },
      policy: getAIToolPolicy(toolName),
      signal: parent.signal
    })
  }
}

test('actual Runtime child signals preserve separately approved create and switch chat steps', async () => {
  const f = await runtimeWorkspaceFixture()
  const completion = new AbortController()
  f.chat._aiCompletionAborts.add(completion)
  const created = await f.run()
  assert.equal(created.result.ok, true)
  assert.equal(created.step.status, 'succeeded')
  assert.equal(f.parent.signal.aborted, false)
  assert.equal(completion.signal.aborted, true)
  assert.equal(f.chat.state.reviewMode.workspace, 'approved')
  assert.equal(f.lock.snapshot().context.workspace, 'approved')
  const switched = await f.run('switch_workspace', 'source')
  assert.equal(switched.result.ok, true)
  assert.equal(switched.step.status, 'succeeded')
  assert.equal(f.approvals.length, 2, 'switch never inherits create approval')
  assert.equal(f.chat.state.reviewMode.workspace, 'source')
  assert.equal(f.lock.snapshot().context.workspace, 'source')
  assert.equal(f.chat._aiRequestConfigRevision, 0)
  for (const context of f.contexts) {
    assert.notEqual(context.signal, f.parent.signal, 'Runtime supplies a real child signal')
    assert.equal(context.requestSignal, f.parent.signal, 'Chat binds the step to its originating request')
    assert.equal(context.signal.aborted, false)
  }
  assert.equal(f.chat._activeAiToolContext, undefined)
  assert.equal(f.chat._approvedWorkspaceTransition, null)
})

test('actual Runtime workspace transitions cannot inherit a replaced or aborted parent request', async (t) => {
  await t.test('parent replacement invalidates the allowance even if the old child is live', async () => {
    const f = await runtimeWorkspaceFixture({ beforeNavigation: ({ chat }) => { chat._aiAbort = new AbortController() } })
    await f.run()
    assert.equal(f.contexts[0].signal.aborted, false, 'old child alone is insufficient evidence of ownership')
    assert.notEqual(f.chat._aiAbort, f.parent)
    assert.equal(f.chat._aiAbort.signal.aborted, true)
    assert.equal(f.chat._aiRequestConfigRevision, 1)
  })
  await t.test('parent abort propagates to the child and the late workspace event is not exempt', async () => {
    let parent
    const f = await runtimeWorkspaceFixture({ beforeNavigation: () => parent.abort() })
    parent = f.parent
    await assert.rejects(f.run(), { name: 'AbortError' })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(f.contexts[0].signal.aborted, true)
    assert.equal(f.chat._aiRequestConfigRevision, 1)
    assert.equal(f.chat._approvedWorkspaceTransition, null)
  })
})

test('actual Runtime child timeout rejects its late approved workspace event', async () => {
  const reached = deferred()
  const release = deferred()
  let expire
  const f = await runtimeWorkspaceFixture({
    beforeNavigation: async () => { reached.resolve(); await release.promise },
    timers: { setTimer: callback => { expire = callback; return 1 }, clearTimer: () => {} }
  })
  const pending = f.run()
  await reached.promise
  expire()
  const timedOut = await pending
  assert.equal(timedOut.timedOut, true)
  assert.equal(timedOut.result.ok, false)
  assert.equal(f.parent.signal.aborted, false, 'only the Runtime child expired')
  assert.equal(f.contexts[0].signal.aborted, true)
  release.resolve()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.chat._aiRequestConfigRevision, 1)
  assert.equal(f.parent.signal.aborted, true, 'the late context change still invalidates the chat')
  assert.equal(f.chat._approvedWorkspaceTransition, null)
  assert.equal(f.events.filter(event => event.type === 'step.finished' && event.status === 'succeeded').length, 0)
})

test('actual Runtime manual, Review, context and generation changes retain cancellation guards', async (t) => {
  const variations = [
    ['manual navigation', ({ changed }) => { changed.workspaceMutationSource = null }],
    ['Review enabled', ({ changed }) => { changed.enabled = true }],
    ['extra generation', ({ changed }) => { changed.generation++ }],
    ['different active tool context', ({ chat }) => { chat._activeAiToolContext = { ...chat._activeAiToolContext } }],
    ['missing parent binding', ({ context }) => { delete context.requestSignal }],
    ['different parent binding', ({ context }) => { context.requestSignal = new AbortController().signal }]
  ]
  for (const [label, beforeNavigation] of variations) {
    await t.test(label, async () => {
      const f = await runtimeWorkspaceFixture({ beforeNavigation })
      await assert.rejects(f.run(), { name: 'AbortError' })
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(f.parent.signal.aborted, true)
      assert.equal(f.contexts[0].signal.aborted, true)
      assert.equal(f.chat._aiRequestConfigRevision, 1)
      assert.equal(f.chat._approvedWorkspaceTransition, null)
    })
  }
  await t.test('a second generation after the owned event still cancels', async () => {
    let acceptedFirst = false
    let deliveredSecond = false
    const f = await runtimeWorkspaceFixture({
      afterNavigation: ({ chat, changed }) => {
        acceptedFirst = !chat._aiAbort.signal.aborted
        chat._onReviewModeChanged({ detail: { ...changed, generation: changed.generation + 1 } })
        deliveredSecond = true
      }
    })
    await assert.rejects(f.run(), { name: 'AbortError' })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(acceptedFirst, true, 'the first owned transition was accepted')
    assert.equal(deliveredSecond, true, 'the extra generation event actually reached the guard')
    assert.equal(f.parent.signal.aborted, true)
    assert.equal(f.chat._aiRequestConfigRevision, 1)
  })
})

test('approved Review transitions preserve only their matching request and cancel completions', async (t) => {
  for (const enabled of [true, false]) {
    await t.test(`Review ${enabled ? 'on' : 'off'}`, async () => {
      const pending = deferred()
      const { chat, plugin, calls } = workspaceFixture(() => pending.promise)
      chat.state.reviewMode.enabled = !enabled
      chat._activeAiToolContext.toolName = 'set_review_mode'
      const completed = plugin._aiCompleteFn({ prefix: 'old editor' })
      await new Promise(resolve => setImmediate(resolve))
      const rejected = assert.rejects(completed, { name: 'AbortError' })
      await chat._withApprovedWorkspaceTransition(null, async id => {
        const detail = { ...chat.state.reviewMode, enabled, generation: 5, reviewTransitionId: id }
        chat._onReviewModeChanged({ detail })
        chat._onReviewModeChanged({ detail })
        assert.equal(chat._approvedWorkspaceTransition.consumed, true)
      }, { enabled })
      assert.equal(chat._aiAbort.signal.aborted, false)
      assert.equal(chat._aiRequestConfigRevision, 0)
      assert.equal(chat._approvedWorkspaceTransition, null)
      assert.equal(calls[0].signal.aborted, true)
      pending.resolve('stale code')
      await rejected
    })
  }
})

test('Review approval cannot absorb unrelated or late native changes', async (t) => {
  for (const [label, patch] of [
    ['manual toggle', { reviewTransitionId: null }],
    ['another approved call', { reviewTransitionId: 'review-other' }],
    ['wrong state', { enabled: false }],
    ['different workspace', { workspace: 'other' }],
    ['different provider', { provider: 'localhost' }],
    ['extra generation', { generation: 6 }]
  ]) await t.test(label, async () => {
    const { chat } = workspaceFixture()
    await chat._withApprovedWorkspaceTransition(null, async id => {
      chat._onReviewModeChanged({ detail: { ...chat.state.reviewMode, enabled: true, generation: 5, reviewTransitionId: id, ...patch } })
      assert.equal(chat._aiAbort.signal.aborted, true)
    }, { enabled: true })
  })
  await t.test('finished call cannot authorize a late event', async () => {
    const { chat } = workspaceFixture(); let id
    await chat._withApprovedWorkspaceTransition(null, async token => { id = token }, { enabled: true })
    chat._onReviewModeChanged({ detail: { ...chat.state.reviewMode, enabled: true, generation: 5, reviewTransitionId: id } })
    assert.equal(chat._aiAbort.signal.aborted, true)
  })
})

test('actual Review executor requires fresh approval for each toggle and never changes a rejected setting', async (t) => {
  const member = chatClass.members.find(member => member.name?.getText(ast) === '_executeAiTool')
  for (const approved of [true, false]) await t.test(approved ? 'approved twice' : 'rejected', async () => {
    const { chat, plugin } = workspaceFixture(); let changes = 0; let approvals = 0
    chat._confirmToolAction = async () => { approvals++; assert.ok(!chat._approvedWorkspaceTransition); return approved }
    plugin.call = async (target, method, enabled, id) => {
      assert.equal(target, 'fileManager')
      if (method === 'getReviewMode') return { ...chat.state.reviewMode }
      assert.equal(method, 'setReviewMode'); assert.equal(approvals, changes + 1)
      assert.ok(id); changes++
      const detail = { ...chat.state.reviewMode, enabled, generation: chat.state.reviewMode.generation + 1, reviewTransitionId: id }
      chat._onReviewModeChanged({ detail }); return detail
    }
    const execute = compileFunction(`return (${member.initializer.getText(ast)})`, ['uiMessage']).call(chat, message => message)
    for (const enabled of [true, false]) {
      const result = await execute('set_review_mode', { enabled })
      if (approved) assert.equal(result.ok, true)
      else assert.match(result, /User rejected/)
      assert.equal(chat._aiAbort.signal.aborted, false)
      assert.ok(!chat._approvedWorkspaceTransition)
    }
    assert.equal(approvals, 2); assert.equal(changes, approved ? 2 : 0)
  })
})


test('actual Runtime continues through approved Review on/read/off without allowing intervening writes', async () => {
  const f = await runtimeWorkspaceFixture()
  const original = f.plugin.call
  f.plugin.call = async (target, method, enabled, id) => {
    if (method !== 'setReviewMode') return original(target, method, enabled)
    assert.equal(target, 'fileManager')
    const detail = { ...f.chat.state.reviewMode, enabled, generation: f.chat.state.reviewMode.generation + 1, reviewTransitionId: id }
    f.chat._onReviewModeChanged({ detail })
    return detail
  }
  assert.equal((await f.run('set_review_mode', { enabled: true })).step.status, 'succeeded')
  assert.equal((await f.run('get_review_mode', {})).result.data.reviewMode.enabled, true)
  const blocked = await f.run('create_workspace', 'forbidden')
  assert.equal(blocked.result.code, 'REVIEW_MODE')
  assert.equal(f.approvals.length, 1, 'writes in Review never reach approval')
  assert.equal((await f.run('set_review_mode', { enabled: false })).step.status, 'succeeded')
  assert.equal((await f.run('get_review_mode', {})).result.data.reviewMode.enabled, false)
  assert.equal(f.approvals.length, 2)
  assert.equal(f.parent.signal.aborted, false)
  assert.equal(f.chat._aiRequestConfigRevision, 0)
})


test('AI clone continuation accepts only its single native Git-panel correlation', async (t) => {
  for (const scenario of ['owned', 'manual', 'other-id', 'other-plugin', 'extra-generation', 'review']) await t.test(scenario, async () => {
    const { chat } = workspaceFixture()
    await chat._withApprovedWorkspaceTransition(null, async id => {
      const detail = { enabled: false, provider: 'browser', workspace: 'cloned', generation: 5, workspaceMutationSource: { from: 'gitPanel', cloneTransitionId: id } }
      if (scenario === 'manual') detail.workspaceMutationSource = 'gitPanel'
      if (scenario === 'other-id') detail.workspaceMutationSource.cloneTransitionId = 'other'
      if (scenario === 'other-plugin') detail.workspaceMutationSource.from = 'externalPlugin'
      if (scenario === 'extra-generation') detail.generation++
      if (scenario === 'review') detail.enabled = true
      chat._onReviewModeChanged({ detail })
      assert.equal(chat._aiAbort.signal.aborted, scenario !== 'owned')
    }, { clone: true })
    assert.equal(chat._approvedWorkspaceTransition, null)
  })
})


test('QA209 only one matching clone rollback preserves the live AI request', async (t) => {
  for (const mode of ['owned', 'manual', 'foreign', 'wrong-target', 'generation-gap', 'third-transition']) await t.test(mode, async () => {
    const { chat } = workspaceFixture()
    await chat._withApprovedWorkspaceTransition(null, async id => {
      const source = { from: 'gitPanel', cloneTransitionId: id }
      chat._onReviewModeChanged({ detail: { enabled: false, provider: 'browser', workspace: 'provisional', generation: 5, workspaceMutationSource: source } })
      assert.equal(chat._aiAbort.signal.aborted, false)
      chat._onReviewModeChanged({ detail: { enabled: false, provider: 'browser', workspace: mode === 'wrong-target' ? 'unrelated' : 'source', generation: mode === 'generation-gap' ? 7 : 6,
        workspaceMutationSource: mode === 'manual' ? 'gitPanel' : mode === 'foreign' ? { ...source, cloneTransitionId: 'other' } : source } })
      if (mode === 'third-transition') chat._onReviewModeChanged({ detail: { enabled: false, provider: 'browser', workspace: 'provisional', generation: 7, workspaceMutationSource: source } })
      assert.equal(chat._aiAbort.signal.aborted, mode !== 'owned')
    }, { clone: true })
  })
})
