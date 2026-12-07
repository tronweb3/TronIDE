/* Copyright © 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const vm = require('node:vm')
const ts = require('typescript')
const { JSDOM } = require(require.resolve('jsdom', { paths: [path.dirname(require.resolve('nightwatch/package.json'))] }))
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://qa.invalid/' })
for (const name of ['window', 'document', 'DOMParser', 'Element', 'Node', 'HTMLElement', 'HTMLButtonElement', 'MutationObserver']) global[name] = dom.window[name]
// jsdom has no layout. Only visibility measurement is supplied; focus, events,
// HTML parsing, DOMPurify, text nodes and the modal queue are real implementations.
window.HTMLElement.prototype.getClientRects = function () { return this.isConnected && !this.hidden && this.style.display !== 'none' ? [{ width: 100, height: 20 }] : [] }

function loadSource (relative, services = {}) {
  const filename = path.resolve(__dirname, '../src', relative)
  const loaded = new Module(filename, module)
  loaded.filename = filename
  loaded.paths = Module._nodeModulePaths(path.dirname(filename))
  const normalRequire = loaded.require.bind(loaded)
  loaded.require = name => Object.hasOwn(services, name) ? services[name] : normalRequire(name)
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, esModuleInterop: true }
  }).outputText, filename)
  return loaded.exports
}

const sanitizer = loadSource('lib/remixBleach.js')
// These helpers belong to unrelated account/transaction prompts, not alert().
const custom = loadSource('app/ui/modal-dialog-custom.js', { '../../lib/helper.js': {}, '@remix-project/remix-lib': {} })
const i18n = require('../../../libs/remix-ui/i18n')
const debuggerPath = path.resolve(__dirname, '../src/app/tabs/debugger-tab.js')
const debuggerSource = ts.createSourceFile(debuggerPath, fs.readFileSync(debuggerPath, 'utf8'), ts.ScriptTarget.Latest, true)
const debuggerClass = debuggerSource.statements.find(node => ts.isClassDeclaration(node) && node.name.text === 'DebuggerTab')
const method = debuggerClass.members.find(node => node.name?.getText(debuggerSource) === 'showMessage')
// Execute the actual debugger entry method without starting the compiler/VM.
const showMessage = vm.runInNewContext('({' + method.getText(debuggerSource) + '}).showMessage', { modalDialogCustom: custom, remixBleach: sanitizer, decode: require('he').decode })

function fragment (html) {
  const host = document.createElement('div')
  host.innerHTML = html
  return host
}

for (const [name, href] of [
  ['javascript', 'javascript:window.__bleachProbe=1'],
  ['mixed case', 'JaVaScRiPt:window.__bleachProbe=1'],
  ['entity encoded', 'java&#x73;cript:window.__bleachProbe=1'],
  ['control characters', 'java&#x09;&#x0a;script:window.__bleachProbe=1'],
  ['data HTML', 'data:text/html,<script>window.__bleachProbe=1</script>'],
  ['vbscript', 'vbscript:msgbox(1)']
]) {
  test('real DOM sanitizer removes unsafe URL: ' + name, () => {
    const output = fragment(sanitizer.sanitize('<a href="' + href + '" onclick="window.__bleachProbe=2">Trace</a>'))
    const link = output.querySelector('a')
    assert.ok(link)
    assert.equal(link.textContent, 'Trace')
    assert.equal(link.hasAttribute('href'), false)
    assert.equal(link.hasAttribute('onclick'), false)
  })
}

for (const href of ['https://example.com/help?x=1&y=2', 'http://example.com/help', 'mailto:qa@example.com', '/help', '#trace']) {
  test('real DOM sanitizer preserves public link: ' + href, () => {
    const output = fragment(sanitizer.sanitize('<a href="' + href + '">Help</a>'))
    assert.equal(output.querySelector('a').getAttribute('href'), href)
    assert.equal(output.textContent, 'Help')
  })
}

test('real DOM sanitizer preserves formatting, case-insensitive tags, Unicode and text entities', () => {
  const output = fragment(sanitizer.sanitize('<P><B>调试</B> <EM>trace</EM> <STRONG>A &amp; B</STRONG> &lt;input&gt;</P>'))
  assert.equal(output.innerHTML, '<p><b>调试</b> <em>trace</em> <strong>A &amp; B</strong> &lt;input&gt;</p>')
  assert.equal(output.textContent, '调试 trace A & B <input>')
  assert.equal(output.querySelector('input'), null)
})

test('real DOM sanitizer strips event, style and data attributes from allowed tags', () => {
  const output = fragment(sanitizer.sanitize('<b onmouseover="window.__bleachProbe=1" style="position:fixed" data-command="run">Trace</b>'))
  assert.equal(output.innerHTML, '<b>Trace</b>')
})

for (const mode of ['white', 'black']) {
  test('real DOM sanitizer cannot opt executable elements back in: ' + mode, () => {
    const forbidden = ['script', 'style', 'iframe', 'object', 'embed', 'template', 'svg', 'math']
    const source = '<script>window.__bleachProbe=1</script><style>body{display:none}</style><iframe srcdoc="x"></iframe><object>x</object><embed src=x><template><b>x</b></template><svg onload="window.__bleachProbe=2"></svg><math><mi>x</mi></math><p>Visible trace</p>'
    const output = fragment(sanitizer.sanitize(source, { mode, list: mode === 'white' ? [...forbidden, 'p'] : [] }))
    assert.equal(output.querySelector(forbidden.join(',')), null)
    assert.ok(output.textContent.includes('Visible trace'))
  })
}

test('real DOM sanitizer applies custom tag lists without weakening attribute filtering', () => {
  const input = '<P><B>bold</B><I onclick="window.__bleachProbe=1">italic</I></P>'
  assert.equal(sanitizer.sanitize(input, { list: ['P', 'I', 42, 'invalid tag'] }), '<p>bold<i>italic</i></p>')
  assert.equal(sanitizer.sanitize(input, { mode: 'black', list: ['B'] }), '<p>bold<i>italic</i></p>')
  assert.equal(sanitizer.sanitize(input, { list: [] }), 'bolditalic')
  assert.throws(() => sanitizer.sanitize(input, { list: 'p' }), /must be an array/)
  assert.throws(() => sanitizer.sanitize(input, { mode: 'unknown' }), /Unknown sanitization mode/)
})

for (const input of [
  '<p><b>Trace</p></b><a href="java&#115;cript:window.__bleachProbe=1">Help',
  '<svg><g/onload=window.__bleachProbe=1//<p>Trace</p>',
  '<math><mtext><table><mglyph><style><!--</style><img title="--><img src=x onerror=window.__bleachProbe=1>">',
  '<a href="javascript:window.__bleachProbe=1" title=">">Trace</a><!--<script>bad</script>-->'
]) {
  test('real DOM sanitizer remains safe after malformed markup is reparsed: ' + input.slice(0, 24), () => {
    const clean = sanitizer.sanitize(input)
    const output = fragment(clean)
    assert.equal(output.querySelector('script,style,img,svg,math,iframe,object,embed,template'), null)
    for (const element of output.querySelectorAll('*')) {
      for (const attr of element.attributes) {
        assert.equal(attr.name, 'href')
        assert.doesNotMatch(attr.value.replace(/\s/g, ''), /^(?:javascript|vbscript|data):/i)
      }
    }
    assert.equal(sanitizer.sanitize(output.innerHTML), clean)
  })
}

test('real DOM sanitizer encodes only after cleaning and handles empty/non-string input', () => {
  const encoded = sanitizer.sanitize('<b onclick="window.__bleachProbe=1">Trace</b>', { encode_entities: true })
  const output = fragment(encoded)
  assert.equal(output.textContent, '<b>Trace</b>')
  assert.equal(output.children.length, 0)
  assert.equal(sanitizer.sanitize(null), '')
  assert.equal(sanitizer.sanitize(undefined), '')
  assert.equal(sanitizer.sanitize(42), '42')
  assert.equal(sanitizer.sanitize(false), 'false')
})

test('real DOM analyzer handles quoted attributes, nested elements and repeated calls', () => {
  const input = '<P><a title="two words = value" href="/help?a=1&amp;b=2">Help</a></P>'
  const entries = sanitizer.analyze(input)
  assert.deepEqual(entries.map(entry => entry.name), ['p', 'a'])
  assert.deepEqual(entries[1].attr, [{ name: 'title', value: 'two words = value' }, { name: 'href', value: '/help?a=1&b=2' }])
  assert.deepEqual(sanitizer.analyze(input), entries)
  assert.deepEqual(sanitizer.analyze(null), [])
})

for (const locale of ['en', 'zh-CN', 'zh-TW']) {
  test('debugger alert displays cleaned markup as inert text: ' + locale, () => {
    i18n.setLocale(locale)
    const source = '<a href="javascript:window.__bleachProbe=1" onclick="window.__bleachProbe=2">查看交易</a><b>Trace</b>'
    showMessage('<img src=x onerror=window.__bleachProbe=3>', source)
    const body = document.querySelector('#modal-body-id')
    assert.ok(body, 'the actual debugger method opened a modal')
    try {
      assert.equal(body.textContent, '<a>查看交易</a><b>Trace</b>')
      assert.equal(body.querySelector('*').children.length, 0)
      assert.equal(document.querySelector('#modal-title-h6').textContent, '<img src=x onerror=window.__bleachProbe=3>')
      assert.equal(document.querySelector('#modal-title-h6 img'), null)
      assert.equal(document.querySelector('#modal-footer-cancel').style.display, 'none')
      assert.equal(window.__bleachProbe, undefined)
      assert.equal(document.activeElement.id, 'modal-footer-ok')
    } finally {
      document.querySelector('#modal-footer-ok').click()
      i18n.setLocale('en')
    }
    assert.equal(body.isConnected, false)
  })
}

for (const action of ['ok', 'escape', 'close']) {
  test('debugger alert ' + action + ' releases the queue and restores editor focus', () => {
    const editor = document.createElement('textarea')
    document.body.append(editor)
    editor.focus()
    showMessage('First trace', 'First plain message')
    showMessage('Second trace', 'Second plain message')
    assert.equal(document.querySelectorAll('#modal-body-id').length, 1)
    assert.equal(document.querySelector('#modal-body-id').textContent, 'First plain message')
    if (action === 'ok') document.querySelector('#modal-footer-ok').click()
    if (action === 'close') document.querySelector('#modal-close').click()
    if (action === 'escape') document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true, cancelable: true }))
    assert.equal(document.querySelector('#modal-body-id').textContent, 'Second plain message')
    assert.equal(document.activeElement.id, 'modal-footer-ok')
    document.querySelector('#modal-footer-ok').click()
    assert.equal(document.querySelector('#modal-body-id'), null)
    assert.equal(document.activeElement, editor)
    editor.remove()
  })
}

test('debugger alert preserves ordinary error text without exposing HTML entity syntax', () => {
  const message = 'Execution failed: A & B; expected amount < limit; 调试失败'
  showMessage('Trace error', message)
  try {
    assert.equal(document.querySelector('#modal-body-id').textContent, message)
    assert.equal(document.querySelector('#modal-body-id').querySelector('script,img,a'), null)
  } finally {
    document.querySelector('#modal-footer-ok').click()
  }
})

for (const [message, expected] of [
  ['&lt;img src=x onerror=window.__bleachProbe=1&gt;', '<img src=x onerror=window.__bleachProbe=1>'],
  ['&amp;lt;img src=x onerror=window.__bleachProbe=1&amp;gt;', '&lt;img src=x onerror=window.__bleachProbe=1&gt;']
]) {
  test('debugger alert decodes exactly once and keeps encoded markup inert: ' + message, () => {
    showMessage('Trace error', message)
    try {
      const body = document.querySelector('#modal-body-id')
      assert.equal(body.textContent, expected)
      assert.equal(body.querySelector('img,script'), null)
      assert.equal(window.__bleachProbe, undefined)
    } finally {
      document.querySelector('#modal-footer-ok').click()
    }
  })
}

test.after(() => dom.window.close())
