/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { compileFunction } = require('node:vm')
const ts = require('typescript')

const source = fs.readFileSync(path.join(__dirname, '../../../libs/remix-ui/top-header/src/lib/top-header.js'), 'utf8')
const ast = ts.createSourceFile('top-header.js', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JSX)
const functions = new Map()
function visit (node) {
  if (ts.isVariableDeclaration(node) && node.initializer && ts.isArrowFunction(node.initializer)) {
    if (['restoreNotificationFocus', 'onKeyDown', 'clearNotifications', 'close'].includes(node.name.getText(ast))) functions.set(node.name.getText(ast), node.initializer.getText(ast))
  }
  ts.forEachChild(node, visit)
}
visit(ast)
function load (name, context) {
  assert.ok(functions.has(name), `Exercise the shipped ${name} handler`)
  return compileFunction(`return (${functions.get(name)})`, Object.keys(context))(...Object.values(context))
}

function fixture () {
  const clear = { name: 'clear' }
  const editor = { name: 'editor' }
  const document = { activeElement: clear }
  let focused = 0
  const bell = { focus: () => { focused++; document.activeElement = bell } }
  const panel = { contains: element => element === clear }
  const notificationsRef = {
    current: {
      querySelector: selector => selector.includes('Panel') ? panel : bell,
      contains: element => element === clear || element === bell
    }
  }
  const states = []
  const inactiveRef = { current: { contains: () => false } }
  const context = {
    document,
    notificationsRef,
    workspaceMenuRef: inactiveRef,
    walletMenuRef: inactiveRef,
    githubMenuRef: inactiveRef,
    setWorkspaceMenuOpen: value => states.push(['workspace', value]),
    setWalletMenuOpen: value => states.push(['wallet', value]),
    setGithubMenuOpen: value => states.push(['github', value]),
    setNotificationsOpen: value => states.push(['notifications', value])
  }
  context.restoreNotificationFocus = load('restoreNotificationFocus', context)
  const stored = []
  const events = []
  const clearContext = {
    restoreNotificationFocus: context.restoreNotificationFocus,
    window: {
      localStorage: { setItem: (key, value) => stored.push([key, value]) },
      dispatchEvent: event => events.push(event.type)
    },
    CustomEvent: class { constructor (type) { this.type = type } },
    setNotifications: value => states.push(['clear', value, document.activeElement]),
    console
  }
  return {
    clear,
    editor,
    document,
    bell,
    notificationsRef,
    states,
    stored,
    events,
    get focused () { return focused },
    escape: load('onKeyDown', context),
    outside: load('close', context),
    clearAll: load('clearNotifications', clearContext),
    restore: context.restoreNotificationFocus
  }
}

test('Escape returns focused notification content to the bell before closing', () => {
  const f = fixture()
  f.escape({ key: 'Escape', target: f.clear })
  assert.equal(f.document.activeElement, f.bell)
  assert.equal(f.focused, 1)
  assert.ok(f.states.some(([name, value]) => name === 'notifications' && value === false))
})

test('Escape never steals editor focus, including a stale event target', () => {
  const f = fixture()
  f.document.activeElement = f.editor
  f.escape({ key: 'Escape', target: f.clear })
  assert.equal(f.document.activeElement, f.editor)
  assert.equal(f.focused, 0)
  assert.ok(f.states.some(([name, value]) => name === 'notifications' && value === false))
})

test('unrelated keys do not close the panel or move its focus', () => {
  const f = fixture()
  f.escape({ key: 'Enter', target: f.clear })
  assert.equal(f.document.activeElement, f.clear)
  assert.equal(f.focused, 0)
  assert.deepEqual(f.states, [])
})

test('Clear returns focus before removing its focused button and preserves persistence/event behavior', () => {
  const f = fixture()
  f.clearAll()
  assert.equal(f.document.activeElement, f.bell)
  assert.deepEqual(f.states, [['clear', [], f.bell]])
  assert.deepEqual(f.stored, [['tronide.home.notifications', '[]']])
  assert.deepEqual(f.events, ['tronideHomeNotificationsChanged'])
})

test('Clear invoked while the editor is focused does not steal focus', () => {
  const f = fixture()
  f.document.activeElement = f.editor
  f.clearAll()
  assert.equal(f.document.activeElement, f.editor)
  assert.equal(f.focused, 0)
  assert.deepEqual(f.stored, [['tronide.home.notifications', '[]']])
})

test('outside clicks close normally without restoring notification focus', () => {
  const f = fixture()
  f.document.activeElement = f.editor
  f.outside({ target: f.editor })
  assert.equal(f.document.activeElement, f.editor)
  assert.equal(f.focused, 0)
  assert.ok(f.states.some(([name, value]) => name === 'notifications' && value === false))
})

test('an unmounted header has no focus target', () => {
  const f = fixture()
  f.notificationsRef.current = null
  assert.doesNotThrow(() => f.restore())
  assert.equal(f.focused, 0)
})
