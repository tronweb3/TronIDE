/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')
require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'CommonJS', target: 'ES2020' } })
const { JSDOM } = require(require.resolve('jsdom', { paths: [path.dirname(require.resolve('nightwatch/package.json'))] }))
global.window = new JSDOM('', { url: 'https://qa.invalid' }).window
const history = require('../src/app/lib/tron-transaction-history')
const { createTronResourceEstimate } = require('../src/app/lib/tron-resource-accounting')
const txFormat = require('../../../libs/remix-lib/src/execution/txFormat.ts')
const { createRuntimeFacade } = require('../../../libs/remix-lib/src/execution/runtimeFacade.ts')
const transactionStatus = require('../src/app/ui/transaction-status')

// Execute production methods, not copies. Only the node/wallet transport and
// the surrounding plugin/UI services are fixtures; encoding, approval checks,
// Blockchain plumbing, event listeners, and persisted reconciliation are real.
function productionClass (file, names, bindings, historyListenersOnly = false) {
  const source = fs.readFileSync(path.resolve(__dirname, '../src', file), 'utf8')
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const methods = []
  function visit (node) {
    if (ts.isMethodDeclaration(node) && names.includes(node.name.getText(ast))) {
      if (historyListenersOnly && node.name.getText(ast) === 'setupEvents') {
        const stop = node.body.statements.findIndex(statement => statement.getText(ast).startsWith('this._onNewTransaction ='))
        assert.ok(stop > 0)
        methods.push('setupEvents () {' + node.body.statements.slice(0, stop).map(statement => statement.getText(ast)).join('\n') + '}')
      } else methods.push(node.getText(ast))
    }
    ts.forEachChild(node, visit)
  }
  visit(ast)
  assert.equal(methods.length, names.length)
  return vm.compileFunction('return class {' + methods.join('\n') + '}', Object.keys(bindings))(...Object.values(bindings))
}

const Blockchain = productionClass('blockchain/blockchain.js', ['deployContractAndLibraries', 'createContract', 'runOrCallContractMethod', 'runTx'], {
  txFormat,
  createRuntimeFacade,
  waterfall: require('async').waterfall,
  ...require('../src/app/lib/transaction-attempt-context'),
  ...require('../src/app/lib/workspace-output-scopes'),
  ...require('../src/blockchain/transaction-network-security'),
  ...require('../src/app/tabs/runTab/model/recorded-compiler'),
  ...transactionStatus
})
const address = 'TCrDi83pUoK17GbwxN1SckM3YNXzahWvoN'
const ctor = { type: 'constructor', inputs: [], stateMutability: 'nonpayable' }
const store = { type: 'function', name: 'store', inputs: [{ name: 'value', type: 'uint256' }], outputs: [], stateMutability: 'nonpayable' }
const selected = { name: 'EstimateProbe', abi: [ctor, store], bytecodeObject: '600000', object: { evm: { bytecode: { object: '600000' }, deployedBytecode: { object: '00' } } }, contract: { file: 'EstimateProbe.sol' }, getConstructorInterface: () => ctor }

