'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { JSDOM } = require(require.resolve('jsdom', { paths: [path.dirname(require.resolve('nightwatch/package.json'))] }))
const dom = new JSDOM('<html><body></body></html>', { url: 'https://qa.invalid/' })
global.window = dom.window
global.document = dom.window.document
global.HTMLElement = dom.window.HTMLElement
const renderHint = require('../src/app/ui/landing-page/github-safety-hint')
const i18n = require('../../../libs/remix-ui/i18n/runtime')
i18n.registerMessages({
  'zh-CN': require('../../../libs/remix-ui/i18n/locales/zh-CN.json'),
  'zh-TW': require('../../../libs/remix-ui/i18n/locales/zh-TW.json')
})

function fixture () {
  document.body.replaceChildren()
  i18n.setLocale('en')
  const root = renderHint()
  document.body.append(root)
  return { root, button: root.querySelector('button'), tip: root.querySelector('[role=tooltip]') }
}

test('inline help is initially hidden, labelled, and never writes to the clipboard', () => {
  let copies = 0
  window.navigator.clipboard = { writeText: () => { copies++ } }
  const { button, tip } = fixture()
  assert.equal(tip.hidden, true)
  assert.equal(button.getAttribute('aria-describedby'), tip.id)
  assert.equal(button.getAttribute('aria-label'), 'GitHub connection safety')
  button.focus()
  button.click()
  assert.equal(tip.hidden, false, 'focus then click must keep the hint open')
  assert.equal(button.getAttribute('aria-expanded'), 'true')
  button.click()
  assert.equal(tip.hidden, true)
  assert.equal(copies, 0)
})

test('hover opens help, leaving closes it unless pinned', () => {
  const { root, button, tip } = fixture()
  root.dispatchEvent(new window.MouseEvent('mouseenter'))
  assert.equal(tip.hidden, false)
  root.dispatchEvent(new window.MouseEvent('mouseleave'))
  assert.equal(tip.hidden, true)
  button.click()
  root.dispatchEvent(new window.MouseEvent('mouseleave'))
  assert.equal(tip.hidden, false)
})

test('keyboard focus opens help; Escape and focus leaving dismiss it', () => {
  const { button, tip } = fixture()
  button.focus()
  assert.equal(tip.hidden, false)
  button.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  assert.equal(tip.hidden, true)
  assert.equal(document.activeElement, button)
  button.click()
  const outside = document.createElement('button')
  document.body.append(outside)
  outside.focus()
  assert.equal(tip.hidden, true)
  assert.equal(button.getAttribute('aria-expanded'), 'false')
})

test('help text and accessible label follow English and both Chinese locales', () => {
  const { button, tip } = fixture()
  assert.match(tip.textContent, /confirm your GitHub account/)
  for (const [locale, label, text] of [
    ['zh-CN', 'GitHub 连接安全', '仅开放必要的仓库权限'],
    ['zh-TW', 'GitHub 連接安全', '僅開放必要的儲存庫權限']
  ]) {
    i18n.setLocale(locale)
    assert.equal(button.getAttribute('aria-label'), label)
    assert.ok(tip.textContent.includes(text))
  }
})

test('multiple rendered cards do not share tooltip IDs', () => {
  const { tip } = fixture()
  const second = renderHint()
  assert.notEqual(second.querySelector('[role=tooltip]').id, tip.id)
})

test('help still works after the GitHub card is refreshed in place', () => {
  const { root } = fixture()
  const { html } = require('../../../libs/remix-ui/i18n/dom')
  root.querySelector('button').click()
  html.update(root, renderHint())
  const button = root.querySelector('button')
  button.focus()
  button.click()
  assert.equal(root.querySelector('[role=tooltip]').hidden, false)
  button.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  assert.equal(root.querySelector('[role=tooltip]').hidden, true)
})

// Keep the header's public OAuth entry in the selected frontend-integrity group.
require('./github-header-oauth-start-test')
