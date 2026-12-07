/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const Module = require('node:module')
const ts = require('typescript')
const Web3 = require('web3')
const { compileFunction } = require('node:vm')
require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'CommonJS', target: 'ES2020' } })
const execution = {
  txHelper: require('../../../libs/remix-lib/src/execution/txHelper.ts'),
  runtimeFacade: require('../../../libs/remix-lib/src/execution/runtimeFacade.ts'),
  walletProviderAdapter: require('../../../libs/remix-lib/src/execution/walletProviderAdapter.ts')
}
const { validateTronDeploymentMetadata } = require('../../../libs/remix-lib/src/execution/tron-deployment-validation.ts')
const intelligence = import('../src/app/udapp/ai-transaction-intelligence.js')
const address = 'TCrDi83pUoK17GbwxN1SckM3YNXzahWvoN'
const source = fs.readFileSync(process.env.TRONIDE_QA_SOURCE || require.resolve('../src/app/udapp/run-tab.js'), 'utf8')
const ast = ts.createSourceFile('run-tab.js', source, ts.ScriptTarget.Latest, true)
const loaderNames = ['aiEnergyEstimatesPromise', 'loadAIEnergyEstimates']
const declarations = ast.statements.filter(node => ts.isVariableStatement(node) && node.declarationList.declarations.some(declaration => loaderNames.includes(declaration.name.getText(ast))))
assert.equal(declarations.length, 2)
const names = ['_aiResourceSnapshot', '_aiEstimateWriteEnergy', '_aiEstimateDeploymentEnergy', 'aiPreflightTransaction', '_aiInteger', '_aiArtifactFingerprint', '_aiResolveCallTarget', '_aiResolveMethod']
const methods = []
function visit (node) { if (ts.isMethodDeclaration(node) && names.includes(node.name.getText(ast))) methods.push(node.getText(ast)); ts.forEachChild(node, visit) }
visit(ast); assert.equal(methods.length, names.length)
const compile = code => ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText

async function actualEstimates () {
  const filename = require.resolve('../src/app/udapp/ai-energy-estimates.js')
  const loaded = new Module(filename, module); loaded.filename = filename; loaded.paths = module.paths
  const nativeRequire = loaded.require.bind(loaded); const actualIntelligence = await intelligence
  loaded.require = name => name === '@remix-project/remix-lib' ? { execution } : name === './ai-transaction-intelligence.js' ? actualIntelligence : nativeRequire(name)
  loaded._compile(compile(fs.readFileSync(filename, 'utf8')), filename)
  return loaded.exports
}

// Only import transport, account/environment and node replies are synthetic.
// Actual loader cache, wrappers, preflight, ABI encoding, runtime validation,
// energy module and transaction intelligence run together, without chain I/O.
async function fixture ({ provider = 'injected', failImports = 1, response = { result: { result: true }, energy_required: 123 } } = {}) {
  const estimates = await actualEstimates(); let imports = 0; const requests = []
  const bindings = {
    Web3,
    execution,
    validateTronDeploymentMetadata,
    util: {},
    helper: {},
    requireUserPermission: async () => {},
    loadAITransactionIntelligence: () => intelligence,
    TRONWEB_SAFE_CALL_VALUE_MAX: BigInt(Number.MAX_SAFE_INTEGER),
    require: name => {
      assert.equal(name, './ai-energy-estimates.js')
      if (++imports <= failImports) throw new Error('synthetic chunk offline')
      return estimates
    }
  }
  const RunTab = compileFunction(compile(declarations.map(node => node.getText(ast)).join('\n') + '\nclass RunTab {' + methods.join('\n') + '}') + '\nreturn RunTab', Object.keys(bindings))(...Object.values(bindings))
  const target = new RunTab()
  const write = { type: 'function', name: 'set', inputs: [{ type: 'uint256', name: 'value' }], outputs: [], stateMutability: 'nonpayable' }
  const selected = { abi: [{ type: 'constructor', inputs: [{ type: 'uint256', name: 'initial' }], stateMutability: 'nonpayable' }, write], bytecodeObject: '60006000' }
  Object.assign(target, {
    _aiEnvironmentSnapshot: async () => ({ provider, network: { id: provider === 'vm' ? 'vm' : 'nile', known: true }, walletState: 'connected', selectedAccount: address }),
    _aiResolveFrom: async () => address,
    _aiPanelFeeLimit: () => '400000000',
    _aiBalance: async () => '1000',
    _aiSelectedContract: () => selected,
    blockchain: {
      web3: () => ({
        transactionBuilder: {
          estimateEnergy: async (...input) => { requests.push(['write', input]); return response },
          deployConstantContract: async (...input) => { requests.push(['deploy', input]); return response }
        }
      })
    }
  })
  const input = operation => ({ operation, contractName: 'Counter', address, method: 'set(uint256)', abi: selected.abi, args: ['42'] })
  return { target, input, requests, imports: () => imports }
}

