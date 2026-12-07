'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const EventEmitter = require('node:events')
const ts = require('typescript')
const { JSDOM } = require(require.resolve('jsdom', { paths: [path.dirname(require.resolve('nightwatch/package.json'))] }))
const dom = new JSDOM('<html><body></body></html>', { url: 'https://qa.invalid/' })
global.window = dom.window
global.document = dom.window.document
Object.defineProperty(global, 'navigator', { configurable: true, writable: true, value: dom.window.navigator })
const React = require('react')
const ReactDOM = require('react-dom')
const { act } = require('react-dom/test-utils')

// Exercise the actual plugin lifecycle. Only the asynchronously imported
// panel and host services are fixtures; no production loading logic is copied.
function createPlugin (importPanel, importRunner = () => ({ CodeAnalysis: class {} })) {
  const filename = path.resolve(__dirname, '../src/app/tabs/analysis-tab.js')
  const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { fileName: filename, compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React } }).outputText
  const loaded = new Module(filename, module)
  loaded.filename = filename
  loaded.paths = Module._nodeModulePaths(path.dirname(filename))
  const normalRequire = loaded.require.bind(loaded)
  const stubs = {
    react: { default: React }, 'react-dom': { default: ReactDOM },
    '@remixproject/engine-web': { ViewPlugin: class { emit () {} } },
    '../ui/renderer': class {},
    '../../lib/events': class extends EventEmitter {
      register (name, callback) { this.on(name, callback) }
      trigger (name, args) { this.emit(name, ...args) }
    }
  }
  loaded.require = name => name === '@remix-ui/static-analyser' ? importPanel() : name === '@remix-project/remix-analyzer' ? importRunner() : Object.prototype.hasOwnProperty.call(stubs, name) ? stubs[name] : normalRequire(name)
  loaded._compile(source, filename)
  return new loaded.exports({ get: () => ({ api: {} }) })
}
const panel = { RemixUiStaticAnalyser: () => React.createElement('button', null, 'Analysis fixture ready') }
const dispose = async plugin => { await act(async () => ReactDOM.unmountComponentAtNode(plugin.element)) }

test('analysis panel is not imported at startup; activation shows loading then the mounted panel', async () => {
  let loads = 0
  let resolve
  const pending = new Promise(done => { resolve = done })
  const plugin = createPlugin(() => { loads++; return pending })
  plugin.call = async () => null
  assert.equal((await plugin.analyze()).ok, false, 'the read-only API works before the UI is downloaded')
  assert.equal(loads, 0)
  let activation
  act(() => { activation = plugin.onActivation() })
  assert.match(plugin.element.textContent, /Loading/)
  await act(async () => { resolve(panel); await activation })
  assert.equal(plugin.element.querySelector('button').textContent, 'Analysis fixture ready')
  await act(async () => { plugin.onDeactivation(); await plugin.onActivation() })
  assert.equal(loads, 1, 'successful import is reused')
  await dispose(plugin)
})

test('a failed chunk has visible feedback and the next activation retries successfully', async () => {
  let loads = 0
  const plugin = createPlugin(() => { if (++loads === 1) throw new Error('Fixture chunk unavailable'); return panel })
  await act(async () => { await assert.rejects(plugin.onActivation(), /Fixture chunk unavailable/) })
  assert.match(plugin.element.querySelector('[role=alert]').textContent, /could not load.*retry/)
  await act(async () => { await plugin.onActivation() })
  assert.equal(loads, 2)
  assert.equal(plugin.element.querySelector('button').textContent, 'Analysis fixture ready')
  await dispose(plugin)
})

test('a late chunk cannot mount after deactivation, but a later activation can use it', async () => {
  let resolve
  const pending = new Promise(done => { resolve = done })
  const plugin = createPlugin(() => pending)
  let activation
  act(() => { activation = plugin.onActivation(); plugin.onDeactivation() })
  await act(async () => { resolve(panel); await activation })
  assert.equal(plugin.element.querySelector('button'), null)
  await act(async () => { await plugin.onActivation() })
  assert.equal(plugin.element.querySelector('button').textContent, 'Analysis fixture ready')
  await dispose(plugin)
})

