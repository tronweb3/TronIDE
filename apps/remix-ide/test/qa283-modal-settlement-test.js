'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const native = path.join(__dirname, 'frontend-incremental-fixes-test.js')
const harness = new Module(native, module)
harness.filename = native; harness.paths = Module._nodeModulePaths(path.dirname(native))
const source = fs.readFileSync(native, 'utf8')
harness._compile(source.slice(0, source.indexOf('\ntest(')) + '\nmodule.exports = { loadSource };', native)
const { loadSource } = harness.exports
const modal = require('../src/app/ui/modaldialog')
const custom = loadSource('app/ui/modal-dialog-custom.js', { '../../lib/helper.js': {}, '@remix-project/remix-lib': {} })
const i18n = require('../../../libs/remix-ui/i18n')
function key (target, code) { target.dispatchEvent(new window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, keyCode: code })) }
function selectCancel (request) {
  request.container.focus(); request.container.querySelector('#modal-body-id').click(); key(request.container, 39)
  assert.equal(request.container.querySelector('#modal-footer-cancel').classList.contains('btn-dark'), true)
  assert.equal(request.container.querySelector('#modal-footer-ok').classList.contains('btn-light'), true)
}

for (const locale of ['en', 'zh-CN', 'zh-TW']) {
  for (const action of ['enter', 'ok', 'cancel', 'escape', 'close', 'backdrop', 'hide', 'left-enter']) {
    test(`QA283 ${locale}: ${action} settles confirmation once and releases the next import`, async () => {
      i18n.setLocale(locale)
      let accepted = 0; let cancelled = 0; let next = false; let request
      const result = new Promise(resolve => {
        request = custom.confirm('Replace existing files', 'Conflict', () => { accepted++; resolve(true) }, () => { cancelled++; resolve(false) })
      })
      const queue = result.then(() => { next = true })
      selectCancel(request)
      if (action === 'enter') key(request.container, 13)
      if (action === 'left-enter') { key(request.container, 37); key(request.container, 13) }
      if (action === 'ok' || action === 'cancel') request.container.querySelector('#modal-footer-' + action).click()
      if (action === 'escape') key(request.container, 27)
      if (action === 'close') request.container.querySelector('#modal-close').click()
      if (action === 'backdrop') request.container.click()
      if (action === 'hide') request.hide()
      // Check before awaiting so a lost callback fails instead of hanging the suite.
      assert.equal(accepted, ['ok', 'left-enter'].includes(action) ? 1 : 0)
      assert.equal(accepted + cancelled, 1)
      assert.equal(request.container.isConnected, false)
      request.okListener(); request.cancelListener(); request.hide()
      assert.equal(accepted + cancelled, 1)
      await queue
      assert.equal(next, true)
      i18n.setLocale('en')
    })
  }
}

test('QA283 hiding an accepted keepOpen form does not invoke its cancel handler', () => {
  let accepted = 0; let cancelled = 0
  const request = modal('Form', document.createElement('div'), { keepOpen: true, fn: () => { request.hide(); accepted++ } }, { fn: () => cancelled++ })
  selectCancel(request)
  request.container.querySelector('#modal-footer-ok').click()
  assert.equal(accepted, 1); assert.equal(cancelled, 0)
})

test('QA283 queued confirmations can be hidden without stranding their caller', () => {
  const first = modal('First', document.createElement('div'))
  let cancelled = 0
  const queued = custom.confirm('Queued', 'Conflict', () => assert.fail('must not approve'), () => cancelled++)
  queued.hide(); queued.hide(); first.hide()
  assert.equal(cancelled, 1)
  assert.equal(queued.container.isConnected, false)
})

test('QA283 empty modal scaffolds stay empty and initial highlight selects OK', () => {
  const request = modal(null, null)
  assert.equal(request.container.querySelector('#modal-title-h6').textContent, '')
  assert.equal(request.container.querySelector('#modal-body-id').textContent, '')
  assert.equal(request.container.querySelector('#modal-footer-ok').classList.contains('btn-dark'), true)
  assert.equal(request.container.querySelector('#modal-footer-cancel').classList.contains('btn-light'), true)
  request.hide()
})

