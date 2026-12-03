/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const harness = require.resolve('./fixtures/qa-credential-modules.cjs')
const file = require.resolve('../../../libs/remix-code-reader/src/services/credential-content.js')
// Serialized into a separate process so an event-loop stall cannot evade the
// existing timeout. Complete, syntactically invalid islands exercise fallback
// parsing; a truncated final fence would take a different early-return path.
function scan (kind, length, harness, file) {
  const assert = require('node:assert/strict')
  const { hasCredentialLiteral: literal, hasAmbiguousCredentialExpression: review } = require(harness).load(file)
  const island = '```js\n@invalid\npassword=token;\n' + 'abc.'.repeat(14000) + 'tail\n```\n'
  const text = kind === 'assignments' ? 'A=1,'.repeat(Math.ceil(length / 4)).slice(0, length) : island.repeat(Math.floor(length / island.length)).padEnd(length, ' ')
  assert.equal(text.length, length)
  if (kind === 'islands') {
    assert.equal((text.match(/```/g) || []).length, Math.floor(length / island.length) * 2)
    assert.ok(text.startsWith('```js\n@invalid\npassword=token;\n'))
  }
  assert.equal(literal(text, { sourcePath: 'README.md', includeBareHex: false }), false)
  assert.equal(review(text, { sourcePath: 'README.md' }), kind === 'islands')
  assert.equal(literal(text + '\nPASSWORD="QaPerformanceTail2026"', { sourcePath: 'README.md', includeBareHex: false }), true)
}
for (const [kind, length] of [['assignments', 65000], ['assignments', 390000], ['islands', 240000], ['islands', 480000]]) {
  test(`QA220 Nov05 ${kind} ${length} stays in original 3s budget`, () => {
    const code = `(${scan.toString()})(...${JSON.stringify([kind, length, harness, file])})`
    const result = spawnSync(process.execPath, [...(process.env.TRONIDE_QA_MUTATION ? ['--require', require.resolve('../../../scripts/check-qa-regression-mutations.cjs')] : []), '-e', code], { timeout: 3000, encoding: 'utf8' })
    assert.equal(result.error?.code, undefined, 'original 3s budget: ' + result.stderr)
    assert.equal(result.status, 0, result.stderr)
  })
}
for (const length of [65535, 65536, 65537]) {
  test('QA220 Nov05 binding limit preserves sensitive tails at ' + length, () => {
    const boundary = 'function setValue(token){secret=token;}'.padEnd(length, ' ')
    const { boundParameterReferences } = require('../../../libs/remix-code-reader/src/services/credential-bound-parameters.js')
    assert.equal(boundParameterReferences(boundary).size, length <= 65536 ? 1 : 0)
    const { hasCredentialLiteral: literal, hasAmbiguousCredentialExpression: review } = require(file)
    assert.equal(boundary.length, length)
    const source = '```js\n' + boundary + '\n```'
    assert.equal(literal(source + '\npassword="QaBoundaryTail2026"', { sourcePath: 'README.md', includeBareHex: false }), true)
    if (length > 65536) assert.equal(review(source, { sourcePath: 'README.md' }), true)
  })
}
