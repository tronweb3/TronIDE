/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')
const { compileFunction } = require('node:vm')
const semver = require('semver')
const root = path.resolve(__dirname, '../../..')
function expression (file, name, method = false) {
  const ast = ts.createSourceFile(file, fs.readFileSync(path.join(root, file), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  let code
  function visit (node) {
    if (!method && ts.isVariableDeclaration(node) && node.name.getText(ast) === name) code = node.initializer.getText(ast)
    if (method && ts.isMethodDeclaration(node) && node.name.getText(ast) === name) code = 'async function (' + node.parameters.map(p => p.getText(ast)).join(',') + ') ' + node.body.getText(ast)
    ts.forEachChild(node, visit)
  }
  visit(ast); assert.ok(code, 'actual production callback ' + name)
  return ts.transpileModule('const callback = ' + code, { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText + '; return callback'
}
const container = 'libs/remix-ui/solidity-compiler/src/lib/compiler-container.tsx'
function bind (code, scope) { return compileFunction(code, Object.keys(scope))(...Object.values(scope)) }
test('QA251 #30 pragma-selected compiler clears stale fallback identity', async () => {
  let state = { selectedVersion: 'soljson-v0.8.6.js', builtinFallback: true, fallbackVersion: 'old-request', allversions: [{ version: '0.8.24', path: 'soljson-v0.8.24.js' }, { version: '0.8.6', path: 'soljson-v0.8.6.js' }] }
  const selected = []; const reads = []
  const scope = { state, semver, compileTabLogic: { fileManager: { readFile: async file => { reads.push(file); return 'pragma solidity ^0.8.24; contract C {}' } } }, _retrieveVersion: value => (value || state.selectedVersion).match(/0\.8\.\d+/)[0], setState: update => { state = update(state) }, _updateVersionSelector: value => selected.push(value) }
  bind(expression(container, '_setCompilerVersionFromPragma'), scope)('contracts/C.sol')
  await Promise.resolve()
  assert.deepEqual(reads, ['contracts/C.sol']); assert.deepEqual(selected, ['soljson-v0.8.24.js'])
  assert.equal(state.selectedVersion, 'soljson-v0.8.24.js')
  assert.equal(state.builtinFallback, false); assert.equal(state.fallbackVersion, '')
})
for (const builtin of [false, true]) {
  test('QA251 #30 compiler-loaded fallback feedback follows actual compiler: builtin=' + builtin, () => {
    let state = { selectedVersion: builtin ? 'builtin' : 'soljson-v0.8.24.js', builtinFallback: true, fallbackVersion: 'old-request' }
    const scope = { setState: update => { state = update(state) }, setIsCompilerLoading () {}, setLoadingCompilerVersion () {}, compileIcon: { current: null } }
    bind(expression(container, 'compilerLoaded'), scope)()
    assert.equal(state.builtinFallback, builtin)
    assert.equal(state.fallbackVersion, builtin ? 'old-request' : '')
  })
}
for (const file of ['localhost/contracts/A.sol', 'browser/contracts/A.sol']) {
  test('QA251 #30 analysis reads the provider-relative compilation source: ' + file, async () => {
    const calls = []
    const method = bind(expression('apps/remix-ide/src/app/tabs/analysis-tab.js', 'readCompilationSource', true), {})
    const host = {
      call: async (plugin, name, input) => {
        calls.push([plugin, name, input])
        return name === 'getProviderOf' ? { getPathFromUrl: value => value.replace(/^(?:localhost|browser)\//, '') } : 'source bytes'
      }
    }
    assert.equal(await method.call(host, file), 'source bytes')
    assert.deepEqual(calls, [['fileManager', 'getProviderOf', file], ['fileManager', 'readFile', 'contracts/A.sol']])
  })
}

// QA251 #30: load the event producer, not a hand-written compilationFailed stub.
function compilationFinishedFixture () {
  const file = 'apps/remix-ide/src/app/tabs/compile-tab.js'
  const ast = ts.createSourceFile(file, fs.readFileSync(path.join(root, file), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
  const matches = []
  function visit (node) {
    if (ts.isBinaryExpression(node) && node.left.getText(ast) === 'this.data.eventHandlers.onCompilationFinished') matches.push(node.right.getText(ast))
    ts.forEachChild(node, visit)
  }
  visit(ast); assert.equal(matches.length, 1)
  const events = []; const errors = []; const diagnostics = []; let renders = 0
  const host = {
    data: { loading: true },
    contractMap: { previous: {} },
    setCompileErrors: data => errors.push(data),
    emit: (...args) => events.push(args),
    renderComponent: () => renders++,
    compileTabLogic: { compiler: { state: { currentVersion: 'synthetic-compiler' } } },
    compiler: { visitContracts () {} }
  }
  const callback = compileFunction('return (' + matches[0] + ')', ['recordCompilerDiagnostics', 'uiMessage']).call(host, (...args) => diagnostics.push(args), value => value)
  return { host, events, errors, diagnostics, callback, renders: () => renders }
}
for (const context of [{ compilerLoadFailure: true }, { compilerLoadFailure: false }, undefined]) {
  test('QA251 #30 actual failure producer preserves context ' + JSON.stringify(context), () => {
    const f = compilationFinishedFixture()
    const data = { errors: [{ severity: 'error', message: 'Synthetic compiler error' }] }
    const source = { target: 'contracts/Probe.sol', sources: { 'contracts/Probe.sol': { content: 'contract Probe {}' } } }
    f.callback(false, data, source, context)
    assert.deepEqual(f.events.find(e => e[0] === 'compilationFailed'), ['compilationFailed', data, source.target, source, { compilerLoadFailure: context?.compilerLoadFailure === true }])
    assert.equal(f.events.some(e => e[0] === 'compilationFinished'), false)
    assert.equal(f.host.data.loading, false); assert.deepEqual(Object.keys(f.host.contractMap), [])
    assert.equal(f.renders(), 1); assert.deepEqual(f.errors, [data]); assert.deepEqual(f.diagnostics, [[data, source]])
  })
}
test('QA251 #30 successful compilation stays off the failure channel', () => {
  const f = compilationFinishedFixture(); const data = { contracts: {} }; const source = { target: 'contracts/Probe.sol' }
  f.callback(true, data, source, { compilerLoadFailure: true })
  assert.deepEqual(f.events.find(e => e[0] === 'compilationFinished'), ['compilationFinished', source.target, source, 'synthetic-compiler', data])
  assert.equal(f.events.some(e => e[0] === 'compilationFailed'), false)
})
