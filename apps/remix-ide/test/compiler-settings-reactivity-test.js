'use strict'
// Mount the actual compiler parent/child and event reducer. Host services and
// compiler transport are fixtures; compilation scheduling and filtering are not copied.
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const { createRequire } = Module
const repo = path.resolve(__dirname, '../../..')
const requireRepo = createRequire(path.join(repo, 'package.json'))
const ts = requireRepo('typescript')
const { JSDOM } = requireRepo(requireRepo.resolve('jsdom', { paths: [path.dirname(requireRepo.resolve('nightwatch/package.json'))] }))
const dom = new JSDOM('<html><body><div id="root"></div></body></html>', { url: 'https://qa.invalid/' })
global.window = dom.window; global.document = dom.window.document; Object.defineProperty(global, 'navigator', { configurable: true, writable: true, value: dom.window.navigator })
window.gtag = () => {}; window._paq = []
const React = requireRepo('react')
const ReactDOM = requireRepo('react-dom')
const { Simulate } = requireRepo('react-dom/test-utils')
const { act } = React
const { test } = require('node:test')
const assert = require('node:assert/strict')
const EventEmitter = require('node:events')
const cache = new Map()
const node = (as, extra = {}) => React.forwardRef((props, ref) => {
  const { children, i18nAttrs, i18nValues, message, values, ...rest } = props
  return React.createElement(as || rest.as || 'span', { ...rest, ...extra, ref }, children || message)
})
const i18n = { I18nText: ({ message }) => message, I18nElement: React.forwardRef(({ as = 'span', children, i18nAttrs, i18nValues, ...props }, ref) => React.createElement(as, { ...props, ref }, children)) }
let compiler
const stubs = {
  react: { ...React, default: React },
  'react-dom': { ...ReactDOM, default: ReactDOM },
  '../../../i18n/react': i18n,
  '../../../i18n/dom': { bindAttribute: (el, attr, value) => el.setAttribute(attr, value) },
  '../../../i18n': { uiMessage: (message) => message },
  'react-bootstrap': { OverlayTrigger: ({ children }) => children, Tooltip: node('span') },
  '../../../../../apps/remix-ide/src/lib/helper': { extractNameFromKey: x => x.split('/').pop(), checkSpecialChars: () => false },
  '@remix-ui/toaster': { Toaster: () => null },
  '@remix-ui/modal-dialog': { ModalDialog: () => null },
  '@remix-ui/renderer': { Renderer: ({ message, opt }) => React.createElement('pre', { 'data-severity': opt.type }, message) },
  './contract-selection': { ContractSelection: () => null },
  axios: { default: { get: async () => ({ data: { builds: [] } }) } }
}
function load (filename) {
  filename = path.resolve(filename)
  if (cache.has(filename)) return cache.get(filename).exports
  const loaded = new Module(filename, module)
  cache.set(filename, loaded)
  loaded.filename = filename; loaded.paths = Module._nodeModulePaths(path.dirname(filename))
  loaded.require = name => {
    if (Object.prototype.hasOwnProperty.call(stubs, name)) return stubs[name]
    if (name.endsWith('.css')) return {}
    if (name === '@remix-project/remix-solidity') {
      return {
        ...load(path.join(repo, 'libs/remix-solidity/src/compiler/runs.ts')),
        ...load(path.join(repo, 'libs/remix-solidity/src/compiler/evm-version.ts')),
        ...load(path.join(repo, 'libs/remix-solidity/src/compiler/optimize.ts')),
        canUseWorker: () => true,
        baseURLTron: 'https://qa.invalid/solc/',
        tronCompilerSourceProvider: { versionListURL: 'https://qa.invalid/manifest', timeoutMs: 500, retries: 0 },
        urlFromVersion: () => 'https://qa.invalid/assets/js/soljson.js',
        pathToURL: {},
        pathToIntegrity: {},
        maybeMockCompilerSourceURL: x => x,
        assertAllowedCompilerURL: () => {},
        BUILTIN_SOLC_VERSION: '0.8.20'
      }
    }
    if (name.startsWith('.')) {
      const base = path.resolve(path.dirname(filename), name)
      for (const suffix of ['', '.ts', '.tsx', '.js']) if (fs.existsSync(base + suffix) && fs.statSync(base + suffix).isFile()) return load(base + suffix)
    }
    return requireRepo(name)
  }
  const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { fileName: filename, compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React } }).outputText
  loaded._compile(source, filename)
  return loaded.exports
}
const { EventManager } = load(path.join(repo, 'libs/remix-lib/src/eventManager.ts'))
const { SolidityCompiler } = load(path.join(repo, 'libs/remix-ui/solidity-compiler/src/lib/solidity-compiler.tsx'))
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
async function setup () {
  const settings = new Map([['currentFile', 'Probe.sol'], ['autoCompile', false], ['hideWarnings', false]])
  const params = { version: 'builtin', optimize: false, runs: 200 }
  const config = { get: key => settings.get(key), set: (key, value) => settings.set(key, value) }
  const event = new EventManager()
  const editor = { event }
  const compilerEvent = new EventManager()
  let calls = 0
  compiler = { event: compilerEvent, state: { currentVersion: '0.8.20', compileJSON: () => {} }, loadVersion: () => {} }
  const compileTabLogic = { compiler, fileManager: { readFile: async () => '// No pragma' }, event: new EventEmitter(), runCompiler: () => { calls++ }, setOptimize: () => {}, setRuns: () => {}, setLanguage: () => {} }
  const plugin = { editor, config, queryParams: { get: () => params, update: values => Object.assign(params, values) }, compileTabLogic, currentFile: 'Probe.sol', fileProvider: {}, fileManager: {}, contractsDetails: {}, contractMap: {}, compileErrors: { errors: [{ severity: 'warning', formattedMessage: 'Warning: QA sentinel' }, { severity: 'error', formattedMessage: 'Error: QA control' }] }, isHardHatProject: false, setHardHatCompilation: () => {}, configurationSettings: null, setSelectedVersion: () => {} }
  await act(async () => { ReactDOM.render(React.createElement(SolidityCompiler, { plugin }), document.getElementById('root')); await delay(5) })
  return { settings, event, plugin, calls: () => calls }
}
const unmount = () => act(() => ReactDOM.unmountComponentAtNode(document.getElementById('root')))

