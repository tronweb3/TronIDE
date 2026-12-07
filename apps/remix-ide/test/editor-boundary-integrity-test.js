/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')
const source = ts.createSourceFile('editor.js', fs.readFileSync(path.join(__dirname, '../src/app/editor/editor.js'), 'utf8'), ts.ScriptTarget.Latest, true)
function method (name, bindings = {}) {
  let found
  const visit = node => { if (ts.isMethodDeclaration(node) && node.name.getText(source) === name) found = node.getText(source); ts.forEachChild(node, visit) }
  visit(source)
  assert.ok(found, `Editor.${name} exists`)
  return vm.runInNewContext(`({${found}}).${name}`, bindings)
}
test('autosave schedules empty content, ignores absent sessions and does not resave unchanged bytes', () => {
  const timers = []; let value = ''; let saved = 0
  const change = method('_onChange', { window: { clearTimeout: () => {}, setTimeout: fn => { timers.push(fn); return 1 } } })
  const target = { unsavedSessions: new Set(), _deps: { config: { get: () => 'A.txt' } }, get: () => value, previousInput: 'before', triggerEvent: () => saved++ }
  change.call(target); assert.equal(target.unsavedSessions.has('A.txt'), true); assert.equal(timers.length, 1); timers[0](); assert.equal(saved, 1)
  change.call(target); assert.equal(timers.length, 1)
  value = undefined; change.call(target); assert.equal(timers.length, 1)
  value = 'normal edit'; change.call(target); assert.equal(timers.length, 2)
})

for (const outcome of ['denied', 'success', 'edit', 'selection', 'switch', 'readonly']) {
  test(`cut ${outcome} never deletes uncopied or newer content`, async () => {
    let text = 'original'; let range = { start: 0, end: 8 }; let readOnly = false
    const originalSession = { getValue: () => text }; let session = originalSession
    const notes = []; let copied
    const editor = { getReadOnly: () => readOnly, getSelectedText: () => 'original', getSession: () => session, getSelectionRange: () => range, insert: value => { text = value }, focus: () => {} }
    const target = {
      editor,
      _reviewModeGeneration: 0,
      _writeClipboard: async value => {
        copied = value
        if (outcome === 'edit') text = 'newer'
        if (outcome === 'selection') range = { start: 1, end: 2 }
        if (outcome === 'switch') session = { getValue: () => 'other' }
        if (outcome === 'readonly') readOnly = true
        return outcome !== 'denied'
      }
    }
    await method('_editorCut', { addTooltip: text => notes.push(text), uiMessage: text => text }).call(target)
    assert.equal(copied, 'original')
    assert.equal(text, outcome === 'success' ? '' : outcome === 'edit' ? 'newer' : 'original')
    assert.equal(notes.length, outcome === 'success' ? 0 : 1)
  })
}