test('reactivated analysis consumes new compiler events without accumulating badge observers', async () => {
  const compiler = new EventEmitter()
  let loads = 0
  function SubscribedPanel ({ analysisModule }) {
    const [file, setFile] = React.useState('Waiting for compilation')
    React.useEffect(() => {
      analysisModule.on('solidity', 'compilationFinished', setFile)
      return () => analysisModule.off('solidity', 'compilationFinished')
    }, [analysisModule])
    return React.createElement('output', null, file)
  }
  const plugin = createPlugin(() => { loads++; return { RemixUiStaticAnalyser: SubscribedPanel } })
  let engineActive = false
  const cleanupTiming = []
  plugin.on = (_, event, callback) => compiler.on(event, callback)
  plugin.off = (_, event) => {
    cleanupTiming.push(engineActive)
    compiler.removeAllListeners(event)
  }
  const status = []
  plugin.emit = (event, value) => { if (event === 'statusChanged') status.push(value) }
  const observed = []
  for (let cycle = 0; cycle < 3; cycle++) {
    engineActive = true
    await act(async () => { await plugin.onActivation() })
    act(() => compiler.emit('compilationFinished', `Contract${cycle}.sol`))
    observed.push(plugin.element.querySelector('output').textContent)
    plugin.event.trigger('staticAnaysisWarning', [cycle])
    // Do not wrap deactivation in act: it flushes passive effects and would
    // hide cleanup running after the engine has made plugin.off inaccessible.
    plugin.onDeactivation()
    engineActive = false
    // The engine removes all subscriptions owned by a disabled plugin. The
    // cached React panel must not keep a mount whose effects never re-subscribe.
    compiler.removeAllListeners()
    await act(async () => { await new Promise(resolve => setImmediate(resolve)) })
  }
  await dispose(plugin)
  assert.deepEqual(observed, ['Contract0.sol', 'Contract1.sol', 'Contract2.sol'])
  assert.equal(loads, 1, 'the downloaded component is reused, not fetched again')
  assert.equal(status.length, 3, 'one badge update per result across activations')
  assert.deepEqual(cleanupTiming, [true, true, true], 'effect cleanup finishes before the engine disables plugin APIs')
  assert.equal(compiler.listenerCount('compilationFinished'), 0)
})

const runner = { CodeAnalysis: class {
  modules () { return [{}] }
  run (result, modules, done) { done([]) }
} }
function compiledHost (plugin, readFile = () => 'contract Main {}') {
  plugin.call = async (name, method) => name === 'fileManager' ? (method === 'getProviderOf' ? { getPathFromUrl: p => p } : readFile()) : {
    getData: () => ({ sources: { 'Main.sol': {} } }),
    getSourceCode: () => ({ target: 'Main.sol', sources: { 'Main.sol': { content: 'contract Main {}' } } })
  }
}

test('read-only analysis lazily loads its runner without the panel and retries a failed chunk', async () => {
  let loads = 0
  const plugin = createPlugin(() => { throw new Error('Panel must not load') }, () => {
    if (++loads === 1) throw new Error('Offline fixture')
    return runner
  })
  assert.equal(loads, 0, 'startup does not load the runner')
  compiledHost(plugin)
  assert.match((await plugin.analyze()).message, /could not load.*Try again/)
  assert.deepEqual(await plugin.analyze(), { ok: true, findings: [], count: 0, hiddenLibraryFindings: 0 })
  assert.equal(loads, 2)
})

test('read-only analysis rejects edits made while its runner chunk is pending', async () => {
  let resolve
  let content = 'contract Main {}'
  const plugin = createPlugin(() => panel, () => new Promise(done => { resolve = done }))
  compiledHost(plugin, () => content)
  const pending = plugin.analyze()
  await new Promise(done => setImmediate(done))
  content = 'invalid syntax'
  resolve(runner)
  assert.match((await pending).message, /Source changed since compilation/)
})
