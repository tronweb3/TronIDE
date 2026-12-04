/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')
const { JSDOM } = require(require.resolve('jsdom', { paths: [path.dirname(require.resolve('nightwatch/package.json'))] }))
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost' })
global.window = dom.window; global.document = dom.window.document
// TRONIDE-301: a dialog opened within 500 ms of an Enter/Space press ignores
// that gesture's next press (see qa301-modal-handoff-test.js). These cases run
// back to back but model deliberate presses, so keys arrive after that window.
const dispatchEvent = window.EventTarget.prototype.dispatchEvent
window.EventTarget.prototype.dispatchEvent = function (event) {
  if (!(event instanceof window.KeyboardEvent)) return dispatchEvent.call(this, event)
  const now = Date.now
  Date.now = () => now() + 1000
  try { return dispatchEvent.call(this, event) } finally { Date.now = now }
}
Object.defineProperty(global, 'navigator', { configurable: true, value: dom.window.navigator })
global.getComputedStyle = dom.window.getComputedStyle
global.IS_REACT_ACT_ENVIRONMENT = true
const React = require('react')
const { createRoot } = require('react-dom/client')
const { act } = require('react-dom/test-utils')
const file = require.resolve('../../../libs/remix-ui/modal-dialog/src/lib/remix-ui-modal-dialog.tsx')
const localRequire = require('node:module').createRequire(file)
const loaded = { exports: {} }
// Transpile the real component; only presentation-only CSS/i18n are stubbed.
// eslint-disable-next-line no-new-func
new Function('require', 'exports', ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.React, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText)(name => {
  if (name.endsWith('.css')) return {}
  if (name === '../../../i18n/react') return { I18nText: props => props.message, I18nElement: ({ as, i18nAttrs, ...props }) => React.createElement(as, props, props.children) }
  return localRequire(name)
}, loaded.exports)
for (const tag of ['input', 'textarea', 'select', 'contenteditable', 'surface']) {
  test(`QA292 ${tag}: arrows preserve editor selection or switch dialog action`, () => {
    const container = document.createElement('div'); document.body.appendChild(container)
    const root = createRoot(container)
    let ok = 0; let cancel = 0
    const content = tag === 'contenteditable' ? React.createElement('div', { contentEditable: true }, React.createElement('span', null, 'name')) : React.createElement(tag === 'surface' ? 'div' : tag, { 'data-target': true })
    act(() => root.render(React.createElement(loaded.exports.ModalDialog, { title: 'Workspace', message: content, okLabel: 'OK', cancelLabel: 'Cancel', okFn: () => ok++, cancelFn: () => cancel++, handleHide: () => {}, hide: false })))
    const target = container.querySelector(tag === 'contenteditable' ? '[contenteditable] span' : '[data-target]')
    assert.ok(target)
    const key = code => act(() => target.dispatchEvent(new window.KeyboardEvent('keydown', { keyCode: code, bubbles: true, cancelable: true })))
    key(37); key(39)
    // Enter is owned by multiline editors. Submit from the dialog surface to
    // observe which action the editor's arrow keys left selected.
    const enterTarget = tag === 'input' || tag === 'surface' ? target : container.querySelector('[role="dialog"]').firstElementChild.firstElementChild
    act(() => enterTarget.dispatchEvent(new window.KeyboardEvent('keydown', { keyCode: 13, bubbles: true, cancelable: true })))
    assert.equal(ok, tag === 'surface' ? 0 : 1)
    assert.equal(cancel, tag === 'surface' ? 1 : 0)
    act(() => root.unmount()); container.remove()
  })
}
function confirmation () {
  const container = document.createElement('div'); document.body.appendChild(container)
  const root = createRoot(container)
  const calls = { ok: 0, cancel: 0, hide: 0 }
  const props = { title: 'Delete workspace?', message: 'This cannot be undone.', okLabel: 'Delete', cancelLabel: 'Cancel', okFn: () => calls.ok++, cancelFn: () => calls.cancel++, handleHide: () => calls.hide++, hide: false }
  const render = changes => act(() => root.render(React.createElement(loaded.exports.ModalDialog, Object.assign(props, changes))))
  render({})
  return {
    container,
    calls,
    render,
    ok: () => container.querySelector('.modal-ok'),
    cancel: () => container.querySelector('.modal-cancel'),
    key: code => {
      let nativeDefault
      act(() => { nativeDefault = document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { keyCode: code, bubbles: true, cancelable: true })) })
      return nativeDefault
    },
    close: () => { act(() => root.unmount()); container.remove() }
  }
}
for (const confirm of [false, true]) {
  test(`QA297 confirmation arrows synchronize focus, highlight and native activation (${confirm})`, () => {
    const dialog = confirmation()
    try {
      assert.equal(dialog.ok().textContent, 'Delete')
      assert.equal(dialog.cancel().textContent, 'Cancel')
      assert.equal(document.activeElement === dialog.ok(), true)
      dialog.key(39)
      assert.equal(document.activeElement === dialog.cancel(), true)
      assert.ok(dialog.cancel().classList.contains('btn-dark'))
      if (confirm) dialog.key(37)
      const button = confirm ? dialog.ok() : dialog.cancel()
      assert.equal(document.activeElement === button, true)
      assert.ok(button.classList.contains('btn-dark'))
      // jsdom has no native Enter-to-click default; ensure the handler leaves
      // that default to the focused button and does not run an action twice.
      assert.equal(dialog.key(13), true)
      assert.deepEqual(dialog.calls, { ok: 0, cancel: 0, hide: 0 })
      act(() => button.click())
      assert.deepEqual(dialog.calls, { ok: confirm ? 1 : 0, cancel: confirm ? 0 : 1, hide: 1 })
    } finally { dialog.close() }
  })
}
test('QA297 tab/programmatic focus keeps the highlighted footer action in sync', () => {
  const dialog = confirmation()
  try {
    act(() => dialog.cancel().focus())
    assert.ok(dialog.cancel().classList.contains('btn-dark'))
    assert.ok(dialog.ok().classList.contains('btn-light'))
    act(() => dialog.ok().focus())
    assert.ok(dialog.ok().classList.contains('btn-dark'))
  } finally { dialog.close() }
})
for (const input of [false, true]) {
  test(`QA297 reopening a mounted dialog resets selection (${input ? 'input' : 'confirmation'})`, () => {
    const dialog = confirmation()
    try {
      dialog.key(39); dialog.key(27)
      assert.deepEqual(dialog.calls, { ok: 0, cancel: 1, hide: 1 })
      dialog.render({ hide: true })
      dialog.render({ hide: false, message: input ? React.createElement('input', { defaultValue: 'Kept workspace' }) : 'Confirm again' })
      assert.ok(dialog.ok().classList.contains('btn-dark'))
      if (input) {
        assert.equal(document.activeElement === dialog.container.querySelector('input'), true)
        dialog.key(37); dialog.key(39); dialog.key(13)
        assert.deepEqual(dialog.calls, { ok: 1, cancel: 1, hide: 2 })
      } else assert.equal(document.activeElement === dialog.ok(), true)
    } finally { dialog.close() }
  })
}
test('QA297 an absent cancel action cannot become selected by the right arrow', () => {
  const dialog = confirmation()
  try {
    dialog.render({ cancelLabel: undefined })
    dialog.key(39)
    assert.equal(document.activeElement === dialog.ok(), true)
    assert.ok(dialog.ok().classList.contains('btn-dark'))
  } finally { dialog.close() }
})

