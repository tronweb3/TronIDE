/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const solc = require('solc')
const path = require('node:path')
const { scanCompilationArtifacts, createProtocolCapabilitySnapshot, evaluateDeploymentCompatibility } = require('../src/app/lib/prague-osaka-compatibility')
require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'CommonJS', target: 'ES2020' } })
const files = require('../../../libs/remix-lib/src/workspace/tronTemplates.ts').TRON_TEMPLATES.find(t => t.id === 'prague-osaka-compatibility').files
const sources = Object.fromEntries(files.filter(f => f.path.endsWith('.sol')).map(f => [f.path, { content: f.content }]))
function compile (sources, enabled, compiler = solc) {
  const output = JSON.parse(compiler.compile(JSON.stringify({ language: 'Solidity', sources, settings: { optimizer: { enabled, runs: 200 }, evmVersion: 'istanbul', outputSelection: { '*': { '*': ['evm.bytecode', 'evm.deployedBytecode'] } } } })))
  assert.deepEqual((output.errors || []).filter(e => e.severity === 'error'), [])
  return output.contracts
}
function scan (artifact) { return scanCompilationArtifacts({ creationBytecode: artifact.evm.bytecode, runtimeBytecode: artifact.evm.deployedBytecode }) }
function p256 (artifact, expected, label) {
  const result = scan(artifact)
  assert.equal(result.dependencies.some(d => d.id === 'p256'), expected, label)
  assert.equal(evaluateDeploymentCompatibility(result, createProtocolCapabilitySnapshot({ provider: 'vm' })).compatible, !expected, label + ' VM')
  for (const chainParameters of [undefined, [{ key: 'getAllowTvmOsaka', value: 0 }]]) {
    assert.equal(evaluateDeploymentCompatibility(result, createProtocolCapabilitySnapshot({ provider: 'injected', chainParameters })).compatible, !expected, label + ' unknown/inactive node')
  }
  assert.equal(evaluateDeploymentCompatibility(result, createProtocolCapabilitySnapshot({ provider: 'injected', chainParameters: [{ key: 'getAllowTvmOsaka', value: 1 }] })).compatible, true, label + ' active node')
}

test('QA250 #69 actual template factory retains embedded P-256 with configured compilers and optimizer modes', () => {
  // CI runs this gate before downloading the bundled compiler. Local flavor
  // coverage explicitly provides the pinned asset, as the QA204 suite does.
  const compilers = process.env.TRONIDE_QA_COMPILERS
    ? JSON.parse(process.env.TRONIDE_QA_COMPILERS).map(filename => solc.setupMethods(require(path.resolve(filename))))
    : [solc]
  for (const compiler of compilers) {
    for (const enabled of [false, true]) {
      const output = compile(sources, enabled, compiler)
      const label = compiler.version() + ' optimized=' + enabled
      p256(output['contracts/P256Verifier.sol'].P256Verifier, true, label + ' direct control')
      p256(output['tests/P256Verifier_test.sol'].P256VerifierTest, true, label + ' actual factory')
    }
  }
})

test('QA250 #69 executable CREATE, CREATE2 and nested factories differ from unused child bytes', () => {
  const child = sources['contracts/P256Verifier.sol'].content.replace('contract P256Verifier', 'contract Child')
  const variants = [
    ['new', 'function make() external returns(address) { return address(new Child()); }', true],
    ['constructor', 'constructor() { new Child(); }', true],
    ['create2', 'function make() external returns(address a) { bytes memory code = type(Child).creationCode; assembly { a := create2(0, add(code,32), mload(code), 0) } }', true],
    ['unused-bytes', 'function code() external pure returns(bytes memory) { return type(Child).creationCode; }', false],
    ['nested', 'function make() external returns(address) { return address(new Nested()); }', true]
  ]
  for (const enabled of [false, true]) {
    for (const [label, body, expected] of variants) {
      const content = child + '\ncontract Nested { function make() external returns(address) { return address(new Child()); } } contract Parent { ' + body + ' }'
      p256(compile({ 'Child.sol': { content } }, enabled)['Child.sol'].Parent, expected, label + ' optimized=' + enabled)
    }
  }
})