test('Hide warnings immediately filters existing diagnostics without compiling and can show them again', async () => {
  const h = await setup()
  try {
    assert.equal(document.querySelectorAll('[data-severity="warning"]').length, 1)
    act(() => Simulate.change(document.querySelector('#hideWarningsBox'), { target: { checked: true } }))
    assert.equal(h.settings.get('hideWarnings'), true)
    assert.equal(document.querySelectorAll('[data-severity="warning"]').length, 0)
    assert.equal(document.querySelectorAll('[data-severity="error"]').length, 1)
    act(() => Simulate.change(document.querySelector('#hideWarningsBox'), { target: { checked: false } }))
    assert.equal(document.querySelectorAll('[data-severity="warning"]').length, 1)
    assert.equal(h.calls(), 0, 'a display filter does not compile source')
  } finally { unmount() }
})

test('Hide warnings does not start compilation even when Auto compile is enabled', async () => {
  const h = await setup()
  try {
    act(() => Simulate.change(document.querySelector('#autoCompile'), { target: { checked: true } }))
    act(() => Simulate.change(document.querySelector('#hideWarningsBox'), { target: { checked: true } }))
    assert.equal(document.querySelectorAll('[data-severity="warning"]').length, 0)
    assert.equal(h.calls(), 0)
  } finally { unmount() }
})

test('disabling Auto compile cancels a not-yet-started debounce, but leaves manual and reenabled compilation working', async () => {
  const h = await setup()
  try {
    act(() => Simulate.change(document.querySelector('#autoCompile'), { target: { checked: true } }))
    act(() => h.event.trigger('contentChanged', []))
    await act(async () => { await delay(420) })
    assert.equal(h.calls(), 1, 'normal enabled typing compiles')
    act(() => h.event.trigger('contentChanged', []))
    act(() => Simulate.change(document.querySelector('#autoCompile'), { target: { checked: false } }))
    await act(async () => { await delay(420) })
    assert.equal(h.calls(), 1, 'disabled setting cancels the pending timer')
    act(() => Simulate.click(document.querySelector('#compileBtn')))
    assert.equal(h.calls(), 2, 'manual Compile remains available while automatic compilation is off')
    act(() => Simulate.change(document.querySelector('#autoCompile'), { target: { checked: true } }))
    act(() => h.event.trigger('sessionSwitched', []))
    await act(async () => { await delay(420) })
    assert.equal(h.calls(), 3, 'reenabled file switch still schedules compilation')
  } finally { unmount() }
})

test('unmount cancels the pending debounce rather than starting a hidden compile', async () => {
  const h = await setup()
  act(() => Simulate.change(document.querySelector('#autoCompile'), { target: { checked: true } }))
  act(() => h.event.trigger('contentChanged', []))
  unmount()
  await act(async () => { await delay(420) })
  assert.equal(h.calls(), 0)
})