for (const tag of ['input', 'textarea', 'select', 'contenteditable']) {
  test(`QA297 returned: cancel -> ${tag} focus restores confirmation without taking native Enter`, () => {
    const dialog = confirmation()
    try {
      const control = tag === 'contenteditable' ? React.createElement('div', { contentEditable: true, tabIndex: 0 }) : React.createElement(tag)
      dialog.render({ message: control })
      const input = dialog.container.querySelector(tag === 'contenteditable' ? '[contenteditable]' : tag)
      act(() => dialog.cancel().focus())
      assert.ok(dialog.cancel().classList.contains('btn-dark'))
      act(() => input.focus())
      assert.equal(document.activeElement, input)
      assert.ok(dialog.ok().classList.contains('btn-dark'))
      assert.ok(dialog.cancel().classList.contains('btn-light'))
      dialog.key(37); dialog.key(39)
      assert.equal(document.activeElement, input)
      const native = dialog.key(13)
      assert.equal(native, tag !== 'input')
      assert.deepEqual(dialog.calls, { ok: tag === 'input' ? 1 : 0, cancel: 0, hide: tag === 'input' ? 1 : 0 })
    } finally { dialog.close() }
  })
}
test('QA297 returned: switching input and footer focus never carries a stale action', () => {
  const dialog = confirmation()
  try {
    dialog.render({ message: React.createElement('input') })
    const input = dialog.container.querySelector('input')
    for (let i = 0; i < 3; i++) {
      act(() => dialog.cancel().focus()); act(() => input.focus())
      assert.ok(dialog.ok().classList.contains('btn-dark'))
    }
    act(() => dialog.cancel().focus())
    assert.ok(dialog.cancel().classList.contains('btn-dark'))
    assert.equal(dialog.key(13), true)
    act(() => dialog.cancel().click())
    assert.deepEqual(dialog.calls, { ok: 0, cancel: 1, hide: 1 })
  } finally { dialog.close() }
})