async function execute (operation, withEstimate) {
  window.localStorage.clear()
  const intelligence = await import('../src/app/udapp/ai-transaction-intelligence.js')
  const RunTab = productionClass('app/udapp/run-tab.js', ['aiDeploy', 'aiCallMethod', '_aiEncodeArgs', '_aiTxMeta', '_aiAssertApprovalSnapshot', 'setupEvents'], {
    ...history,
    transactionStatus,
    requireUserPermission: async () => {},
    loadAITransactionIntelligence: async () => intelligence,
    normalizeTronContractAddress: value => value,
    AI_WALLET_WRITE_TIMEOUT_MS: 1000
  }, true)
  const environment = { provider: 'injected', network: { id: 'nile', known: true }, endpoint: 'https://nile.trongrid.io' }
  const fingerprint = intelligence.createAITransactionEnvironmentFingerprint(environment)
  const estimate = withEstimate ? createTronResourceEstimate({ energyRequired: '100', bandwidthBytes: '20', energyPriceSun: '10', bandwidthPriceSun: '2', contextFingerprint: fingerprint }) : null
  const input = operation === 'deploy' ? { contractName: selected.name, args: [] } : { address, contractName: selected.name, method: 'store', args: ['7'] }
  const intent = { operation, environment, from: address, target: operation === 'deploy' ? { contractName: selected.name } : { address, method: 'store', args: ['7'] } }
  input.approvalSnapshot = intelligence.createAIApprovalSnapshot({ ...intent, resourceEstimate: estimate })
  input.approvalDeadline = Date.now() + 60000
  const listeners = new Map()
  const observed = { runs: [], payloads: [] }
  const chain = new Blockchain()
  Object.assign(chain, {
    _bindReviewCancellation: value => value,
    getProvider: () => 'injected',
    web3: () => ({}),
    executionContext: { isVM: () => false, web3: () => ({}), getProvider: () => 'injected' },
    networkStatus: { network: { name: 'TRON', id: 'nile' } },
    transactionContextAPI: { getReviewContext: () => ({ workspace: 'estimate-proof' }), getExtendValue: done => done(null, { feeLimit: 400000000 }) },
    event: { trigger: (name, args) => { if (name === 'initiatingTransaction') observed.payloads.push(args[2]); for (const listener of listeners.get(name) || []) listener(...args) } },
    txRunner: {
      rawRun: (tx, _confirm, _continue, _prompt, done) => {
        observed.runs.push(tx)
        done(null, { transactionHash: 'a'.repeat(64), receipt: { status: true, contractAddress: operation === 'deploy' ? address : undefined, energy_usage_total: '120', fee: '1300' } })
      }
    }
  })
  const target = new RunTab()
  Object.assign(target, {
    blockchain: chain,
    _transactionAttempts: new WeakMap(),
    _registerExternalListener: (_event, name, listener) => { listeners.set(name, [...(listeners.get(name) || []), listener]) },
    _transactionHistoryContext: () => ({ provider: 'injected', networkId: 'nile', from: address, workspace: 'estimate-proof' }),
    _assertReviewModeAllowsChainWrite: () => {},
    _createAITransactionCancelState: () => null,
    _assertAITransactionActive: () => {},
    _assertExternalTransactionNetworkAllowed: async () => false,
    _aiSelectedContract: () => selected,
    _aiResolveCallTarget: () => ({ abi: selected.abi, object: selected.object }),
    _aiResolveMethod: () => store,
    _aiResolveFrom: async () => address,
    _deploymentExecutionContext: () => ({}),
    _isDeploymentContextCurrent: () => false,
    _aiDropdownLogic: () => ({ getCompilerContracts: () => ({}) }),
    call: async () => null,
    logCallback: () => {},
    aiPreflightTransaction: async () => ({ ready: true, from: address, environment, resourceEstimate: withEstimate ? { status: 'unavailable', reason: 'Final check skips re-estimation.' } : null, approvalSnapshot: intelligence.createAIApprovalSnapshot(intent) })
  })
  target.setupEvents()
  observed.result = await target[operation === 'deploy' ? 'aiDeploy' : 'aiCallMethod'](input)
  return { ...observed, approvedEstimate: input.approvalSnapshot.resourceEstimate, fingerprint, entries: history.listTronTransactionHistory() }
}

for (const operation of ['deploy', 'write']) {
  for (const withEstimate of [true, false]) {
    test(`QA214 AI ${operation} ${withEstimate ? 'preserves approved estimate through receipt reconciliation' : 'does not invent a missing estimate'}`, async () => {
      const result = await execute(operation, withEstimate)
      assert.equal(result.result.ok, true)
      assert.equal(result.runs.length, 1)
      assert.equal(result.entries.length, 1, 'attempt and receipt merge into one durable row')
      const entry = result.entries[0]
      assert.equal(entry.hash, 'a'.repeat(64))
      assert.equal(entry.status, 'success')
      assert.equal(entry.workspace, 'estimate-proof')
      if (!withEstimate) {
        assert.equal(entry.resourceEstimate ?? null, null)
        assert.equal(entry.resourceReconciliation ?? null, null)
        return
      }
      assert.deepEqual(entry.resourceEstimate, result.approvedEstimate)
      assert.deepEqual(result.runs[0].environmentFingerprint, result.fingerprint)
      assert.deepEqual(result.payloads[0].environmentFingerprint, result.fingerprint)
      assert.deepEqual(result.payloads[0].resourceEstimate, result.approvedEstimate)
      assert.equal(entry.resourceReconciliation.ok, true)
      assert.equal(entry.resourceReconciliation.contextMatches, true)
      assert.equal(entry.resourceReconciliation.energyDelta, '20', '120 actual minus 100 approved')
      assert.equal(entry.resourceReconciliation.feeDeltaSun, '260', '1300 actual minus (100*10 + 20*2) approved')
    })
  }
}
