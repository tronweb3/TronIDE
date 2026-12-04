/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')
const { JSDOM } = require(require.resolve('jsdom', { paths: [path.dirname(require.resolve('nightwatch/package.json'))] }))
const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://qa.invalid/' })
for (const key of ['window', 'document', 'Element', 'Node', 'HTMLElement', 'MutationObserver']) global[key] = dom.window[key]

// Run the actual UI module and locale-aware DOM renderer. Only host/plugin
// services are replaced; no copied header, finalization or click logic.
const filename = path.resolve(__dirname, '../src/app/tabs/test-tab.js')
const loaded = new Module(filename, module)
loaded.filename = filename
loaded.paths = Module._nodeModulePaths(path.dirname(filename))
const normalRequire = loaded.require.bind(loaded)
const stubs = {
  '@remixproject/engine-web': { ViewPlugin: class {} },
  '@remix-project/remix-solidity': {},
  '../../lib/helper': {},
  '../ui/tooltip': () => {},
  '../ui/renderer': class {},
  './styles/test-tab-styles': {},
  './testTab/testTab': class {}
}
loaded.require = name => Object.hasOwn(stubs, name) ? stubs[name] : normalRequire(name)
loaded._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { fileName: filename, compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText, filename)
const TestTab = loaded.exports
const root = 'tests/a_test.sol'
const dependency = 'tests/z_other_test.sol'
function fixture () {
  const tab = Object.create(TestTab.prototype)
  Object.assign(tab, {
    updateRunProgress: () => {},
    createResultLabel: () => document.createElement('span'),
    testsOutput: document.createElement('div'),
    resultStatistics: document.createElement('span'),
    readyTestsNumber: 0,
    runningTestsNumber: 100
  })
  document.body.replaceChildren(tab.testsOutput, tab.resultStatistics)
  return tab
}
function suite (tab, file, name, fails, sources) {
  tab.testCallback({ type: 'contract', value: name, filename: file }, sources)
  tab.testCallback({ type: fails ? 'testFailure' : 'testPass', context: name, value: 'Check', filename: file, errMsg: file, location: '0:1:0' }, sources)
}
function finish (tab, errors = [], file = root) {
  tab.updateFinalResult(null, { totalPassing: 2 - errors.length, totalFailing: errors.length, totalTime: 1, errors }, file)
}
const headers = tab => [...tab.testsOutput.querySelectorAll('[data-id="testTabSolidityUnitTestsOutputheader"]')]
function verifyHeader (header, name, file, fails) {
  assert.ok(header.textContent.includes(`${name} (${file})`), header.textContent)
  assert.match(header.textContent, fails ? /FAIL/ : /PASS/)
  assert.doesNotMatch(header.textContent, fails ? /PASS/ : /FAIL/)
}

for (const sameName of [false, true]) {
  for (const rootFails of [false, true]) {
    test(`final headers preserve each source (${sameName ? 'same' : 'distinct'} names, failure in ${rootFails ? 'root' : 'dependency'})`, () => {
      const tab = fixture(); const name = sameName ? 'Same' : 'RootTest'
      suite(tab, root, name, rootFails); suite(tab, dependency, 'Same', !rootFails)
      finish(tab, [{ context: rootFails ? name : 'Same', filename: rootFails ? root : dependency }])
      verifyHeader(headers(tab)[0], name, root, rootFails)
      verifyHeader(headers(tab)[1], 'Same', dependency, !rootFails)
    })
  }
}

test('same-name failures from two sources retain separate FAIL headers', () => {
  const tab = fixture()
  suite(tab, root, 'Same', true); suite(tab, dependency, 'Same', true)
  finish(tab, [{ context: 'Same', filename: root }, { context: 'Same', filename: dependency }])
  verifyHeader(headers(tab)[0], 'Same', root, true)
  verifyHeader(headers(tab)[1], 'Same', dependency, true)
})

test('finishing the next selected file cannot change a completed failure', () => {
  const tab = fixture()
  suite(tab, root, 'Same', true); finish(tab, [{ context: 'Same', filename: root }])
  const first = headers(tab)[0]; const before = first.outerHTML
  suite(tab, dependency, 'Same', false); finish(tab, [], dependency)
  assert.equal(first.outerHTML, before)
  verifyHeader(headers(tab)[1], 'Same', dependency, false)
})

test('a dependency selected again finalizes its new header rather than the prior occurrence', () => {
  const tab = fixture()
  suite(tab, root, 'RootTest', false); suite(tab, dependency, 'Same', true)
  finish(tab, [{ context: 'Same', filename: dependency }])
  const previous = headers(tab)[1]; const before = previous.outerHTML
  suite(tab, dependency, 'Same', false); finish(tab, [], dependency)
  assert.equal(previous.outerHTML, before)
  verifyHeader(headers(tab)[2], 'Same', dependency, false)
  assert.equal(new Set(headers(tab).map(node => node.id)).size, 3)
})

test('legacy one-file final errors without filename remain compatible', () => {
  const tab = fixture()
  suite(tab, root, 'Same', true); finish(tab, [{ context: 'Same' }])
  verifyHeader(headers(tab)[0], 'Same', root, true)
})

test('failure click keeps the event source after final headers render another suite', async () => {
  const tab = fixture(); const calls = []
  tab.offsetToLineColumnConverter = { offsetToLineColumnWithContent: (_location, _id, content) => { assert.equal(content, 'root snapshot'); return { start: { line: 0, column: 0 }, end: { line: 0, column: 1 } } } }
  tab.call = async (...args) => { calls.push(args) }
  suite(tab, root, 'RootTest', true, { [root]: { content: 'root snapshot' } })
  suite(tab, dependency, 'Same', false)
  finish(tab, [{ context: 'RootTest', filename: root }])
  tab.testsOutput.querySelector('[role="button"]').click()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls.find(call => call[1] === 'highlight')[3], root)
})