test('QA250 #69 child target neighbors and ordinary data do not become P-256 calls', () => {
  for (const enabled of [false, true]) {
    for (const target of [255, 256, 257]) {
      const content = sources['contracts/P256Verifier.sol'].content.replace('contract P256Verifier', 'contract Child').replace('address(0x100)', 'address(' + target + ')') + '\ncontract Parent { function make() external returns(address) { return address(new Child()); } }'
      p256(compile({ 'Child.sol': { content } }, enabled)['Child.sol'].Parent, target === 256, 'target=' + target + ' optimized=' + enabled)
    }
  }
})

const { scanBytecode } = require('../src/app/lib/prague-osaka-compatibility')
const push = value => '61' + value.toString(16).padStart(4, '0')
const call = '60006000600060006101005afa00'
function init (runtime) {
  const size = runtime.length / 2
  return push(size) + push(17) + push(0) + '39' + push(size) + push(0) + 'f3' + runtime
}
function instructionCount (code) {
  let count = 0
  for (let offset = 0; offset < code.length;) {
    const op = parseInt(code.slice(offset, offset + 2), 16)
    offset += 2 + (op >= 0x60 && op <= 0x7f ? (op - 0x5f) * 2 : 0)
    count++
  }
  return count
}
function factory (child, { between = '', sink = 'create', extra = '', size = child.length / 2, sourceDelta = 0, memory = 128 } = {}) {
  const consume = sink === 'create' ? push(size) + push(memory) + push(0) + 'f0' : sink === 'create2' ? push(0) + push(size) + push(memory) + push(0) + 'f5' : sink === 'return' ? push(size) + push(memory) + 'f3' : ''
  const length = 10 + between.length / 2 + consume.length / 2 + 1
  const prefix = push(size) + push(length + sourceDelta) + push(memory) + '39' + between + consume + '00'
  return { object: prefix + child + extra, sourceMap: Array(instructionCount(prefix)).fill('0:1:0').join(';') }
}
function hasP256 (code, scope = 'runtime') { return scanBytecode(code, scope).matches.some(m => m.feature === 'p256') }

test('QA250 #69 code bytes require an executable sink, and runtime returns remain data', () => {
  const child = init(call)
  for (const sink of ['create', 'create2']) assert.equal(hasP256(factory(child, { sink })), true, sink)
  for (const sink of ['none', 'return']) assert.equal(hasP256(factory(child, { sink })), false, sink)
  assert.equal(hasP256(factory(call, { sink: 'return' }), 'creation'), true, 'init RETURN publishes runtime')
  const unreachable = { object: '00' + init(call), sourceMap: '0:1:0' }
  assert.equal(hasP256(unreachable), false, 'unreachable payload is not code')
  for (const target of [255, 256, 257]) assert.equal(hasP256(factory(init(call.replace('610100', push(target))))), target === 256)
})

test('QA250 #69 overwritten and unknown memory cannot preserve stale code-copy evidence', () => {
  const child = init(call)
  const writes = [
    push(0) + push(128) + '52', // MSTORE covers the init program.
    push(0) + push(128) + '53', // MSTORE8 replaces its first opcode with STOP.
    push(0) + '3552', // Unknown destination for MSTORE.
    push(child.length / 2) + push(0) + push(128) + '37', // CALLDATACOPY.
    push(child.length / 2) + push(0) + push(128) + '3e', // RETURNDATACOPY.
    push(child.length / 2) + push(0) + push(128) + push(0x42) + '3c', // EXTCODECOPY.
    push(child.length / 2) + push(0) + push(128) + '5e' // MCOPY with unknown source.
  ]
  for (const between of writes) assert.equal(hasP256(factory(child, { between })), false, between)
  // Byte ranges are half-open: one byte before, at, and after the first code byte.
  for (const offset of [127, 128, 129]) {
    // At129 the write leaves the already-zero high byte of PUSH2 unchanged.
    assert.equal(hasP256(factory(child, { between: push(0) + push(offset) + '53' })), offset !== 128, 'write at ' + offset)
  }
  const end = 128 + child.length / 2
  for (const offset of [end - 1, end, end + 1]) {
    // The final code byte is already STOP; overwriting it with zero is harmless.
    assert.equal(hasP256(factory(child, { between: push(0) + push(offset) + '53' })), true, 'write at end ' + offset)
  }
})

