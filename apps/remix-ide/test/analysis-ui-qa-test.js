/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')
const { JSDOM } = require(require.resolve('jsdom', { paths: [path.dirname(require.resolve('nightwatch/package.json'))] }))
const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://qa.invalid/' })
for (const key of ['window', 'document', 'navigator', 'Element', 'Node', 'HTMLElement', 'MutationObserver']) global[key] = dom.window[key]
const { html: yo, i18nText } = require('../../../libs/remix-ui/i18n/dom')
function method (file, name, bindings = {}) {
  const source = ts.createSourceFile(file, fs.readFileSync(path.join(__dirname, '../src/app', file), 'utf8'), ts.ScriptTarget.Latest, true)
  let body
  function visit (node) {
    if (ts.isMethodDeclaration(node) && node.name.getText(source) === name) body = node.getText(source)
    ts.forEachChild(node, visit)
  }
  visit(source); assert.ok(body, name)
  return vm.runInNewContext(`({${body}}).${name}`, { yo, i18nText, document, ...bindings })
}
const terminalFile = 'panels/terminal.js'
const render = method(terminalFile, '_blocksRenderer', {
  type: require('component-type'),
  javascriptserialize: require('javascript-serialize'),
  jsbeautify: require('js-beautify'),
  createPreWrappedTextNode: text => { const node = document.createElement('span'); node.textContent = text; return node }
})
for (const args of [[null, 'after-null', 123456], ['start', null, 123456, 'end'], ['start', 123456, null], [undefined, 'after-undefined', 123456]]) {
  test(`terminal preserves visible argument order with ${JSON.stringify(args)}`, () => {
    let node
    render('log')(args, {}, value => { node = value })
    assert.match(node.textContent, /123456/)
    if (args.includes(null)) assert.match(node.textContent, /null/)
    const strings = args.filter(value => typeof value === 'string')
    for (const text of strings) assert.equal(node.textContent.split(text).length - 1, 1)
  })
}

test('terminal message roots use explicit origin without mutating the active workspace', () => {
  const target = { _activeWorkspace: 'B', _commands: {}, commands: {}, data: { activeFilters: { commands: {} } }, _INDEX: { allMain: [], all: [], commands: {}, commandsMain: {} }, registerFilter: () => {}, _appendItem: () => {} }
  target._scopeCommands = method(terminalFile, '_scopeCommands', { blockify: value => value })
  const register = method(terminalFile, 'registerCommand', { blockify: value => value })
  register.call(target, 'log', (_args, _scoped, append) => append('rendered'), { activate: true })
  method(terminalFile, '_scriptRunnerMessage').call(target, 'log', { data: ['late'], workspace: 'A' })
  target.commands.log('current')
  assert.deepEqual(target._INDEX.allMain.map(item => item.workspace), ['A', 'B'])
  assert.equal(target._activeWorkspace, 'B')
})

function unitTab () {
  document.body.innerHTML = '<button id="runTestsTabStopAction"></button><span id="runTestsTabStopActionLabel"></span><button id="runTestsTabRunAction"></button>'
  const target = {
    testsOutput: document.createElement('div'),
    resultStatistics: document.createElement('span'),
    testSuites: [],
    updateRunProgress: () => {},
    discardHighlight: () => {},
    highlightLocation: () => {},
    createResultLabel: () => document.createElement('span'),
    stopRunProgressTimer: () => {},
    testsExecutionStopped: {},
    testsExecutionStoppedError: {},
    data: { selectedTests: [] },
    readyTestsNumber: 0,
    runningTestsNumber: 1
  }
  for (const name of ['cleanFileName', 'setHeader', 'testCallback', 'updateFinalResult']) target[name] = method('tabs/test-tab.js', name, { css: {} })
  return target
}

test('empty Solidity suite reports no tests, never all-tests-passed', () => {
  const tab = unitTab()
  tab.testCallback({ type: 'contract', value: 'Empty', filename: 'zero_test.sol' })
  tab.updateFinalResult(null, { totalTime: 0, totalPassing: 0, totalFailing: 0, errors: [] }, 'zero_test.sol')
  assert.match(tab.testsOutput.textContent, /No tests found/)
  assert.doesNotMatch(tab.testsOutput.textContent, /PASS/)
  assert.equal(tab.testsOutput.querySelector('[title="All contract tests passed"]'), null)
})

