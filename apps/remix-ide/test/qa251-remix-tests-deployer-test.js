'use strict'
// QA251 #66: exercise the other production caller of the changed txFormat API.
// Only the Web3 send/receipt boundary is simulated; deployAll, compilation,
// constructor encoding, recursive linking and per-call caches are real.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const { EventEmitter } = require('node:events')
const ts = require('typescript')
require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'CommonJS', esModuleInterop: true } })
const txFormat = require('../../../libs/remix-lib/src/execution/txFormat.ts')
const solc = require('solc')

const filename = path.resolve(__dirname, '../../../libs/remix-tests/src/deployer.ts')
const subject = new Module(filename, module)
subject.filename = filename; subject.paths = Module._nodeModulePaths(path.dirname(filename))
const normalRequire = subject.require.bind(subject)
// Resolve the workspace package to its source, not a stale built bundle. No
// txFormat function is stubbed or replaced by a hand-written implementation.
subject.require = name => name === '@remix-project/remix-lib' ? { execution: { txFormat } } : normalRequire(name)
subject._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText, filename)
const { deployAll } = subject.exports

const sources = {
  'A.sol': 'library Twin { function probe() public pure returns(uint) { return 11; } }',
  'B.sol': 'library Twin { function probe() public pure returns(uint) { return 29; } }',
  'Shared.sol': 'library Shared { function probe() public pure returns(uint) { return 43; } }',
  'Outer.sol': 'import "./Shared.sol"; library Outer { function probe() public view returns(uint) { return Shared.probe()+71; } }',
  'Aliases_test.sol': 'import {Twin as A} from "./A.sol"; import {Twin as B} from "./B.sol"; contract Aliases { uint public value; constructor(){value=A.probe()+B.probe();} }',
  'Nested_test.sol': 'import "./Shared.sol"; import "./Outer.sol"; contract Nested { uint public value; constructor(){value=Outer.probe()+Shared.probe();} }',
  'Plain_test.sol': 'contract Plain { uint public value; constructor(){value=97;} }'
}
const output = JSON.parse(solc.compile(JSON.stringify({
  language: 'Solidity',
  sources: Object.fromEntries(Object.entries(sources).map(([file, content]) => [file, { content: 'pragma solidity ^0.8.0; ' + content }])),
  settings: { evmVersion: 'istanbul', outputSelection: { '*': { '*': ['abi', 'evm.bytecode', 'evm.deployedBytecode'] } } }
})))
assert.deepEqual((output.errors || []).filter(error => error.severity === 'error'), [])

function compilation (name, reverse = false) {
  const entries = Object.entries(output.contracts).filter(([file]) => !file.endsWith('_test.sol') || file === `${name}_test.sol`)
  return JSON.parse(JSON.stringify(Object.fromEntries(reverse ? entries.reverse() : entries)))
}

function transport ({ addressBase = 100, failSend = 0, failure = new Error('library transport rejected') } = {}) {
  const sent = []
  const account = '0x' + 'a1'.repeat(20)
  class Contract {
    constructor (abi) { this.abi = abi; this.options = {} }
    deploy ({ arguments: args, data }) {
      const abi = this.abi
      return {
        estimateGas: async () => 100000,
        send (options) {
          const index = sent.length + 1
          const address = '0x' + (addressBase + index).toString(16).padStart(40, '0')
          const entry = { abi, args, data, options, address, success: index !== failSend }
          sent.push(entry)
          const emitter = new EventEmitter()
          setImmediate(() => entry.success ? emitter.emit('receipt', { contractAddress: address }) : emitter.emit('error', failure))
          return emitter
        }
      }
    }
  }
  return { sent, account, web3: { eth: { Contract, getAccounts: callback => callback(null, [account]) } } }
}

async function deploy (compiled, wire, doubleGas = false) {
  let callbacks = 0
  const result = await new Promise(resolve => deployAll(compiled, wire.web3, doubleGas, (error, contracts) => {
    callbacks++; resolve({ error, contracts })
  }))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(callbacks, 1, 'one terminal callback per deployAll invocation')
  return result
}

function artifact (compiled, identity) {
  const [file, name] = identity.split(':')
  return compiled[file][name]
}

// Independent oracle: use solc's source-qualified link positions and the
// receipt addresses observed at the transport. Never ask txFormat to compute
// the expected bytes (that would reproduce the implementation under test).
function expectedBytes (compiled, identity, addresses) {
  const bytecode = artifact(compiled, identity).evm.bytecode
  let expected = bytecode.object
  for (const [file, refs] of Object.entries(bytecode.linkReferences)) {
    for (const [name, slots] of Object.entries(refs)) {
      const address = addresses[`${file}:${name}`]
      assert.ok(address, `a receipt must exist for ${file}:${name} before ${identity}`)
      for (const { start, length } of slots) {
        assert.equal(length, 20)
        expected = expected.slice(0, start * 2) + address.slice(2) + expected.slice((start + length) * 2)
      }
    }
  }
  return '0x' + expected
}

