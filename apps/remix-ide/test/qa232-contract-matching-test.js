/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { createRequire } = require('node:module')
const root = path.resolve(__dirname, '../../..')
require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'CommonJS', target: 'ES2020', esModuleInterop: true } })
createRequire(root + '/libs/remix-debug/package.json')('tsconfig-paths/register')
const { TxListener } = require('../../../libs/remix-lib/src/execution/txListener.ts')
const { SolidityProxy } = require('../../../libs/remix-debug/src/solidity-decoder/solidityProxy.ts')
const { SourceLocationTracker } = require('../../../libs/remix-debug/src/source/sourceLocationTracker.ts')
const utils = require('../../../libs/remix-lib/src/util.ts')
const { ethers } = require('ethers')
const solc = require('solc')
const address = ethers.utils.getAddress('0x' + 'ab'.repeat(20))
const creation = '(Contract Creation - Step 0)'
function compile (immutable) {
  const sources = {}
  for (const [file, method] of [['A.sol', 'first'], ['B.sol', 'second']]) sources[file] = { content: 'pragma solidity ^0.8.0; contract Twin { uint public ' + (immutable ? 'immutable ' : '') + 'salt; constructor(uint x) {salt=x;} function ' + method + '() external pure returns(uint){return 1;} }' }
  const output = JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', sources, settings: { outputSelection: { '*': { '*': ['abi', 'evm.bytecode', 'evm.deployedBytecode', 'evm.methodIdentifiers'] } } } })))
  assert.deepEqual((output.errors || []).filter(error => error.severity === 'error'), [])
  return output.contracts
}
const immutable = compile(true); const ordinary = compile(false)
function runtime (artifact, value) {
  let code = artifact.evm.deployedBytecode.object
  // Fixture only: substitute the actual compiler's immutable offsets. This is
  // not a real deployment; public VM deployment is covered separately.
  for (const { start, length } of Object.values(artifact.evm.deployedBytecode.immutableReferences || {}).flat()) code = code.slice(0, start * 2) + value.toString(16).padStart(length * 2, '0') + code.slice((start + length) * 2)
  return code
}
async function checkAll (input, contracts, file, isCreation = false) {
  const expected = contracts[file].Twin
  const listener = Object.create(TxListener.prototype)
  const match = listener._tryResolveContract(input, contracts, isCreation)
  assert.equal(match?.file, file, 'transaction resolves the expected source')
  assert.equal(match?.object, expected)
  const proxy = new SolidityProxy({ getCurrentCalledAddressAt: () => isCreation ? creation : address, getCode: async () => ({ bytecode: input }) })
  proxy.reset({ contracts, sources: {} })
  assert.equal((await proxy.contractObjectAt(0))?.contract, expected, 'debugger resolves the same artifact')
  const tracker = new SourceLocationTracker({}, { debugWithGeneratedSources: true })
  const found = tracker.getSourceMap(isCreation ? creation : address, input, contracts)
  const bytecode = expected.evm[isCreation ? 'bytecode' : 'deployedBytecode']
  assert.equal(found?.map, bytecode.sourceMap, 'debugger uses the matching source map')
  assert.equal(found?.generatedSources, bytecode.generatedSources)
}
for (const value of [0n, 1n, 42n, (1n << 256n) - 1n]) {
  for (const reverse of [false, true]) {
    test(`M1/M5 immutable ${value} preserves source identity, reverse=${reverse}`, async () => {
      const contracts = reverse ? { 'B.sol': immutable['B.sol'], 'A.sol': immutable['A.sol'] } : immutable
      const before = JSON.stringify(contracts)
      const code = '0x' + runtime(immutable['B.sol'].Twin, value)
      if (value < 100n) assert.equal(utils.compareByteCode(code, '0x' + immutable['A.sol'].Twin.evm.deployedBytecode.object), true, 'real compiler fixture reaches the fuzzy predecessor')
      await checkAll(code, contracts, 'B.sol')
      assert.equal(JSON.stringify(contracts), before, 'matching never changes compiler artifacts')
      const listener = Object.create(TxListener.prototype); listener._resolvedTransactions = {}
      const match = listener._tryResolveContract(code, contracts, false)
      const decoded = listener._resolveFunction(match, { hash: 'second', input: '0x' + match.object.evm.methodIdentifiers['second()'], to: address }, false)
      assert.equal(decoded.fn, 'second()', 'correct ABI/selector, never fallback')
    })
  }
}
for (const [label, contracts] of [['ordinary', ordinary], ['immutable', immutable]]) {
  test(`M2/M5 ${label} runtime accepts hex and metadata representations`, async () => {
    const code = runtime(contracts['B.sol'].Twin, 42n)
    const noMetadata = utils.extractcborMetadata('0x' + code)
    assert.ok(noMetadata.length < code.length, 'fixture really removes metadata')
    for (const input of [code, '0X' + code.toUpperCase(), noMetadata]) await checkAll(input, contracts, 'B.sol')
  })
  test(`M2/M5 ${label} creation preserves appended constructor arguments`, async () => {
    const code = contracts['B.sol'].Twin.evm.bytecode.object + '2a'.padStart(64, '0')
    for (const input of [code, '0x' + code, '0X' + code.toUpperCase()]) await checkAll(input, contracts, 'B.sol', true)
  })
}
function synthetic (object, immutableReferences, map) {
  const bytecode = { object, sourceMap: map, generatedSources: [{ id: map }] }
  return { Twin: { abi: [], evm: { bytecode, deployedBytecode: { ...bytecode, immutableReferences }, methodIdentifiers: {} } } }
}
test('M3 every in-bounds span of an eight-byte fixture preserves matching under immutable substitution', async () => {
  // Exhaust the finite span domain, including start0, last byte, exact end,
  // length1 and whole length. The identity property is independent of the
  // matching implementation; no PBT dependency is introduced for this scope.
  const original = ['60', '01', '60', '02', '60', '03', '01', '00']
  for (let start = 0; start < original.length; start++) {
    for (let length = 1; length <= original.length - start; length++) {
      const compiled = original.slice(); const deployed = original.slice()
      compiled.fill('00', start, start + length); deployed.fill('ff', start, start + length)
      await checkAll('0x' + deployed.join(''), { 'B.sol': synthetic(compiled.join(''), { 7: [{ start, length }] }, 'B') }, 'B.sol')
    }
  }
})
for (const [label, refs] of [
  ['negative start', { x: [{ start: -1, length: 1 }] }], ['fractional start', { x: [{ start: 0.5, length: 1 }] }],
  ['string start', { x: [{ start: '0', length: 1 }] }], ['NaN start', { x: [{ start: NaN, length: 1 }] }], ['infinite start', { x: [{ start: Infinity, length: 1 }] }],
  ['zero length', { x: [{ start: 0, length: 0 }] }], ['negative length', { x: [{ start: 0, length: -1 }] }], ['fractional length', { x: [{ start: 0, length: 0.5 }] }],
  ['string length', { x: [{ start: 0, length: '1' }] }], ['NaN length', { x: [{ start: 0, length: NaN }] }], ['infinite length', { x: [{ start: 0, length: Infinity }] }],
  ['start at end', { x: [{ start: 8, length: 1 }] }], ['start past end', { x: [{ start: 9, length: 1 }] }], ['length past end', { x: [{ start: 0, length: 9 }] }],
  ['partially invalid table', { x: [{ start: 0, length: 1 }, { start: 9, length: 1 }] }], ['missing span', { x: [null] }], ['nonarray spans', { x: { start: 0, length: 1 } }], ['nonobject references', 'invalid'], ['absent references', undefined], ['empty references', {}]
]) {
  test('M3 invalid/absent refs cannot outrank a real exact candidate: ' + label, async () => {
    const code = '6001600260030100'
    await checkAll('0x' + code, { 'A.sol': synthetic('0001600260030100', refs, 'A'), 'B.sol': synthetic(code, {}, 'B') }, 'B.sol')
  })
}
test('M3 differing opcodes outside declared immutable slots never become an exact match', async () => {
  const code = 'ff01600260030100'
  await checkAll('0x' + code, { 'A.sol': synthetic('0002600260030100', { x: [{ start: 0, length: 1 }] }, 'A'), 'B.sol': synthetic(code, {}, 'B') }, 'B.sol')
})
test('M3 runtime immutable references are not applied to creation input', async () => {
  const code = 'ff01600260030100'
  await checkAll('0x' + code, { 'A.sol': synthetic('0001600260030100', { x: [{ start: 0, length: 1 }] }, 'A'), 'B.sol': synthetic(code, {}, 'B') }, 'B.sol', true)
})
test('M2 empty/interface artifacts never resolve an unrelated bytecode', async () => {
  const contracts = { 'Empty.sol': synthetic('', {}, '') }
  const listener = Object.create(TxListener.prototype)
  for (const code of ['', '0x', '0x6001']) assert.equal(listener._tryResolveContract(code, contracts, false), null)
})
function fixture () {
  const listener = Object.create(TxListener.prototype)
  listener._resolvedTransactions = {}; listener._resolvedContracts = {}; listener._api = { contracts: () => immutable }
  let lookups = 0
  listener.executionContext = { isVM: () => true, web3: () => ({ eth: { getCode: (_to, done) => { lookups++; done(null, '0x' + runtime(immutable['B.sol'].Twin, 42n)) } } }) }
  const resolve = (tx, receipt = {}) => new Promise((resolve, reject) => listener._resolveTx(tx, receipt, (err, result) => err ? reject(err) : resolve(result)))
  return { listener, resolve, lookups: () => lookups }
}
test('M4 creation caches one identity for checksum, lower-case, TRON hex and base58 addresses', async () => {
  const { listener, resolve, lookups } = fixture(); const target = immutable['B.sol'].Twin
  await resolve({ hash: 'creation', to: null, input: '0x' + target.evm.bytecode.object + '2a'.padStart(64, '0') }, { contractAddress: address })
  for (const to of [address.toLowerCase(), address, address.replace('0x', '41'), utils.addressToBase58(address)]) {
    const result = await resolve({ hash: to, to, input: '0x' + target.evm.methodIdentifiers['second()'] })
    assert.equal(result.function.fn, 'second()'); assert.equal(lookups(), 0)
    assert.equal(listener.resolvedContract(to), 'Twin')
  }
})
test('M4 runtime discovery reuses its canonical cache entry', async () => {
  const { listener, resolve, lookups } = fixture(); const target = immutable['B.sol'].Twin
  for (const to of [address, address.toLowerCase(), address.replace('0x', '41'), utils.addressToBase58(address)]) {
    const result = await resolve({ hash: to, to, input: '0x' + target.evm.methodIdentifiers['second()'] })
    assert.equal(result.function.fn, 'second()'); assert.equal(lookups(), 1)
    assert.equal(listener.resolvedContract(to), 'Twin')
  }
})

