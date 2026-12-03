/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')
const { JSDOM } = require(require.resolve('jsdom', { paths: [path.dirname(require.resolve('nightwatch/package.json'))] }))
const dom = new JSDOM('<html><body></body></html>', { url: 'https://qa.invalid/' })
for (const key of ['window', 'document', 'navigator', 'Element', 'Node', 'HTMLElement', 'MutationObserver']) Object.defineProperty(global, key, { configurable: true, writable: true, value: dom.window[key] })
const React = require('react')
const ReactDOM = require('react-dom')
const { act } = require('react-dom/test-utils')
const { Engine } = require('@remixproject/engine')
const lodash = require('lodash')
const panelDirectory = path.resolve(__dirname, '../../../libs/remix-ui/static-analyser/src/lib')
const loadedModules = new Map()
const stubs = {
  '@remixproject/engine-web': { ViewPlugin: class {} },
  '../ui/renderer': class {},
  '../../lib/events': class {},
  '@remix-project/remix-lib': { util: { groupBy: lodash.groupBy } },
  '@remix-project/remix-analyzer': {
    CodeAnalysis: class {
      modules () { return [class { constructor () { this.name = 'Fixture'; this.category = { id: 'SEC', displayName: 'Security' } } }] }
      run (_data, _categories, callback) { callback([]) }
    }
  },
  '@remix-ui/tree-view': { TreeView: ({ children }) => React.createElement('div', null, children), TreeViewItem: ({ children, label }) => React.createElement('div', null, label, children) },
  '@remix-ui/checkbox': { RemixUiCheckbox: ({ label, id, checked, onChange, onClick }) => React.createElement('label', null, React.createElement('input', { id, type: 'checkbox', checked, onChange, onClick }), label) },
  'react-bootstrap': { OverlayTrigger: ({ children }) => children, Tooltip: ({ children }) => React.createElement('span', null, children) }
}
function load (filename) {
  if (loadedModules.has(filename)) return loadedModules.get(filename).exports
  const loaded = new Module(filename, module)
  loaded.filename = filename
  loaded.paths = Module._nodeModulePaths(path.dirname(filename))
  loadedModules.set(filename, loaded)
  const normalRequire = loaded.require.bind(loaded)
  loaded.require = name => {
    if (Object.prototype.hasOwnProperty.call(stubs, name)) return stubs[name]
    if (name.startsWith('.')) {
      const base = path.resolve(path.dirname(filename), name)
      for (const extension of ['.ts', '.tsx']) if (base.startsWith(path.resolve(panelDirectory, '../../..')) && fs.existsSync(base + extension)) return load(base + extension)
    }
    return normalRequire(name)
  }
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { fileName: filename, compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true } }).outputText, filename)
  return loaded.exports
}
const { RemixUiStaticAnalyser } = load(path.join(panelDirectory, 'remix-ui-static-analyser.tsx'))
const AnalysisTab = load(path.resolve(__dirname, '../src/app/tabs/analysis-tab.js'))

// Actual React panel, reducer, subscription action and engine event replay.
// Only the host's artifact/file RPCs, analyzer output and cosmetic controls are
// fixtures; browser evidence separately exercises the real compiler/analyzer.
function host (deferReads = false) {
  const engine = new Engine()
  engine.events.analysis = {}
  const source = { target: 'Clean.sol', sources: { 'Clean.sol': { content: 'contract Clean {}' } } }
  const data = { sources: { 'Clean.sol': {} } }
  const artifact = { getSourceCode: () => source, getData: () => data, languageversion: '0.8.20' }
  const state = { current: 'Clean.sol', content: source.sources['Clean.sol'].content, artifact, deferReads }
  engine.eventMemory = {
    solidity: { compilationFinished: ['Clean.sol', source, '0.8.20', data] },
    fileManager: { currentFileChanged: ['Clean.sol'], noFileSelected: [{ reason: 'navigation' }] },
    filePanel: { setWorkspace: [{ name: 'default_workspace', isLocalhost: false }] }
  }
  const calls = []
  const pendingReads = []
  const pendingCurrent = []
  let releaseArtifact
  const pendingArtifact = deferReads ? new Promise(resolve => { releaseArtifact = resolve }) : null
  const analysisModule = {
    readCompilationSource: AnalysisTab.prototype.readCompilationSource,
    on: (emitter, event, callback) => engine.addListener('analysis', emitter, event, callback),
    off: (emitter, event) => engine.removeListener('analysis', emitter, event),
    call: async (name, method, ...args) => {
      calls.push([name, method, ...args])
      if (name === 'compilerArtefacts') return pendingArtifact || state.artifact
      if (name === 'fileManager' && method === 'getCurrentFile') return deferReads ? new Promise(resolve => pendingCurrent.push(() => resolve(state.current))) : state.current
      if (name === 'fileManager' && method === 'readFile') {
        const content = state.content
        return state.deferReads ? new Promise(resolve => pendingReads.push(() => resolve(content))) : content
      }
      return undefined
    }
  }
  return { state, source, data, calls, engine, pendingReads, pendingCurrent, releaseArtifact: () => releaseArtifact(state.artifact), props: { analysisModule, registry: { get: () => null }, event: { trigger () {} } } }
}
async function render (fixture) {
  const root = document.createElement('div'); document.body.appendChild(root)
  ReactDOM.render(React.createElement(RemixUiStaticAnalyser, fixture.props), root)
  await new Promise(resolve => setImmediate(resolve))
  await new Promise(resolve => setImmediate(resolve))
  return root
}
async function dispose (root) { await act(async () => ReactDOM.unmountComponentAtNode(root)); root.remove() }
const runButton = root => root.querySelector('#staticanalysisButton button')
const runStatus = root => root.querySelector('[data-id="staticAnalysisRunStatus"]')?.textContent || ''
const compile = fixture => fixture.engine.broadcast('solidity', 'compilationFinished', 'Clean.sol', fixture.source, '0.8.20', fixture.data)
async function drainReads (fixture) {
  // Drain actual promise completions and passive-effect tasks, not elapsed-time
  // sleeps. Keep resolution unbatched: wrapping the entire race in act would
  // remove the legacy-root effect interleaving seen on first panel activation.
  for (let turn = 0; turn < 8; turn++) {
    await new Promise(resolve => setImmediate(resolve))
    fixture.pendingReads.splice(0).forEach(resolve => resolve())
  }
  await act(async () => {})
  assert.equal(fixture.pendingReads.length, 0, 'all requested source reads completed')
}

