/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
// TRONIDE-301: a key held down or pressed again while a dialog opens belongs to
// the gesture that opened it, and clicking dialog text never changes the action
// Enter will run. Both the legacy and the React dialog are exercised for real.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')
const { JSDOM } = require(require.resolve('jsdom', { paths: [path.dirname(require.resolve('nightwatch/package.json'))] }))
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost' })
global.window = dom.window; global.document = dom.window.document
Object.defineProperty(global, 'navigator', { configurable: true, value: dom.window.navigator })
global.getComputedStyle = dom.window.getComputedStyle
global.IS_REACT_ACT_ENVIRONMENT = true
const React = require('react')
const { createRoot } = require('react-dom/client')
const { act } = require('react-dom/test-utils')
const modal = require('../src/app/ui/modaldialog')
const file = require.resolve('../../../libs/remix-ui/modal-dialog/src/lib/remix-ui-modal-dialog.tsx')
const localRequire = require('node:module').createRequire(file)
const loaded = { exports: {} }
// eslint-disable-next-line no-new-func
new Function('require', 'exports', ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.React, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText)(name => {
  if (name.endsWith('.css')) return {}
  if (name === '../../../i18n/react') return { I18nText: props => props.message, I18nElement: ({ as, i18nAttrs, ...props }) => React.createElement(as, props, props.children) }
  return localRequire(name)
}, loaded.exports)

