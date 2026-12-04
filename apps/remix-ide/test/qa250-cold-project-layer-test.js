/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test'); const assert = require('node:assert/strict'); const fs = require('node:fs'); const path = require('node:path'); const ts = require('typescript'); const vm = require('node:vm')
const file = path.resolve(__dirname, '../src/app/files/fileManager.js')
const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
const owner = source.statements.find(n => ts.isClassDeclaration(n) && n.name.text === 'FileManager')
const method = owner.members.find(n => n.name?.getText(source) === '_applyProjectBundleItems')
const execute = loader => vm.compileFunction('return ({' + method.getText(source) + '})._applyProjectBundleItems', ['loadTronProjectBundleLayerStorage'])(loader)
for (const outcome of ['success', 'stale lease', 'failed chunk']) {
  test('QA250 cold project apply waits for the module before any mutation: ' + outcome, async () => {
    let releaseModule; let failModule; let current = true; let loads = 0; const effects = []; const calls = []
    const transport = new Promise((resolve, reject) => { releaseModule = resolve; failModule = reject }); transport.catch(() => {})
    const apply = execute(() => { loads++; return transport })
    const options = { token: 214, mutationContext: { workspace: 'owned', generation: 1 }, expectedStates: new Map() }; const items = [{ path: 'contracts/A.sol', content: 'owned source' }]
    const manager = { _deps: { workspaceExplorer: {} }, assertWorkspaceMutationToken: token => { assert.equal(token, options.token); if (!current) throw new Error('stale project lease') }, _workspaceBundleFileState: () => ({ exists: false }), _exists: async () => false, _mkdir: async p => effects.push(p), _applyWorkspaceBundleFile: async p => effects.push(p), _rollbackProjectBundleItems: async error => ({ ok: false, error }) }
    const pending = apply.call(manager, items, options); pending.catch(() => {})
    try {
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(loads, 1); assert.deepEqual(effects, []); assert.deepEqual(calls, [])
      if (outcome === 'stale lease') current = false
      if (outcome === 'failed chunk') failModule(new Error('synthetic chunk unavailable'))
      else releaseModule({ applyItems: async (...args) => { calls.push(args); return { ok: true, delegated: true } } })
      if (outcome === 'success') {
        assert.deepEqual(await pending, { ok: true, delegated: true })
        assert.equal(calls.length, 1); assert.equal(calls[0][0], manager); assert.equal(calls[0][1], items); assert.equal(calls[0][2].mutationContext, options.mutationContext); assert.equal(calls[0][2].expectedStates, options.expectedStates)
      } else {
        await assert.rejects(pending, outcome === 'stale lease' ? /stale project lease/ : /synthetic chunk unavailable/)
        assert.deepEqual(calls, []); assert.deepEqual(effects, [])
      }
    } finally { releaseModule({ applyItems: async () => ({ ok: false }) }); await pending.catch(() => {}) }
  })
}
