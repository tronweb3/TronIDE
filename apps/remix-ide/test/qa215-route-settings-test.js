'use strict'
// Actual settings component + React/Ant Design in JSDOM. Only unrelated visual
// helpers/analytics are replaced; no provider requests or real keys are used.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const { pathToFileURL } = require('node:url')
const ts = require('typescript')
const { JSDOM } = require(require.resolve('jsdom', { paths: [path.dirname(require.resolve('nightwatch/package.json'))] }))
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://qa.invalid/' })
for (const key of ['window', 'document', 'navigator', 'Element', 'Node', 'HTMLElement', 'SVGElement', 'ShadowRoot', 'HTMLButtonElement', 'MutationObserver', 'getComputedStyle']) Object.defineProperty(global, key, { configurable: true, writable: true, value: typeof dom.window[key] === 'function' && key === 'getComputedStyle' ? dom.window[key].bind(dom.window) : dom.window[key] })
window.matchMedia = () => ({ matches: false, addListener () {}, removeListener () {} })
const React = require('react')
const ReactDOM = require('react-dom')
const { act, Simulate } = require('react-dom/test-utils')
const root = path.resolve(__dirname, '../../..')
const filename = path.join(root, 'libs/remix-code-reader/src/components/Chat/ChatSet/index.js')
const i18n = require('../../../libs/remix-ui/i18n')
require('../../../libs/remix-code-reader/src/locales/register.cjs')
function load (file, stubs = {}) {
  const output = ts.transpileModule(fs.readFileSync(file, 'utf8'), { fileName: file, compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true } }).outputText
  const loaded = new Module(file, module)
  loaded.filename = file; loaded.paths = Module._nodeModulePaths(path.dirname(file))
  const ordinary = loaded.require.bind(loaded)
  loaded.require = name => Object.prototype.hasOwnProperty.call(stubs, name) ? stubs[name] : ordinary(name)
  loaded._compile(output, file)
  return loaded.exports
}
async function component () {
  const stubs = {
    './index.css': {},
    '../../common/IconComponent': () => null,
    './UsageAnalyticsSettings': () => null,
    '../../../../../remix-ui/helper-tooltip/react': { HelpTooltip: () => null },
    '../../../../../remix-ui/i18n/react': load(path.join(root, 'libs/remix-ui/i18n/react.tsx'))
  }
  for (const match of fs.readFileSync(filename, 'utf8').matchAll(/from '(\.\.\/\.\.\/\.\.\/services\/[^']+)'/g)) {
    const name = match[1]
    const modulePath = path.resolve(path.dirname(filename), name.endsWith('.js') ? name : name + '.js')
    stubs[name] = await import(pathToFileURL(modulePath).href)
  }
  return load(filename, stubs).default
}

test('QA215 #14 real settings enables explicit add only with configured credentials and removes by identity', async () => {
  const ChatSet = await component()
  const target = document.createElement('div'); document.body.appendChild(target)
  const syntheticKey = 'synthetic-route-ui-key-not-a-real-credential'
  const calls = { add: 0, remove: [], clear: 0 }
  const candidate = { id: 'opaque-ui-fixture', vendor: 'Anthropic', model: 'qa-model', endpointType: 'anthropic', destination: 'https://qa.invalid/v1' }
  const props = { budgetSettings: {}, panelVisible: true, routeMode: 'auto', routeCandidates: [candidate], routeCandidateAddHandle: () => { calls.add++ }, routeCandidateRemoveHandle: id => calls.remove.push(id), clearRouteCandidatesHandle: () => { calls.clear++ } }
  try {
    await act(async () => ReactDOM.render(React.createElement(ChatSet, props), target))
    const add = target.querySelector('[data-id="aiRouteCandidateAdd"]')
    assert.equal(add.disabled, true, 'an empty default key cannot become an allowed candidate')
    const input = target.querySelector('[data-id="aiApiKeyInput"]')
    await act(async () => { Simulate.focus(input); Simulate.change(input, { target: { value: syntheticKey } }) })
    assert.equal(add.disabled, false)
    await act(async () => add.click())
    assert.equal(calls.add, 1)
    assert.match(target.querySelector('[data-id="aiRouteCandidates"]').textContent, /Anthropic \/ qa-model.*https:\/\/qa.invalid\/v1/)
    assert.ok(!target.querySelector('[data-id="aiRoutePanel"]').textContent.includes(syntheticKey))
    await act(async () => target.querySelector('[data-id="aiRouteCandidateRemove"]').click())
    assert.deepEqual(calls.remove, [candidate.id])
    assert.ok(!JSON.stringify(Object.values(window.localStorage)).includes(syntheticKey), 'route setup must not persist credentials')
    const before = calls.clear
    await act(async () => ReactDOM.render(React.createElement(ChatSet, { ...props, panelVisible: false }), target))
    assert.ok(calls.clear > before)
    assert.equal(input.value, '', 'panel close clears the visible key along with all candidate keys')
    const hidden = calls.clear
    await act(async () => window.dispatchEvent(new window.Event('pagehide')))
    assert.ok(calls.clear > hidden, 'page restoration cannot retain allowed candidate credentials')
  } finally { await act(async () => ReactDOM.unmountComponentAtNode(target)); target.remove() }
})

for (const locale of ['zh-CN', 'zh-TW']) {
  test('QA215 #14 candidate instructions and actions render in ' + locale, async () => {
    const ChatSet = await component(); const target = document.createElement('div'); document.body.appendChild(target)
    try {
      i18n.setLocale(locale)
      await act(async () => ReactDOM.render(React.createElement(ChatSet, { budgetSettings: {}, routeMode: 'auto', panelVisible: true }), target))
      const help = target.querySelector('[data-id="aiRouteCandidateHelp"]').textContent
      assert.match(help, /候选|候選/)
      assert.doesNotMatch(help, /Snapshots are session-only/)
      assert.match(target.querySelector('[data-id="aiRouteCandidateAdd"]').textContent, /加入 Auto/)
    } finally { await act(async () => ReactDOM.unmountComponentAtNode(target)); target.remove(); i18n.setLocale('en') }
  })
}
test.after(() => dom.window.close())