function sourceModule (relative, stubs = {}) {
  const filename = path.resolve(__dirname, '../../..', relative)
  const resolve = require('node:module').createRequire(filename)
  const output = { exports: {} }
  // Only host/presentation dependencies are stubbed; test the real JSX.
  // eslint-disable-next-line no-new-func -- execute the transpiled production component in the test harness
  new Function('require', 'exports', ts.transpileModule(fs.readFileSync(filename, 'utf8'), { fileName: filename, compilerOptions: { jsx: ts.JsxEmit.React, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText)(name => {
    if (Object.hasOwn(stubs, name)) return stubs[name]
    return resolve(name)
  }, output.exports)
  return output.exports
}
const { gistPayloadConfirmation } = sourceModule('libs/remix-ui/file-explorer/src/lib/gist-preview.tsx', {
  '../../../i18n/react': { I18nText: props => props.message },
  '../../../../../apps/remix-ide/src/lib/query-params': class {}
})
for (const action of ['create', 'update']) {
  for (const nested of [false, true]) {
    test(`QA299 ${action} Gist summary Enter preserves disclosure without publication (${nested})`, () => {
      const dialog = confirmation()
      try {
        const payload = { description: 'Synthetic fixture', public: true, files: { 'A.sol': { content: 'contract A {}' } } }
        dialog.render({ message: gistPayloadConfirmation(payload, JSON.stringify(payload), 'a public gist', action), okLabel: action === 'create' ? 'Create public gist' : 'Update gist' })
        const summary = dialog.container.querySelector('summary')
        assert.equal(summary.textContent, 'Review exact GitHub API payload')
        const target = nested ? summary.appendChild(document.createElement('span')) : summary
        act(() => summary.focus())
        let native
        act(() => { native = target.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true })) })
        assert.equal(native, true, 'the browser must own summary expansion')
        assert.deepEqual(dialog.calls, { ok: 0, cancel: 0, hide: 0 })
        act(() => dialog.ok().click())
        assert.deepEqual(dialog.calls, { ok: 1, cancel: 0, hide: 1 }, 'explicit confirmation remains available')
      } finally { dialog.close() }
    })
  }
}
for (const tag of ['audio', 'video', 'button', 'a', 'textarea', 'select', 'contenteditable']) {
  test(`QA299 React ${tag} Enter remains native and cannot confirm`, () => {
    const dialog = confirmation()
    try {
      const props = tag === 'contenteditable' ? { contentEditable: true, tabIndex: 0 } : tag === 'a' ? { href: '#review' } : { controls: tag === 'audio' || tag === 'video', tabIndex: 0 }
      dialog.render({ message: React.createElement(tag === 'contenteditable' ? 'div' : tag, { ...props, 'data-control': true }) })
      const target = dialog.container.querySelector('[data-control]')
      let native
      act(() => { native = target.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true })) })
      assert.equal(native, true); assert.deepEqual(dialog.calls, { ok: 0, cancel: 0, hide: 0 })
    } finally { dialog.close() }
  })
}
for (const label of ['Cancel', undefined]) {
  test(`QA299 React close invokes cancellation even without a footer cancel button (${label})`, () => {
    const dialog = confirmation()
    try {
      dialog.render({ cancelLabel: label, beforeConfirm: () => assert.fail('close is not confirmation') })
      act(() => dialog.container.querySelector('.modal-close').click())
      assert.deepEqual(dialog.calls, { ok: 0, cancel: 1, hide: 1 })
    } finally { dialog.close() }
  })
}
test('QA299 React close still hides an informational dialog without a cancellation callback', () => {
  const dialog = confirmation()
  try {
    dialog.render({ cancelFn: undefined, cancelLabel: undefined })
    act(() => dialog.container.querySelector('.modal-close').click())
    assert.deepEqual(dialog.calls, { ok: 0, cancel: 0, hide: 1 })
  } finally { dialog.close() }
})
test('QA299 React cancellation failures use the common hide and error handling path', async () => {
  const errors = []; const previous = console.error; console.error = (...args) => errors.push(args)
  try {
    for (const asynchronous of [false, true]) {
      const dialog = confirmation()
      try {
        dialog.render({ cancelFn: () => { if (asynchronous) return Promise.reject(new Error('cancel failed')); throw new Error('cancel failed') } })
        await act(async () => { dialog.container.querySelector('.modal-close').click(); await Promise.resolve() })
        assert.deepEqual(dialog.calls, { ok: 0, cancel: 0, hide: 1 })
      } finally { dialog.close() }
    }
    assert.equal(errors.length, 2)
  } finally { console.error = previous }
})

