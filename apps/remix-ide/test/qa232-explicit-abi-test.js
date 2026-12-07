/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const ts = require('typescript')
const { compileFunction } = require('node:vm')
const Web3 = require('web3')
const { TronWeb } = require('tronweb')
require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'CommonJS', target: 'ES2020' } })
const txHelper = require(process.env.TRONIDE_QA_TXHELPER || '../../../libs/remix-lib/src/execution/txHelper.ts')
const source = fs.readFileSync(process.env.TRONIDE_QA_SOURCE || require.resolve('../src/app/udapp/run-tab.js'), 'utf8')
const ast = ts.createSourceFile('run-tab.js', source, ts.ScriptTarget.Latest, true)
const wanted = ['_aiResolveMethod', '_aiResolveCallTarget', 'aiCallMethod', 'aiPreflightTransaction', '_aiInteger', '_aiArtifactFingerprint']
const methods = []
function visit (node) { if (ts.isMethodDeclaration(node) && wanted.includes(node.name.getText(ast))) methods.push(node.getText(ast)); ts.forEachChild(node, visit) }
visit(ast); assert.equal(methods.length, wanted.length)
const intelligence = import('../src/app/udapp/ai-transaction-intelligence.js')
const bindings = {
  Web3,
  util: {},
  helper: {},
  requireUserPermission: async () => {},
  loadAITransactionIntelligence: () => intelligence,
  TRONWEB_SAFE_CALL_VALUE_MAX: BigInt(Number.MAX_SAFE_INTEGER),
  AI_WALLET_WRITE_TIMEOUT_MS: 100,
  transactionStatus: { isFailedReceipt: () => false },
  execution: { txHelper, runtimeFacade: { createRuntimeFacade: () => ({ validateTransaction: () => ({ errors: [], warnings: [] }) }) } }
}
const RunTab = compileFunction('return class {' + methods.join('\n') + '}', Object.keys(bindings))(...Object.values(bindings))
const view = (name, inputs) => ({ type: 'function', name, ...(inputs === undefined ? {} : { inputs }), outputs: [{ type: 'uint256' }], stateMutability: 'view' })
const balance = view('balanceOf', [{ type: 'address', name: 'account' }])
const address = 'TCrDi83pUoK17GbwxN1SckM3YNXzahWvoN'
function freeze (value) { if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value) } return value }
function resolve (abi, name) { return new RunTab()._aiResolveMethod(abi, name) }