test('M2 actual compiler library links retain existing matching behavior', async () => {
  const source = 'pragma solidity ^0.8.0; library L { function ping(uint x) external pure returns(uint) { return x+1; } } contract Twin { function second(uint x) external pure returns(uint) { return L.ping(x); } }'
  const output = JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', sources: { 'B.sol': { content: source } }, settings: { outputSelection: { '*': { '*': ['abi', 'evm.bytecode', 'evm.deployedBytecode', 'evm.methodIdentifiers'] } } } })))
  assert.deepEqual((output.errors || []).filter(error => error.severity === 'error'), [])
  for (const isCreation of [false, true]) {
    const artifact = output.contracts['B.sol'].Twin.evm[isCreation ? 'bytecode' : 'deployedBytecode']
    let code = artifact.object; let links = 0
    for (const libraries of Object.values(artifact.linkReferences)) {
      for (const refs of Object.values(libraries)) {
        for (const { start, length } of refs) {
          assert.equal(length, 20); links++
          code = code.slice(0, start * 2) + 'ab'.repeat(length) + code.slice((start + length) * 2)
        }
      }
    }
    assert.ok(links > 0, 'fixture has actual compiler-declared library references')
    await checkAll('0x' + code, { 'B.sol': { Twin: output.contracts['B.sol'].Twin } }, 'B.sol', isCreation)
  }
})
test('M2 fuzzy-only matching remains a fallback when no exact candidate exists', async () => {
  const artifact = ordinary['B.sol'].Twin
  const original = artifact.evm.deployedBytecode.object
  const changed = '0x60ff' + original.slice(4)
  assert.equal(utils.compareByteCode(changed, '0x' + original, true), false)
  assert.equal(utils.compareByteCode(changed, '0x' + original), true)
  await checkAll(changed, { 'B.sol': ordinary['B.sol'] }, 'B.sol')
})