test('empty and passing suites in one file keep independent result labels', () => {
  const tab = unitTab()
  tab.testCallback({ type: 'contract', value: 'Empty', filename: 'mixed_test.sol' })
  tab.testCallback({ type: 'contract', value: 'Passing', filename: 'mixed_test.sol' })
  tab.testCallback({ type: 'testPass', value: 'actual test' })
  tab.updateFinalResult(null, { totalTime: 0.01, totalPassing: 1, totalFailing: 0, errors: [] }, 'mixed_test.sol')
  assert.match(tab.testsOutput.querySelector('#' + tab.cleanFileName('mixed_test.sol', 'Empty')).textContent, /No tests found/)
  assert.match(tab.testsOutput.querySelector('#' + tab.cleanFileName('mixed_test.sol', 'Passing')).textContent, /PASS/)
})

test('terminal object search matches rendered content when the argument filter cannot', () => {
  const journal = { nodes: [], get innerHTML () { return '' }, set innerHTML (_) { this.nodes = [] }, appendChild (node) { this.nodes.push(...node.childNodes) } }
  const fragment = () => ({ childNodes: [], appendChild (node) { this.childNodes.push(node) } })
  const target = {
    data: { activeFilters: { input: '', commands: { log: true } }, filterFns: { log: () => false } },
    _INDEX: { commandsMain: {} },
    _view: { journal },
    _itemInActiveWorkspace: item => item.workspace === 'A',
    _JOURNAL: [{ cmd: 'log', args: [{ transactionHash: 'a'.repeat(64) }], workspace: 'A', el: { textContent: '{ "transactionHash": "' + 'a'.repeat(64) + '" }' } }]
  }
  const update = method(terminalFile, 'updateJournal', { document: { createDocumentFragment: fragment }, matchesSearch: (args, query) => args.some(arg => String(arg).includes(query)) })
  update.call(target, { type: 'search', value: 'a'.repeat(64) })
  assert.equal(journal.nodes.length, 1)
  assert.match(journal.nodes[0].textContent, /aaaa/)
  update.call(target, { type: 'search', value: 'missing' })
  assert.match(journal.nodes[0].textContent, /No matching/)
})

test('remix.execute keeps the originating workspace across delayed provider reads', () => {
  const seen = []
  let finishRead
  const terminal = { _activeWorkspace: 'A', _commands: {}, commands: {}, data: { activeFilters: { commands: {} } }, _INDEX: { allMain: [], all: [], commands: {}, commandsMain: {} }, _appendItem: () => {} }
  terminal._scopeCommands = method(terminalFile, '_scopeCommands', { blockify: value => value })
  method(terminalFile, 'registerCommand', { blockify: value => value }).call(terminal, 'script', (args) => seen.push({ source: args[0], workspace: terminal._INDEX.allMain.at(-1).workspace }), {})
  const api = { _components: { terminal }, _deps: { fileManager: { fileProviderOf: () => ({ get: (_file, callback) => { finishRead = callback } }) } } }
  const execute = method('../lib/cmdInterpreterAPI.js', 'execute')
  execute.call(api, 'normal.js')
  finishRead(null, 'console.log("normal")')
  execute.call(api, 'late.js')
  terminal._activeWorkspace = 'B'
  finishRead(null, 'console.log("late")')
  assert.deepEqual(seen, [{ source: 'console.log("normal")', workspace: 'A' }, { source: 'console.log("late")', workspace: 'A' }])
  assert.equal(terminal._activeWorkspace, 'B')
})

test('terminal shell honors its command origin rather than the late active workspace', async () => {
  const calls = []
  const target = { _activeWorkspace: 'B', _opts: { appManager: { activatePlugin: async () => {} } }, call: async (...args) => { calls.push(args); return 'result' } }
  const shell = method(terminalFile, '_shell', { isTerminalGitCommand: () => false })
  let completed = false
  await shell.call(target, 'Promise.resolve("result")', { html: () => {} }, () => { completed = true }, 'A')
  assert.equal(calls.find(call => call[0] === 'scriptRunner')[4], 'A')
  assert.equal(completed, true)
})

