/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')
const Web3 = require('web3')
require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'CommonJS', target: 'ES2020' } })
const execution = {
  txHelper: require('../../../libs/remix-lib/src/execution/txHelper.ts'),
  runtimeFacade: require('../../../libs/remix-lib/src/execution/runtimeFacade.ts'),
  walletProviderAdapter: require('../../../libs/remix-lib/src/execution/walletProviderAdapter.ts'),
  tronDeploymentValidation: require('../../../libs/remix-lib/src/execution/tron-deployment-validation.ts')
}
const intelligence = import('../src/app/udapp/ai-transaction-intelligence.js')
const address = 'TCrDi83pUoK17GbwxN1SckM3YNXzahWvoN'
const priorWindow = global.window
// RunTab's analytics initialization needs a window; no product DOM is claimed.
global.window = { _paq: [] }
test.after(() => { if (priorWindow === undefined) delete global.window; else global.window = priorWindow })
const unusedUiImports = new Set([
  './vm-snapshot-storage.js', './transaction-attempt-logger', '../lib/tron-transaction-history',
  'jquery', '../../../../../libs/remix-ui/i18n/dom', '../../../../../libs/remix-ui/helper-tooltip',
  '../../../../../libs/remix-ui/i18n', '../lib/wallet-ui-message', '../../../../../libs/remix-ui/i18n/messages',
  '../../lib/events', '../../lib/helper', '../ui/card', '../ui/copy-to-clipboard', '../ui/transaction-status',
  '../tabs/styles/run-tab-styles', '../tabs/runTab/settings.js', '../tabs/runTab/model/recorder.js',
  '../tabs/runTab/recorder.js', '../tabs/runTab/model/dropdownlogic.js', '../tabs/runTab/contractDropdown.js',
  '../ui/tooltip', '../../blockchain/transaction-network-security', '../../lib/plugin-trust-security', '../ui/universal-dapp-ui'
])
async function fixture (abi) {
  const actualIntelligence = await intelligence
  const requests = []
  const load = (filename, source = fs.readFileSync(filename, 'utf8')) => {
    const loaded = new Module(filename, module)
    loaded.filename = filename; loaded.paths = Module._nodeModulePaths(path.dirname(filename))
    const normalRequire = loaded.require.bind(loaded)
    loaded.require = name => {
      if (name === '@remix-project/remix-lib') return { execution, util: {} }
      if (name === '@remixproject/engine-web') return { ViewPlugin: class {} }
      if (name === '../ui/permission-security') return { requireUserPermission: async () => {} }
      if (name === './ai-transaction-intelligence.js') return actualIntelligence
      if (name === './ai-energy-estimates.js') return load(require.resolve('../src/app/udapp/ai-energy-estimates.js'))
      if (unusedUiImports.has(name)) return {}
      return normalRequire(name)
    }
    loaded._compile(ts.transpileModule(source, { fileName: filename, compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText, filename)
    return loaded.exports
  }
  const filename = require.resolve('../src/app/udapp/run-tab.js')
  // Entire module and its actual lazy energy module run, not selected method text.
  const { RunTab } = load(filename, fs.readFileSync(process.env.TRONIDE_QA_RUN_TAB_SOURCE || filename, 'utf8'))
  const environment = { provider: 'injected', network: { id: 'nile', known: true }, walletState: 'connected', selectedAccount: address }
  const tab = Object.assign(Object.create(RunTab.prototype), {
    _aiEnvironmentSnapshot: async () => environment,
    _aiResolveFrom: async () => address,
    _aiPanelFeeLimit: () => '400000000',
    _aiBalance: async () => '1000',
    blockchain: {
      web3: () => ({
        transactionBuilder: {
          estimateEnergy: async (...args) => { requests.push(['write', args]); return { result: { result: true }, energy_required: 123 } },
          deployConstantContract: async (...args) => { requests.push(['deploy', args]); return { result: { result: true }, energy_required: 456 } }
        }
      })
    }
  })
  const preflight = method => tab.aiPreflightTransaction({ operation: 'write', contractName: 'Probe', address, abi, method, args: [method === 'pick(string)' ? 'hello' : '7'] })
  return { tab, preflight, requests, environment }
}
const fn = type => ({ type: 'function', name: 'pick', inputs: [{ name: 'value', type }], outputs: [], stateMutability: 'nonpayable' })
function assertWrite (requests, selector, type, value) {
  assert.equal(requests.length, 1)
  const [operation, args] = requests[0]
  assert.equal(operation, 'write', 'preflight must not use the deployment estimator')
  assert.equal(args[0], address); assert.equal(args[1], selector)
  assert.equal(args[2].rawParameter, new Web3().eth.abi.encodeParameter(type, value))
  assert.equal(args[2].feeLimit, 400000000)
  assert.deepEqual(args[3], []); assert.equal(args[4], address)
}
for (const count of [0, 1, 2, 3]) {
  test(`QA233 #1 complete module: bare method with ${count} distinct overloads`, async () => {
    const abi = ['uint256', 'string', 'bytes32'].slice(0, count).map(fn)
    // Keep an unrelated legal function when pick has zero matches.
    const f = await fixture(abi.length ? abi : [{ ...fn('uint256'), name: 'other' }])
    const report = await f.preflight('pick')
    assert.equal(report.ready, count === 1, JSON.stringify(report.issues))
    if (count === 1) {
      assert.equal(report.resourceEstimate.status, 'available')
      assertWrite(f.requests, 'pick(uint256)', 'uint256', '7')
    } else {
      assert.ok(report.issues.some(issue => issue.code === 'TRANSACTION_INVALID' && issue.severity === 'blocker' && (count ? /overloaded/.test(issue.message) : /No function/.test(issue.message))), JSON.stringify(report.issues))
      assert.deepEqual(f.requests, [])
    }
  })
}
for (const reverse of [false, true]) {
  test(`QA233 #1 complete module: exact string overload preserves target and RPC, reverse=${reverse}`, async () => {
    const abi = [fn('uint256'), fn('string')]
    const f = await fixture(reverse ? abi.reverse() : abi)
    const report = await f.preflight('pick(string)')
    assert.equal(report.ready, true, JSON.stringify(report.issues))
    assert.equal(report.target.method, 'pick(string)')
    assert.equal(report.resourceEstimate.energyRequired, '123')
    assertWrite(f.requests, 'pick(string)', 'string', 'hello')
  })
}
test('QA233 #1 complete module: unknown exact signature never estimates', async () => {
  const f = await fixture([fn('uint256'), fn('string')])
  const report = await f.preflight('pick(bytes32)')
  assert.equal(report.ready, false)
  assert.ok(report.issues.some(issue => issue.code === 'TRANSACTION_INVALID' && /No function/.test(issue.message)))
  assert.deepEqual(f.requests, [])
})
test('QA233 #8a complete module: write wrapper dispatches the real lazy write estimator', async () => {
  const f = await fixture([fn('string')])
  const result = await f.tab._aiEstimateWriteEnergy({ environment: f.environment, address, funABI: fn('string'), args: ['hello'], from: address, valueSun: 0n, feeLimitSun: 400000000n })
  assert.equal(result.status, 'available', result.reason)
  assert.equal(result.energyRequired, '123')
  assertWrite(f.requests, 'pick(string)', 'string', 'hello')
})
