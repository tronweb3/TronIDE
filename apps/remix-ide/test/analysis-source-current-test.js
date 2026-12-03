'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { isCompilationCurrent } = require('../../../libs/remix-ui/static-analyser/src/lib/compilation-current')
const source = { target: 'Main.sol', sources: { 'Main.sol': { content: 'contract Main {}' }, 'Lib.sol': { content: 'library Lib {}' } } }
test('analysis accepts unchanged sources, including the active unsaved buffer', async () => {
  assert.equal(await isCompilationCurrent(source, async path => source.sources[path].content), true)
  assert.equal(await isCompilationCurrent(source, async path => path === 'Main.sol' ? 'invalid syntax probe' : source.sources[path].content), false)
})
test('analysis rejects changed dependencies, missing files and missing source snapshots', async () => {
  assert.equal(await isCompilationCurrent(source, async path => path === 'Lib.sol' ? 'library Changed {}' : source.sources[path].content), false)
  assert.equal(await isCompilationCurrent(source, async () => { throw new Error('Removed') }), false)
  assert.equal(await isCompilationCurrent({ sources: {} }, async () => ''), false)
})
