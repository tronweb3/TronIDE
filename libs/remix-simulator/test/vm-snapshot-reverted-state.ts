/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
/* global describe, it */
import Web3 from 'web3'
import * as assert from 'assert'
import { createAddressFromString } from '@tvmjs/util'
import { Provider } from '../src/index'
const solc = require('solc')
const { createWorkspaceBundle } = require('../../remix-code-reader/src/services/tron-workspace-bundle')
const { createTronProjectBundle, createTronProjectBundleLayerFiles } = require('../../remix-code-reader/src/services/tron-project-bundle')
const source = `pragma solidity ^0.8.0;
contract SnapshotState {
  uint public value;
  mapping(uint => uint) public slots;
  function set(uint v) external { value = v; slots[3] = v + 1; }
  function clear() external { value = 0; slots[3] = 0; }
  function boom() external { revert("qa-revert"); }
  function mutateThenRevert() external { value = 999; slots[3] = 999; slots[9] = 999; revert("qa-revert"); }
  function panic() external { assert(false); }
}`
const compiled = JSON.parse(solc.compile(JSON.stringify({
  language: 'Solidity',
  sources: { 'SnapshotState.sol': { content: source } },
  settings: { evmVersion: 'istanbul', outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object'] } } }
})))
assert.deepStrictEqual((compiled.errors || []).filter(error => error.severity === 'error'), [])
const artifact = compiled.contracts['SnapshotState.sol'].SnapshotState
async function setup (profile) {
  const provider = new Provider({ fork: 'tron', profile }); await provider.init()
  const web3: any = new Web3(provider as any); const [from] = await web3.eth.getAccounts()
  const instance = await new web3.eth.Contract(artifact.abi).deploy({ data: '0x' + artifact.evm.bytecode.object }).send({ from, gas: 3000000 })
  return { provider, instance, from }
}
async function restoredValues (provider, snapshot, address, from, expected, mode) {
  const restored = await provider.importSnapshot(JSON.parse(JSON.stringify(snapshot)))
  assert.equal(restored.mode, mode)
  const web3: any = new Web3(provider as any); const instance = new web3.eth.Contract(artifact.abi, address)
  assert.equal(String(await instance.methods.value().call({ from })), String(expected))
  assert.equal(String(await instance.methods.slots(3).call({ from })), String(expected ? expected + 1 : 0))
  assert.equal(String(await instance.methods.slots(9).call({ from })), '0', 'reverted-only slot is not portable state')
}

describe('QA272 snapshot storage after failed execution', function () {
  this.timeout(60000)
  for (const profile of ['fast', 'node-constraints']) {
    for (const ending of ['success', 'boom', 'mutateThenRevert', 'panic', 'repeatedRevert', 'read', 'clear']) {
      it(`QA272 preserves ${profile} storage through ${ending} and fresh portable imports`, async () => {
        const { provider, instance, from } = await setup(profile)
        await instance.methods.set(42).send({ from, gas: 400000 })
        if (['boom', 'mutateThenRevert', 'panic'].includes(ending)) await assert.rejects(instance.methods[ending]().send({ from, gas: 400000 }))
        if (ending === 'repeatedRevert') for (let i = 0; i < 2; i++) await assert.rejects(instance.methods.mutateThenRevert().send({ from, gas: 400000 }))
        if (ending === 'read') assert.equal(String(await instance.methods.value().call({ from })), '42')
        if (ending === 'clear') await instance.methods.clear().send({ from, gas: 400000 })
        // No state/RPC warm-up between the failed send and the real producer.
        const snapshot: any = await provider.createSnapshot('after ' + ending)
        const expected = ending === 'clear' ? 0 : 42
        const account = snapshot.accounts.find(entry => entry.address === instance.options.address.toLowerCase())
        assert.equal(account.storage.length, expected ? 2 : 0)
        assert.equal(snapshot.coverage.omittedStorageSlots, 0)
        assert.equal(snapshot.coverage.warning, null)
        if (expected) assert.ok(account.storage.some(slot => BigInt(slot.value) === BigInt(expected)))
        await restoredValues(provider, snapshot, instance.options.address, from, expected, 'root')
        const workspace = createWorkspaceBundle({ files: { 'SnapshotState.sol': source } })
        const bundle = createTronProjectBundle({ workspace, vmSnapshot: snapshot })
        const layers = createTronProjectBundleLayerFiles(bundle, { restoreLayers: true })
        const serialized = Object.entries(layers.files).find(([name]) => name.endsWith('/components/vmSnapshot.json'))![1] as string
        for (const portable of [snapshot, JSON.parse(serialized)]) {
          const fresh = new Provider({ fork: 'tron', profile }); await fresh.init()
          await restoredValues(fresh, portable, instance.options.address, from, expected, 'state')
        }
      })
    }
  }
  it('QA272 reports genuinely unobserved key preimages without inventing a complete export', async () => {
    const { provider, instance, from } = await setup('fast')
    await instance.methods.set(42).send({ from, gas: 400000 })
    const manager: any = provider.vmContext.vm().stateManager
    manager.keyHashes = {}; manager.storageKeys = {}
    const snapshot = await provider.createSnapshot('unknown preimages')
    assert.equal(snapshot.coverage.omittedStorageSlots, 2)
    assert.match(snapshot.coverage.warning, /original keys were not observed/)
    assert.equal(String(await instance.methods.value().call({ from })), '42')
  })
  for (const failure of ['throw', 'missing', 'wrong-value']) {
    it(`QA272 refuses ${failure} storage enumeration without retaining a misleading snapshot`, async () => {
      const { provider, instance, from } = await setup('fast')
      await instance.methods.set(42).send({ from, gas: 400000 })
      await provider.createSnapshot('known good')
      const manager: any = provider.vmContext.vm().stateManager
      const root = Buffer.from(await manager.getStateRoot()).toString('hex')
      const history = provider.vmContext.listSnapshots()
      const address = createAddressFromString(instance.options.address)
      const trie = manager._getStorageTrie(address, await manager.getAccount(address))
      const original = trie.getValueMap
      trie.getValueMap = async function (...args) {
        if (failure === 'throw') throw new Error('qa-enumeration-failed')
        const result = await original.apply(this, args)
        const values = { ...result.values }; const key = Object.keys(values)[0]
        assert.ok(key, 'inject at a real nonempty enumeration')
        if (failure === 'missing') delete values[key]
        else values[key] = '0x01'
        return { ...result, values }
      }
      try { await assert.rejects(() => provider.createSnapshot('must not be saved'), /storage.*incomplete|storage.*captured|storage.*read/i) } finally { trie.getValueMap = original }
      assert.deepStrictEqual(provider.vmContext.listSnapshots(), history)
      assert.equal(Buffer.from(await manager.getStateRoot()).toString('hex'), root)
      assert.equal(String(await instance.methods.value().call({ from })), '42')
      assert.equal((await provider.createSnapshot('retry')).coverage.omittedStorageSlots, 0)
    })
  }
})
