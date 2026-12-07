/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test'); const assert = require('node:assert/strict'); const fs = require('node:fs'); const path = require('node:path'); const ts = require('typescript'); const vm = require('node:vm'); const Module = require('node:module')
const base = path.resolve(__dirname, '../../..')
const filename = path.join(base, 'libs/remix-ui/debugger-ui/src/lib/debugger-ui.tsx')
const source = ts.createSourceFile(filename, fs.readFileSync(filename, 'utf8'), ts.ScriptTarget.Latest, true)
const component = source.statements.find(s => ts.isVariableStatement(s) && s.declarationList.declarations.some(d => d.name.getText(source) === 'DebuggerUI')).declarationList.declarations[0]
const producer = component.initializer.body.statements.flatMap(s => ts.isVariableStatement(s) ? [...s.declarationList.declarations] : []).find(d => d.name.getText(source) === 'vmDebugger')
const snapshot = vm.compileFunction('return (' + producer.initializer.getText(source) + ')', ['state'])
const state = (active, contracts, engine = true) => ({ isActive: active, debugger: engine ? { debugger: { solidityProxy: { contracts } }, vmDebuggerLogic: { event: { register () {}, trigger () {} } } } : null })
for (const [name, value, expected] of [
  ['loading', state(false, undefined), false], ['no engine', state(true, undefined, false), false],
  ['undefined', state(true, undefined), true], ['null', state(true, null), true], ['empty map', state(true, {}), true],
  ['one compiled source', state(true, { 'A.sol': { A: {} } }), false], ['two compiled sources', state(true, { 'A.sol': { A: {} }, 'B.sol': { B: {} } }), false]
]) {
  test('QA251 #64 actual ready-state producer distinguishes no compilation: ' + name, () => { assert.equal(snapshot(value).compilationUnavailable, expected) })
}

const native = path.join(__dirname, 'frontend-incremental-fixes-test.js'); const setup = fs.readFileSync(native, 'utf8'); const harness = new Module(native, module); harness.filename = native; harness.paths = Module._nodeModulePaths(path.dirname(native))
harness._compile(setup.slice(0, setup.indexOf('\ntest(')).replace('jsx: ts.JsxEmit.React }', 'jsx: ts.JsxEmit.React, esModuleInterop: true }') + '\nmodule.exports={loadSource};', native)
const load = (file, stubs) => harness.exports.loadSource(path.join(base, file), stubs)
Object.defineProperty(global, 'navigator', { configurable: true, writable: true, value: window.navigator })
const React = require('react'); const ReactDOM = require('react-dom'); const { act } = require('react-dom/test-utils'); const i18n = require('../../../libs/remix-ui/i18n'); const { I18nText } = load('libs/remix-ui/i18n/react.tsx')
const { VmDebuggerHead } = load('libs/remix-ui/debugger-ui/src/lib/vm-debugger/vm-debugger-head.tsx', {
  './function-panel': () => null,
  './step-detail': () => null,
  './solidity-state': () => null,
  './code-list-view': () => null,
  './solidity-locals': props => React.createElement('div', { 'data-testid': 'locals-message' }, React.createElement(I18nText, { message: props.message }))
})
test('QA251 #64 actual locals view uses a reactive owned fallback without replacing decoder diagnostics or compiled context', async () => {
  const root = document.createElement('div'); document.body.append(root); const events = {}; const registerEvent = (name, handler) => { events[name] = handler }
  const props = { ...snapshot(state(true, {})), registerEvent }
  try {
    await act(async () => ReactDOM.render(React.createElement(VmDebuggerHead, { vmDebugger: props }), root))
    for (const [locale, expected] of [['en', "Can't display locals. reason: compilation result might not have been provided"], ['zh-CN', '无法显示局部变量。原因：可能未提供编译结果。'], ['zh-TW', '無法顯示區域變數。原因：可能未提供編譯結果。']]) {
      await act(async () => i18n.setLocale(locale)); assert.equal(root.querySelector('[data-testid="locals-message"]').textContent, expected)
    }
    await act(async () => events.solidityLocalsMessage('opaque decoder diagnostic'))
    assert.equal(root.querySelector('[data-testid="locals-message"]').textContent, 'opaque decoder diagnostic')
    await act(async () => events.solidityLocalsMessage(''))
    await act(async () => ReactDOM.render(React.createElement(VmDebuggerHead, { vmDebugger: { ...props, ...snapshot(state(true, { 'A.sol': { A: {} } })), registerEvent } }), root))
    assert.equal(root.querySelector('[data-testid="locals-message"]').textContent, '')
  } finally { await act(async () => ReactDOM.unmountComponentAtNode(root)); root.remove(); i18n.setLocale('en') }
})