for (const provider of ['vm', 'injected']) {
  for (const operation of ['write', 'deploy']) {
    test(`QA232 I-6 ${provider}/${operation}: failed optional import is advisory and the same session retries`, async () => {
      const f = await fixture({ provider }); const input = f.input(operation)
      const first = await f.target.aiPreflightTransaction(input)
      assert.equal(first.ready, true, JSON.stringify(first.issues))
      assert.deepEqual(first.resourceEstimate, { status: 'unavailable', reason: 'Energy estimation could not be loaded.' })
      assert.ok(first.issues.some(issue => issue.code === 'ENERGY_ESTIMATE_UNAVAILABLE' && issue.severity === 'warning'))
      assert.ok(!first.issues.some(issue => issue.code === 'TRANSACTION_INVALID'))
      assert.doesNotMatch(first.summary, /No estimator was run|synthetic chunk offline/)
      assert.equal(f.imports(), 1); assert.deepEqual(f.requests, [])
      const second = await f.target.aiPreflightTransaction(input)
      assert.equal(second.ready, true, JSON.stringify(second.issues))
      assert.equal(f.imports(), 2)
      if (provider === 'vm') {
        assert.equal(second.resourceEstimate.status, 'unavailable')
        assert.match(second.resourceEstimate.reason, /JavaScript VM/)
        assert.deepEqual(f.requests, [])
      } else {
        assert.equal(second.resourceEstimate.status, 'available')
        assert.equal(second.resourceEstimate.energyRequired, '123')
        assert.equal(f.requests.length, 1)
        if (operation === 'deploy') assert.equal(f.requests[0][1][0].input, '0x60006000' + '2a'.padStart(64, '0'))
        else assert.equal(f.requests[0][1][2].rawParameter, '0x' + '2a'.padStart(64, '0'))
      }
      await f.target.aiPreflightTransaction(input)
      assert.equal(f.imports(), 2, 'successful import remains cached')
    })
  }
}

for (const operation of ['write', 'deploy']) {
  for (const [label, delta, code] of [
    ['zero arguments', { args: [] }, 'TRANSACTION_INVALID'],
    ['two arguments', { args: ['1', '2'] }, 'TRANSACTION_INVALID'],
    ['invalid ABI value', { args: ['not-a-number'] }, 'TRANSACTION_INVALID'],
    ['negative value', { value: '-1' }, 'AMOUNT_INVALID'],
    ['nonpayable transfer', { value: '1' }, 'TRANSACTION_INVALID'],
    ['unpaired token', { tokenId: '1000001' }, 'TOKEN_PAIR_INVALID'],
    ['unsafe fee limit', { feeLimit: '9007199254740992' }, 'RUNTIME_VALIDATION_FAILED']
  ]) {
    test(`QA232 I-6 ${operation}: ${label} stays blocked with the optional chunk offline`, async () => {
      const f = await fixture(); const report = await f.target.aiPreflightTransaction({ ...f.input(operation), ...delta })
      assert.equal(report.ready, false)
      assert.ok(report.issues.some(issue => issue.code === code && issue.severity === 'blocker'), JSON.stringify(report.issues))
      assert.deepEqual(f.requests, [], 'invalid transaction must not reach a node request')
    })
  }
  test(`QA232 I-6 ${operation}: a provider rejection is not rewritten as a chunk load failure`, async () => {
    const f = await fixture({ failImports: 0, response: { result: { result: false } } })
    const report = await f.target.aiPreflightTransaction(f.input(operation))
    assert.equal(report.ready, true)
    assert.equal(report.resourceEstimate.status, 'unavailable')
    assert.match(report.resourceEstimate.reason, /provider/i)
    assert.equal(f.requests.length, 1)
  })
}

test('QA232 I-6 optional resource snapshot load failure returns unknown, not fake zero, then retries', async () => {
  const f = await fixture()
  assert.equal(await f.target._aiResourceSnapshot(address), null)
  assert.equal(f.imports(), 1)
  assert.equal(await f.target._aiResourceSnapshot(address), null, 'provider without resource API remains unknown')
  assert.equal(f.imports(), 2)
})

test('QA232 I-6 final approval recheck skips the optional import instead of repeating node work', async () => {
  const f = await fixture()
  const report = await f.target.aiPreflightTransaction({ ...f.input('write'), skipResourceEstimate: true })
  assert.equal(report.ready, true)
  assert.match(report.resourceEstimate.reason, /skipped during the final approval-context recheck/)
  assert.equal(f.imports(), 0); assert.deepEqual(f.requests, [])
})