function actualUpload (globals) {
  const filename = path.resolve(__dirname, '../../../libs/remix-ui/file-explorer/src/lib/file-explorer.tsx')
  const source = fs.readFileSync(filename, 'utf8')
  const tree = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  let declaration
  const visit = node => { if (ts.isVariableDeclaration(node) && node.name.getText(tree) === 'uploadFile') declaration = node; ts.forEachChild(node, visit) }
  visit(tree); assert.ok(declaration)
  const code = ts.transpileModule('const upload = ' + declaration.initializer.getText(tree), { fileName: filename, compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2020 } }).outputText
  // eslint-disable-next-line no-new-func -- execute the extracted production upload loop with test dependencies
  return new Function(...Object.keys(globals), code + '\nreturn upload;')(...Object.values(globals))
}
for (const nextAction of ['Cancel', 'OK']) {
  test(`QA299 closing first overwrite settles the actual upload loop; second file can ${nextAction}`, async () => {
    const dialogs = []; const writes = []; const files = [{ name: 'first.txt', content: 'FIRST_NEW' }, { name: 'second.txt', content: 'SECOND_NEW' }]
    let completed = false
    const upload = actualUpload({
      fileSystem: { provider: { provider: { exists: async () => true, set: async (name, content) => { writes.push({ name, content }); return true } } } },
      getFocusedFolder: () => 'qa',
      state: { expandPath: [] },
      setState: () => {},
      helper: { checkSpecialChars: () => false },
      registry: { get: () => ({ api: { get: () => '' } }) },
      FileReader: class { readAsArrayBuffer (file) { this.result = new TextEncoder().encode(file.content).buffer; queueMicrotask(() => this.onload()) } },
      uiError: message => new Error(message),
      modal: (title, message, okLabel, okFn, cancelLabel, cancelFn) => {
        const dialog = confirmation()
        dialog.render({ title, message, okLabel, cancelLabel, okFn: () => { dialog.calls.ok++; okFn() }, cancelFn: () => { dialog.calls.cancel++; cancelFn() } })
        dialogs.push(dialog)
      }
    })
    try {
      const target = { files, value: 'selected' }; let pending
      await act(async () => { pending = upload(target).then(() => { completed = true }); await Promise.resolve() })
      assert.equal(target.value, ''); assert.equal(dialogs.length, 1); assert.equal(completed, false)
      assert.match(dialogs[0].container.textContent, /first\.txt/)
      await act(async () => { dialogs[0].container.querySelector('.modal-close').click(); await Promise.resolve() })
      assert.deepEqual(dialogs[0].calls, { ok: 0, cancel: 1, hide: 1 })
      assert.equal(dialogs.length, 2, 'closing must release the first overwrite promise')
      assert.match(dialogs[1].container.textContent, /second\.txt/)
      await act(async () => { (nextAction === 'OK' ? dialogs[1].ok() : dialogs[1].cancel()).click(); await pending })
      assert.equal(completed, true)
      assert.deepEqual(writes, nextAction === 'OK' ? [{ name: 'qa/second.txt', content: 'SECOND_NEW' }] : [])
    } finally { for (const dialog of dialogs) dialog.close() }
  })
}