// jsdom dispatches key events but does not implement native Enter-to-click.
// Keep that separate from the dialog handler so a second activation is visible.
function focusedKey (code, name) {
  const target = document.activeElement
  const native = target.dispatchEvent(new window.KeyboardEvent('keydown', { key: name, keyCode: code, bubbles: true, cancelable: true }))
  if (native && code === 13 && target.tagName === 'BUTTON') target.click()
  return native
}
for (const title of ['Sign a message', 'Replace existing files']) {
  for (const returnToOK of [false, true]) {
    test(`QA299 legacy ${title}: focus, highlight and Enter agree after arrows (${returnToOK})`, () => {
      const calls = { ok: 0, cancel: 0 }
      const request = modal(title, document.createElement('div'), { fn: () => calls.ok++ }, { fn: () => calls.cancel++ })
      try {
        // The reported sequence first activates the footer through a body click,
        // then tabs to OK. Direct footer focus is checked independently below.
        request.container.focus(); request.container.querySelector('#modal-body-id').click()
        focusedKey(9, 'Tab')
        assert.equal(document.activeElement.id, 'modal-footer-ok')
        focusedKey(39, 'ArrowRight')
        assert.equal(document.activeElement.id, 'modal-footer-cancel')
        assert.ok(document.activeElement.classList.contains('btn-dark'))
        if (returnToOK) focusedKey(37, 'ArrowLeft')
        assert.equal(document.activeElement.id, returnToOK ? 'modal-footer-ok' : 'modal-footer-cancel')
        focusedKey(13, 'Enter')
        assert.deepEqual(calls, { ok: returnToOK ? 1 : 0, cancel: returnToOK ? 0 : 1 })
        assert.equal(request.container.isConnected, false)
        request.okListener(); request.cancelListener()
        assert.equal(calls.ok + calls.cancel, 1)
      } finally { request.hide() }
    })
  }
}
test('QA299 legacy arrows work from the initially focused footer without a body click', () => {
  let cancelled = 0
  const request = modal('Confirm', document.createElement('div'), { fn: () => assert.fail('must cancel') }, { fn: () => cancelled++ })
  try {
    assert.equal(document.activeElement.id, 'modal-footer-ok')
    focusedKey(39, 'ArrowRight')
    assert.equal(document.activeElement.id, 'modal-footer-cancel')
    focusedKey(13, 'Enter')
    assert.equal(cancelled, 1)
  } finally { request.hide() }
})
test('QA299 legacy Tab and direct focus synchronize the default action', () => {
  let cancelled = 0
  const request = modal('Confirm', document.createElement('div'), { fn: () => assert.fail('must cancel') }, { fn: () => cancelled++ })
  try {
    focusedKey(9, 'Tab')
    assert.equal(document.activeElement.id, 'modal-footer-cancel')
    assert.ok(document.activeElement.classList.contains('btn-dark'))
    request.container.querySelector('#modal-footer-ok').focus()
    assert.ok(document.activeElement.classList.contains('btn-dark'))
    request.container.querySelector('#modal-footer-cancel').focus()
    assert.ok(document.activeElement.classList.contains('btn-dark'))
    focusedKey(13, 'Enter')
    assert.equal(cancelled, 1)
  } finally { request.hide() }
})
for (const tag of ['input', 'textarea', 'select', 'contenteditable']) {
  test(`QA299 legacy cancel -> ${tag} restores default confirmation and preserves native keys`, () => {
    const input = document.createElement(tag === 'contenteditable' ? 'div' : tag)
    if (tag === 'contenteditable') { input.setAttribute('contenteditable', 'true'); input.tabIndex = 0 }
    let ok = 0; let cancel = 0
    const request = modal('Edit', input, { fn: () => ok++ }, { fn: () => cancel++ })
    try {
      request.container.querySelector('#modal-footer-cancel').focus()
      assert.ok(document.activeElement.classList.contains('btn-dark'))
      input.focus()
      assert.ok(request.container.querySelector('#modal-footer-ok').classList.contains('btn-dark'))
      for (const code of [37, 39]) assert.equal(focusedKey(code), true)
      assert.equal(document.activeElement, input)
      assert.equal(focusedKey(13, 'Enter'), tag !== 'input')
      assert.equal(ok, tag === 'input' ? 1 : 0)
      assert.equal(cancel, 0)
    } finally { request.hide() }
  })
}
test('QA299 legacy arrow navigation cannot select absent or disabled actions', () => {
  const request = modal('Confirm', document.createElement('div'), {}, { label: '' })
  try {
    focusedKey(39, 'ArrowRight')
    assert.equal(document.activeElement.id, 'modal-footer-ok')
    const cancel = request.container.querySelector('#modal-footer-cancel')
    cancel.style.display = 'inline-block'; cancel.disabled = true
    focusedKey(39, 'ArrowRight')
    assert.equal(document.activeElement.id, 'modal-footer-ok')
    cancel.disabled = false; cancel.focus()
    request.container.querySelector('#modal-footer-ok').hidden = true
    focusedKey(37, 'ArrowLeft')
    assert.equal(document.activeElement, cancel)
  } finally { request.hide() }
})
for (const tag of ['summary', 'audio', 'video']) {
  test(`QA299 legacy ${tag} owns Enter without confirming the dialog`, () => {
    const content = document.createElement(tag === 'summary' ? 'details' : tag)
    if (tag === 'summary') content.innerHTML = '<summary><span>Review payload</span></summary>'
    else { content.setAttribute('controls', ''); content.tabIndex = 0 }
    let ok = 0
    const request = modal('Confirm', content, { fn: () => ok++ })
    try {
      const target = tag === 'summary' ? content.querySelector('span') : content
      const native = target.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true }))
      assert.equal(native, true); assert.equal(ok, 0); assert.equal(request.container.isConnected, true)
    } finally { request.hide() }
  })
}
