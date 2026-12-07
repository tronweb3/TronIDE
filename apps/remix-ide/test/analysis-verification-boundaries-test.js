/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const ts = require('typescript')
const filename = require.resolve('../../../libs/remix-ui/static-analyser/src/lib/remix-ui-static-analyser.tsx')
const source = fs.readFileSync(filename, 'utf8')
const ast = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
const effects = []
function visit (node) {
  if (ts.isCallExpression(node) && node.expression.getText(ast) === 'useEffect' && node.arguments[1]?.getText(ast) === '[state, currentFile]') effects.push(node.arguments[0].getText(ast))
  ts.forEachChild(node, visit)
}
visit(ast)
assert.equal(effects.length, 1, 'select the actual verification effect, not a copied implementation')
const effect = effects[0]
const tick = () => new Promise(resolve => setImmediate(resolve))

function fixture () {
  const first = { file: 'A.sol', data: { id: 'first' }, source: { id: 'first-source' } }
  const reads = []; const certificates = []; const runs = []
  const bindings = {
    mounted: { current: true },
    runGeneration: { current: 0 },
    compilationRef: { current: first },
    currentFileRef: { current: 'A.sol' },
    findingsRef: { current: null },
    autoRun: true,
    slitherEnabled: false,
    setRunStatus () {},
    setWarningState () {},
    setCategorySummary () {},
    setHiddenLibraryCount () {},
    props: { event: { trigger () {} }, analysisModule: { readCompilationSource () {} } },
    isCompilationCurrent: () => new Promise(resolve => reads.push(resolve)),
    setVerifiedCompilation: value => { certificates.push(value); if (value && f.commit) f.commit() },
    run: (...args) => { runs.push(args) }
  }
  const f = { first, reads, certificates, runs, bindings, commit: null }
  f.verify = (state, currentFile) => {
    const scope = { ...bindings, state, currentFile }
    // Only React state/commit and source-read boundaries are controlled. This
    // executes the production effect, including both currency checks. The
    // separate real-React suite covers normal mounting and event integration.
    // eslint-disable-next-line no-new-func
    new Function(...Object.keys(scope), 'return (' + effect + ')()')(...Object.values(scope))
  }
  return f
}

for (const valid of [false, true]) {
  test('QA251 current verification certifies and autoruns only valid input: ' + valid, async () => {
    const f = fixture(); f.verify(f.first, 'A.sol')
    f.certificates.length = 0
    f.reads.shift()(valid); await tick()
    assert.deepEqual(f.certificates, [valid ? f.first : null])
    assert.deepEqual(f.runs, valid ? [[f.first.data, f.first.source, 'A.sol']] : [])
  })
}

for (const boundary of ['compilation', 'file', 'unmount']) {
  test('QA251 old verification cannot certify after a ' + boundary + ' render before passive effects', async () => {
    const f = fixture(); f.verify(f.first, 'A.sol')
    f.certificates.length = 0
    // Render updates refs synchronously; the passive verification effect has not
    // yet advanced generation. Act-based integration tests flush that gap away.
    if (boundary === 'compilation') f.bindings.compilationRef.current = { ...f.first }
    if (boundary === 'file') f.bindings.currentFileRef.current = 'B.sol'
    if (boundary === 'unmount') f.bindings.mounted.current = false
    f.reads.shift()(true); await tick()
    assert.deepEqual(f.certificates, [], 'late source success cannot certify an obsolete render')
    assert.deepEqual(f.runs, [], 'obsolete work cannot start an automatic analysis')
  })
}

test('QA251 verification commit flushing a newer effect must not start an old autorun', async () => {
  const f = fixture(); f.verify(f.first, 'A.sol')
  const next = { file: 'B.sol', data: { id: 'next' }, source: { id: 'next-source' } }
  f.commit = () => {
    f.commit = null
    f.bindings.compilationRef.current = next
    f.bindings.currentFileRef.current = 'B.sol'
    f.verify(next, 'B.sol')
  }
  f.reads.shift()(true); await tick()
  assert.equal(f.reads.length, 1, 'the commit started a separate newer verification')
  assert.deepEqual(f.runs, [], 'old autorun must not cancel the verification started by the flush')
  f.reads.shift()(true); await tick()
  assert.equal(f.certificates.at(-1), next)
  assert.deepEqual(f.runs, [[next.data, next.source, 'B.sol']], 'the newer valid compilation still runs')
})
