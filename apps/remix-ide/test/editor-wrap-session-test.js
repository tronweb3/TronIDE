/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')
const source = ts.createSourceFile('editor.js', fs.readFileSync(path.join(__dirname, '../src/app/editor/editor.js'), 'utf8'), ts.ScriptTarget.Latest, true)
let body
function visit (node) {
  if (ts.isMethodDeclaration(node) && node.name.getText(source) === '_switchSession') body = node.getText(source)
  ts.forEachChild(node, visit)
}
visit(source)
const switchSession = vm.runInNewContext(`({${body}})._switchSession`)
for (const wrap of [true, false]) {
  test(`file switches apply persisted wrap=${wrap} to old sessions`, () => {
    let active; let readonly
    const sessions = { first: { wrap: !wrap }, second: { wrap: !wrap } }
    const target = {
      _deps: { config: { get: key => { assert.equal(key, 'settings/text-wrap'); return wrap } } },
      sessions,
      readOnlySessions: { second: true },
      workspaceReviewMode: false,
      editor: { setSession: session => { active = session }, setReadOnly: value => { readonly = value }, focus: () => {} },
      resize: value => { active.wrap = value }
    }
    switchSession.call(target, 'first')
    assert.equal(active, sessions.first); assert.equal(active.wrap, wrap); assert.equal(readonly, false)
    switchSession.call(target, 'second')
    assert.equal(active, sessions.second); assert.equal(active.wrap, wrap); assert.equal(readonly, true)
  })
}
