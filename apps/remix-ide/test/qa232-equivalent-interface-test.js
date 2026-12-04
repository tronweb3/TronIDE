/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const ts = require('typescript')
const solc = require('solc')
const Web3 = require('web3')
const { compileFunction } = require('node:vm')
const source = fs.readFileSync(process.env.TRONIDE_QA_SOURCE || require.resolve('../src/app/udapp/run-tab.js'), 'utf8')
const ast = ts.createSourceFile('run-tab.js', source, ts.ScriptTarget.Latest, true)
const methods = []
function visit (node) {
  if (ts.isMethodDeclaration(node) && ['_aiResolveCallTarget', '_aiResolveMethod', 'aiBuildDappProject'].includes(node.name.getText(ast))) methods.push(node.getText(ast))
  ts.forEachChild(node, visit)
}
visit(ast); assert.equal(methods.length, 3)
const workbench = () => import('../../../libs/remix-code-reader/src/services/tron-dapp-workbench.js')
const RunTab = compileFunction('return class {' + methods.join('\n') + '}', ['Web3', 'util', 'helper', 'requireUserPermission', 'loadDappProjectWorkbenchModule'])(Web3, {}, {}, async () => {}, workbench)
const view = (name = 'value', inputs = [], outputs = [{ type: 'uint256' }]) => ({ type: 'function', name, inputs, outputs, stateMutability: 'view' })
const ordinary = [view(), { type: 'function', name: 'set', inputs: [{ type: 'uint256', name: 'value' }], outputs: [], stateMutability: 'nonpayable' }]
function freeze (value) { if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value) } return value }
function abstract (abis) { return { visitContracts: cb => abis.forEach((abi, index) => cb({ file: `${index}/Shared.sol`, name: 'Shared', object: { abi } })) } }
function target (abis) { const result = new RunTab(); result.compilersArtefacts = { __last: abstract(abis) }; return result }
function resolve (instance, extra = {}) { return instance._aiResolveCallTarget({ contractName: 'Shared', ...extra }) }

for (const count of [0, 1, 2, 3]) {
  test(`QA232 I-5 ${count} equivalent compiled interfaces do not create false ambiguity`, () => {
    const abi = freeze(structuredClone(ordinary)); const instance = target(Array(count).fill(abi))
    if (!count) assert.throws(() => resolve(instance), /No compiled contract/)
    else assert.equal(resolve(instance).abi, abi)
  })
}

test('QA232 I-5 actual solc duplicate interface names ignore argument and return names', () => {
  const result = JSON.parse(solc.compile(JSON.stringify({
    language: 'Solidity',
    sources: {
      'v4/Shared.sol': { content: 'pragma solidity ^0.8.0; interface Shared { function value() external view returns(uint amount); function set(uint value) external; }' },
      'v5/Shared.sol': { content: 'pragma solidity ^0.8.0; interface Shared { function set(uint newValue) external; function value() external view returns(uint result); }' }
    },
    settings: { outputSelection: { '*': { '*': ['abi', 'evm.methodIdentifiers'] } } }
  })))
  assert.deepEqual((result.errors || []).filter(item => item.severity === 'error'), [])
  const a = result.contracts['v4/Shared.sol'].Shared; const b = result.contracts['v5/Shared.sol'].Shared
  assert.notDeepEqual(a.abi, b.abi, 'producer fixture must genuinely differ in ABI JSON')
  assert.deepEqual(a.evm.methodIdentifiers, b.evm.methodIdentifiers)
  const before = JSON.stringify([a, b]); freeze(a); freeze(b)
  const resolved = resolve(target([a.abi, b.abi])).abi
  assert.equal(resolved, a.abi)
  assert.equal(JSON.stringify([a, b]), before)
})

