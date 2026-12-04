/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
// Execute only the installed editor's real shim module, in a disposable child
// process. No DOM, copied implementation, wallet, network, or source fixture runs.
const fs = require('node:fs')
const vm = require('node:vm')
const assert = require('node:assert/strict')
module.exports = function installEditorShim () {
  const source = fs.readFileSync(require.resolve('brace'), 'utf8')
  const start = source.indexOf('ace.define("ace/lib/es5-shim",')
  const end = source.indexOf('\nace.define(', start + 1)
  assert.ok(start >= 0 && end > start)
  const previous = global.ace; const before = String.prototype.trim
  global.ace = {
    define (name, dependencies, factory) {
      assert.equal(name, 'ace/lib/es5-shim'); factory(() => {}, {}, { exports: {} })
    }
  }
  try { vm.runInThisContext(source.slice(start, end), { filename: 'installed-ace-es5-shim.js', timeout: 1000 }) } finally { global.ace = previous }
  assert.notEqual(String.prototype.trim, before, 'the production editor replaces trim in modern engines')
}