// Preserve the actual downstream dropdown/reducer: mocking SolidityLocals hid
// the empty-calldata effect that overwrote an already supplied diagnostic.
const { reducer, initialState } = load('libs/remix-ui/debugger-ui/src/reducers/calldata.ts')
const { DropdownPanel } = load('libs/remix-ui/debugger-ui/src/lib/vm-debugger/dropdown-panel.tsx', {
  '../../../../i18n/react': { I18nText, I18nElement: props => React.createElement(props.as, props) },
  '@remix-ui/tree-view': { TreeView: props => React.createElement('div', null, props.children), TreeViewItem: props => React.createElement('div', null, props.label, props.children) },
  '@remix-ui/clipboard': { CopyToClipboard: () => null },
  '../../reducers/calldata': { reducer, initialState },
  './styles/dropdown-panel.css': {}
})
const { SolidityLocals } = load('libs/remix-ui/debugger-ui/src/lib/vm-debugger/solidity-locals.tsx', {
  './dropdown-panel': DropdownPanel,
  '../../utils/solidityTypeFormatter': { extractData: value => ({ self: value, children: [], isLeaf: true }) }
})
const { VmDebuggerHead: NativeLocalsHead } = load('libs/remix-ui/debugger-ui/src/lib/vm-debugger/vm-debugger-head.tsx', {
  './function-panel': () => null, './step-detail': () => null, './solidity-state': () => null, './code-list-view': () => null, './solidity-locals': SolidityLocals
})
test('QA251 #64 native locals dropdown retains explicit guidance through reducer updates and clears only for real data context', async () => {
  const root = document.createElement('div'); document.body.append(root); const events = {}; const registerEvent = (name, handler) => { events[name] = handler }
  const render = available => ReactDOM.render(React.createElement(NativeLocalsHead, { vmDebugger: { ...snapshot(state(true, available ? { 'A.sol': { A: {} } } : {})), registerEvent } }), root)
  const message = () => root.querySelector('.message')
  try {
    await act(async () => render(false))
    for (const [locale, expected] of [['en', "Can't display locals. reason: compilation result might not have been provided"], ['zh-CN', '无法显示局部变量。原因：可能未提供编译结果。'], ['zh-TW', '無法顯示區域變數。原因：可能未提供編譯結果。']]) {
      await act(async () => i18n.setLocale(locale)); assert.equal(message().textContent, expected); assert.equal(message().style.display, 'block')
      await act(async () => events.solidityLocals({})); assert.equal(message().textContent, expected)
    }
    const toggle = root.querySelector('[data-id="dropdownPanelSolidityLocals"]')
    await act(async () => toggle.click()); assert.equal(toggle.getAttribute('aria-expanded'), 'true')
    await act(async () => events.solidityLocalsMessage('opaque decoder diagnostic'))
    assert.equal(toggle.getAttribute('aria-expanded'), 'true', 'message-only updates must not hide an already-open diagnostic')
    await act(async () => events.solidityLocals({ local: 7 }))
    assert.equal(message().textContent, 'opaque decoder diagnostic'); assert.equal(message().style.display, 'block')
    await act(async () => { events.solidityLocalsMessage(''); render(true) })
    assert.equal(message().textContent, ''); assert.equal(message().style.display, 'none'); assert.match(root.querySelector('.dropdowncontent').textContent, /local.*7/)
    await act(async () => events.solidityLocals({}))
    i18n.setLocale('en'); await act(async () => {})
    assert.equal(message().textContent, 'No data available'); assert.equal(message().style.display, 'block')
  } finally { await act(async () => ReactDOM.unmountComponentAtNode(root)); root.remove(); i18n.setLocale('en') }
})