test('QA232 I-5 ABI order, duplicate entries and tuple member names do not change callable identity', () => {
  const a = [...ordinary, view('tupleValue', [{ name: 'rows', type: 'tuple[]', components: [{ name: 'owner', type: 'address' }, { name: 'amount', type: 'uint256' }] }])]
  const b = structuredClone(a).reverse(); b[0].inputs[0].components[1].name = 'balance'; b.push(structuredClone(b[0]))
  assert.equal(resolve(target([freeze(a), freeze(b)])).abi, a)
})

for (const [label, second] of [
  ['different input selector', [view('value', [{ type: 'uint256' }]), ordinary[1]]],
  ['different output type', [view('value', [], [{ type: 'address' }]), ordinary[1]]],
  ['view becomes write', [{ ...ordinary[0], stateMutability: 'nonpayable' }, ordinary[1]]],
  ['nonpayable becomes payable', [ordinary[0], { ...ordinary[1], stateMutability: 'payable' }]],
  ['different function set', [ordinary[0]]]
]) {
  test('QA232 I-5 true interface ambiguity is retained: ' + label, () => {
    const instance = target([ordinary, second])
    assert.throws(() => resolve(instance), /Multiple source files/)
    assert.equal(resolve(instance, { abi: second }).abi, second, 'explicit ABI remains authoritative')
  })
}

test('QA232 I-5 address-bound compilation retains lookup priority without mutating any ABI', () => {
  const first = freeze(structuredClone(ordinary)); const second = freeze(structuredClone(ordinary).reverse())
  const instance = target([[view('different')]])
  instance.compilersArtefacts.get = address => address === 'bound' ? abstract([first, second]) : null
  const original = JSON.stringify([first, second])
  assert.equal(resolve(instance, { address: 'bound' }).abi, first)
  assert.equal(JSON.stringify([first, second]), original)
})

test('QA232 I-5 last compilation misses still reach equivalent per-file artifacts', () => {
  const instance = target([])
  instance.compilersArtefacts.compilersArtefactsPerFile = { 'Old.sol': abstract([[view('different')]]), 'Current.sol': abstract([ordinary, ordinary]) }
  assert.equal(resolve(instance).abi, ordinary)
})

test('QA232 I-5 actual DApp producer consumes equivalent compiled interfaces without explicit ABI', async () => {
  const differentNames = structuredClone(ordinary); differentNames[1].inputs[0].name = 'newValue'
  const instance = target([ordinary, differentNames])
  instance._aiEnvironmentSnapshot = async () => ({ network: { id: 'nile' } })
  const result = await instance.aiBuildDappProject({ address: 'TCrDi83pUoK17GbwxN1SckM3YNXzahWvoN', network: 'nile', contractName: 'Shared' })
  assert.equal(result.ok, true)
  assert.deepEqual(result.project.functions.map(item => [item.signature, item.readOnly]), [['value()', true], ['set(uint256)', false]])
  const actual = await workbench()
  assert.equal(actual.validateDappProject(result.project.files).ok, true)
  const manifest = JSON.parse(result.project.files['dapp-manifest.json'])
  assert.equal(manifest.contract.name, 'Shared')
  assert.equal(manifest.contract.network, 'nile')
  assert.deepEqual(manifest.contract.abi.map(entry => entry.name), ['value', 'set'])
})

test('QA232 I-5 DApp generation still rejects genuinely different callable surfaces', async () => {
  const instance = target([ordinary, [view('other')]])
  await assert.rejects(instance.aiBuildDappProject({ address: 'TCrDi83pUoK17GbwxN1SckM3YNXzahWvoN', network: 'nile', contractName: 'Shared' }), /Multiple source files/)
})

for (const delta of [{ stateMutability: 'nonpayable' }, { outputs: [{ type: 'address' }] }]) {
  test('QA232 I-5 contradictory duplicates cannot become equivalent interfaces: ' + JSON.stringify(delta), () => {
    const invalid = [ordinary[0], { ...ordinary[0], ...delta }]
    assert.throws(() => resolve(target([invalid, structuredClone(invalid)])), /conflicting ABI definitions/)
  })
}
