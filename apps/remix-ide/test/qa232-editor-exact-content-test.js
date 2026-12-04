/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { JSDOM } = require(require.resolve('jsdom', { paths: [path.dirname(require.resolve('nightwatch/package.json'))] }))
const dom = new JSDOM('<!doctype html><html><body></body></html>')
global.window = dom.window; global.document = dom.window.document; Object.defineProperty(global, 'navigator', { configurable: true, writable: true, value: dom.window.navigator })
const ace = require('brace')
const ts = require('typescript')
const source = ts.createSourceFile('editor.js', fs.readFileSync(path.join(__dirname, '../src/app/editor/editor.js'), 'utf8'), ts.ScriptTarget.Latest, true)
function method (name) {
  let found
  const visit = node => { if (ts.isMethodDeclaration(node) && node.name.getText(source) === name) found = node.getText(source); ts.forEachChild(node, visit) }
  visit(source); assert.ok(found, `Editor.${name} exists`)
  return vm.runInNewContext(`({${found}}).${name}`, { ace, Range: ace.acequire('ace/range').Range })
}
const sessions = []
function fixture () {
  let active = new ace.EditSession('')
  sessions.push(active)
  const target = {
    currentSession: undefined,
    sessions: {},
    readOnlySessions: {},
    unsavedSessions: new Set(),
    workspaceReviewMode: false,
    editor: { get session () { return active }, getValue: () => active.getValue(), getSession: () => active, getSelectionRange: () => active.selection.getRange(), getCursorPosition: () => active.selection.getCursor() },
    _getMode: () => 'ace/mode/text',
    _switchSession (file) { this.currentSession = file; active = this.sessions[file] }
  }
  for (const name of ['get', 'open', 'openReadOnly', 'setText', 'currentContent', 'current', 'getCursorPosition']) target[name] = method(name)
  target._createSession = function (...args) { const session = method('_createSession').apply(this, args); sessions.push(session); return session }
  return target
}
test.afterEach(() => { for (const session of sessions.splice(0)) session.destroy() })
test.after(() => dom.window.close())

