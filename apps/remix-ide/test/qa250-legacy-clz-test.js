/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const solc = require('solc')
const { scanCompilationArtifacts, scanBytecode } = require('../src/app/lib/prague-osaka-compatibility')
function compile (sources, optimized) {
  const output = JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', sources: Object.fromEntries(Object.entries(sources).map(([name, content]) => [name, { content }])), settings: { optimizer: { enabled: optimized, runs: 200 }, evmVersion: 'istanbul', outputSelection: { '*': { '*': ['evm.bytecode', 'evm.deployedBytecode'] } } } })))
  assert.deepEqual((output.errors || []).filter(error => error.severity === 'error'), [])
  return output.contracts
}
function dependencies (artifact, legacy = true, suffix = '') {
  return scanCompilationArtifacts(legacy ? { creationBytecode: artifact.evm.bytecode.object + suffix } : { creationBytecode: artifact.evm.bytecode, runtimeBytecode: artifact.evm.deployedBytecode }).dependencies.map(d => d.id)
}
for (const optimized of [false, true]) {
  test('QA250 #98 legacy immutable factories do not interpret child metadata as CLZ optimized=' + optimized, () => {
    const sources = Object.fromEntries(Array.from({ length: 40 }, (_, index) => {
      const n = index + 1
      return ['Case' + n + '.sol', `pragma solidity >=0.8.0; contract Child${n} { uint public immutable value; constructor(uint x) { value=x; } } contract Factory${n} { uint public immutable seed; constructor(uint x) { seed=x; } function make() external returns(address) { return address(new Child${n}(${n})); } }`]
    }))
    const output = compile(sources, optimized)
    for (let n = 1; n <= 40; n++) {
      const artifact = output['Case' + n + '.sol']['Factory' + n]
      assert.deepEqual(dependencies(artifact, false), [], 'modern control ' + n)
      assert.deepEqual(dependencies(artifact), [], 'legacy factory ' + n)
    }
  })
  test('QA250 #98 constructor argument bytes are data in legacy init programs optimized=' + optimized, () => {
    const artifact = compile({ 'Args.sol': 'pragma solidity >=0.8.0; contract Args { uint public immutable value; constructor(uint x) { value=x; } }' }, optimized)['Args.sol'].Args
    for (const value of [29, 30, 31]) assert.deepEqual(dependencies(artifact, true, value.toString(16).padStart(64, '0')), [], 'argument ' + value)
  })
  test('QA250 #98 legacy library runtime address patching does not expose metadata as CLZ optimized=' + optimized, () => {
    const sources = Object.fromEntries(Array.from({ length: 40 }, (_, index) => {
      const n = index + 1
      return ['L' + n + '.sol', `pragma solidity >=0.8.0; library L${n} { function f(uint x) external pure returns(uint) { return x + ${n}; } }`]
    }))
    const output = compile(sources, optimized)
    for (let n = 1; n <= 40; n++) {
      const artifact = output['L' + n + '.sol']['L' + n]
      assert.deepEqual(dependencies(artifact, false), [], 'modern library ' + n)
      assert.deepEqual(dependencies(artifact), [], 'legacy library ' + n)
    }
  })
  for (const [feature, target] of [['p256', '0x0000000000000000000000000000000000000100'], ['history', '0x0000F90827F1C53a10cb7A02335B175320002935']]) {
    test('QA250 #98 immutable runtime keeps static ' + feature + ' dependencies optimized=' + optimized, () => {
      const artifact = compile({ 'Guard.sol': `pragma solidity >=0.8.0; contract Guard { uint public immutable seed; constructor(uint x) { seed=x; } function probe(bytes memory data) external view returns(bool,bytes memory) { return address(${target}).staticcall(data); } }` }, optimized)['Guard.sol'].Guard
      assert.ok(dependencies(artifact).includes(feature))
      assert.ok(dependencies(artifact, false).includes(feature))
    })
  }
}
test('QA250 #98 actual CLZ remains visible in constructor and returned runtime', () => {
  assert.equal(scanBytecode('601e1e00', 'creation').matches.some(m => m.feature === 'clz'), true)
  const runtime = '601e1e00'
  const init = '600480600c6000396000f3fe' + runtime
  const result = scanBytecode(init, 'creation')
  assert.equal(result.matches.some(m => m.feature === 'clz' && m.pc === 14), true)
  assert.equal(scanBytecode('601e00', 'creation').matches.some(m => m.feature === 'clz'), false, 'PUSH data is not CLZ')
})