for (const inputs of [undefined, null, []]) {
  for (const exact of [false, true]) {
    test(`QA232 I-4 missing inputs ${String(inputs)} resolves zero-arg and unrelated method (${exact ? 'signature' : 'bare'})`, () => {
      const abi = freeze([view('totalSupply', inputs), balance]); const before = JSON.stringify(abi)
      assert.equal(resolve(abi, exact ? 'balanceOf(address)' : 'balanceOf').name, 'balanceOf')
      const zero = resolve(abi, exact ? 'totalSupply()' : 'totalSupply')
      assert.deepEqual(zero.inputs || [], [])
      assert.equal(txHelper.encodeParams(zero, []), '0x')
      assert.equal(JSON.stringify(abi), before)
    })
  }
}
for (const method of ['balanceOf', 'balanceOf(address)']) {
  test(`QA232 I-4 a later no-input entry cannot break ${method}`, () => {
    const abi = freeze([balance, view('totalSupply')])
    assert.equal(resolve(abi, method).name, 'balanceOf')
  })
}
test('QA232 I-4 consumes an actual TronWeb-normalized chain ABI without network requests', () => {
  const tron = new TronWeb({ fullHost: 'https://nile.trongrid.io' })
  tron.fullNode.request = () => { throw new Error('No network is allowed') }
  const abi = tron.contract(structuredClone([{ ...view('totalSupply'), type: 'Function' }, balance])).abi
  assert.equal(abi[0].type, 'function')
  assert.equal(abi[0].inputs, undefined, 'TronWeb preserves omitted inputs from a chain-shaped ABI')
  assert.equal(resolve(abi, 'balanceOf(address)').name, 'balanceOf')
  assert.equal(resolve(abi, 'totalSupply()').name, 'totalSupply')
})
for (const copies of [0, 1, 2, 3]) {
  test(`QA232 I-4 ${copies} copies of one signature are not distinct overloads`, () => {
    const abi = freeze(Array.from({ length: copies }, (_, index) => ({ ...balance, inputs: [{ type: 'address', name: 'account' + index }] })))
    for (const method of ['balanceOf', 'balanceOf(address)']) assert.equal(resolve(abi, method)?.name || null, copies ? 'balanceOf' : null)
  })
}
for (const count of [1, 2, 3]) {
  test(`QA232 I-4 ${count} distinct signatures preserve genuine overload selection`, () => {
    const types = ['uint256', 'address', 'string'].slice(0, count)
    const abi = types.map(type => view('pick', [{ type }]))
    if (count > 1) assert.throws(() => resolve(abi, 'pick'), /overloaded/)
    else assert.equal(resolve(abi, 'pick').inputs[0].type, 'uint256')
    for (const type of types) assert.equal(resolve(abi, `pick(${type})`).inputs[0].type, type)
    assert.equal(resolve(abi, 'pick(bytes32)'), null)
  })
}
test('QA232 I-4 duplicate tuple signatures ignore parameter names without changing tuple types', () => {
  const entry = view('tupleValue', [{ type: 'tuple[]', components: [{ type: 'address' }, { type: 'uint256' }] }])
  const second = structuredClone(entry); second.inputs[0].name = 'rows'
  assert.deepEqual(resolve([entry, second], 'tupleValue((address,uint256)[])').inputs, entry.inputs)
})
for (const delta of [{ stateMutability: 'nonpayable' }, { outputs: [{ type: 'bool' }] }]) {
  test('QA232 I-4 conflicting definitions stay rejected rather than silently selecting a call mode: ' + JSON.stringify(delta), () => {
    assert.throws(() => resolve([balance, { ...balance, ...delta }], 'balanceOf(address)'), /conflict|ambiguous|overloaded/i)
  })
}
for (const legacy of [false, true]) {
  test(`QA251 #43 payable-only ABI conflicts are rejected, legacy=${legacy}`, () => {
    const nonpayable = { type: 'function', name: 'deposit', inputs: [], outputs: [], ...(legacy ? { payable: false } : { stateMutability: 'nonpayable' }) }
    const payable = { ...nonpayable, ...(legacy ? { payable: true } : { stateMutability: 'payable' }) }
    for (const entries of [[nonpayable, payable], [payable, nonpayable]]) {
      for (const name of ['deposit', 'deposit()']) assert.throws(() => resolve(entries, name), /conflicting ABI definitions/)
    }
    assert.deepEqual(resolve([payable, { ...payable }], 'deposit()'), payable)
    assert.deepEqual(resolve([nonpayable, { ...nonpayable }], 'deposit()'), nonpayable)
  })
}
for (const inputs of [undefined, null, []]) {
  test(`QA232 I-4 shared getFunction tolerates no-input ABI (${String(inputs)}) before later and tuple functions`, () => {
    const tuple = view('tupleValue', [{ type: 'tuple[]', components: [{ type: 'address' }, { type: 'uint256' }] }])
    const abi = freeze([view('totalSupply', inputs), balance, tuple]); const before = JSON.stringify(abi)
    assert.equal(txHelper.getFunction(abi, 'totalSupply()').name, 'totalSupply')
    assert.equal(txHelper.getFunction(abi, 'balanceOf(address)').name, 'balanceOf')
    assert.equal(txHelper.getFunction(abi, 'tupleValue((address,uint256)[])').name, 'tupleValue')
    assert.equal(txHelper.getFunction(abi, 'missing()'), null)
    assert.equal(JSON.stringify(abi), before)
  })
}
function fixture () {
  const target = new RunTab(); const calls = []; const estimates = []
  Object.assign(target, {
    blockchain: {
      getProvider: () => 'injected',
      runOrCallContractMethod: (...values) => {
        calls.push({ funABI: values[2], bytes: txHelper.encodeParams(values[2], JSON.parse(values[4])) })
        if (values[7]) values[10]('42')
        else values[15](null, { transactionHash: 'a'.repeat(64), receipt: { status: true } })
      }
    },
    _aiEnvironmentSnapshot: async () => ({ provider: 'injected', network: { id: 'nile', name: 'Nile', known: true }, walletState: 'connected', selectedAccount: address }),
    _aiResolveFrom: async () => address,
    _aiPanelFeeLimit: () => '400000000',
    _aiBalance: async () => '1000',
    _aiEstimateWriteEnergy: async input => { estimates.push(input); return { status: 'unavailable', reason: 'synthetic estimator' } },
    _assertAITransactionActive: () => {},
    _aiTxMeta: () => ({}),
    _aiEncodeArgs: args => JSON.stringify(args),
    _aiStringifyReturn: value => value,
    _createAITransactionCancelState: () => ({}),
    _assertReviewModeAllowsChainWrite: () => {},
    _assertExternalTransactionNetworkAllowed: async () => false,
    _aiAssertApprovalSnapshot: async () => ({ from: address })
  })
  return { target, calls, estimates }
}
for (const duplicate of [false, true]) {
  test(`QA232 I-4 actual preflight and execution resolve explicit ABI with missing/duplicate inputs (${duplicate})`, async () => {
    const f = fixture(); const set = { type: 'function', name: 'set', inputs: [{ type: 'uint256', name: 'value' }], outputs: [], stateMutability: 'nonpayable' }
    const abi = [view('value'), set, ...(duplicate ? [view('value'), { ...set }] : [])]
    const common = { address, contractName: 'ExplicitOnly', abi }
    assert.deepEqual(await f.target.aiCallMethod({ ...common, method: 'value()', args: [], readOnly: true }), { ok: true, kind: 'read', result: '42' })
    const report = await f.target.aiPreflightTransaction({ ...common, operation: 'write', method: 'set(uint256)', args: ['42'] })
    assert.equal(report.ready, true, JSON.stringify(report.issues))
    assert.equal(f.estimates.length, 1)
    const result = await f.target.aiCallMethod({ ...common, method: 'set(uint256)', args: ['42'] })
    assert.equal(result.ok, true, result.message)
    assert.deepEqual(f.calls.map(call => call.bytes), ['0x', '0x' + '2a'.padStart(64, '0')])
    assert.equal(f.calls[1].funABI.inputs[0].type, 'uint256')
  })
}
test('QA232 I-4 preflight rejects a genuine overload and execution sends nothing', async () => {
  const f = fixture(); const abi = ['uint256', 'string'].map(type => ({ type: 'function', name: 'set', inputs: [{ type }], stateMutability: 'nonpayable' }))
  const input = { address, contractName: 'Ambiguous', abi, method: 'set', args: ['42'] }
  const report = await f.target.aiPreflightTransaction({ ...input, operation: 'write' })
  assert.equal(report.ready, false); assert.match(report.issues.find(issue => issue.code === 'TRANSACTION_INVALID').message, /overloaded/)
  const result = await f.target.aiCallMethod(input)
  assert.equal(result.ok, false); assert.equal(result.nothingSent, true)
  assert.equal(f.estimates.length, 0); assert.equal(f.calls.length, 0)
})