for (const content of ['', ' \t', 'one\ntwo', 'one\rtwo', 'one\r\ntwo', 'one\r\ntwo\rthree\nlast', '  合约😀\r\n\r尾部 \t\n']) {
  test('E1 opening preserves exact active and inactive source ' + JSON.stringify(content), () => {
    const editor = fixture()
    editor.open('lines.txt', content)
    assert.equal(editor.get('lines.txt'), content)
    assert.equal(editor.get(), content)
    assert.equal(editor.currentContent(), content)
    editor.open('other.txt', 'OTHER')
    assert.equal(editor.get('lines.txt'), content)
    assert.equal(editor.currentContent(), 'OTHER')
    assert.equal(editor.get('missing.txt'), undefined)
  })
}
test('E1 readonly sessions also expose their exact original text', () => {
  const editor = fixture(); const text = 'first\nsecond\rthird\r\n'
  editor.openReadOnly('readonly.txt', text)
  assert.equal(editor.currentContent(), text)
  assert.equal(editor.readOnlySessions['readonly.txt'], true)
})
test('E2 genuine active and inactive edits immediately replace original bytes', () => {
  const editor = fixture(); const text = 'one\r\ntwo\rthree\nlast'
  editor.open('a.txt', text)
  editor.sessions['a.txt'].insert({ row: 0, column: 0 }, 'typed ')
  assert.equal(editor.get('a.txt'), 'typed one\r\ntwo\r\nthree\r\nlast')
  editor.open('b.txt', text)
  editor.sessions['a.txt'].setValue('new\ncontent')
  assert.equal(editor.get('a.txt'), 'new\ncontent')
  assert.equal(editor.get('b.txt'), text)
})
test('E2 explicit newline mode changes are not hidden even when their normalized text is unchanged', () => {
  const editor = fixture(); editor.open('a.txt', 'one\ntwo\rthree')
  editor.sessions['a.txt'].setNewLineMode('unix')
  assert.equal(editor.get('a.txt'), 'one\ntwo\nthree')
  editor.sessions['a.txt'].setNewLineMode('windows')
  assert.equal(editor.get('a.txt'), 'one\r\ntwo\r\nthree')
})
test('E2 clean external refresh is exact; dirty content wins over an older saved file', () => {
  const editor = fixture(); const original = 'one\ntwo\rthree'; const refreshed = 'new\r\nlines\rlast'
  editor.open('a.txt', original)
  editor.open('a.txt', refreshed)
  assert.equal(editor.get('a.txt'), refreshed)
  editor.sessions['a.txt'].insert({ row: 0, column: 0 }, 'user ')
  editor.unsavedSessions.add('a.txt')
  editor.open('a.txt', original)
  assert.equal(editor.get('a.txt'), 'user new\r\nlines\r\nlast')
})
test('E2 identical open/setText does not reset the session, emit a change or churn undo history', () => {
  const editor = fixture(); const text = 'one\ntwo\rthree'
  editor.open('a.txt', text)
  const session = editor.sessions['a.txt']; let changes = 0
  session.on('change', () => changes++)
  const undo = session.getUndoManager()
  editor.open('a.txt', text)
  editor.setText(text, 'a.txt')
  assert.equal(editor.sessions['a.txt'], session)
  assert.equal(session.getUndoManager(), undo)
  assert.equal(changes, 0)
  assert.equal(editor.get('a.txt'), text)
})
test('E3 exact setText and later genuine edits remain scoped to the requested session', () => {
  const editor = fixture(); const original = 'one\ntwo\rthree'; const replacement = 'NEW\rsecond\nlast'
  editor.open('a.txt', original); editor.open('b.txt', 'OTHER')
  editor.setText(replacement, 'a.txt')
  assert.equal(editor.get('a.txt'), replacement)
  assert.equal(editor.currentContent(), 'OTHER')
  assert.equal(editor.currentSession, 'b.txt')
  editor.sessions['a.txt'].insert({ row: 0, column: 0 }, 'typed ')
  // Ace replaces the whole document by remove+insert and detects the inserted
  // first separator (CR); genuine later edits use that native newline mode.
  assert.equal(editor.get('a.txt'), 'typed NEW\rsecond\rlast')
})
test('E3 replacing a session with a new workspace copy never revives old source bytes', () => {
  const editor = fixture()
  editor.open('same.txt', 'workspace A\nline\rtail')
  const old = editor.sessions['same.txt']
  delete editor.sessions['same.txt']
  editor.open('same.txt', 'workspace B\r\nline\rtail')
  old.insert({ row: 0, column: 0 }, 'late ')
  assert.equal(editor.currentContent(), 'workspace B\r\nline\rtail')
})
test('E4 exact edit and restore keep mixed source; later user input is still distinguishable', () => {
  const editor = fixture(); const original = 'one\ntwo\rthree'; const updated = 'one\nEDITED\rthree'
  editor.open('a.txt', original)
  editor.setText(updated)
  assert.equal(editor.currentContent(), updated)
  editor.setText(original)
  assert.equal(editor.currentContent(), original)
  editor.sessions['a.txt'].insert({ row: 0, column: 0 }, 'user ')
  assert.notEqual(editor.currentContent(), original, 'Undo CAS can still see a later user edit')
})
test('E5 review mode still rejects changed text and accepts a true no-op', () => {
  const editor = fixture(); const original = 'one\ntwo\rthree'
  editor.open('a.txt', original); editor.workspaceReviewMode = true
  assert.doesNotThrow(() => editor.setText(original))
  assert.throws(() => editor.setText('replacement'), /Review mode/)
  assert.equal(editor.get('a.txt'), original)
})

for (const [text, offsets] of [['a\nbb\nc\nlast', [0, 3, 5, 9]], ['a\rbb\rc\rlast', [0, 3, 5, 9]], ['a\r\nbb\r\nc\r\nlast', [0, 4, 7, 12]], ['a\r\nbb\rc\nlast', [0, 4, 6, 10]]]) {
  test('E6 cursor offsets address the same exact source as get: ' + JSON.stringify(text), () => {
    const editor = fixture(); editor.open('a.sol', text)
    for (const [i, pos] of [[0, 0], [1, 1], [2, 0], [3, 2]].entries()) {
      editor.sessions['a.sol'].selection.moveCursorTo(...pos)
      assert.equal(editor.getCursorPosition(), offsets[i])
    }
    editor.sessions['a.sol'].insert({ row: 0, column: 0 }, 'user ')
    editor.sessions['a.sol'].selection.moveCursorTo(0, 5)
    assert.equal(editor.getCursorPosition(), 5)
    assert.equal(editor.currentContent().slice(0, 5), 'user ')
  })
}
