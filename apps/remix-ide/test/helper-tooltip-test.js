/* Copyright © 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { JSDOM } = require(require.resolve('jsdom', { paths: [path.dirname(require.resolve('nightwatch/package.json'))] }))
const dom = new JSDOM('<html><body></body></html>', { url: 'https://qa.invalid/' })
for (const name of ['window', 'document', 'HTMLElement', 'Node', 'navigator']) Object.defineProperty(global, name, { configurable: true, writable: true, value: dom.window[name] })
const { helpTooltip } = require('../../../libs/remix-ui/helper-tooltip')
const { closeHelp } = require('../../../libs/remix-ui/helper-tooltip/shared')
const { html } = require('../../../libs/remix-ui/i18n/dom')
const i18n = require('../../../libs/remix-ui/i18n/runtime')
const tick = () => new Promise(resolve => setTimeout(resolve, 0))
i18n.registerMessages({ 'zh-CN': require('../../../libs/remix-ui/i18n/locales/zh-CN.json'), 'zh-TW': require('../../../libs/remix-ui/i18n/locales/zh-TW.json') })

function fixture (message = 'Changes apply immediately and are remembered on this browser. Code and contract data are not translated.') {
  document.querySelectorAll('[data-help-tooltip]').forEach(closeHelp)
  document.body.replaceChildren()
  i18n.setLocale('en')
  const root = helpTooltip(message)
  document.body.append(root)
  return { root, button: root.querySelector('button'), tip: root.querySelector('[role="tooltip"]') }
}

test('hover, keyboard and touch/click disclose help without activating a parent action', () => {
  const { root, button, tip } = fixture()
  let actions = 0
  root.parentElement.onclick = () => { actions++ }
  assert.equal(tip.hidden, true)
  assert.equal(button.type, 'button')
  assert.equal(button.querySelector('svg').getAttribute('aria-hidden'), 'true')
  assert.equal(button.getAttribute('aria-describedby'), tip.id)
  root.dispatchEvent(new window.MouseEvent('mouseenter'))
  assert.equal(tip.hidden, false)
  root.dispatchEvent(new window.MouseEvent('mouseleave'))
  assert.equal(tip.hidden, true)
  button.focus()
  button.click()
  root.dispatchEvent(new window.MouseEvent('mouseleave'))
  assert.equal(tip.hidden, false, 'focus followed by the first click pins instead of closing')
  assert.equal(button.getAttribute('aria-expanded'), 'true')
  button.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  assert.equal(tip.hidden, true)
  assert.equal(document.activeElement, button)
  assert.equal(actions, 0)
  root.parentElement.onclick = null
})

test('viewport edges flip and clamp; scrolling follows visible anchors and dismisses hidden ones', () => {
  const { root, button, tip } = fixture()
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 700 })
  button.getBoundingClientRect = () => ({ left: 365, right: 389, top: 665, bottom: 689 })
  tip.getBoundingClientRect = () => ({ width: 300, height: 100 })
  root.dispatchEvent(new window.MouseEvent('mouseenter'))
  assert.equal(tip.style.left, '82px')
  assert.equal(tip.style.top, '565px')
  document.dispatchEvent(new window.Event('scroll'))
  assert.equal(tip.hidden, false, 'queued focus/hover scrolling must not close help')
  button.getBoundingClientRect = () => ({ left: 100, right: 124, top: 200, bottom: 224 })
  document.dispatchEvent(new window.Event('scroll'))
  assert.equal(tip.style.left, '82px')
  assert.equal(tip.style.top, '224px')
  button.getBoundingClientRect = () => ({ left: 100, right: 124, top: -30, bottom: -6 })
  document.dispatchEvent(new window.Event('scroll'))
  assert.equal(tip.hidden, true)
  assert.equal(button.getAttribute('aria-expanded'), 'false')
})

test('scrolling inside help preserves it while a clipped anchor dismisses it', () => {
  const { root, button, tip } = fixture()
  button.getBoundingClientRect = () => ({ left: 100, right: 124, top: 200, bottom: 224 })
  document.elementFromPoint = () => button.querySelector('svg')
  try {
    button.click()
    document.dispatchEvent(new window.Event('scroll'))
    assert.equal(tip.hidden, false, 'the SVG icon is part of the visible trigger')
    document.elementFromPoint = () => document.body
    tip.dispatchEvent(new window.Event('scroll'))
    assert.equal(tip.hidden, false)
    root.dispatchEvent(new window.Event('scroll'))
    assert.equal(tip.hidden, true, 'a trigger behind a panel must not leave stale help')
  } finally {
    delete document.elementFromPoint
  }
})

test('only one tooltip is open; outside click, blur, resize and removal dismiss it', async () => {
  const { root, button, tip } = fixture()
  const second = helpTooltip('Compiler')
  document.body.append(second)
  assert.notEqual(second.querySelector('[role="tooltip"]').id, tip.id)
  button.click()
  second.querySelector('button').click()
  assert.equal(tip.hidden, true)
  document.body.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true }))
  assert.equal(second.querySelector('[role="tooltip"]').hidden, true)
  button.focus()
  second.querySelector('button').focus()
  assert.equal(tip.hidden, true)
  window.dispatchEvent(new window.Event('resize'))
  assert.equal(second.querySelector('[role="tooltip"]').hidden, true)
  button.click()
  root.remove()
  await tick()
  assert.equal(tip.hidden, true)
})

test('yo morphs and locale changes preserve translated, escaped help without stale node handlers', async () => {
  const { root } = fixture()
  root.querySelector('button').click()
  html.update(root, helpTooltip('Changes apply immediately and are remembered on this browser. Code and contract data are not translated.'))
  await tick()
  const button = root.querySelector('button')
  const tip = root.querySelector('[role="tooltip"]')
  assert.equal(button.getAttribute('aria-describedby'), tip.id)
  button.click()
  assert.equal(tip.hidden, false)
  for (const [locale, expected] of [['zh-CN', '代码和合约数据不会被翻译'], ['zh-TW', '程式碼和合約資料不會被翻譯']]) {
    i18n.setLocale(locale)
    assert.ok(tip.textContent.includes(expected), tip.textContent)
    assert.notEqual(button.getAttribute('aria-label'), 'More information')
  }
  const untrusted = helpTooltip('{value}', { values: { value: '<img src=x onerror=alert(1)>' } })
  assert.equal(untrusted.querySelector('img'), null)
  assert.equal(untrusted.querySelector('[role="tooltip"]').textContent, '<img src=x onerror=alert(1)>')
})

test('React help supports locale updates, click toggling and cleanup without resetting sibling inputs', async () => {
  fixture()
  const fs = require('node:fs')
  const Module = require('node:module')
  const ts = require('typescript')
  const load = (relative, stubs = {}) => {
    const filename = path.resolve(__dirname, relative)
    const loaded = new Module(filename, module)
    loaded.filename = filename
    loaded.paths = Module._nodeModulePaths(path.dirname(filename))
    const normalRequire = loaded.require.bind(loaded)
    loaded.require = name => Object.prototype.hasOwnProperty.call(stubs, name) ? stubs[name] : normalRequire(name)
    loaded._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.React, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText, filename)
    return loaded.exports
  }
  global.IS_REACT_ACT_ENVIRONMENT = true
  const React = require('react')
  const { act } = React
  const { createRoot } = require('react-dom/client')
  const { HelpTooltip } = load('../../../libs/remix-ui/helper-tooltip/react.tsx', { '../i18n/react': load('../../../libs/remix-ui/i18n/react.tsx') })
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  try {
    await act(async () => root.render(React.createElement('div', null, React.createElement('input', { defaultValue: 'keep me' }), React.createElement(HelpTooltip, { message: 'Compiler' }))))
    const button = host.querySelector('button')
    const tip = host.querySelector('[role="tooltip"]')
    await act(async () => { button.focus(); button.click() })
    assert.equal(tip.hidden, false)
    await act(async () => i18n.setLocale('zh-CN'))
    assert.equal(tip.textContent, '编译器')
    assert.equal(host.querySelector('input').value, 'keep me')
    assert.equal(document.activeElement, button)
    await act(async () => button.click())
    assert.equal(tip.hidden, true)
    await act(async () => button.click())
    await act(async () => root.unmount())
    assert.equal(tip.hidden, true)
  } finally {
    host.remove()
    global.IS_REACT_ACT_ENVIRONMENT = false
  }
})
