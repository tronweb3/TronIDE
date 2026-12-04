/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { compileFunction } = require('node:vm')
const ts = require('typescript')
const intelligencePromise = import('../src/app/udapp/ai-transaction-intelligence.js')
// Actual RunTab preflight and final-approval methods; wallet, ABI target and
// estimator services are synthetic. No provider calls or chain writes occur.
async function fixture ({ network = 'main', balance = '0.101000', estimate = { status: 'available', estimatedTotalCostSun: '1000' } } = {}) {
  const intelligence = await intelligencePromise
  const source = fs.readFileSync(path.join(__dirname, '../src/app/udapp/run-tab.js'), 'utf8')
  const ast = ts.createSourceFile('run-tab.js', source, ts.ScriptTarget.Latest, true)
  const names = ['aiPreflightTransaction', '_aiInteger', '_aiAssertApprovalSnapshot']; const methods = []
  function visit (node) { if (ts.isMethodDeclaration(node) && names.includes(node.name.getText(ast))) methods.push(node.getText(ast)); ts.forEachChild(node, visit) }
  visit(ast); assert.equal(methods.length, names.length)
  const bindings = {
    requireUserPermission: async () => {},
    loadAITransactionIntelligence: async () => intelligence,
    TRONWEB_SAFE_CALL_VALUE_MAX: BigInt(Number.MAX_SAFE_INTEGER),
    validateTronDeploymentMetadata: () => ({ valid: true }),
    execution: { runtimeFacade: { createRuntimeFacade: () => ({ validateTransaction: () => ({ errors: [], warnings: [] }) }) }, txHelper: { encodeParams: () => 'synthetic-encoding' } }
  }
  const RunTab = compileFunction('return class {' + methods.join('\n') + '}', Object.keys(bindings))(...Object.values(bindings))
  const target = new RunTab(); let estimates = 0; let currentBalance = balance
  const environment = { provider: 'injected', network: { id: network, name: network, known: true, stale: false }, walletState: 'connected', selectedAccount: 'synthetic-account' }
  const abi = { type: 'constructor', inputs: [], stateMutability: 'payable' }
  Object.assign(target, {
    _aiEnvironmentSnapshot: async () => environment,
    _aiResolveFrom: async from => from,
    _aiPanelFeeLimit: () => '400000000',
    _aiBalance: async () => currentBalance,
    _aiSelectedContract: () => ({ abi: [abi], bytecodeObject: '6000' }),
    _aiResolveCallTarget: () => ({ abi: [abi] }),
    _aiResolveMethod: () => ({ ...abi, type: 'function' }),
    _aiArtifactFingerprint: () => 'synthetic-artifact',
    _aiEstimateDeploymentEnergy: async () => { estimates++; return estimate },
    _aiEstimateWriteEnergy: async () => { estimates++; return estimate }
  })
  return { target, estimates: () => estimates, setBalance: value => { currentBalance = value } }
}
const input = operation => ({ operation, contractName: 'PayableCounter', address: 'synthetic-address', method: 'pay', args: [], value: '100000' })
for (const operation of ['deploy', 'write']) {
  for (const network of ['main', 'nile']) {
    for (const [balance, insufficient] of [['0.100999', true], ['0.101000', false], ['0.101001', false]]) {
      test(`QA215 #16 ${operation}/${network}: balance ${balance} vs value 100000 + burn 1000 SUN`, async () => {
        const f = await fixture({ network, balance }); const report = await f.target.aiPreflightTransaction(input(operation))
        const issue = report.issues.find(item => item.code === 'INSUFFICIENT_TOTAL_BALANCE')
        assert.equal(Boolean(issue), insufficient)
        assert.equal(report.ready, !(insufficient && network === 'main'))
        if (insufficient) { assert.equal(issue.severity, network === 'main' ? 'blocker' : 'warning'); assert.match(report.summary, /101000/) }
        assert.equal(f.estimates(), 1)
      })
    }
  }
}
for (const estimate of [{ status: 'unavailable' }, { status: 'available', estimatedTotalCostSun: null, estimatedEnergyCostSun: '0' }]) {
  test('QA215 #16 unknown full cost is disclosed, not silently treated as zero: ' + JSON.stringify(estimate), async () => {
    const f = await fixture({ estimate }); const report = await f.target.aiPreflightTransaction(input('write'))
    assert.equal(report.ready, true, 'unknown cost is a warning, not proof of insufficient balance')
    assert.ok(report.issues.some(issue => issue.code === 'AFFORDABILITY_UNKNOWN' && issue.severity === 'warning'))
    assert.match(report.summary, /affordability cannot be confirmed/i)
    assert.equal(report.resourceEstimate.estimatedTotalCostSun, estimate.estimatedTotalCostSun)
  })
}
test('QA215 #16 known energy-only lower bound can already prove insufficient Mainnet balance', async () => {
  const f = await fixture({ balance: '0.100999', estimate: { status: 'available', estimatedTotalCostSun: null, estimatedEnergyCostSun: '1000' } })
  const report = await f.target.aiPreflightTransaction(input('deploy'))
  assert.equal(report.ready, false)
  assert.ok(report.issues.some(issue => issue.code === 'INSUFFICIENT_TOTAL_BALANCE'))
  assert.match(report.summary, /minimum/i)
  assert.equal(report.resourceEstimate.estimatedTotalCostSun, null)
})
test('QA215 #16 explicit zero burn and exact payment balance remain valid', async () => {
  const f = await fixture({ balance: '0.100000', estimate: { status: 'available', estimatedTotalCostSun: '0' } })
  const report = await f.target.aiPreflightTransaction(input('write'))
  assert.equal(report.ready, true); assert.equal(report.issues.length, 0)
})
test('QA215 #16 fresh final-check balance must still cover the approved total without a second estimate', async () => {
  const f = await fixture(); const intent = input('deploy'); const approved = await f.target.aiPreflightTransaction(intent)
  f.setBalance('0.100999')
  await assert.rejects(f.target._aiAssertApprovalSnapshot(approved.approvalSnapshot, intent, Date.now() + 60000), /balance.*101000/i)
  assert.equal(f.estimates(), 1)
  f.setBalance('0.101000')
  const current = await f.target._aiAssertApprovalSnapshot(approved.approvalSnapshot, intent, Date.now() + 60000)
  assert.equal(current.ready, true); assert.equal(f.estimates(), 1)
})
