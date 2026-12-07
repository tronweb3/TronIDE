'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { createRequire } = require('node:module')

// Run the existing real TVM cases in this process so the normal mutation
// preload observes the actual TypeScript modules, not a copied implementation.
process.env.TS_NODE_PROJECT = path.resolve(__dirname, '../../../libs/remix-simulator/tsconfig.json')
require('ts-node/register')
createRequire(path.resolve(__dirname, '../../../libs/remix-debug/package.json'))('tsconfig-paths/register')
const Mocha = require('mocha')
test('QA251 #60 real snapshot producer preserves reverted state and refuses incomplete storage', async () => {
  const mocha = new Mocha({ reporter: 'dot' })
  mocha.addFile(path.resolve(__dirname, '../../../libs/remix-simulator/test/vm-snapshot-reverted-state.ts'))
  const failures = await new Promise(resolve => mocha.run(resolve))
  assert.equal(failures, 0, 'Existing TVM snapshot contracts must pass without mutation')
})

test('QA251 rollback preserves the real TVM timeline and discards pending cache before root restore', async () => {
  const mocha = new Mocha({ reporter: 'dot', grep: '^portable Tron VM snapshots rolls back one failed portable write' })
  mocha.addFile(path.resolve(__dirname, '../../../libs/remix-simulator/test/vm-snapshots.ts'))
  let executed = 0
  const failures = await new Promise(resolve => {
    mocha.run(resolve).on('test end', () => { executed++ })
  })
  assert.equal(executed, 1, 'reuse the actual rollback case, not an empty successful selection')
  assert.equal(failures, 0, 'real rollback protocol and retained state must both hold')
})

for (const count of [0, 1, 2]) {
  test(`QA251 #60 immediate dump includes ${count} live storage slots without an RPC or snapshot warm-up`, async () => {
    const { Provider } = require('../../../libs/remix-simulator/src/index')
    const { Account, createAddressFromString } = require('@tvmjs/util')
    const provider = new Provider({ fork: 'tron', profile: 'fast' }); await provider.init()
    const manager = provider.vmContext.vm().stateManager
    const address = createAddressFromString('0x' + 'cd'.repeat(20))
    await manager.putAccount(address, new Account())
    for (let index = 0; index < count; index++) {
      const key = Buffer.alloc(32); key[31] = index + 1
      await manager.putStorage(address, key, Buffer.from([42 + index]))
    }
    const entries = Object.values(await manager.dumpStorage(address))
    assert.equal(entries.length, count)
    for (let index = 0; index < count; index++) {
      const entry = entries.find(slot => slot.key === '0x' + (index + 1).toString(16).padStart(64, '0'))
      assert.ok(entry, 'Every committed live slot must be enumerable without warm-up')
      assert.equal(BigInt(entry.value), BigInt(42 + index))
    }
  })
}