test('M4 unknown or malformed addresses remain an unresolved lookup, not an exception', () => {
  const { listener } = fixture()
  for (const value of [undefined, null, '', 'invalid-address']) assert.equal(listener.resolvedContract(value), null)
})
test('M4 canonical creation cache cannot leak into a newer provider epoch', async () => {
  const { listener, resolve } = fixture(); let epoch = 0; let lookups = 0
  const first = immutable['A.sol'].Twin; const second = immutable['B.sol'].Twin
  listener.executionContext.getProviderContextEpoch = () => epoch
  listener.executionContext.web3 = () => ({ eth: { getCode: (_to, done) => { lookups++; done(null, '0x' + runtime(first, 7n)) } } })
  await resolve({ hash: 'old-create', to: null, input: '0x' + second.evm.bytecode.object + '2a'.padStart(64, '0') }, { contractAddress: address })
  epoch++
  const result = await resolve({ hash: 'new-call', to: address, input: '0x' + first.evm.methodIdentifiers['first()'] })
  assert.equal(result.function.fn, 'first()'); assert.equal(lookups, 1)
})
test('M4 late code responses retain original decoding without poisoning a newer cache', async () => {
  const { listener, resolve } = fixture(); let epoch = 0; const callbacks = []
  const first = immutable['A.sol'].Twin; const second = immutable['B.sol'].Twin
  listener.executionContext.getProviderContextEpoch = () => epoch
  listener.executionContext.web3 = () => ({ eth: { getCode: (_to, done) => callbacks.push(done) } })
  const oldCall = resolve({ hash: 'old', to: address, input: '0x' + second.evm.methodIdentifiers['second()'] })
  epoch++
  const newCall = resolve({ hash: 'new', to: address, input: '0x' + first.evm.methodIdentifiers['first()'] })
  callbacks[1](null, '0x' + runtime(first, 7n))
  assert.equal((await newCall).function.fn, 'first()')
  callbacks[0](null, '0x' + runtime(second, 42n))
  assert.equal((await oldCall).function.fn, 'second()')
  const again = await resolve({ hash: 'again', to: address, input: '0x' + first.evm.methodIdentifiers['first()'] })
  assert.equal(again.function.fn, 'first()'); assert.equal(callbacks.length, 2)
})

