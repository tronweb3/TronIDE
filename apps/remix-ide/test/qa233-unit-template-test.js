/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')
const EventEmitter = require('node:events')
const { JSDOM } = require(require.resolve('jsdom', { paths: [path.dirname(require.resolve('nightwatch/package.json'))] }))
const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://qa.invalid' })
for (const key of ['window', 'document', 'Element', 'Node', 'HTMLElement', 'MutationObserver']) global[key] = dom.window[key]
function load (relative, stubs) {
  const filename = path.resolve(__dirname, '../src', relative)
  const source = fs.readFileSync(relative.endsWith('/test-tab.js') && process.env.TRONIDE_QA_UNIT_SOURCE ? process.env.TRONIDE_QA_UNIT_SOURCE : filename, 'utf8')
  const loaded = new Module(filename, module); loaded.filename = filename; loaded.paths = Module._nodeModulePaths(path.dirname(filename))
  const normal = loaded.require.bind(loaded)
  loaded.require = name => Object.hasOwn(stubs, name) ? stubs[name] : normal(name)
  loaded._compile(ts.transpileModule(source, { fileName: filename, compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText, filename)
  return loaded.exports
}
const helper = { removeMultipleSlashes: value => value.replace(/\/{2,}/g, '/'), removeTrailingSlashes: value => value.replace(/\/+$/, '') }
const TestTabLogic = load('app/tabs/testTab/testTab.js', { '../../../lib/helper.js': helper, '../../ui/modal-dialog-custom': {} })
const TestTab = load('app/tabs/test-tab.js', {
  '@remixproject/engine-web': { ViewPlugin: class { on () {} off () {} async call () {} } },
  '@remix-project/remix-solidity': {},
  '../ui/renderer': class {},
  '../ui/tooltip': () => {},
  './styles/test-tab-styles': {},
  './testTab/testTab': TestTabLogic,
  '../../lib/helper': helper
})
function fixture (state) {
  const provider = { type: 'workspace', exists: async () => state !== 'missing', isDirectory: async () => state === 'directory' }
  const fm = {
    exists: provider.exists,
    events: new EventEmitter(),
    fileProviderOf: () => provider,
    dirList: async () => [],
    readdir: async () => { if (state === 'file') throw new Error('Not a directory'); return {} }
  }
  const tab = new TestTab(fm, {}, {}, {}, { event: new EventEmitter(), isActive: () => true }, {})
  const root = tab.render(); document.body.replaceChildren(root)
  const generate = () => root.querySelector('[data-id="testTabGenerateTestFile"]')
  const create = () => root.querySelector('[data-id="testTabGenerateTestFolder"]')
  return { tab, root, fm, generate, create }
}
for (const state of ['missing', 'file', 'directory']) {
  test(`QA233 #5 actual Unit Testing template preserves ${state} directory controls on editor navigation`, async () => {
    const { tab, root, generate, create } = fixture(state)
    try {
      assert.equal(generate().disabled, true, 'unvalidated initial template cannot generate')
      await tab._workspaceRefreshPromise
      const expected = state !== 'directory'
      assert.equal(generate().disabled, expected)
      assert.equal(create().disabled, state !== 'missing')
      assert.equal(root.querySelector('#runTestsTabRunAction').disabled, true)
      if (state === 'file') assert.match(root.querySelector('#testDirectoryError').textContent, /Could not read this directory/)
      await tab._onCurrentFileChanged('contracts/A.sol')
      assert.equal(generate().disabled, expected, 'editor selection cannot override directory readiness')
      await tab._onNoFileSelected()
      assert.equal(generate().disabled, expected, 'closing the editor cannot override directory readiness')
      assert.equal(create().disabled, state !== 'missing')
    } finally { tab.onDeactivation(); root.remove() }
  })
}

test('QA233 #5 a new workspace refresh disables Generate before its delayed directory read', async () => {
  const { tab, root, fm, generate } = fixture('directory')
  try {
    await tab._workspaceRefreshPromise
    assert.equal(generate().disabled, false)
    let finish
    const read = new Promise(resolve => { finish = resolve })
    fm.readdir = () => read
    const pending = tab.updateForNewCurrent()
    try {
      assert.equal(generate().disabled, true, 'old valid scope cannot authorize the new pending scope')
    } finally { finish({}); await pending }
    assert.equal(generate().disabled, false, 'fresh valid directory restores Generate')
  } finally { tab.onDeactivation(); root.remove() }
})
test('QA233 #5 stat failure stays invalid through navigation until an explicit successful recheck', async () => {
  const { tab, root, fm, generate } = fixture('directory')
  const exists = fm.exists
  try {
    await tab._workspaceRefreshPromise
    assert.equal(generate().disabled, false)
    fm.exists = async () => { throw new Error('synthetic stat denied') }
    assert.equal(await tab.handleTestDirInput({}), false)
    assert.equal(generate().disabled, true)
    fm.exists = exists
    await tab._onCurrentFileChanged('contracts/A.sol')
    assert.equal(generate().disabled, true, 'navigation cannot erase an invalid directory state')
    assert.equal(await tab.handleEnter(), true)
    assert.equal(generate().disabled, false)
  } finally { fm.exists = exists; tab.onDeactivation(); root.remove() }
})

test('QA233 #5 an existing file stat cannot authorize Generate even after a read error', async () => {
  const { tab, root, generate } = fixture('file')
  try {
    await tab._workspaceRefreshPromise
    assert.equal(await tab.handleTestDirInput({}), false)
    assert.equal(generate().disabled, true, 'a file exists but is not a test directory')
    assert.equal(root.querySelector('#testDirectoryError').textContent, 'Choose a directory, not a file.')
  } finally { tab.onDeactivation(); root.remove() }
})
