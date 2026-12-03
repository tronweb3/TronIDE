'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
// Reuse the existing real compiler/producer/controller fixture, not a copy of
// their implementation. No tests from its file are registered here.
const fixture = path.join(__dirname, 'qa259-library-operation-test.js')
const source = fs.readFileSync(fixture, 'utf8')
const boundary = source.indexOf("\ntest('QA259 operation Cancel")
assert.ok(boundary > 0)
const subject = new Module(fixture, module)
subject.filename = fixture; subject.paths = Module._nodeModulePaths(__dirname)
subject._compile(source.slice(0, boundary) + '\nmodule.exports = { make, txFormat, compiled }', fixture)
const { make, txFormat } = subject.exports

for (const field of ['provider', 'network', 'contextEpoch', 'vmProfile', 'same-context']) {
  test(`QA271 compile-once automatic library is scoped to each ${field} attempt`, async () => {
    const f = make(); const before = JSON.stringify(f.contracts)
    assert.equal((await f.run())[0], null)
    if (field !== 'same-context') f.context[field] = field === 'contextEpoch' ? 2 : field === 'network' ? { id: 'other-chain' } : 'other'
    assert.equal((await f.run())[0], null)
    assert.deepEqual(f.sent.map(tx => tx.name), ['One', 'Root', 'One', 'Root'])
    assert.equal(JSON.stringify(f.contracts), before, 'source artifacts must remain immutable')
    const reference = f.selected.object.evm.bytecode.linkReferences['One.sol'].One[0]
    assert.equal(f.sent[1].data.dataHex.slice(reference.start * 2, (reference.start + reference.length) * 2), '1'.repeat(40))
    assert.equal(f.sent[3].data.dataHex.slice(reference.start * 2, (reference.start + reference.length) * 2), '3'.repeat(40))
  })
}
for (const [name, expected] of [['Nested', ['One', 'Outer', 'Nested']], ['Aliases', ['Twin', 'Twin', 'Aliases']]]) {
  test(`QA271 ${name} deduplicates only inside each operation and preserves all compiled bytes`, async () => {
    const f = make({ contract: name }); const before = JSON.stringify(f.contracts)
    for (let i = 0; i < 3; i++) {
      f.context.contextEpoch++
      assert.equal((await f.run())[0], null)
      assert.equal(JSON.stringify(f.contracts), before)
      assert.deepEqual(f.sent.slice(i * 3).map(tx => tx.name), expected)
    }
  })
}
test('QA271 legacy linker never replaces the caller compilation placeholder in place', async () => {
  const f = make(); const artifact = f.selected.object.evm.bytecode
  artifact.object = '__' + 'One.sol:One'.padEnd(36, '_') + '__00'
  artifact.linkReferences = {}; f.selected.bytecodeLinkReferences = artifact.linkReferences
  const before = JSON.stringify(f.contracts)
  assert.equal((await f.run())[0], null)
  assert.equal(JSON.stringify(f.contracts), before)
  f.context.contextEpoch++
  assert.equal((await f.run())[0], null)
  assert.deepEqual(f.sent.map(tx => tx.name), ['One', 'Root', 'One', 'Root'])
})
for (const bytes of [19, 20, 21]) {
  test(`QA271 automatic deployment never trusts ${bytes}-byte library.address metadata`, async () => {
    const f = make(); f.contracts['One.sol'].One.address = Buffer.from('11'.repeat(bytes), 'hex')
    const before = JSON.stringify(f.contracts)
    assert.equal((await f.run())[0], null)
    assert.deepEqual(f.sent.map(tx => tx.name), ['One', 'Root'])
    assert.equal(JSON.stringify(f.contracts), before)
  })
}
test('QA271 concurrent operations cannot use each other\'s library addresses', async () => {
  const f = make(); const before = JSON.stringify(f.contracts)
  const results = await Promise.all([f.run(), f.run()])
  assert.ok(results.every(result => result[0] === null))
  assert.equal(f.sent.filter(tx => tx.name === 'One').length, 2)
  assert.equal(f.sent.filter(tx => tx.name === 'Root').length, 2)
  assert.equal(JSON.stringify(f.contracts), before)
})
test('QA271 explicit linked-address constructor path keeps the supplied address and input bytes', async () => {
  const f = make(); const before = JSON.stringify(f.contracts); const address = '0x' + 'ab'.repeat(20)
  const data = await new Promise((resolve, reject) => txFormat.encodeConstructorCallAndLinkLibraries(f.selected.object, '7', f.selected.getConstructorInterface(), { 'One.sol': { One: address } }, f.selected.bytecodeLinkReferences, (error, value) => error ? reject(error) : resolve(value)))
  const slot = f.selected.bytecodeLinkReferences['One.sol'].One[0]
  assert.equal(data.dataHex.slice(slot.start * 2, (slot.start + slot.length) * 2), address.slice(2))
  assert.ok(data.dataHex.endsWith('7'.padStart(64, '0')))
  assert.equal(JSON.stringify(f.contracts), before)
  assert.equal(f.sent.length, 0)
})

for (const bytes of [19, 20, 21]) {
  test(`QA271 explicit library-address input still enforces its ${bytes}-byte boundary`, async () => {
    const f = make(); const address = '0x' + 'ab'.repeat(bytes)
    const result = await new Promise(resolve => txFormat.encodeConstructorCallAndLinkLibraries(f.selected.object, '7', f.selected.getConstructorInterface(), { 'One.sol': { One: address } }, f.selected.bytecodeLinkReferences, (...args) => resolve(args)))
    assert.equal(Boolean(result[0]), bytes !== 20)
    assert.equal(f.sent.length, 0)
    if (bytes === 20) assert.ok(result[1].dataHex.includes('ab'.repeat(20)))
  })
}

test('QA271 a partial cancelled operation leaves no compiled cache for a later context', async () => {
  const f = make({ afterSend: ({ context, sent }) => { if (sent.length === 1) context.contextEpoch++ } })
  const before = JSON.stringify(f.contracts)
  const failed = await f.run()
  assert.ok(failed[0])
  assert.equal(failed[3].priorTransactions, true)
  assert.equal(f.sent.length, 1)
  assert.equal(JSON.stringify(f.contracts), before)
  assert.equal((await f.run())[0], null)
  assert.deepEqual(f.sent.map(tx => tx.name), ['One', 'One', 'Root'])
  assert.equal(JSON.stringify(f.contracts), before)
})

test('QA271 replacing a compiled source with approved linked bytes is still a source change', async () => {
  const f = make({
    beforeValidate: ({ args, contracts }) => {
      if (args.data.contractName === 'Root') contracts['Root.sol'].Root.evm.bytecode.object = args.data.dataHex.slice(0, -64)
    }
  })
  const failed = await f.run()
  assert.ok(failed[0])
  assert.equal(f.sent.length, 1, 'the earlier library cannot be recalled; the main is stopped')
  assert.equal(failed[3].priorTransactions, true)
})
