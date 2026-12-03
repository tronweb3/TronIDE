'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { normalizeNewWorkspaceName } = require('../src/lib/workspace-name')
const { integerArgumentError } = require('../src/app/ui/abi-integer-validation')

test('new workspace names reject invisible names without changing valid interior spaces', () => {
  for (const name of ['', '   ', '\t\n', '\u200B\u200D', '\u2060', null]) {
    assert.throws(() => normalizeNewWorkspaceName(name), /cannot be blank/)
  }
  assert.equal(normalizeNewWorkspaceName('  示例 project  '), '示例 project')
})

test('scalar ABI integer feedback preserves exact uint/int/hex boundaries', () => {
  for (const value of ['0', '42', '0xff', (2n ** 256n - 1n).toString()]) assert.equal(integerArgumentError('uint256', value), null)
  for (const value of ['-1', '1.5', '', 'abc', (2n ** 256n).toString()]) assert.ok(integerArgumentError('uint256', value))
  for (const value of ['-128', '127', '-0x80']) assert.equal(integerArgumentError('int8', value), null)
  for (const value of ['-129', '128', '0xff']) assert.ok(integerArgumentError('int8', value))
  assert.equal(integerArgumentError('uint8', '255'), null)
  assert.ok(integerArgumentError('uint8', '256'))
  // Complex ABI shapes remain the responsibility of the existing encoder.
  for (const type of ['tuple', 'uint256[]', 'string', 'address']) assert.equal(integerArgumentError(type, '[42,"hello"]'), null)
})