// Reuse the existing JSDOM loader, not a copy of the parameter UI logic.
const Module = require('node:module')
const path = require('node:path')
const fixturePath = require.resolve('./deploy-interaction-qa-test.js')
const fixtureSource = fs.readFileSync(fixturePath, 'utf8')
const harness = new Module(fixturePath, module)
harness.filename = fixturePath; harness.paths = Module._nodeModulePaths(path.dirname(fixturePath))
harness._compile(fixtureSource.slice(0, fixtureSource.indexOf('const { html: yo }')) + '\nmodule.exports = { Multi };', fixturePath)
const Multi = harness.exports.Multi
for (const inputs of [undefined, null, []]) {
  for (const readOnly of [true, false]) {
    test(`QA232 I-4 At Address parameter UI renders missing inputs (${String(inputs)}) and dispatches ${readOnly ? 'read' : 'write'}`, () => {
      const abi = freeze({ ...view('value', inputs), stateMutability: readOnly ? 'view' : 'nonpayable' })
      const original = JSON.stringify(abi); const calls = []
      const manager = new Multi(readOnly, abi, (inputs, raw) => calls.push({ inputs, raw }), '', 'value')
      const root = manager.render(); document.body.replaceChildren(root)
      assert.equal(manager.multiFields.querySelectorAll('input').length, 0)
      assert.equal(manager.expandButton.style.visibility, 'hidden')
      manager.contractActionsContainerSingle.querySelector('button').click()
      assert.deepEqual(calls, [{ inputs: [], raw: '' }])
      assert.equal(JSON.stringify(abi), original)
      assert.equal(txHelper.encodeParams(abi, []), '0x')
      root.remove()
    })
  }
}
