/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { createRequire } = require('node:module')
const filename = require.resolve('../../../libs/remix-code-reader/src/services/credential-bound-parameters.js')
const helper = { exports: {} }
// Load the actual module bytes so canonical mutations cannot bypass the test.
// eslint-disable-next-line no-new-func
new Function('exports', 'require', require('typescript').transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: 1, target: 7, esModuleInterop: true } }).outputText)(helper.exports, createRequire(filename))
const { boundParameterReferences: refs, MAX_BINDING_SOURCE_CHARS: N } = helper.exports
for (const [input, expected] of [
  ['function set(s){secret=s;}', false],
  ['const object={set value(s){secret=s;}};object.value="synthetic";', true],
  ['function set(s){secret=s;}apply("synthetic");', true],
  ['function set(s){secret=s;}apply`synthetic`;', true],
  ['Unparsed prose invokes apply("synthetic") here', true]
]) test('QA197220 file-wide effect evidence: ' + input, () => assert.equal(helper.exports.hasBindingEffects(input), expected))
for (const length of [65535, 65536, 65537]) {
  test('QA197220 effect parser budget at ' + length, () => {
    const input = 'function set(s){secret=s;}'
    assert.equal(helper.exports.hasBindingEffects(input + ' '.repeat(length - input.length)), length > N)
  })
}
test('QA197220 top-level property setter cannot establish a parameter exemption', () => {
  assert.equal(refs('function unrelated(){} const object={set value(s){secret=s;}};object.value="synthetic";').size, 0)
})
const positives = ['function set(s){secret=s;}', 'function set(s){this.secret=s;}', 'function set(bytes32 s) external {secret=s;}', 'contract C {bytes32 secret;function set(bytes32 s) external {secret=s;}}', 'js\nfunction set(s){secret=s;}', 'solidity\nfunction set(bytes32 s) external {secret=s;}', '// 😀\nfunction set(s){secret=s;}']
for (const [i, text] of positives.entries()) test('QA197220 bound parameter exact UTF16 position ' + i, () => assert(refs(text).has(text.lastIndexOf('s;'))))
const negatives = ['function set(s="qa-synthetic"){secret=s;}', 'function set(s){s="qa-synthetic";secret=s;}', 'function set(s){} secret=s;', 'function f(s){function g(s){return s;}secret=s;}', 'function set(s){const alias=s;secret=s;}', 'function set(s){touch();secret=s;}', 'function set(s){eval("s=1");secret=s;}', 'function set(s){s.value="qa-synthetic";secret=s;}', 'function set(s){const s="qa-synthetic";secret=s;}', 'function set(bytes32 s) external {assembly {s:=1}secret=s;}', 'function set(bytes32 s) external {{bytes32 s="x";secret=s;}}', 'bash\nfunction set(s){secret=s;}', '"function set(s){secret=s;}"', '// function set(s){secret=s;}', 'function f(s){secret=other;}', 'secret=s;function set(s){}']
for (const [i, text] of negatives.entries()) test('QA197220 bound parameter rejects unresolved provenance ' + i, () => assert.equal(refs(text).size, 0, text))
for (const [i, sample] of ['function set(s){secret=s;}', 'function set(bytes32 s) external {secret=s;}'].entries()) {
  for (const length of [65535, 65536, 65537]) {
    test('QA197220 binding source length ' + i + ' at ' + length, () => {
      assert.equal(N, 65536)
      const text = ' '.repeat(length - sample.length) + sample
      assert.equal(refs(text).has(text.lastIndexOf('s;')), length <= 65536)
    })
  }
}
for (const [i, input] of [null, undefined, [], {}, { toString () { throw new Error('must not coerce') } }].entries()) test('QA197220 binding nonstring input ' + i, () => assert.equal(refs(input).size, 0))
for (const name of ['password', 'secret', 'apiKey']) {
  test('QA197220 parameter and noncomputed property key remain distinct ' + name, () => {
    const text = `function set(${name}){this.${name}=${name};}`
    assert(refs(text).has(text.lastIndexOf(name + ';')))
  })
}
for (const [type, want] of [['bytes0', false], ['bytes1', true], ['bytes2', true], ['bytes31', true], ['bytes32', true], ['bytes33', false], ['uint0', false], ['uint8', true], ['uint16', true], ['uint248', true], ['uint256', true], ['uint264', false]]) {
  test('QA197220 Solidity builtin type boundary ' + type, () => {
    const text = `function set(${type} s) external {secret=s;}`
    assert.equal(refs(text).has(text.lastIndexOf('s;')), want)
  })
}
for (const tail of ['eval("s=1")', 'touch()']) test('QA197220 a later call prevents earlier binding exemption ' + tail, () => assert.equal(refs(`function set(s){secret=s;${tail};}`).size, 0))
test('QA197220 deeply nested input returns conservatively within original 3s probe budget', () => {
  const { spawnSync } = require('node:child_process')
  const code = `const assert=require('node:assert/strict');const {boundParameterReferences:r}=require(${JSON.stringify(filename)});const source='function f(s){'.repeat(1800)+'secret=s;'+'}'.repeat(1800);assert.equal(r(source).size,0)`
  const result = spawnSync(process.execPath, ['-e', code], { timeout: 3000, encoding: 'utf8' })
  assert.equal(result.error?.code, undefined)
  assert.equal(result.status, 0, result.stderr)
})
test('QA197220 an unsupported Solidity outer body cannot manufacture an inner parameter scope', () => {
  const text = 'function outer(bytes32 x) external { function inner(bytes32 s) external {secret=s;} }'
  assert.equal(refs(text).size, 0)
})
const invocationControls = [
  'function make(input="qa-synthetic-outer-default"){function accept(s){secret=s;}accept(input);}',
  'function make(){function accept(s){secret=s;}accept("qa-synthetic-argument");}',
  'function accept(s){secret=s;}accept("qa-synthetic-argument");',
  'accept("qa-synthetic-argument");function accept(s){secret=s;}',
  'function accept(s){secret=s;}function make(){accept("qa-synthetic-argument");}',
  'contract C {function accept(bytes32 s) external {secret=s;}function make() external {accept("qa-synthetic-argument");}}'
]
for (const [i, text] of invocationControls.entries()) {
  test('QA197220 invoking a parameter setter cannot exempt literal provenance ' + i, () => assert.equal(refs(text).size, 0))
}
test('QA197220 an uninvoked nested declaration is not a top-level binding proof', () => {
  assert.equal(refs('function outer(){function accept(s){secret=s;}}').size, 0)
})

for (const assignment of [
  '[V.slot] = ["qa-synthetic-setter"]',
  '({ value: V.slot } = { value: "qa-synthetic-setter" })',
  '[...V.slot] = ["qa-synthetic-setter"]',
  '[V.slot = "qa-synthetic-setter"] = []',
  'for (V.slot of ["qa-synthetic-setter"]) {}',
  'for (V.slot in { "qa-synthetic-setter": 1 }) {}',
  'for ([V.slot] of [["qa-synthetic-setter"]]) {}',
  'V.slot++'
]) {
  test('QA197 Nov04 every member-write form invalidates setter parameter proof: ' + assignment, () => {
    const declaration = 'const V = { set slot(s) { password = s; } };'
    assert.equal(refs(declaration + assignment).size, 0)
    assert.equal(helper.exports.hasBindingEffects(assignment), true)
  })
}
for (const ordinary of ['const values = [V.slot];', 'const object = { value: V.slot };', 'for (const value of items) {}']) {
  test('QA197 Nov04 reading a member or binding a local is not a member-write proof: ' + ordinary, () => {
    assert.equal(helper.exports.hasBindingEffects(ordinary), false)
  })
}
