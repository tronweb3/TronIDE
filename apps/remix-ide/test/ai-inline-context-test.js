/* Copyright 2026 [TronIDE]. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')
const { EventEmitter } = require('node:events')
const { JSDOM } = require(require.resolve('jsdom', { paths: [path.dirname(require.resolve('nightwatch/package.json'))] }))
const dom = new JSDOM('<!doctype html><html><body></body></html>')
global.window = dom.window; global.document = dom.window.document; Object.defineProperty(global, 'navigator', { configurable: true, writable: true, value: dom.window.navigator })
global.ace = window.ace = {}
const aceRuntime = require('brace')
const tree = ts.createSourceFile('editor.js', fs.readFileSync(path.join(__dirname, '../src/app/editor/editor.js'), 'utf8'), ts.ScriptTarget.Latest, true)
let inline
let setReview
function visit (node) {
  if (ts.isMethodDeclaration(node) && node.name.getText(tree) === 'setWorkspaceReviewMode') setReview = new Function(`return ({${node.getText(tree)}}).setWorkspaceReviewMode`)()
  if (ts.isMethodDeclaration(node) && node.name.getText(tree) === 'aiInlineRequest') inline = new Function('uiMessage', `return ({${node.getText(tree)}}).aiInlineRequest`)(message => message)
  ts.forEachChild(node, visit)
}
visit(tree)
const original = 'pragma solidity ^0.8.20;\ncontract Audit {\n  // add an answer variable\n}'
const code = 'uint256 public answer = 42;'
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r }); return { promise, resolve } }
function setup () {
  const session = aceRuntime.createEditSession(original)
  const editor = new EventEmitter()
  editor.getReadOnly = () => false
  let activeSession = session
  editor.getSession = () => activeSession
  editor.getCursorPosition = () => ({ row: 2, column: 8 })
  const replies = []; const notes = []; const key = deferred()
  let delayedKey = false
  const target = { currentSession: 'Audit.sol', readOnlySessions: {}, _reviewModeGeneration: 0, editor, _notify: text => notes.push(text), call: async (_, method) => {
    if (method === 'hasAiKey') return delayedKey ? key.promise : true
    const reply = deferred(); replies.push(reply); return reply.promise
  } }
  return { session, target, replies, notes, key, delayKey: () => { delayedKey = true }, switch: () => {
    activeSession = aceRuntime.createEditSession('// other'); target.currentSession = 'Other.sol'; editor.emit('changeSession')
  } }
}
const tick = () => new Promise(resolve => setImmediate(resolve))

test('R3-02: unchanged inline request inserts only at the captured comment', async () => {
  const h = setup(); const pending = inline.call(h.target); await tick(); h.replies[0].resolve(code); await pending
  assert.equal(h.session.getValue(), original.replace('variable\n', 'variable\n' + code + '\n'))
})
for (const change of ['edit', 'edit-undo', 'switch', 'closed']) test(`R3-02: ${change} while waiting never inserts stale code`, async () => {
  const h = setup(); const pending = inline.call(h.target); await tick()
  if (change.startsWith('edit')) { h.session.insert({ row: 0, column: 0 }, '// new\n'); if (change === 'edit-undo') h.session.setValue(original) }
  else if (change === 'switch') h.switch()
  else h.target.currentSession = null
  const expected = h.session.getValue()
  h.replies[0].resolve(code); await pending
  assert.equal(h.session.getValue(), expected)
  assert.ok(h.notes.some(text => /changed/i.test(text)))
})
test('R3-02: edits during key lookup stop before a model request', async () => {
  const h = setup(); h.delayKey(); const pending = inline.call(h.target)
  h.session.insert({ row: 0, column: 0 }, '// new\n'); h.key.resolve(true); await tick()
  if (h.replies.length) h.replies[0].resolve(code)
  await pending
  assert.equal(h.replies.length, 0)
  assert.ok(!h.session.getValue().includes(code))
})
test('R3-02: concurrent requests insert only the newest response', async () => {
  const h = setup(); const first = inline.call(h.target); await tick(); const second = inline.call(h.target); await tick()
  h.replies[0].resolve('uint256 stale;'); await first
  h.replies[1].resolve(code); await second
  assert.ok(!h.session.getValue().includes('stale'))
  assert.ok(h.session.getValue().includes(code))
})
test('R3-01: an empty refused completion leaves the actual Ace buffer untouched', async () => {
  const h = setup(); const pending = inline.call(h.target); await tick(); h.replies[0].resolve(''); await pending
  assert.equal(h.session.getValue(), original)
  assert.ok(h.notes.some(text => /no code/.test(text)))
})

test('a late inline response cannot write after storage failure or read-only activation', async () => {
  const h = setup(); const pending = inline.call(h.target); await tick()
  h.target.editor.getReadOnly = () => true
  h.replies[0].resolve(code); await pending
  assert.equal(h.session.getValue(), original)
  assert.ok(h.notes.some(text => /changed/i.test(text)))
})

// Keep the AI-panel completion producer in the selected frontend-integrity
// entry alongside the editor caller's context guards.
require('./ai-completion-lifecycle-test')

for (const leave of [false, true]) test(`Review generation invalidates a pending inline request even after leaving=${leave}`, async () => {
  const h = setup(); let readOnly = false
  h.target.editor.getReadOnly = () => readOnly
  h.target.editor.setReadOnly = value => { readOnly = value }
  const pending = inline.call(h.target); await tick()
  setReview.call(h.target, true)
  if (leave) setReview.call(h.target, false)
  h.replies[0].resolve(code); await pending
  assert.equal(h.session.getValue(), original)
  assert.ok(h.notes.some(text => /changed/i.test(text)))
})

test('aborting the completion producer after Review changes explains why inline text was not inserted', async () => {
  const h = setup(); h.target.editor.setReadOnly = () => {}
  const pending = inline.call(h.target); await tick()
  setReview.call(h.target, true)
  h.replies[0].resolve(Promise.reject(Object.assign(new Error('canceled'), { name: 'AbortError' })))
  await pending
  assert.equal(h.session.getValue(), original)
  assert.ok(h.notes.some(text => /changed/i.test(text)))
})