test('M4 a creation receipt without a valid address never creates an invalid-address cache hit', async () => {
  for (const contractAddress of [undefined, null, '', 'invalid-address']) {
    const { listener, resolve } = fixture()
    const target = immutable['B.sol'].Twin
    const result = await resolve({ hash: 'no-address', to: null, input: '0x' + target.evm.bytecode.object }, { contractAddress })
    assert.equal(result.contractName, 'Twin', 'identification does not depend on a successful deployment')
    for (const invalid of [undefined, null, '', 'invalid-address']) assert.equal(listener.resolvedContract(invalid), null)
    assert.equal(Object.keys(listener._resolvedContracts).length, 0)
  }
})
test('M4 restoring a VM snapshot invalidates same-address identities even without a provider change', async () => {
  const { listener, resolve } = fixture(); let lookups = 0
  const provider = { snapshotRevision: 0 }
  const first = immutable['A.sol'].Twin; const second = immutable['B.sol'].Twin
  listener.executionContext.getProviderContextEpoch = () => 0
  listener.executionContext.web3 = () => ({ currentProvider: provider, eth: { getCode: (_to, done) => { lookups++; done(null, '0x' + runtime(first, 7n)) } } })
  await resolve({ hash: 'before-restore', to: null, input: '0x' + second.evm.bytecode.object }, { contractAddress: address })
  provider.snapshotRevision++
  const result = await resolve({ hash: 'after-restore', to: address, input: '0x' + first.evm.methodIdentifiers['first()'] })
  assert.equal(result.function.fn, 'first()'); assert.equal(lookups, 1)
})
