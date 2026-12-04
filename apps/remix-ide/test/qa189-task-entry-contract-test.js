/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const { compileFunction } = require('node:vm')
const { EventEmitter } = require('node:events')
const ts = require('typescript')
const { uiMessage } = require('../../../libs/remix-ui/i18n/runtime')
const { joinUiMessages, englishMessage } = require('../../../libs/remix-ui/i18n/messages')
const root = path.resolve(__dirname, '../../..')
const chatFile = path.join(root, 'libs/remix-code-reader/src/components/Chat/index.js')
const chatSource = fs.readFileSync(chatFile, 'utf8')
const chatAST = ts.createSourceFile(chatFile, chatSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.JSX)
let chatClass
const hooks = new Map()
let injectListener
function visit (node) {
  if (ts.isClassDeclaration(node) && node.name?.text === 'Chat') chatClass = node
  if (ts.isBinaryExpression(node) && ts.isArrowFunction(node.right) && ['plugin._getAITaskReadinessFn', 'plugin._showAiSettingsFn', 'this._onInjectTask'].includes(node.left.getText(chatAST))) hooks.set(node.left.getText(chatAST), node.getText(chatAST))
  if (ts.isCallExpression(node) && node.expression.getText(chatAST) === 'plugin.events.on' && node.arguments[0]?.text === 'injectTask') injectListener = node.getText(chatAST)
  ts.forEachChild(node, visit)
}
visit(chatAST)
assert.ok(chatClass && injectListener && hooks.size === 3, 'use actual Chat readiness, settings and task registration hooks')
const service = name => import('../../../libs/remix-code-reader/src/services/' + name + '.js')
const dependencies = Promise.all(['aiTaskEntries', 'ai-model-routing', 'aiModelCapabilities', 'aiProviderConfig', 'aiToolProtocolAdapters'].map(service)).then(values => Object.assign({ uiMessage, joinUiMessages }, ...values))
const expectedGuidance = 'This task needs a model with verified tool calling. No request was sent. Open AI Assistant settings, check model capabilities, then retry this task.'

function bindChat (host, name, deps) {
  const member = chatClass.members.find(item => item.name?.getText(chatAST) === name)
  assert.ok(member?.initializer, name)
  return compileFunction('return (' + member.initializer.getText(chatAST) + ')', Object.keys(deps)).call(host, ...Object.values(deps))
}