test('QA250 #69 copy ranges are bounded to the actual child bytes', () => {
  // This child calls in its constructor, so omitting the trailing STOP does
  // not depend on an out-of-range runtime copy and its zero-fill semantics.
  const child = call
  assert.equal(hasP256(factory(child, { size: 0 })), false)
  // One byte short omits only the final STOP; the STATICCALL remains executable.
  for (const size of [child.length / 2 - 1, child.length / 2, child.length / 2 + 1]) {
    assert.equal(hasP256(factory(child, { size, extra: '00' })), true, 'size ' + size)
  }
  // Beyond the available source, this bounded analysis deliberately does not
  // reconstruct CODECOPY zero padding; absence is not compatibility proof.
  assert.equal(hasP256(factory(child, { size: child.length / 2 + 1 })), false)
  assert.equal(hasP256(factory(child, { sourceDelta: child.length / 2 })), false, 'copy at EOF')
  assert.equal(hasP256(factory(child, { sourceDelta: child.length / 2 + 1 })), false, 'copy past EOF')
  // Impossible EVM memory extents must not allocate or wrap into a known range.
  assert.equal(hasP256(factory(child, { between: '7f' + 'ff'.repeat(32) + push(0) + push(128) + '37' })), false)
})

test('QA250 #69 call output writes invalidate code only when their output range overlaps', () => {
  const child = init(call)
  for (const opcode of ['f1', 'f2', 'f4', 'fa']) {
    for (const length of [0, 1, child.length / 2]) {
      const between = push(length) + push(128) + push(0) + push(0) + (['f1', 'f2'].includes(opcode) ? push(0) : '') + push(0x42) + '5a' + opcode + '50'
      assert.equal(hasP256(factory(child, { between })), length === 0, opcode + ' output size=' + length)
    }
  }
})

test('QA250 #69 shared instruction budget is exact and nested analysis does not recurse on the JS stack', () => {
  for (const count of [49999, 50000, 50001]) {
    const scan = scanBytecode('5b'.repeat(count - 1) + '00', 'runtime')
    assert.deepEqual(scan.matches, [])
    assert.equal(Boolean(scan.reason), count > 50000, 'instruction count=' + count)
  }
  let child = call
  for (let depth = 0; depth < 150; depth++) child = factory(child).object
  assert.equal(hasP256(child, 'creation'), true, '150 real CREATE layers')
})

test('QA250 #69 conditional writes cannot invent a pristine child on a merged path', () => {
  const child = sources['contracts/P256Verifier.sol'].content.replace('contract P256Verifier', 'contract Child')
  for (const enabled of [false, true]) {
    for (const both of [false, true]) {
      const content = child + `\ncontract Parent { function make(bool flag) external returns(address a) {
      bytes memory code = type(Child).creationCode;
      if (flag) { assembly { mstore(add(code,32), 0) } }
      ${both ? 'else { assembly { mstore(add(code,32), 0) } }' : ''}
      assembly { a := create(0, add(code,32), mload(code)) }
    } }`
      // With only one overwritten arm, an actual intact execution path remains.
      p256(compile({ 'Child.sol': { content } }, enabled)['Child.sol'].Parent, !both, 'both=' + both + ' optimized=' + enabled)
    }
  }
})

test('QA250 #69 embedded match offsets and other protocol features retain their root identity', () => {
  const history = '0000f90827f1c53a10cb7a02335b175320002935'
  for (const [code, feature, opcode] of [[call, 'p256', 0xfa], [call.replace('610100', '73' + history), 'history', 0xfa], [call.replace('610100', '6005'), 'modexp', 0xfa], ['5f1e00', 'clz', 0x1e]]) {
    const artifact = Object.freeze(factory(init(code)))
    const original = JSON.stringify(artifact)
    const scan = scanBytecode(artifact, 'runtime')
    assert.equal(JSON.stringify(artifact), original)
    assert.deepEqual(scan.matches.map(m => m.feature), [feature])
    const match = scan.matches[0]
    assert.equal(match.scope, 'runtime')
    assert.equal(parseInt(artifact.object.slice(match.pc * 2, match.pc * 2 + 2), 16), opcode)
    assert.ok(match.pc > artifact.object.length / 2 - code.length / 2 - 1)
  }
  const child = init(call)
  const between = push(child.length / 2) + push(128) + push(0) + 'f050'
  assert.equal(scanBytecode(factory(child, { between }), 'runtime').matches.length, 1, 'the same copied child is scanned once across two CREATE sinks')
})
