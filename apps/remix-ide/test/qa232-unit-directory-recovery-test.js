/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')
const { JSDOM } = require(require.resolve('jsdom', { paths: [path.dirname(require.resolve('nightwatch/package.json'))] }))
const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://qa.invalid' })
for (const key of ['window', 'document', 'Element', 'Node', 'HTMLElement', 'MutationObserver']) global[key] = dom.window[key]
function load () {
  const filename = path.resolve(__dirname, '../src/app/tabs/test-tab.js')
  const stubs = {
    '@remixproject/engine-web': { ViewPlugin: class { on () {} off () {} async call () {} } },
    '@remix-project/remix-solidity': {},
    '../ui/renderer': class {},
    '../ui/tooltip': () => {},
    './styles/test-tab-styles': {},
    './testTab/testTab': class {
      setCurrentPath (path) { this.currentPath = path }
      async dirList () { throw new Error('EACCES suggestions') }
      async getTests (cb) { return cb(null, []) }
      async pathExists () { return false }
    },
    '../../lib/helper': { removeMultipleSlashes: value => value.replace(/\/{2,}/g, '/'), removeTrailingSlashes: value => value.replace(/\/+$/, '') }
  }
  const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText
  const m = new Module(filename, module); m.filename = filename; m.paths = Module._nodeModulePaths(path.dirname(filename))
  const normal = m.require.bind(m)
  m.require = name => Object.hasOwn(stubs, name) ? stubs[name] : normal(name)
  m._compile(compiled, filename)
  return m.exports
}
const TestTab = load()
function mounted ({ suggestionsFail = false, readFailure = '', files = ['tests/current_test.sol'], exists = true } = {}) {
  const fm = { exists: async () => exists, events: { on () {}, removeListener () {} } }
  const tab = new TestTab(fm, {}, {}, {}, { event: { on () {} }, isActive: () => true }, {})
  tab._viewReady = true
  tab._view.el = document.createElement('div'); document.body.replaceChildren(tab._view.el)
  for (const [name, tag] of Object.entries({ inputPath: 'input', uiPathList: 'datalist', createTestFolder: 'button', directoryError: 'div', testsOutput: 'div', resultStatistics: 'span', testsExecutionStopped: 'div', testsExecutionStoppedError: 'div' })) {
    tab[name] = document.createElement(tag); tab._view.el.appendChild(tab[name])
  }
  tab.inputPath.value = 'old-tests'
  tab.testTabLogic = {
    currentPath: 'old-tests',
    setCurrentPath (value) { this.currentPath = value },
    dirList: async () => { if (suggestionsFail) throw new Error('EACCES suggestions'); return ['tests'] },
    pathExists: async () => exists,
    getTests: async cb => {
      if (readFailure === 'reject') throw new Error('EACCES contents')
      if (readFailure) return cb('Symbolic links are not allowed in the shared folder.')
      return cb(null, files)
    }
  }
  tab.data.allTests = ['old-tests/old_test.sol']; tab.data.selectedTests = [...tab.data.allTests]
  tab._testDirectoryValid = true
  tab._view.el.append(tab.updateGenerateFileAction(), tab.updateRunAction(), tab.updateTestFileList(tab.data.allTests))
  tab.testsOutput.textContent = 'old results'
  return tab
}
function safeError (tab) {
  assert.deepEqual(tab.data.allTests, [])
  assert.deepEqual(tab.data.selectedTests, [])
  assert.doesNotMatch(tab.testFilesListElement.textContent, /old_test/)
  assert.equal(tab.runActionElement.disabled, true)
  assert.equal(tab.generateFileActionElement.disabled, true)
  assert.equal(tab.createTestFolder.disabled, true)
  assert.match(tab.directoryError.textContent, /Could not read this directory/)
}
for (const readFailure of ['callback', 'reject']) {
  test(`QA251 #42 active-file refresh handles ${readFailure} failure and later recovery`, async () => {
    const tab = mounted({ readFailure })
    await tab.updateForActiveFile('tests/current_test.sol')
    safeError(tab)
    tab.testTabLogic.getTests = async callback => callback(null, ['tests/recovered_test.sol'])
    await tab.updateForActiveFile('tests/recovered_test.sol')
    assert.deepEqual(tab.data.allTests, ['tests/recovered_test.sol'])
    assert.deepEqual(tab.data.selectedTests, ['tests/recovered_test.sol'])
    assert.equal(tab.runActionElement.disabled, false)
  })
}
test('QA232 II-7 U1: unavailable suggestions cannot retain the previous workspace scope', async () => {
  const tab = mounted({ suggestionsFail: true })
  await tab.requestWorkspaceRefresh()
  assert.deepEqual(tab.data.allTests, ['tests/current_test.sol'])
  assert.equal(tab.testsOutput.textContent, '')
  assert.equal(tab.runActionElement.disabled, false)
  assert.equal(tab.generateFileActionElement.disabled, false)
  assert.equal(tab.directoryError.textContent, '')
})
for (const readFailure of ['callback', 'reject']) {
  test(`QA232 II-7 U2: ${readFailure} read error replaces stale tests and controls`, async () => {
    const tab = mounted({ suggestionsFail: true, readFailure })
    await tab.requestWorkspaceRefresh()
    safeError(tab)
    assert.equal(tab.testsOutput.textContent, '')
  })
}
test('QA232 II-7 U3: successful directory stat cannot erase a content-read error', async () => {
  const tab = mounted({ readFailure: 'callback' })
  await tab.requestWorkspaceRefresh()
  safeError(tab)
})
for (const exists of [false, true]) {
  test(`QA232 II-7 U4: healthy empty directory controls remain correct, exists=${exists}`, async () => {
    const tab = mounted({ files: [], exists })
    await tab.requestWorkspaceRefresh()
    assert.deepEqual(tab.data.allTests, [])
    assert.equal(tab.createTestFolder.disabled, exists)
    assert.equal(tab.generateFileActionElement.disabled, !exists)
    assert.equal(tab.runActionElement.disabled, true)
    assert.equal(tab.directoryError.textContent, '')
  })
}
test('QA232 II-7 U5: stale suggestion rejection settles without disturbing current options', async () => {
  const tab = mounted()
  let rejectOld
  tab.testTabLogic.dirList = path => path === 'old' ? new Promise((resolve, reject) => { rejectOld = reject }) : Promise.resolve(['current'])
  const old = tab.updateDirList('old')
  // Attach promptly so a broken implementation does not create an accidental
  // test-runner unhandled-rejection instead of the explicit expectation below.
  const settled = old.then(() => null, error => error)
  await tab.updateDirList('current')
  rejectOld(new Error('late EACCES'))
  assert.equal(await settled, null)
  assert.deepEqual([...tab.uiPathList.options].map(o => o.textContent), ['current'])
})
test('QA232 II-7 U6: current-directory Enter recovers after content access is restored', async () => {
  const tab = mounted({ readFailure: 'callback' })
  await tab.requestWorkspaceRefresh()
  safeError(tab)
  tab.testTabLogic.getTests = async cb => cb(null, ['tests/recovered_test.sol'])
  await tab.handleEnter()
  assert.deepEqual(tab.data.allTests, ['tests/recovered_test.sol'])
  assert.equal(tab.directoryError.textContent, '')
  assert.equal(tab.generateFileActionElement.disabled, false)
  assert.equal(tab.runActionElement.disabled, false)
})