function loadPanel (schedule) {
  // Execute the complete panel module. Only DOM rendering, its base class and
  // the event-loop scheduler are isolated; startTask/getTaskReadiness are real.
  const filename = path.join(root, 'apps/remix-ide/src/app/components/ai-panel.js')
  const loaded = new Module(filename, module)
  loaded.filename = filename
  loaded.paths = Module._nodeModulePaths(path.dirname(filename))
  const normal = loaded.require.bind(loaded)
  const stubs = {
    './panel': { AbstractPanel: class {} },
    'csjs-inject': () => ({}),
    '../../../../../libs/remix-ui/i18n/dom': {}
  }
  loaded.require = name => Object.hasOwn(stubs, name) ? stubs[name] : normal(name)
  const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { fileName: filename, compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText
  compileFunction(compiled, ['require', 'module', 'exports', 'setTimeout'])(loaded.require, loaded, loaded.exports, schedule)
  return loaded.exports.AiPanel
}

async function fixture (status = null) {
  const deps = await dependencies
  const scheduled = []
  const Panel = loadPanel((callback, delay) => { scheduled.push({ callback, delay }); return scheduled.length })
  const panel = Object.create(Panel.prototype)
  const dispatched = []
  const injected = []
  const changes = []
  const chat = {
    state: {
      apiKey: 'synthetic-not-a-key',
      aiModelVendor: 'Anthropic',
      aiEndpointType: 'anthropic',
      baseUrl: 'https://qa.example/v1',
      gptv: 'qa-model',
      enableWorkspaceActions: true,
      aiRouteMode: 'manual',
      loading: false,
      loadingCompleted: false,
      activeKey: []
    },
    setState (update) { changes.push(update); Object.assign(this.state, update) },
    collapseHandle () { this.state.activeKey = [] },
    onSubmit: (...args) => dispatched.push(args)
  }
  for (const name of ['_captureAiRequestConfig', 'getAITaskReadiness', 'submitInjectedTask']) chat[name] = bindChat(chat, name, deps)
  const verify = (next = 'supported') => {
    const context = deps.capabilityContext(chat._captureAiRequestConfig())
    assert.ok(context, 'the synthetic configuration is valid independently of its report')
    chat.state.modelCapabilities = next === null ? null : { context, results: { tools: { status: next } } }
  }
  verify(status)
  panel.events = new EventEmitter()
  panel.events.on('injectTask', payload => injected.push(payload))
  for (const hook of hooks.values()) compileFunction(hook, ['plugin']).call(chat, panel)
  compileFunction(injectListener, ['plugin']).call(chat, panel)
  panel.ensureCodeReader = async () => deps
  panel.reveal = async () => {}
  panel.waitForCodeReaderReady = async () => true
  const drain = () => {
    while (scheduled.length) {
      const next = scheduled.shift()
      assert.equal(next.delay, 0, 'the normal task injection remains deferred, not an arbitrary readiness sleep')
      next.callback()
    }
  }
  const start = (entryId = 'home-code-test') => panel.startTask({ entryId, source: 'home' })
  return { panel, chat, deps, changes, dispatched, injected, scheduled, verify, drain, start }
}

function assertNoDispatch (f) {
  assert.deepEqual(f.scheduled, [], 'a rejected task must not be queued')
  f.drain()
  assert.deepEqual(f.injected, [], 'a rejected task must not be injected')
  assert.deepEqual(f.dispatched, [], 'the model-dispatch boundary must not be reached')
}

for (const status of [null, 'untested', 'inconclusive', 'unsupported']) {
  test(`QA189 unverified ${status} report refuses the actual Home task and opens settings`, async () => {
    const f = await fixture(status)
    const result = await f.start()
    assert.equal(result.code, 'MODEL_TOOLS_NOT_VERIFIED')
    assert.equal(result.ok, false)
    assertNoDispatch(f)
    assert.equal(f.changes.length, 1, 'one actionable preflight feedback update')
    assert.deepEqual(f.chat.state.activeKey, ['1'])
    assert.equal(englishMessage(f.chat.state.reminder), expectedGuidance)
    const i18n = require('../../../libs/remix-ui/i18n')
    try {
      for (const locale of ['zh-CN', 'zh-TW']) {
        i18n.setLocale(locale)
        assert.equal(i18n.t(f.chat.state.reminder), i18n.t(result.summary) + ' ' + i18n.t(result.userAction))
        assert.notEqual(i18n.t(f.chat.state.reminder), expectedGuidance)
      }
    } finally { i18n.setLocale('en') }
  })
}

test('QA189 supported report injects the original task once through the real Chat consumer', async () => {
  const f = await fixture('supported')
  const result = await f.start()
  assert.equal(result.code, 'OK')
  assert.equal(f.scheduled.length, 1)
  assert.deepEqual(f.dispatched, [], 'no dispatch before the scheduled injection')
  f.drain()
  assert.equal(f.injected.length, 1)
  assert.equal(f.dispatched.length, 1)
  assert.equal(f.dispatched[0][1].entryId, 'home-code-test')
  assert.equal(f.dispatched[0][0], f.deps.createAITaskEntry({ entryId: 'home-code-test', source: 'home' }).prompt)
  assert.equal(f.changes.length, 0, 'a verified task does not show a capability warning')
})

for (const status of [null, 'untested', 'inconclusive', 'unsupported']) {
  test(`QA189 readonly counterpart remains available with ${status} tools`, async () => {
    const f = await fixture(status)
    assert.equal((await f.start('deploy-next-explain-receipt')).code, 'OK')
    f.drain()
    assert.equal(f.dispatched.length, 1)
    assert.equal(f.dispatched[0][1].entryId, 'deploy-next-explain-receipt')
    assert.equal(f.changes.length, 0)
  })
}

for (const [name, patch] of [
  ['model', { gptv: 'qa-other-model' }],
  ['endpoint', { baseUrl: 'https://qa.example/other-route' }],
  ['protocol', { aiEndpointType: 'openai' }],
  ['provider', { aiModelVendor: 'OpenAI-compatible' }]
]) {
  test(`QA189 stale ${name} capability report cannot authorize a task and a fresh check recovers`, async () => {
    const f = await fixture('supported')
    Object.assign(f.chat.state, patch)
    assert.equal((await f.start()).code, 'MODEL_TOOLS_NOT_VERIFIED')
    assertNoDispatch(f)
    assert.equal(englishMessage(f.chat.state.reminder), expectedGuidance)
    f.verify()
    assert.equal((await f.start()).code, 'OK')
    f.drain()
    assert.equal(f.dispatched.length, 1)
  })
}

test('QA189 an unmounted settings callback cannot turn a refusal into a task', async () => {
  const f = await fixture()
  delete f.panel._showAiSettingsFn
  const result = await f.start()
  assert.equal(result.code, 'MODEL_TOOLS_NOT_VERIFIED')
  assert.equal(result.userAction, 'Open AI Assistant settings, check model capabilities, then retry this task.')
  assertNoDispatch(f)
})

test('QA189 a failed lazy panel load returns actionable failure without task injection', async () => {
  const f = await fixture('supported')
  f.panel.ensureCodeReader = async () => { throw new Error('synthetic chunk unavailable') }
  const result = await f.start()
  assert.deepEqual(result, { ok: false, code: 'AI_PANEL_LOAD_FAILED', summary: 'AI Assistant could not load.', userAction: 'Check your connection and retry.' })
  assertNoDispatch(f)
})

test('QA189 a panel that is not ready does not consume an already verified report', async () => {
  const f = await fixture('supported')
  f.panel.waitForCodeReaderReady = async () => false
  assert.equal((await f.start()).code, 'AI_PANEL_NOT_READY')
  assertNoDispatch(f)
})

for (const statusAfterWait of [null, 'supported']) {
  test(`QA189 delayed panel preparation uses the latest ${statusAfterWait} report`, async () => {
    const f = await fixture(statusAfterWait === null ? 'supported' : null)
    let release
    let entered
    const waiting = new Promise(resolve => { entered = resolve })
    f.panel.waitForCodeReaderReady = () => { entered(); return new Promise(resolve => { release = resolve }) }
    const pending = f.start()
    await waiting
    assertNoDispatch(f)
    f.verify(statusAfterWait)
    release(true)
    const result = await pending
    assert.equal(result.code, statusAfterWait === null ? 'MODEL_TOOLS_NOT_VERIFIED' : 'OK')
    if (statusAfterWait === null) assertNoDispatch(f)
    else { f.drain(); assert.equal(f.dispatched.length, 1) }
  })
}

test('QA251 #45 direct Chat task refusal retains translated reminder descriptors', async () => {
  const f = await fixture()
  const result = f.chat.submitInjectedTask({ entryId: 'home-code-test', source: 'home' })
  assert.equal(result.code, 'MODEL_TOOLS_NOT_VERIFIED')
  assertNoDispatch(f)
  const i18n = require('../../../libs/remix-ui/i18n')
  try {
    for (const locale of ['zh-CN', 'zh-TW']) {
      i18n.setLocale(locale)
      assert.equal(i18n.t(f.chat.state.reminder), i18n.t(result.summary) + ' ' + i18n.t(result.userAction))
      assert.notEqual(i18n.t(f.chat.state.reminder), expectedGuidance)
    }
  } finally { i18n.setLocale('en') }
})
