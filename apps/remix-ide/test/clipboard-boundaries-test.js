/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test'); const assert = require('node:assert/strict')
const fs = require('fs'); const path = require('path'); const Module = require('module')
const native = path.join(__dirname, 'frontend-incremental-fixes-test.js'); const source = fs.readFileSync(native, 'utf8')
const harness = new Module(native, module); harness.filename = native; harness.paths = Module._nodeModulePaths(path.dirname(native))
harness._compile(source.slice(0, source.indexOf('\ntest(')).replace('jsx: ts.JsxEmit.React }', 'jsx: ts.JsxEmit.React, esModuleInterop: true }') + '\nmodule.exports = { loadSource, i18n };', native)
const load = (relative, stubs) => harness.exports.loadSource(path.resolve(__dirname, '../../..', relative), stubs)
Object.defineProperty(global, 'navigator', { configurable: true, writable: true, value: window.navigator })
const React = require('react'); const ReactDOM = require('react-dom'); const { act } = require('react-dom/test-utils')
const i18nReact = load('libs/remix-ui/i18n/react.tsx')
let copied = false; let copyError = false
const { CopyToClipboard } = load('libs/remix-ui/clipboard/src/lib/copy-to-clipboard/copy-to-clipboard.tsx', {
  './copy-to-clipboard.css': {}, '../../../../i18n/react': i18nReact,
  'copy-to-clipboard': () => { if (copyError) throw new Error('synthetic clipboard failure'); return copied },
  'react-bootstrap': { OverlayTrigger: ({ children, overlay }) => React.createElement(React.Fragment, null, children, overlay), Tooltip: ({ children }) => React.createElement('div', { role: 'tooltip' }, children) }
})
test('React clipboard reports failure instead of claiming a successful copy', async () => {
  const root = document.createElement('div'); document.body.appendChild(root)
  try {
    await act(async () => ReactDOM.render(React.createElement(CopyToClipboard, { content: 'ABI', title: 'Copy ABI to clipboard' }), root))
    await act(async () => root.querySelector('button').click())
    assert.match(root.querySelector('[role=tooltip]').textContent, /Copy failed/)
    copied = true
    await act(async () => root.querySelector('button').click())
    assert.equal(root.querySelector('[role=tooltip]').textContent, 'Copied')
    assert.equal(root.querySelector('button').getAttribute('aria-label'), 'Copy ABI to clipboard')
  } finally { await act(async () => ReactDOM.unmountComponentAtNode(root)); root.remove() }
})

// Execute the production Editor method with a delayed browser clipboard, not a
// copied implementation. The public menu and actual bytes are covered by PW.
const ts = require('typescript'); const vm = require('node:vm')
const editorSource = ts.createSourceFile('editor.js', fs.readFileSync(path.join(__dirname, '../src/app/editor/editor.js'), 'utf8'), ts.ScriptTarget.Latest, true)
function editorMethod (name, bindings) {
  let found
  const visit = node => { if (ts.isMethodDeclaration(node) && node.name.getText(editorSource) === name) found = node.getText(editorSource); ts.forEachChild(node, visit) }
  visit(editorSource)
  assert.ok(found, `Editor.${name} exists`)
  return vm.runInNewContext(`({${found}}).${name}`, bindings)
}

for (const outcome of ['success', 'empty', 'denied', 'edit', 'selection', 'switch', 'replace-session', 'review', 'readonly']) {
  test(`editor Paste ${outcome} retains the initiating context and explains failure`, async () => {
    let content = 'original'; let range = { start: 0, end: 0 }; let readOnly = false
    const original = { getValue: () => content }; let session = original
    const notes = []; const inserts = []
    const editor = {
      getReadOnly: () => readOnly, getSession: () => session,
      getSelectionRange: () => range, focus () {},
      insert: value => { inserts.push(value); content = value }
    }
    const target = { editor, currentSession: 'note.txt', _reviewModeGeneration: 0, workspaceReviewMode: false }
    const readText = async () => {
      if (outcome === 'denied') throw new Error('Synthetic clipboard permission denial')
      if (outcome === 'edit') content = 'newer edit'
      if (outcome === 'selection') range = { start: 1, end: 3 }
      if (outcome === 'switch') target.currentSession = 'other.txt'
      if (outcome === 'replace-session') session = { getValue: () => content }
      if (outcome === 'review') target._reviewModeGeneration++
      if (outcome === 'readonly') readOnly = true
      return outcome === 'empty' ? '' : 'clipboard bytes'
    }
    await editorMethod('_editorPaste', { navigator: { clipboard: { readText } }, addTooltip: text => notes.push(text), uiMessage: text => text }).call(target)
    assert.deepEqual(inserts, outcome === 'success' ? ['clipboard bytes'] : [])
    assert.equal(content, outcome === 'success' ? 'clipboard bytes' : outcome === 'edit' ? 'newer edit' : 'original')
    if (outcome === 'denied') assert.match(notes.join('\n'), /Paste failed.*Ctrl\/Cmd\+V/)
    else if (!['success', 'empty'].includes(outcome)) assert.match(notes.join('\n'), /editor changed.*Nothing was pasted/)
    else assert.deepEqual(notes, [])
  })
}

for (const throws of [false, true]) test(`QA233 clipboard failure is translated including thrown copy (${throws})`, async () => {
  const root = document.createElement('div'); document.body.appendChild(root)
  const { i18n } = harness.exports
  copied = false; copyError = throws
  try {
    i18n.setLocale('zh-CN')
    await act(async () => ReactDOM.render(React.createElement(CopyToClipboard, { content: 'ABI', title: 'Copy Bytecode to clipboard' }, React.createElement('span', null, 'Bytecode')), root))
    assert.equal(root.querySelector('button').getAttribute('title'), '将字节码复制到剪贴板')
    assert.equal(root.querySelector('button').getAttribute('aria-label'), '将字节码复制到剪贴板')
    assert.equal(root.querySelectorAll('button button').length, 0)
    await act(async () => root.querySelector('button').click())
    assert.equal(root.querySelector('[role=tooltip]').textContent, '复制失败，请选中文本后手动复制。')
    await act(async () => i18n.setLocale('zh-TW'))
    assert.equal(root.querySelector('[role=tooltip]').textContent, '複製失敗，請選取文字後手動複製。')
  } finally { copyError = false; await act(async () => ReactDOM.unmountComponentAtNode(root)); root.remove(); i18n.setLocale('en') }
})