test('lazy analysis accepts an unchanged compiled source after remembered startup events', async () => {
  const fixture = host()
  const root = await render(fixture)
  try {
    await act(async () => {})
    assert.equal(runButton(root).disabled, false)
    assert.match(runStatus(root), /completed/)
  } finally { await dispose(root) }
})

test('a late artifact hydration does not cancel validation of the same current compilation', async () => {
  const fixture = host(true)
  const root = await render(fixture)
  try {
    fixture.releaseArtifact()
    await act(async () => {})
    assert.ok(fixture.pendingReads.length, 'artifact hydration starts real source validation')
    fixture.pendingReads.splice(0).forEach(resolve => resolve())
    fixture.pendingCurrent.splice(0).forEach(resolve => resolve())
    await drainReads(fixture)
    assert.equal(runButton(root).disabled, false)
    assert.match(runStatus(root), /completed/)
  } finally { await dispose(root) }
})

const invalidations = [
  ['workspace switch, even with the same filename and bytes', fixture => {
    fixture.state.artifact = null
    fixture.engine.broadcast('filePanel', 'setWorkspace', { name: 'other_workspace', isLocalhost: false })
  }],
  ['failed compilation', fixture => {
    fixture.state.artifact = null
    fixture.engine.broadcast('solidity', 'compilationFailed', 'Clean.sol')
  }],
  ['current-file change', fixture => {
    fixture.state.current = 'Other.sol'
    fixture.engine.broadcast('fileManager', 'currentFileChanged', 'Other.sol')
  }],
  ['changed source bytes', fixture => {
    fixture.state.content = 'contract Changed {}'
    fixture.engine.broadcast('editor', 'contentChanged')
  }]
]
for (const [label, invalidate] of invalidations) {
  test(`late successful source reads cannot restore results after ${label}`, async () => {
    const fixture = host()
    const root = await render(fixture)
    try {
      await act(async () => {})
      assert.equal(runButton(root).disabled, false)
      fixture.state.deferReads = true
      await act(async () => { compile(fixture) })
      assert.ok(fixture.pendingReads.length, 'new compilation is awaiting source verification')
      const oldReads = fixture.pendingReads.splice(0)
      await act(async () => { invalidate(fixture) })
      // Settle any edit-validation read first; the pre-invalidation read still
      // returns the old, matching source, just as a late RPC can in the IDE.
      await act(async () => { fixture.pendingReads.splice(0).forEach(resolve => resolve()) })
      oldReads.forEach(resolve => resolve())
      await drainReads(fixture)
      assert.equal(runButton(root).disabled, true)
      assert.doesNotMatch(runStatus(root), /completed/)

      // A genuinely new valid compilation in the current context still works.
      fixture.state.current = 'Clean.sol'
      fixture.state.content = fixture.source.sources['Clean.sol'].content
      fixture.state.deferReads = false
      await act(async () => { compile(fixture) })
      assert.equal(runButton(root).disabled, false)
      assert.match(runStatus(root), /completed/)
    } finally { await dispose(root) }
  })
}
