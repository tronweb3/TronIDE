/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const solc = require('solc')
const { performance } = require('node:perf_hooks')
const { scanCompilationArtifacts, evaluateDeploymentCompatibility, createProtocolCapabilitySnapshot, createProtocolCapabilityDiagnostics } = require('../src/app/lib/prague-osaka-compatibility')
const fib = 'function fib(uint x) public pure returns(uint) { return x < 2 ? x : fib(x - 1) + fib(x - 2); }'
const vm = createProtocolCapabilitySnapshot({ provider: 'vm' })
function compile (tail, optimized) {
  const content = 'pragma solidity >=0.8.0; contract Recursive { ' + fib + tail + ' }'
  const output = JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', sources: { 'Recursive.sol': { content } }, settings: { optimizer: { enabled: optimized, runs: 200 }, evmVersion: 'istanbul', outputSelection: { '*': { '*': ['evm.bytecode', 'evm.deployedBytecode'] } } } })))
  assert.deepEqual((output.errors || []).filter(e => e.severity === 'error'), [])
  return output.contracts['Recursive.sol'].Recursive.evm
}
function scan (artifact) { return scanCompilationArtifacts({ creationBytecode: artifact.bytecode, runtimeBytecode: artifact.deployedBytecode }) }
for (const optimized of [false, true]) {
  test(`QA259 pure recursion optimized=${optimized} stays usable without multi-second synchronous analysis`, () => {
    const artifact = compile('', optimized)
    const start = performance.now(); const result = scan(artifact); const elapsed = performance.now() - start
    assert.deepEqual(result.dependencies, [])
    assert.equal(evaluateDeploymentCompatibility(result, vm).compatible, true)
    assert.ok(result.scans.every(s => !s.workLimitReached), 'no protocol instructions require recursive target exploration')
    assert.ok(elapsed < 500, `pure recursion scan took ${elapsed.toFixed(1)}ms`)
  })
  test(`QA259 recursion cannot starve P256 call analysis optimized=${optimized}`, () => {
    const artifact = compile('function verify(bytes32 h) external view returns(bool ok) { (ok,) = address(0x100).staticcall(abi.encodePacked(h)); }', optimized)
    const start = performance.now(); const result = scan(artifact); const elapsed = performance.now() - start
    assert.ok(result.dependencies.some(d => d.id === 'p256'), 'sibling P256 path is explored')
    assert.equal(evaluateDeploymentCompatibility(result, vm).compatible, false)
    const legacy = scanCompilationArtifacts({ creationBytecode: artifact.bytecode.object })
    assert.equal(evaluateDeploymentCompatibility(legacy, vm).compatible, false, 'mapless Recorder creation replay cannot bypass preflight')
    assert.ok(elapsed < 1000, `recursive call scan took ${elapsed.toFixed(1)}ms`)
  })
}
test('QA259 budget exhaustion is unknown rather than compatible or confirmed unsupported', async () => {
  for (const count of [49999, 50000, 50001]) {
    const result = scanCompilationArtifacts({ runtimeBytecode: '5b'.repeat(count - 1) + '00' })
    const evaluation = evaluateDeploymentCompatibility(result, vm)
    assert.equal(evaluation.compatible, count <= 50000, 'instruction count=' + count)
    if (count > 50000) {
      assert.equal(evaluation.warnings[0].status, 'unknown')
      assert.equal(evaluation.requiresConfirmation, true)
      assert.deepEqual(evaluation.blockers, [])
      assert.match(evaluation.warnings[0].message, /analysis.*limit.*not.*detected/i)
      const diagnostics = await createProtocolCapabilityDiagnostics({ snapshot: vm, artifactScan: result })
      assert.equal(diagnostics.artifact.workLimitReached, true)
    }
  }
  const incomplete = { dependencies: [], workLimitReached: true }
  assert.equal(evaluateDeploymentCompatibility(incomplete, { osaka: { status: 'active' }, prague: { status: 'active' } }).compatible, true, 'all upgrades active need no uncertainty override')
  const known = scanCompilationArtifacts({ runtimeBytecode: '60006000600060006101005afa' })
  known.workLimitReached = true
  assert.ok(evaluateDeploymentCompatibility(known, vm).blockers.some(b => b.feature === 'p256'), 'specific blocker is never replaced by uncertainty')
})
