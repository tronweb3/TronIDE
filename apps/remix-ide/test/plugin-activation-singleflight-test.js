/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const ts = require('typescript')
const vm = require('node:vm')
const source = fs.readFileSync(require.resolve('../src/app/components/plugin-manager-component.js'), 'utf8')
const ast = ts.createSourceFile('manager.js', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
const methods = []
function visit (node) {
  if (ts.isMethodDeclaration(node) && ['activateP', 'cleanupFailedActivation'].includes(node.name.getText(ast))) methods.push(node.getText(ast))
  ts.forEachChild(node, visit)
}
visit(ast)
const code = ts.transpileModule('class Fixture { ' + methods.join('\n') + ' }; module.exports = Fixture;', { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText
function fixture (activate) {
  const notices = []; const box = { module: { exports: {} }, console: { log: () => {}, error: () => {} }, _paq: { push: () => {} }, addToolTip: text => notices.push(text) }
  vm.runInNewContext(code, box)
  const target = new box.module.exports()
  let disconnects = 0
  target.activating = new Set()
  target.appManager = { activatePlugin: activate }
  target.engine = { plugins: { testPlugin: { disconnect: async () => { disconnects++ } } } }
  target.reRender = () => {}
  return { target, notices, get disconnects () { return disconnects } }
}
test('Repeated activation shares one pending attempt and cannot disconnect its loading transport', async () => {
  let finish; let calls = 0
  const pending = new Promise(resolve => { finish = resolve })
  const f = fixture(async () => { calls++; await pending })
  const first = f.target.activateP('testPlugin')
  const second = f.target.activateP('testPlugin')
  assert.equal(calls, 1)
  assert.equal(f.disconnects, 0)
  finish(); await Promise.all([first, second])
  assert.equal(f.target.activating.size, 0)
  assert.deepEqual(f.notices, [])
})
test('Ordinary failed activation cleans up once and allows a later successful retry', async () => {
  let failed = true; let calls = 0
  const f = fixture(async () => { calls++; if (failed) throw new Error('Synthetic handshake failure') })
  await f.target.activateP('testPlugin')
  assert.equal(f.disconnects, 1)
  assert.equal(f.target.activating.size, 0)
  assert.equal(f.notices.length, 1)
  failed = false
  await f.target.activateP('testPlugin')
  assert.equal(calls, 2)
  assert.equal(f.disconnects, 1)
  assert.equal(f.target.activating.size, 0)
})
