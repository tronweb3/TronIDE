/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
/* global describe, it */
import Web3 from 'web3'
import * as assert from 'assert'
import { Provider, validateVMSnapshot } from '../src/index'
const solc = require('solc')

// Factory calls Maker, which performs a nested CREATE. Writer later calls the
// resulting Child, so its state is never discovered through a top-level tx.
const source = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.0;
contract Child { uint public x = 7; function bump() external { x += 1; } }
contract Maker { function make() external returns (Child) { return new Child(); } }
contract Factory {
  Child public child;
  constructor(Maker maker) { child = maker.make(); }
  function readChild() external view returns (uint) { return child.x(); }
}
contract Writer {
  Child public child;
  constructor(Child target) { child = target; }
  function bumpChild() external { child.bump(); }
}`

function rpc (provider, method, params = []): Promise<any> {
  return new Promise((resolve, reject) => provider.sendAsync({ id: 1, jsonrpc: '2.0', method, params }, (error, result) => {
    if (error) return reject(error instanceof Error ? error : new Error(String(error)))
    resolve(result.result)
  }))
}

describe('portable VM snapshot internal accounts', () => {
  it('keeps nested CREATE code and internal CALL storage through two fresh-provider imports', async function () {
    this.timeout(60000)
    const output = JSON.parse(solc.compile(JSON.stringify({
      language: 'Solidity',
      sources: { 'Internal.sol': { content: source } },
      settings: { evmVersion: 'istanbul', outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object', 'evm.deployedBytecode.object'] } } }
    })))
    assert.deepEqual((output.errors || []).filter((error) => error.severity === 'error'), [])
    const contracts = output.contracts['Internal.sol']
    const provider = new Provider({ fork: 'tron', profile: 'node-constraints' })
    await provider.init()
    const web3: any = new Web3(provider as any)
    const accounts = await web3.eth.getAccounts()
    const deploy = async (name, args = []) => new web3.eth.Contract(contracts[name].abi)
      .deploy({ data: '0x' + contracts[name].evm.bytecode.object, arguments: args })
      .send({ from: accounts[0], gas: 3000000 })
    const maker = await deploy('Maker')
    const factory = await deploy('Factory', [maker.options.address])
    const childAddress = await factory.methods.child().call({ from: accounts[0] })
    const writer = await deploy('Writer', [childAddress])
    await writer.methods.bumpChild().send({ from: accounts[0], gas: 400000 })
    // eth_call executes on an isolated state-manager clone. Its hypothetical
    // creation must neither enter the live state nor the portable account set.
    const hypotheticalChild = await maker.methods.make().call({ from: accounts[0] })
    let snapshot: any = await provider.createSnapshot('nested child at 8')
    assert.equal(snapshot.accounts.some((account) => account.address === hypotheticalChild.toLowerCase()), false)
    const child = snapshot.accounts.find((account) => account.address === childAddress.toLowerCase())
    assert.ok(child, 'portable snapshot must include internally created child, not only top-level recipients')
    assert.equal(child.code, '0x' + contracts.Child.evm.deployedBytecode.object)
    assert.equal(BigInt(child.storage.find((slot) => slot.key === '0x' + '0'.repeat(64)).value), BigInt(8))
    assert.equal(snapshot.coverage.mode, 'observed-state')
    assert.equal(snapshot.coverage.omittedStorageSlots, 0)

    for (const expectedValue of [9, 10]) {
      const fresh = new Provider({ fork: 'tron', profile: 'node-constraints' })
      await fresh.init()
      const imported = JSON.parse(JSON.stringify(snapshot))
      assert.equal(validateVMSnapshot(imported).valid, true)
      assert.equal((await fresh.importSnapshot(imported)).mode, 'state')
      const restoredWeb3: any = new Web3(fresh as any)
      const restoredWriter = new restoredWeb3.eth.Contract(contracts.Writer.abi, writer.options.address)
      // No account/code/storage/head read before the first post-import write.
      const receipt = await restoredWriter.methods.bumpChild().send({ from: accounts[0], gas: 400000 })
      assert.equal(Number(receipt.blockNumber), Number(BigInt(imported.blockContext.latestBlockNumber)) + 1)
      assert.equal((await restoredWeb3.eth.getTransactionReceipt(receipt.transactionHash)).transactionHash, receipt.transactionHash)
      const trace = await rpc(fresh, 'debug_traceTransaction', [receipt.transactionHash, {}])
      assert.ok(trace.structLogs.some((step) => step.op === 'SSTORE' && step.depth > 1))
      assert.equal(await restoredWeb3.eth.getCode(childAddress), child.code)
      const restoredFactory = new restoredWeb3.eth.Contract(contracts.Factory.abi, factory.options.address)
      assert.equal(String(await restoredFactory.methods.readChild().call({ from: accounts[0] })), String(expectedValue))
      snapshot = await fresh.createSnapshot('portable again')
    }
  })
})