test('QA232 II-7 U7: render and empty-input optional suggestions settle without unhandled rejection', async () => {
  const fm = { exists: async () => false, events: { on () {}, removeListener () {} } }
  const tab = new TestTab(fm, {}, {}, {}, { event: { on () {} }, isActive: () => true }, {})
  document.body.replaceChildren(tab.render())
  await tab._workspaceRefreshPromise
  assert.deepEqual(tab.data.allTests, [])
  assert.equal(tab.createTestFolder.disabled, false)
  tab.inputPath.value = ''
  await tab.handleTestDirInput({})
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(tab.createTestFolder.disabled, true)
  assert.equal(tab.generateFileActionElement.disabled, true)
})
for (const readFailure of ['callback', 'reject']) {
  test(`QA232 II-7 U8: Enter cannot authorize sample generation after ${readFailure} read failure`, async () => {
    const tab = mounted({ readFailure })
    tab.inputPath.value = 'tests'
    assert.equal(await tab.handleEnter(), false)
    safeError(tab)
  })
}
for (const lateFailure of ['callback', 'reject']) {
  test(`QA232 II-7 U9: stale ${lateFailure} content error cannot clear the new workspace`, async () => {
    const tab = mounted()
    let finish
    tab.testTabLogic.getTests = cb => new Promise((resolve, reject) => {
      finish = () => { if (lateFailure === 'reject') reject(new Error('old EACCES')); else { cb('old EACCES'); resolve() } }
    })
    const old = tab.updateForNewCurrent()
    tab.testTabLogic.getTests = async cb => cb(null, ['tests/new_workspace_test.sol'])
    await tab.updateForNewCurrent()
    finish(); await old
    assert.deepEqual(tab.data.allTests, ['tests/new_workspace_test.sol'])
    assert.equal(tab.directoryError.textContent, '')
    assert.equal(tab.runActionElement.disabled, false)
    assert.equal(tab.generateFileActionElement.disabled, false)
  })
}