const push = value => '61' + value.toString(16).padStart(4, '0')
const staticCall = '60006000600060006101005afa00'
function patchedInit (runtime, writes, memory = 0) {
  const size = runtime.length / 2
  const prefix = offset => push(size) + push(offset) + push(memory) + '39' + writes + push(size) + push(memory) + 'f3'
  return prefix(prefix(0).length / 2) + runtime
}
const features = code => scanBytecode(code, 'creation').matches.map(m => m.feature)

test('QA250 #98 immutable patch ranges cannot turn unknown opcode bytes into proven code', () => {
  const runtime = '7f' + '00'.repeat(32) + '50' + staticCall
  for (const offset of [0, 1, 2]) {
    const scan = scanBytecode(patchedInit(runtime, push(0) + '35' + push(offset) + '52'), 'creation')
    assert.equal(scan.matches.some(m => m.feature === 'p256'), offset === 1, '32-byte write at ' + offset)
    if (offset !== 1) assert.match(scan.reason, /unknown.*opcode|unverified/i)
  }
  assert.ok(features(patchedInit(runtime, push(30) + push(1) + '52')).includes('p256'), 'CLZ byte inside an immutable operand is data')
  assert.equal(features(patchedInit(runtime, push(30) + push(1) + '52')).includes('clz'), false)
})

test('QA250 #98 known and unknown patched call targets never reuse stale PUSH values', () => {
  const runtime = '60006000600060007f' + '00'.repeat(30) + '0100' + '5afa00'
  for (const target of [255, 256, 257]) {
    assert.equal(features(patchedInit(runtime, push(target) + push(9) + '52')).includes('p256'), target === 256, 'target ' + target)
  }
  assert.equal(features(patchedInit(runtime, push(0) + '35' + push(9) + '52')).includes('p256'), false, 'dynamic immutable target is not the original placeholder')
})

test('QA250 #98 restored library opcode retains its unknown PUSH20 address and static calls', () => {
  const runtime = '73' + '00'.repeat(20) + '50' + staticCall
  const writes = '30' + push(0) + '52' + push(0x73) + push(11) + '53'
  assert.ok(features(patchedInit(runtime, writes, 11)).includes('p256'))
})

test('QA250 #98 rewritten executable bytes are scanned rather than the pristine code copy', () => {
  assert.equal(features(patchedInit(staticCall, push(0) + push(0) + '53')).includes('p256'), false)
  assert.equal(features(patchedInit(staticCall, push(0x1e) + push(0) + '53')).includes('clz'), true)
})

test('QA250 #98 real TVM returns the patched bytes used by legacy static analysis', async () => {
  const { createVM } = require('@tvmjs/vm')
  const vm = await createVM()
  const child = patchedInit(staticCall, '')
  for (const offset of [1, child.length / 2 - 1]) {
    const result = await vm.tvm.runCode({ code: Buffer.from(patchedInit(child, push(0) + push(offset) + '53'), 'hex'), gasLimit: 1000000n })
    assert.equal(result.exceptionError, undefined)
    assert.equal(Buffer.from(result.returnValue).toString('hex'), child, 'the operand/trailing STOP zero write leaves actual returned bytes unchanged')
  }
  const runtime = '60006000600060007f' + '00'.repeat(30) + '0100' + '5afa00'
  for (const target of [255, 256, 257]) {
    const init = patchedInit(runtime, push(target) + push(9) + '52')
    const result = await vm.tvm.runCode({ code: Buffer.from(init, 'hex'), gasLimit: 1000000n })
    assert.equal(result.exceptionError, undefined)
    const returned = Buffer.from(result.returnValue).toString('hex')
    assert.equal(returned, '60006000600060007f' + target.toString(16).padStart(64, '0') + '5afa00')
    assert.deepEqual(features(init), scanBytecode(returned, 'runtime').matches.map(m => m.feature))
  }
})
