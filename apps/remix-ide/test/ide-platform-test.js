/* Copyright © 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const path = require('node:path')
const { prepareTerminalScript } = require('../src/lib/terminal-script')
const { consoleValue, install } = require('../src/assets/plugins/scriptRunner/console-bridge')
const { JSDOM } = require(require.resolve('jsdom', { paths: [path.dirname(require.resolve('nightwatch/package.json'))] }))
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://qa.invalid/' })
for (const key of ['window', 'document', 'Node', 'Element', 'HTMLElement', 'localStorage', 'navigator']) Object.defineProperty(global, key, { configurable: true, writable: true, value: dom.window[key] })
window.HTMLElement.prototype.getClientRects = function () { return this.isConnected && !this.hidden ? [{ width: 100, height: 20 }] : [] }
const i18n = require('../../../libs/remix-ui/i18n')
const LocalPlugin = require('../src/app/components/local-plugin')

async function execute (source, data = {}) {
  const messages = []
  const console = {}
  install(console, { emit: (level, payload) => messages.push({ level, data: payload.data }) })
  vm.runInNewContext(prepareTerminalScript(source), { console, ...data })
  await new Promise(resolve => setImmediate(resolve))
  return messages
}

test('terminal expression preparation does not execute code and statements run once', async () => {
  const counter = { value: 0 }
  const expression = '++counter.value'
  prepareTerminalScript(expression)
  assert.equal(counter.value, 0)
  assert.deepEqual(await execute(expression, { counter }), [{ level: 'log', data: [1] }])
  assert.equal(counter.value, 1)
  assert.deepEqual(await execute('const value = 7; console.log(value); counter.value++', { counter }), [{ level: 'log', data: [7] }])
  assert.equal(counter.value, 2)
  assert.deepEqual(await execute('// comment\nconsole.log("中文🙂")'), [{ level: 'log', data: ['中文🙂'] }])
  assert.equal(prepareTerminalScript('remix.help()'), 'remix.help()')
  assert.equal(prepareTerminalScript('git status'), 'git status')
})

test('console logs have no spurious undefined result; fulfilled and rejected promises settle once', async () => {
  assert.deepEqual(await execute('console.log("hello");'), [{ level: 'log', data: ['hello'] }])
  assert.deepEqual(await execute('undefined'), [])
  assert.deepEqual(await execute('Promise.resolve(7)'), [{ level: 'log', data: [7] }])
  assert.deepEqual(await execute('Promise.resolve()'), [])
  assert.deepEqual(await execute('Promise.reject(new Error("rejected"))'), [{ level: 'error', data: ['rejected'] }])
  assert.deepEqual(await execute('(() => { throw new Error("real error") })()'), [{ level: 'error', data: ['real error'] }])
})

test('all console levels serialize undefined, BigInt, Error and circular data without aborting the script', () => {
  const cycle = { text: 'kept' }; cycle.self = cycle
  assert.equal(consoleValue(undefined), 'undefined')
  assert.equal(consoleValue(1n), '1n')
  assert.equal(consoleValue(new Error('real failure')), 'real failure')
  assert.deepEqual(consoleValue(cycle), { text: 'kept', self: '[Circular]' })
  const calls = []
  const console = {}
  install(console, { emit: (...args) => calls.push(args) })
  for (const level of ['log', 'info', 'warn', 'error']) console[level](undefined, 'next argument')
  assert.equal(calls.length, 4)
  assert.ok(calls.every(([, payload]) => payload.data.join(',') === 'undefined,next argument'))
})

function input (id, value) {
  const node = document.querySelector(id)
  node.value = value
  node.dispatchEvent(new window.Event('input', { bubbles: true }))
}

test('local plugin draft handles clearing, inline errors, correction and successful persistence', async () => {
  localStorage.removeItem('plugins/local')
  const plugin = new LocalPlugin()
  const opened = plugin.open([])
  input('#plugin-name', 'qaPlugin')
  input('#plugin-methods', ' qaPing, , qaPong ')
  assert.deepEqual(plugin.profile.methods, ['qaPing', 'qaPong'])
  input('#plugin-methods', '')
  input('#plugin-url', 'not-a-url')
  document.querySelector('#modal-footer-ok').click()
  assert.ok(document.querySelector('#local-plugin-form'))
  assert.match(document.querySelector('[role="alert"]').textContent, /invalid|valid URL/)
  assert.equal(document.activeElement.id, 'plugin-url')
  assert.equal(document.querySelector('#plugin-name').value, 'qaPlugin')
  input('#plugin-url', 'http://localhost:8000')
  document.querySelector('#modal-footer-ok').click()
  assert.match(document.querySelector('[role="alert"]').textContent, /HTTPS local plugin URL/)
  assert.equal(document.querySelector('#plugin-url').value, 'http://localhost:8000')
  input('#plugin-url', 'https://localhost:8000')
  document.querySelector('#modal-footer-ok').click()
  const result = await opened
  assert.deepEqual(result.methods, [])
  assert.deepEqual(JSON.parse(localStorage.getItem('plugins/local')).methods, [])
  assert.equal(result.url, 'https://localhost:8000/')
  assert.equal(document.querySelector('#modal-dialog'), null)
})

test('cancelled API clearing survives reopen without leaking draft to a different instance', async () => {
  localStorage.removeItem('plugins/local')
  const plugin = new LocalPlugin()
  let opened = plugin.open([])
  input('#plugin-methods', 'oldMethod')
  input('#plugin-methods', '')
  document.querySelector('#modal-footer-cancel').click()
  await opened
  opened = plugin.open([])
  assert.equal(document.querySelector('#plugin-methods').value, '')
  document.querySelector('#modal-footer-cancel').click()
  await opened
  const clean = new LocalPlugin()
  opened = clean.open([])
  assert.equal(document.querySelector('#plugin-name').value, '')
  document.querySelector('#modal-footer-cancel').click()
  await opened
})

test('Chinese form titles, location labels and inline name errors translate in place', async () => {
  localStorage.removeItem('plugins/local')
  const plugin = new LocalPlugin()
  const opened = plugin.open([])
  for (const [locale, title, label, error] of [['zh-CN', '本地插件', '侧边面板', '请输入插件名称。'], ['zh-TW', '本機外掛', '側邊面板', '請輸入外掛名稱。']]) {
    i18n.setLocale(locale)
    assert.equal(document.querySelector('#modal-title-h6').textContent, title)
    assert.ok(document.querySelector('#local-plugin-form').textContent.includes(label))
    document.querySelector('#modal-footer-ok').click()
    assert.equal(document.querySelector('[role="alert"]').textContent, error)
    assert.equal(document.activeElement.id, 'plugin-name')
  }
  document.querySelector('#modal-footer-cancel').click()
  await opened
  i18n.setLocale('en')
})

test('debugger editor callbacks exist before synchronous engine event replay during activation', () => {
  const fs = require('node:fs')
  const Module = require('node:module')
  const ts = require('typescript')
  const React = require('react')
  const ReactDOM = require('react-dom')
  function load (relative, stubs) {
    const filename = path.resolve(__dirname, '../../..', relative)
    const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { fileName: filename, compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true } }).outputText
    const loaded = new Module(filename, module)
    loaded.filename = filename
    loaded.paths = Module._nodeModulePaths(path.dirname(filename))
    const normalRequire = loaded.require.bind(loaded)
    loaded.require = name => name in stubs ? stubs[name] : normalRequire(name)
    loaded._compile(compiled, filename)
    return loaded.exports
  }
  const empty = () => null
  const { DebuggerUI } = load('libs/remix-ui/debugger-ui/src/lib/debugger-ui.tsx', {
    '../../../i18n/react': { I18nText: empty, I18nElement: empty },
    './tx-browser/tx-browser': empty, './step-manager/step-manager': empty,
    './vm-debugger/vm-debugger': empty, './vm-debugger/vm-debugger-head': empty,
    '@remix-project/remix-debug': {}, '@remix-ui/toaster': { Toaster: empty },
    './source-highlight': {}, './api/receipt-normalization': {}, './debugger-ui.css': {}
  })
  const { DebuggerApiMixin } = load('libs/remix-ui/debugger-ui/src/lib/api/debugger-api.ts', {
    web3: class {}, '@remix-project/remix-debug': {}, './receipt-normalization': {}, '../debug-trace-capability': {}
  })
  const API = DebuggerApiMixin(class {})
  const api = new API()
  const element = document.createElement('div')
  document.body.append(element)
  api.discardHighlight = async () => {}
  const events = []
  api.on = (emitter, event, callback) => { events.push(event); callback('qa.txt', 0) }
  ReactDOM.render(React.createElement(DebuggerUI, { debuggerAPI: api }), element)
  try {
    // The real engine replays eventMemory immediately from on(). A passive
    // useEffect has not run here; this was the half-activation failure window.
    assert.doesNotThrow(() => api.onActivation())
    assert.deepEqual(events, ['breakpointCleared', 'breakpointAdded', 'contentChanged'])
  } finally {
    ReactDOM.unmountComponentAtNode(element)
    element.remove()
  }
})

test('sanitizer neutralizes detached descendants after every node-removing sanitization hook', () => {
  const createDOMPurify = require('dompurify')
  for (const hook of ['beforeSanitizeElements', 'uponSanitizeElement', 'afterSanitizeElements', 'afterSanitizeAttributes']) {
    const purify = createDOMPurify(window)
    const root = document.createElement('div')
    const wrapper = document.createElement('section')
    const image = document.createElement('img')
    wrapper.id = 'qa-sanitizer-wrapper'
    image.setAttribute('onerror', 'window.untrustedHandler = true')
    wrapper.append(image); root.append(wrapper); document.body.append(root)
    purify.addHook(hook, node => { if (node.id === wrapper.id) node.remove() })
    try {
      purify.sanitize(root, { IN_PLACE: true })
      assert.equal(root.contains(image), false, `${hook}: wrapper was removed`)
      assert.equal(image.hasAttribute('onerror'), false, `${hook}: detached handler was neutralized`)
    } finally {
      purify.removeAllHooks()
      root.remove()
    }
  }
})

function debuggerHarness (receipt, trace) {
  const fs = require('node:fs'); const Module = require('node:module'); const ts = require('typescript')
  const React = require('react'); const ReactDOM = require('react-dom'); const { act } = require('react-dom/test-utils')
  let props; let edited
  const instances = []
  const empty = () => null
  const api = {
    onDebugRequested: () => {}, onRemoveHighlights: () => {},
    onBreakpointCleared: () => {}, onBreakpointAdded: () => {}, onEditorContentChanged: fn => { edited = fn },
    discardHighlight: async () => {}, getDebugTraceCapability: async () => ({ supported: true }),
    getDebugWeb3: async () => ({ eth: { net: { getId: async () => 1 }, getTransactionReceipt: receipt } })
  }
  const stubs = {
    '../../../i18n/react': { I18nText: ({ message }) => message, I18nElement: empty },
    './tx-browser/tx-browser': p => { props = p; return null }, './step-manager/step-manager': empty,
    './vm-debugger/vm-debugger': empty, './vm-debugger/vm-debugger-head': empty,
    '@remix-project/remix-debug': { TransactionDebugger: class {
      constructor () { instances.push(this); this.unloaded = 0; this.handlers = {}; this.breakpoints = []; this.breakPointManager = { add: value => this.breakpoints.push(value) }; this.event = { register: (name, fn) => { this.handlers[name] = fn } } }
      async debug (_, hash, tx, callback) { this.seededBeforeDebug = this.breakpoints.slice(); if (trace) await trace(hash); callback() }
      unload () { this.unloaded++; this.handlers.debuggerUnloaded?.() }
    } }, '@remix-ui/toaster': { Toaster: empty }, './source-highlight': {},
    './api/receipt-normalization': { isMissingTxReceiptError: () => false }, './debugger-ui.css': {}
  }
  const filename = path.resolve(__dirname, '../../../libs/remix-ui/debugger-ui/src/lib/debugger-ui.tsx')
  const output = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { fileName: filename, compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true } }).outputText
  const m = new Module(filename, module); m.filename = filename; m.paths = Module._nodeModulePaths(path.dirname(filename))
  const normal = m.require.bind(m); m.require = key => key in stubs ? stubs[key] : normal(key); m._compile(output, filename)
  const element = document.createElement('div'); document.body.append(element)
  act(() => { ReactDOM.render(React.createElement(m.exports.DebuggerUI, { debuggerAPI: api }), element) })
  return {
    api, instances, element, props: () => props, edit: () => edited(),
    flush: async action => act(async () => { action(); await new Promise(resolve => setImmediate(resolve)) }),
    close: () => act(() => { ReactDOM.unmountComponentAtNode(element); element.remove() })
  }
}
const debugHashA = '0x' + 'a'.repeat(64)
const debugHashB = '0x' + 'b'.repeat(64)

test('F01: late old receipts cannot overwrite a newer not-found result or clear a successful trace', async () => {
  for (const oldFails of [false, true]) {
    let finish; let reject
    const pending = new Promise((resolve, fail) => { finish = resolve; reject = fail })
    const h = debuggerHarness(hash => hash === debugHashA ? pending : Promise.resolve(oldFails ? { to: 'B' } : null))
    try {
      await h.flush(() => h.props().requestDebug(null, debugHashA))
      await h.flush(() => h.props().requestDebug(null, debugHashB))
      await h.flush(() => oldFails ? reject(new Error('late RPC failure')) : finish({ to: 'A' }))
      assert.equal(h.props().transactionNumber, debugHashB)
      assert.equal(h.props().debugging, oldFails)
      if (oldFails) assert.equal(h.instances[0].unloaded, 0)
      else assert.match(h.element.textContent, /Transaction not found/)
    } finally { h.close() }
  }
})

test('F01: a pending trace callback and its unload events cannot replace a newer trace', async () => {
  let finish
  const pending = new Promise(resolve => { finish = resolve })
  const h = debuggerHarness(async () => ({ to: 'contract' }), hash => hash === debugHashA ? pending : undefined)
  try {
    await h.flush(() => h.props().requestDebug(null, debugHashA))
    await h.flush(() => h.props().requestDebug(null, debugHashB))
    await h.flush(finish)
    assert.equal(h.props().transactionNumber, debugHashB)
    assert.equal(h.props().debugging, true)
    assert.ok(h.instances[0].unloaded > 0)
    assert.equal(h.instances[1].unloaded, 0)
    await h.flush(() => h.props().unloadRequested())
    assert.equal(h.props().debugging, false)
    assert.equal(h.instances[1].unloaded, 1)
  } finally { h.close() }
})

test('F01: stop, editing the hash/source, and unmount invalidate pending receipt work', async () => {
  for (const action of ['stop', 'hash', 'source', 'unmount']) {
    let finish
    const pending = new Promise(resolve => { finish = resolve })
    const h = debuggerHarness(() => pending)
    try {
      await h.flush(() => h.props().requestDebug(null, debugHashA))
      await h.flush(() => {
        if (action === 'stop') h.props().unloadRequested()
        else if (action === 'hash') h.props().updateTxNumberFlag(false)
        else if (action === 'source') h.edit()
        else h.close()
      })
      await h.flush(() => finish({ to: 'old' }))
      assert.equal(h.instances.length, 0, action)
      assert.equal(h.props().debugging, false, action)
      if (action === 'source') assert.match(h.element.textContent, /Source changed\. Debugging was canceled/)
    } finally { if (action !== 'unmount') h.close() }
  }
})

for (const action of ['stop', 'hash', 'source', 'unmount']) {
  test(`QA273 ${action} clears visible highlight without trusting unloaded-instance events`, async () => {
    const h = debuggerHarness(async () => ({ to: 'contract' })); let highlight = null
    h.api.discardHighlight = async () => { highlight = null }
    try {
      await h.flush(() => h.props().requestDebug(null, debugHashA))
      assert.equal(h.instances.length, 1)
      highlight = 'line 17'
      await h.flush(() => {
        if (action === 'stop') h.props().unloadRequested()
        if (action === 'hash') h.props().updateTxNumberFlag(false)
        if (action === 'source') h.edit()
        if (action === 'unmount') h.close()
      })
      assert.equal(highlight, null, 'the editor marker must be removed, not just the Debugger state')
      assert.equal(h.instances[0].unloaded, 1)
      // A late notification from the retired instance may not affect a successor.
      highlight = 'new independent highlight'
      await h.flush(() => h.instances[0].handlers.debuggerStatus(false))
      assert.equal(highlight, 'new independent highlight')
    } finally { if (action !== 'unmount') h.close() }
  })
}

test('QA273 a rapid restart waits for pending highlight cleanup before loading the next trace', async () => {
  const h = debuggerHarness(async () => ({ to: 'contract' })); let release; let cleared = 0
  try {
    await h.flush(() => h.props().requestDebug(null, debugHashA))
    h.api.discardHighlight = () => new Promise(resolve => { release = () => { cleared++; resolve() } })
    await h.flush(() => h.props().unloadRequested())
    assert.equal(typeof release, 'function')
    await h.flush(() => h.props().requestDebug(null, debugHashB))
    assert.equal(h.instances.length, 1, 'do not publish a new trace while old cleanup can still erase it')
    const old = release
    await h.flush(() => old())
    if (release !== old) await h.flush(() => release())
    assert.ok(cleared > 0); assert.equal(h.instances.length, 2)
    assert.equal(h.props().debugging, true)
  } finally { h.api.discardHighlight = async () => {}; h.close() }
})

test('QA212 debugger seeds editor breakpoints before loading a trace', async () => {
  const h = debuggerHarness(async () => ({ to: 'contract' }))
  h.api.getEditorBreakpoints = async () => [{ fileName: 'contracts/A.sol', row: 7 }, { fileName: 'contracts/B.sol', row: 0 }]
  try {
    await h.flush(() => h.props().requestDebug(null, debugHashA))
    assert.deepEqual(h.instances[0].seededBeforeDebug, [{ fileName: 'contracts/A.sol', row: 7 }, { fileName: 'contracts/B.sol', row: 0 }])
    assert.equal(h.props().debugging, true)
  } finally { h.close() }
})

test('QA30 debugger canonicalizes lookup hashes without changing the displayed hex casing', async () => {
  const hashes = []
  const traced = []
  const h = debuggerHarness(async hash => { hashes.push(hash); return hash === debugHashA ? { to: 'contract' } : null }, hash => traced.push(hash))
  try {
    await h.flush(() => h.props().requestDebug(null, debugHashA))
    assert.equal(h.props().debugging, true, 'ordinary lowercase control')
    const upper = debugHashA.slice(2).toUpperCase()
    await h.flush(() => h.props().requestDebug(null, `  ${upper}  `))
    assert.equal(h.props().debugging, true, 'same transaction accepts uppercase, whitespace and omitted prefix')
    assert.equal(h.props().transactionNumber, '0x' + upper, 'keep existing display normalization, not lowercase presentation')
    assert.deepEqual(hashes, [debugHashA, debugHashA])
    assert.deepEqual(traced, [debugHashA, debugHashA])
    await h.flush(() => h.props().requestDebug(null, 'not-a-hash'))
    assert.equal(hashes.length, 2, 'invalid input must not reach the provider')
    assert.equal(h.props().debugging, false)
  } finally { h.close() }
})

test('QA251-33 a stale breakpoint lookup cannot launch a trace after stop or source edit', async () => {
  for (const change of ['stop', 'source']) {
    let finish; const breakpoints = new Promise(resolve => { finish = resolve })
    const traces = []
    const h = debuggerHarness(async () => ({ to: 'contract' }), hash => traces.push(hash))
    h.api.getEditorBreakpoints = () => breakpoints
    try {
      await h.flush(() => h.props().requestDebug(null, debugHashA))
      assert.equal(h.instances.length, 1)
      await h.flush(() => change === 'stop' ? h.props().unloadRequested() : h.edit())
      await h.flush(() => finish([{ fileName: 'contracts/Old.sol', row: 1 }]))
      assert.deepEqual(traces, [], change)
      assert.equal(h.props().debugging, false, change)
      assert.deepEqual(h.instances[0].breakpoints, [], change)
    } finally { h.close() }
  }
})

// Exercise the real highlighter across its asynchronous file-open boundary.
// Debugger teardown calls currentSourceLocation(null) through SourceHighlighters.
function highlightFixture (initial = 'A.sol') {
  const SourceHighlighter = require('../src/app/editor/sourceHighlighter')
  let current = initial; let nextId = 0
  const markers = new Map(); const opens = []
  const dependencies = {
    editor: { addMarker: (position, file) => { const id = ++nextId; markers.set(id, { position, file }); return id }, removeMarker: id => markers.delete(id), scrollToLine: () => {} },
    config: {},
    compilersartefacts: {},
    filemanager: { currentFile: () => current, open: file => new Promise(resolve => opens.push(() => { current = file; resolve() })) }
  }
  return { highlighter: new SourceHighlighter({ get: key => ({ api: dependencies[key] }) }), markers, opens }
}
const highlightPosition = { start: { line: 2, column: 1 }, end: { line: 2, column: 5 } }

test('QA273 discarded source highlight cannot return after a pending file open', async () => {
  const { highlighter, markers, opens } = highlightFixture()
  const pending = highlighter.currentSourceLocationFromfileName(highlightPosition, 'B.sol')
  highlighter.currentSourceLocation(null)
  opens[0](); await pending
  assert.equal(markers.size, 0)
  assert.equal(highlighter.statementMarker, null)
  assert.equal(highlighter.fullLineMarker, null)
})
for (const reverse of [false, true]) {
  test(`QA273 latest source location owns markers across delayed opens, reverse=${reverse}`, async () => {
    const { highlighter, markers, opens } = highlightFixture()
    const first = highlighter.currentSourceLocationFromfileName(highlightPosition, 'B.sol')
    const nextPosition = { start: { line: 3, column: 0 }, end: { line: 4, column: 2 } }
    const second = highlighter.currentSourceLocationFromfileName(nextPosition, 'C.sol')
    if (reverse) { opens[1](); await second; opens[0](); await first } else { opens[0](); await first; opens[1](); await second }
    assert.deepEqual([...markers.values()], [{ position: nextPosition, file: 'C.sol' }])
    assert.equal(highlighter.source, 'C.sol')
    assert.deepEqual(highlighter.position, nextPosition)
  })
}
test('QA273 discarding a pending highlight does not remove a new same-file highlight', async () => {
  const { highlighter, markers, opens } = highlightFixture()
  const pending = highlighter.currentSourceLocationFromfileName(highlightPosition, 'B.sol')
  highlighter.currentSourceLocation(null)
  await highlighter.currentSourceLocationFromfileName(highlightPosition, 'A.sol')
  const ids = [...markers.keys()]; assert.equal(ids.length, 2)
  opens[0](); await pending
  assert.deepEqual([...markers.keys()], ids)
  assert.ok([...markers.values()].every(marker => marker.file === 'A.sol'))
  highlighter.currentSourceLocation(null)
  assert.equal(markers.size, 0)
})