test('cold concurrent terminal commands share activation but execute independently in their own workspace', async () => {
  let release
  let active = false
  let activationCalls = 0
  const executions = []
  const completed = []
  const pending = new Promise(resolve => { release = resolve })
  const target = {
    _activeWorkspace: 'later',
    _opts: {
      appManager: {
        activatePlugin: async name => {
          assert.equal(name, 'scriptRunner')
          activationCalls++
          await pending
          active = true
        }
      }
    },
    call: async (plugin, method, ...args) => {
      assert.equal(plugin, 'scriptRunner', 'activation must await the host lifecycle, not a shorter RPC queue timeout')
      assert.equal(active, true, 'execution must wait for the one cold activation')
      executions.push(args)
      return args[0]
    }
  }
  const shell = method(terminalFile, '_shell', { isTerminalGitCommand: () => false })
  const first = shell.call(target, 'first', { html: () => {} }, error => completed.push(error), 'A')
  const second = shell.call(target, 'second', { html: () => {} }, error => completed.push(error), 'B')
  await Promise.resolve()
  assert.equal(activationCalls, 1)
  assert.equal(executions.length, 0)
  release()
  await Promise.all([first, second])
  assert.deepEqual(executions, [['first', undefined, 'A'], ['second', undefined, 'B']])
  assert.deepEqual(completed, [undefined, undefined])
})

test('shared terminal activation failure reaches each command and allows the next command to retry', async () => {
  let rejectActivation
  let activationCalls = 0
  const errors = []
  const executions = []
  const failedActivation = new Promise((resolve, reject) => { rejectActivation = reject })
  const target = {
    _opts: {
      appManager: {
        activatePlugin: async name => {
          assert.equal(name, 'scriptRunner')
          activationCalls++
          if (activationCalls === 1) await failedActivation
        }
      }
    },
    call: async (plugin, method, ...args) => {
      assert.equal(plugin, 'scriptRunner', 'activation must await real connector cleanup before retry')
      executions.push(args)
      return 'normal after recovery'
    }
  }
  const shell = method(terminalFile, '_shell', { isTerminalGitCommand: () => false })
  const first = shell.call(target, 'first', { html: () => {} }, error => errors.push(error), 'A')
  const second = shell.call(target, 'second', { html: () => {} }, error => errors.push(error), 'B')
  await Promise.resolve()
  assert.equal(activationCalls, 1)
  rejectActivation(new Error('activation unavailable'))
  await Promise.all([first, second])
  assert.deepEqual(errors, ['activation unavailable', 'activation unavailable'])
  assert.equal(executions.length, 0)
  await shell.call(target, 'third', { html: () => {} }, error => errors.push(error), 'C')
  assert.equal(activationCalls, 2)
  assert.deepEqual(executions, [['third', undefined, 'C']])
  assert.equal(errors[2], undefined)
})

test('analysis source position is a native action and does not double-trigger its card', () => {
  const Module = require('node:module')
  const React = require('react')
  const ReactDOM = require('react-dom')
  const file = path.resolve(__dirname, '../../../libs/remix-ui/static-analyser/src/lib/ErrorRenderer.tsx')
  const output = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true } }).outputText
  const loaded = new Module(file, module)
  loaded.filename = file; loaded.paths = Module._nodeModulePaths(path.dirname(file))
  const normalRequire = loaded.require.bind(loaded)
  loaded.require = key => key === '../../../i18n/react' ? { I18nText: ({ message }) => message } : normalRequire(key)
  loaded._compile(output, file)
  const calls = []
  const element = document.createElement('div')
  document.body.append(element)
  const opt = { name: 'Transaction origin', type: 'warning', location: { start: { line: 2, column: 81 }, end: { line: 2, column: 90 } }, fileName: 'Risk.sol', locationString: '3:81:', item: { warning: 'Risk warning', more: 'https://example.invalid/docs' } }
  const click = node => { const event = new window.MouseEvent('click', { bubbles: true, cancelable: true }); event.preventDefault(); node.dispatchEvent(event) }
  try {
    ReactDOM.render(React.createElement(loaded.exports.default, { message: 'Risk.sol:3:81:', opt, editor: { call: (...args) => calls.push(args) } }), element)
    click(element.querySelector('.h6'))
    assert.equal(calls.length, 2, 'whole-card pointer control discards then highlights once')
    calls.length = 0
    const button = element.querySelector('button')
    assert.ok(button, 'source position needs a native keyboard-operable action')
    assert.equal(button.type, 'button')
    assert.equal(button.querySelector('a,button'), null)
    click(button)
    assert.deepEqual(calls, [['editor', 'discardHighlight'], ['editor', 'highlight', opt.location, 'Risk.sol']])
    calls.length = 0
    click(element.querySelector('a'))
    assert.equal(calls.length, 0, 'documentation link does not also jump source')
  } finally {
    ReactDOM.unmountComponentAtNode(element)
    element.remove()
  }
})