const realNow = Date.now
let clock = 1_000_000
// Each case starts long after any earlier key gesture.
test.beforeEach(() => { clock += 10_000; Date.now = () => clock })
test.afterEach(() => { Date.now = realNow })
const later = () => { clock += 600 }
const press = (target, keyCode, init = {}) => {
  const event = new window.KeyboardEvent('keydown', { keyCode, key: keyCode === 32 ? ' ' : 'Enter', bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(event)
  return event
}
const release = (target, keyCode) => {
  const event = new window.KeyboardEvent('keyup', { keyCode, key: ' ', bubbles: true, cancelable: true })
  target.dispatchEvent(event)
  return event
}
const typed = target => target.dispatchEvent(new window.Event('input', { bubbles: true }))
const dark = button => button.classList.contains('btn-dark')
// The Enter/Space press that opens a dialog, e.g. on "Create" in the template picker.
const opener = document.createElement('button'); document.body.appendChild(opener)
const keyGesture = (keyCode = 13) => press(opener, keyCode)
// jsdom has no layout, so the legacy focusInitial falls back to the container.
// Tests focus the action a browser focuses, as the reported dialogs do.

function legacy (focusSelector, body = document.createElement('div')) {
  const calls = { ok: 0, cancel: 0 }
  const request = modal('Replace SimpleStorage files?', body, { label: 'Replace', fn: () => calls.ok++ }, { label: 'Cancel', fn: () => calls.cancel++ }, focusSelector)
  return { request, calls, ok: request.container.querySelector('#modal-footer-ok'), cancel: request.container.querySelector('#modal-footer-cancel') }
}

test('legacy: a dialog opened by Enter ignores the next Enter, a later Enter confirms', () => {
  keyGesture()
  const { request, calls, ok } = legacy('#modal-footer-ok')
  try {
    ok.focus()
    // On the focused button the browser would run a native click unless prevented.
    assert.equal(press(ok, 13).defaultPrevented, true)
    assert.equal(press(request.container, 13).defaultPrevented, true)
    assert.equal(calls.ok + calls.cancel, 0)
    assert.equal(request.container.isConnected, true)
    later()
    assert.equal(press(ok, 13).defaultPrevented, false, 'a deliberate Enter keeps native activation')
    press(request.container, 13)
    assert.equal(calls.ok, 1)
  } finally { request.hide() }
})

test('legacy: a held Enter (repeat) never confirms', () => {
  const { request, calls, ok } = legacy('#modal-footer-ok')
  try {
    assert.equal(press(ok, 13, { repeat: true }).defaultPrevented, true)
    assert.equal(press(request.container, 13, { repeat: true }).defaultPrevented, true)
    assert.equal(calls.ok + calls.cancel, 0)
  } finally { request.hide() }
})

test('legacy: Space on an action within the window is dropped on keydown and keyup', () => {
  keyGesture(32)
  const { request, calls, ok } = legacy('#modal-footer-ok')
  try {
    assert.equal(press(ok, 32).defaultPrevented, true)
    assert.equal(release(ok, 32).defaultPrevented, true)
    later()
    assert.equal(press(ok, 32).defaultPrevented, false)
    assert.equal(release(ok, 32).defaultPrevented, false)
    assert.equal(calls.ok + calls.cancel, 0)
  } finally { request.hide() }
})

test('legacy: editors in the body keep their native Enter during the window', () => {
  const body = document.createElement('div')
  body.innerHTML = '<textarea></textarea><div contenteditable="true" tabindex="0">x</div>'
  keyGesture()
  const { request, calls } = legacy(undefined, body)
  try {
    for (const target of body.children) assert.equal(press(target, 13).defaultPrevented, false)
    assert.equal(calls.ok + calls.cancel, 0)
  } finally { request.hide() }
})

test('legacy: a double Enter cannot confirm the next queued confirmation', () => {
  let second; let replaced = 0
  const first = modal('Start from template', document.createElement('div'), { label: 'Create', fn: () => { second = modal('Replace SimpleStorage files?', document.createElement('div'), { label: 'Replace', fn: () => replaced++ }, { label: 'Cancel', fn: () => {} }) } })
  try {
    press(first.container, 13)
    assert.ok(second && second.container.isConnected)
    const replace = second.container.querySelector('#modal-footer-ok')
    replace.focus()
    assert.equal(press(replace, 13).defaultPrevented, true)
    press(second.container, 13)
    assert.equal(replaced, 0, 'the replacement was never seen')
    later()
    press(second.container, 13)
    assert.equal(replaced, 1)
  } finally { first.hide(); second?.hide() }
})

test('legacy: a dialog opened by the pointer accepts an immediate Enter (TRONIDE-250)', () => {
  keyGesture()
  opener.dispatchEvent(new window.Event('pointerdown', { bubbles: true }))
  let second; let accepted = 0
  const first = modal('First', document.createElement('div'), { fn: () => { second = modal('Confirm', null, { fn: () => accepted++ }) } })
  try {
    first.container.querySelector('#modal-footer-ok').dispatchEvent(new window.MouseEvent('click', { detail: 1, bubbles: true }))
    press(second.container, 13)
    assert.equal(accepted, 1)
  } finally { first.hide(); second?.hide() }
})

test('legacy: typing in the new dialog ends the handoff', () => {
  const input = document.createElement('input')
  keyGesture()
  const { request, calls } = legacy(undefined, input)
  try {
    input.focus(); input.value = 'ab'; typed(input)
    press(input, 13)
    assert.equal(calls.ok, 1)
  } finally { request.hide() }
})

test('legacy: clicking dialog text keeps a default-cancel choice', () => {
  const body = document.createElement('div'); body.textContent = 'git@example.invalid:team/repo.git'
  const { request, calls, ok, cancel } = legacy('#modal-footer-cancel', body)
  try {
    cancel.focus()
    assert.equal(dark(cancel), true)
    request.container.focus(); body.click()
    request.container.querySelector('#modal-title-h6').click()
    assert.equal(dark(cancel), true, 'clicking text does not select the dangerous action')
    assert.equal(dark(ok), false)
    press(request.container, 13)
    assert.deepEqual(calls, { ok: 0, cancel: 1 })
  } finally { request.hide() }
})

test('legacy: actions and form controls still choose the Enter action', () => {
  const input = document.createElement('input')
  const { request, ok, cancel } = legacy('#modal-footer-cancel', input)
  try {
    ok.focus(); assert.equal(dark(ok), true)
    cancel.focus(); assert.equal(dark(cancel), true)
    input.focus(); assert.equal(dark(ok), true)
  } finally { request.hide() }
})

function react (overrides = {}) {
  const container = document.createElement('div'); document.body.appendChild(container)
  const root = createRoot(container)
  const calls = { ok: 0, cancel: 0 }
  const props = { title: 'Confirm overwrite', message: React.createElement('p', null, 'The file a.sol already exists!'), okLabel: 'OK', cancelLabel: 'Cancel', okFn: () => calls.ok++, cancelFn: () => calls.cancel++, handleHide: () => {}, hide: false, ...overrides }
  const render = changes => act(() => root.render(React.createElement(loaded.exports.ModalDialog, Object.assign(props, changes))))
  render({})
  return {
    calls,
    render,
    content: () => container.querySelector('.modal-content'),
    ok: () => container.querySelector('.modal-ok'),
    cancel: () => container.querySelector('.modal-cancel'),
    press: (target, keyCode, init) => { let event; act(() => { event = press(target, keyCode, init) }); return event },
    release: (target, keyCode) => { let event; act(() => { event = release(target, keyCode) }); return event },
    done: () => { act(() => root.unmount()); container.remove() }
  }
}

test('React: a dialog opened by Enter ignores the next Enter, a later Enter confirms', () => {
  keyGesture()
  const dialog = react()
  try {
    assert.equal(document.activeElement, dialog.ok())
    assert.equal(dialog.press(dialog.ok(), 13).defaultPrevented, true)
    assert.equal(dialog.press(dialog.content(), 13).defaultPrevented, true)
    assert.deepEqual(dialog.calls, { ok: 0, cancel: 0 })
    later()
    dialog.press(dialog.content(), 13)
    assert.equal(dialog.calls.ok, 1)
  } finally { dialog.done() }
})

test('React: a held Enter (repeat) never confirms', () => {
  const dialog = react()
  try {
    assert.equal(dialog.press(dialog.content(), 13, { repeat: true }).defaultPrevented, true)
    assert.deepEqual(dialog.calls, { ok: 0, cancel: 0 })
  } finally { dialog.done() }
})

for (const renderer of ['legacy', 'React']) {
  test(renderer + ': holding Space on the opener starts the 500 ms guard on release', () => {
    keyGesture(32)
    clock += 800
    release(opener, 32) // Native buttons activate on keyup, even with key repeat off.
    const dialog = renderer === 'legacy' ? legacy('#modal-footer-ok') : react()
    const action = renderer === 'legacy' ? dialog.ok : dialog.ok()
    const surface = renderer === 'legacy' ? dialog.request.container : dialog.content()
    const keydown = renderer === 'legacy' ? press : dialog.press
    try {
      clock += 499
      assert.equal(keydown(action, 13).defaultPrevented, true)
      assert.equal(dialog.calls.ok, 0)
      clock++
      keydown(surface, 13)
      assert.equal(dialog.calls.ok, 1)
    } finally {
      if (renderer === 'legacy') dialog.request.hide()
      else dialog.done()
    }
  })
}

test('React: Space on an action within the window is dropped on keydown and keyup', () => {
  keyGesture(32)
  const dialog = react()
  try {
    assert.equal(dialog.press(dialog.ok(), 32).defaultPrevented, true)
    assert.equal(dialog.release(dialog.ok(), 32).defaultPrevented, true)
    assert.deepEqual(dialog.calls, { ok: 0, cancel: 0 })
  } finally { dialog.done() }
})

test('React: the next confirmation opened by Enter restarts the window', () => {
  const dialog = react()
  try {
    dialog.press(dialog.content(), 13)
    assert.equal(dialog.calls.ok, 1)
    dialog.render({ hide: true })
    dialog.render({ hide: false, okFn: () => dialog.calls.ok++ })
    assert.equal(dialog.press(dialog.ok(), 13).defaultPrevented, true)
    dialog.press(dialog.content(), 13)
    assert.equal(dialog.calls.ok, 1, 'the second confirm overwrite was never seen')
    later()
    dialog.press(dialog.content(), 13)
    assert.equal(dialog.calls.ok, 2)
  } finally { dialog.done() }
})

test('React: a pointer gesture supersedes the earlier key and accepts an immediate Enter', () => {
  keyGesture()
  opener.dispatchEvent(new window.Event('pointerdown', { bubbles: true }))
  const dialog = react()
  try {
    dialog.press(dialog.content(), 13)
    assert.equal(dialog.calls.ok, 1)
  } finally { dialog.done() }
})

test('React: typing in the new dialog ends the handoff', () => {
  keyGesture()
  const dialog = react({ message: React.createElement('input') })
  try {
    const input = dialog.content().querySelector('input')
    act(() => { input.value = 'ab'; typed(input) })
    dialog.press(input, 13)
    assert.equal(dialog.calls.ok, 1)
  } finally { dialog.done() }
})

test('React: editors in the body keep their native Enter during the window', () => {
  keyGesture()
  const dialog = react({ message: React.createElement('textarea') })
  try {
    const textarea = dialog.content().querySelector('textarea')
    assert.equal(dialog.press(textarea, 13).defaultPrevented, false)
    assert.deepEqual(dialog.calls, { ok: 0, cancel: 0 })
  } finally { dialog.done() }
})

test('React: clicking dialog text keeps the cancel choice', () => {
  const dialog = react()
  try {
    act(() => dialog.cancel().focus())
    assert.equal(dark(dialog.cancel()), true)
    act(() => dialog.content().focus())
    assert.equal(dark(dialog.cancel()), true, 'focusing the dialog surface does not select OK')
    assert.equal(dark(dialog.ok()), false)
    dialog.press(dialog.content(), 13)
    assert.deepEqual(dialog.calls, { ok: 0, cancel: 1 })
  } finally { dialog.done() }
})