function assertTrace (compiled, wire, sequence, result, doubleGas = false) {
  assert.equal(result.error, null)
  assert.equal(wire.sent.length, sequence.length)
  const addresses = {}
  sequence.forEach((identity, index) => {
    const sent = wire.sent[index]
    assert.equal(sent.success, true)
    assert.equal(sent.data, expectedBytes(compiled, identity, addresses), identity + ' keeps its own qualified code and addresses')
    assert.deepEqual(sent.abi, artifact(compiled, identity).abi)
    assert.deepEqual(sent.args, [])
    assert.deepEqual(sent.options, { from: wire.account, gas: doubleGas ? 240000 : 120000 })
    assert.match(sent.data, /^0x[0-9a-f]+$/i, 'all placeholders must be linked before submission')
    addresses[identity] = sent.address
  })
  const last = sequence[sequence.length - 1]; const [file, name] = last.split(':')
  assert.deepEqual(Object.keys(result.contracts).sort(), [last, name].sort(), 'libraries cannot masquerade as deployed tests')
  assert.equal(result.contracts[last], result.contracts[name])
  assert.equal(result.contracts[last].filename, file)
  assert.equal(result.contracts[last].options.address, addresses[last])
}

for (const reverse of [false, true]) {
  test(`QA251 #66 actual deployAll preserves cross-file same-name libraries on repeated calls, reverse=${reverse}`, async () => {
    const compiled = compilation('Aliases', reverse); const before = structuredClone(compiled)
    const first = transport({ addressBase: 100 }); const second = transport({ addressBase: 200 })
    const sequence = ['A.sol:Twin', 'B.sol:Twin', 'Aliases_test.sol:Aliases']
    assertTrace(before, first, sequence, await deploy(compiled, first))
    assert.deepEqual(compiled, before, 'contract.raw and every compileResult field remain unchanged')
    assertTrace(before, second, sequence, await deploy(compiled, second))
    assert.deepEqual(compiled, before)
    assert.notEqual(first.sent[2].data, second.sent[2].data, 'a second caller must link its own receipts')
  })
}

test('QA251 #66 actual deployAll shares a nested dependency only within one call, never artifact.address', async () => {
  const compiled = compilation('Nested')
  for (const file of ['Shared.sol', 'Outer.sol']) compiled[file][file.slice(0, -4)].address = '0x' + 'ee'.repeat(20)
  const before = structuredClone(compiled)
  for (const addressBase of [300, 400]) {
    const wire = transport({ addressBase })
    assertTrace(before, wire, ['Shared.sol:Shared', 'Outer.sol:Outer', 'Nested_test.sol:Nested'], await deploy(compiled, wire))
    assert.deepEqual(compiled, before)
  }
})

test('QA251 #66 concurrent deployAll callers cannot exchange library receipts or mutate compilation', async () => {
  const compiled = compilation('Aliases'); const before = structuredClone(compiled)
  const first = transport({ addressBase: 500 }); const second = transport({ addressBase: 600 })
  const results = await Promise.all([deploy(compiled, first), deploy(compiled, second)])
  for (const [index, wire] of [first, second].entries()) assertTrace(before, wire, ['A.sol:Twin', 'B.sol:Twin', 'Aliases_test.sol:Aliases'], results[index])
  assert.deepEqual(compiled, before)
})

for (const failure of [Object.assign(new Error('user rejected library send'), { code: 4001 }), new Error('library RPC failed')]) {
  test(`QA251 #66 library failure stops the real deployAll main submission and permits a clean retry: ${failure.message}`, async () => {
    const compiled = compilation('Aliases'); const before = structuredClone(compiled)
    const failed = transport({ addressBase: 700, failSend: 2, failure })
    const result = await deploy(compiled, failed)
    assert.equal(result.error, 'Error deploying required libraries: Error: ' + failure.message)
    assert.equal(result.contracts, undefined)
    assert.equal(failed.sent.length, 2, 'no main contract is submitted after a library error')
    assert.equal(failed.sent[0].data, expectedBytes(before, 'A.sol:Twin', {}))
    assert.equal(failed.sent[1].data, expectedBytes(before, 'B.sol:Twin', {}))
    assert.equal(failed.sent[0].success, true); assert.equal(failed.sent[1].success, false)
    assert.deepEqual(compiled, before)
    const retry = transport({ addressBase: 800 })
    assertTrace(before, retry, ['A.sol:Twin', 'B.sol:Twin', 'Aliases_test.sol:Aliases'], await deploy(compiled, retry))
    assert.deepEqual(compiled, before)
  })
}

for (const doubleGas of [false, true]) {
  test(`QA251 #66 real deployAll no-library positive control, doubleGas=${doubleGas}`, async () => {
    const compiled = compilation('Plain'); const before = structuredClone(compiled)
    const wire = transport()
    assertTrace(before, wire, ['Plain_test.sol:Plain'], await deploy(compiled, wire, doubleGas), doubleGas)
    assert.deepEqual(compiled, before)
  })
}
