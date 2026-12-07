/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test'); const assert = require('node:assert/strict'); const fs = require('node:fs')
require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'CommonJS', target: 'ES2020' } })
const Web3 = require('web3')
const { TronWeb } = require('tronweb')
const txHelper = require('../../../libs/remix-lib/src/execution/txHelper.ts')
const source = fs.readFileSync(process.env.TRONIDE_QA_SOURCE || require.resolve('../src/app/udapp/run-tab.js'), 'utf8')
function method (name, dependencies = {}) {
  const input = !process.env.TRONIDE_QA_SOURCE && ['_aiResourceSnapshot', '_aiEstimateWriteEnergy', '_aiEstimateDeploymentEnergy'].includes(name) ? fs.readFileSync(require.resolve('../src/app/udapp/ai-energy-estimates.js'), 'utf8') : source
  const pattern = new RegExp('\\n  (?:async )?' + name + ' \\(')
  const start = input.search(pattern) + 1
  assert.ok(start > 0, name + ' exists')
  const next = input.slice(start + 1).search(/\n  (?:async )?[A-Za-z_$][\w$]* \(/)
  const body = input.slice(start, next < 0 ? input.lastIndexOf('\n}') : start + 1 + next).replace(/,\s*$/, '')
  return new Function(...Object.keys(dependencies), 'return ({' + body + '\n})')(...Object.values(dependencies))[name]
}
const address = 'TCrDi83pUoK17GbwxN1SckM3YNXzahWvoN'
const abi = [{ type: 'function', name: 'pick', inputs: [{ type: 'uint256' }], outputs: [], stateMutability: 'view' }, { type: 'function', name: 'pick', inputs: [{ type: 'string' }], outputs: [], stateMutability: 'view' }]
test('AI calls reject ambiguous bare overloads and accept an exact function signature', async () => {
  let sent
  const target = {
    blockchain: { getProvider: () => 'injected', runOrCallContractMethod: (...args) => { sent = args[2]; args[10]('ok') } },
    _aiResolveCallTarget: () => ({ abi }), _assertAITransactionActive: () => {}, _aiTxMeta: () => ({}), _aiResolveFrom: async () => address,
    _aiEncodeArgs: values => JSON.stringify(values), _aiStringifyReturn: result => result
  }
  if (/\n  _aiResolveMethod \(/.test(source)) target._aiResolveMethod = method('_aiResolveMethod', { Web3 })
  const call = method('aiCallMethod', { requireUserPermission: async () => {}, util: {}, AI_WALLET_WRITE_TIMEOUT_MS: 100 })
  await assert.rejects(call.call(target, { address, contractName: 'Probe', method: 'pick', args: ['7'], readOnly: true }), /ambiguous|overloaded/i)
  assert.equal(sent, undefined)
  assert.equal((await call.call(target, { address, contractName: 'Probe', method: 'pick(string)', args: ['hello'], readOnly: true })).ok, true)
  assert.equal(sent.inputs[0].type, 'string')
})
test('AI tuple estimates deliver the same ABI bytes to actual TronWeb as execution', async () => {
  const tronWeb = new TronWeb({ fullHost: 'https://nile.trongrid.io' }); const requests = []
  tronWeb.fullNode.request = async (path, data) => { requests.push({ path, data }); return { result: { result: true }, energy_required: 123 } }
  const funABI = { type: 'function', name: 'store', inputs: [{ name: 'item', type: 'tuple', components: [{ name: 'value', type: 'uint256' }, { name: 'owner', type: 'address' }] }], outputs: [], stateMutability: 'nonpayable' }
  const args = [['9007199254740993', address]]
  const estimate = method('_aiEstimateWriteEnergy', {
    Web3, execution: { txHelper }, walletProviderAdapter: { withWalletTimeout: value => value, WALLET_ERROR_CODES: {} },
    loadAITransactionIntelligence: async () => ({ createAITransactionEnvironmentFingerprint: () => 'qa', sanitizeAIErrorMessage: error => error.message }),
    addEnergyCost: result => result, applyAccountResourceCoverage: result => result
  })
  const result = await estimate.call({ blockchain: { web3: () => tronWeb }, _aiResourceSnapshot: async () => null }, { environment: { provider: 'injected', network: { known: true } }, address, from: address, funABI, args, valueSun: 0n, feeLimitSun: 400000000n })
  assert.equal(result.status, 'available', result.reason)
  assert.equal(requests.length, 1)
  assert.equal(requests[0].data.parameter, txHelper.encodeParams(funABI, structuredClone(args)).slice(2))
})

test('read-only status refresh preserves the original sender, workspace and full receipt logs', async () => {
  const values = new Map()
  global.window = { localStorage: { getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, value) } }
  const history = require('../src/app/lib/tron-transaction-history')
  const hash = 'd'.repeat(64)
  const before = history.createTronTransactionHistoryEntry({ hash, from: 'original sender', funArgs: ['42'] }, { status: true, logs: [{ address, topics: ['a'.repeat(64)], data: '12' }], receipt: { energy_usage_total: 77 } }, { provider: 'injected', networkId: 'nile', workspace: 'original workspace', timestamp: 1000 })
  history.upsertTronTransactionHistory(before)
  const lookup = method('aiGetTransactionStatus', { ...history, requireUserPermission: async () => {}, loadAITransactionIntelligence: async () => ({
    createAITransactionEnvironmentFingerprint: () => ({ valid: true, provider: 'injected', networkId: 'nile' }),
    waitForAITransactionFinality: async () => ({ status: 'success', blockNumber: 100, resourceUsage: {} })
  }) })
  await lookup.call({ _aiEnvironmentSnapshot: async () => ({ provider: 'injected', selectedAccount: 'different active wallet' }), _aiTransactionRpcContext: () => ({ endpoint: 'https://nile.trongrid.io' }), _transactionHistoryContext: () => ({ provider: 'injected', networkId: 'nile', workspace: 'different workspace' }) }, { txHash: hash })
  const after = history.listTronTransactionHistory()[0]
  assert.equal(after.from, before.from); assert.equal(after.workspace, before.workspace)
  assert.deepEqual(after.logs, before.logs); assert.equal(after.eventCount, 1)
  assert.equal(after.resourceUsage.energyUsageTotal, before.resourceUsage.energyUsageTotal)
  assert.equal(after.blockNumber, '100'); assert.equal(after.createdAt, 1000)
  delete global.window
})

test('QA203 recovered deployment UI is original-context-bound and reconstructed only once', () => {
  const hexAddress = '0x' + '1'.repeat(40)
  const recover = method('_recoverConfirmedDeployment', { normalizeTronContractAddress: value => value === address ? value : null, util: { addressToHex: value => { assert.equal(value, address); return hexAddress } } })
  const hash = 'a'.repeat(64)
  for (const mode of ['success', 'wrong-hash', 'reverted', 'workspace-changed', 'endpoint-changed', 'invalid-address', 'cleared']) {
    const events = []
    const abi = [{ type: 'function', name: 'value', inputs: [], outputs: [{ type: 'uint256' }], stateMutability: 'view' }]
    const context = { workspace: 'original', provider: 'injected', contextEpoch: 1 }
    const target = {
      _pendingDeploymentRecovery: new Map(mode === 'cleared' ? [] : [[hash, { context, endpoint: 'original-endpoint', abi, name: 'Original', payload: {}, timestamp: 1 }]]),
      _isDeploymentContextCurrent: captured => captured === context && mode !== 'workspace-changed',
      _protocolCapabilityEnvironment: () => ({ endpoint: mode === 'endpoint-changed' ? 'other' : 'original-endpoint' }),
      contractDropdownUI: { event: { trigger: (...args) => events.push(args) } },
      _onContractDeploymentCompleted: (...args) => events.push(['published', ...args])
    }
    const result = { status: mode === 'reverted' ? 'reverted' : 'success', txHash: mode === 'wrong-hash' ? 'b'.repeat(64) : hash, receiptEvidence: { contractAddress: mode === 'invalid-address' ? 'invalid' : address } }
    recover.call(target, hash, result)
    recover.call(target, hash, result)
    if (mode === 'success') {
      assert.deepEqual(events.slice(0, 2), [['clearInstance'], ['newContractABIAdded', [abi, hexAddress, 'Original']]])
      assert.equal(events.filter(event => event[0] === 'published').length, 1)
      assert.equal(target._pendingDeploymentRecovery.size, 0)
    } else assert.deepEqual(events, [], mode + ' cannot create an instance or publish a success')
  }
})

test('QA203 one empty RPC and one rejected RPC cannot prove absence or expiry', async () => {
  const intelligence = await import('../src/app/udapp/ai-transaction-intelligence.js')
  const history = require('../src/app/lib/tron-transaction-history')
  const lookup = method('aiGetTransactionStatus', {
    ...history,
    requireUserPermission: async () => {},
    loadAITransactionIntelligence: async () => intelligence,
    walletProviderAdapter: { withWalletTimeout: value => value, WALLET_NODE_TIMEOUT_MS: 100, WALLET_ERROR_CODES: {} }
  })
  for (const rejectReceipt of [false, true]) {
    const rpc = { trx: {
      getTransaction: () => rejectReceipt ? Promise.resolve({}) : Promise.reject(new Error('offline')),
      getUnconfirmedTransactionInfo: () => rejectReceipt ? Promise.reject(new Error('offline')) : Promise.resolve({})
    } }
    const environment = { provider: 'injected', network: { id: 'nile', known: true }, endpoint: 'https://nile.trongrid.io' }
    const context = { provider: rpc, endpoint: environment.endpoint }
    const result = await lookup.call({
      _aiEnvironmentSnapshot: async () => environment,
      _aiTransactionRpcContext: () => context,
      _aiCompareTransactionRpcContexts: (before, after) => ({ ok: before === after }),
      _transactionHistoryContext: () => ({ provider: 'injected', networkId: 'nile' })
    }, { txHash: 'd'.repeat(64), transactionExpiration: 1 })
    assert.equal(result.status, 'unknown')
    assert.equal(result.receiptEvidence, undefined)
  }
})

test('optional account-resource reads use a bounded request and degrade to unknown on timeout', async () => {
  let guarded = 0
  const snapshot = method('_aiResourceSnapshot', { normalizeTronResourceSnapshot: value => value, walletProviderAdapter: { WALLET_NODE_TIMEOUT_MS: 10000, WALLET_ERROR_CODES: { WALLET_REQUEST_TIMEOUT: 'timeout' }, withWalletTimeout: () => { guarded++; return Promise.reject(new Error('timeout')) } } })
  const pending = snapshot.call({ blockchain: { web3: () => ({ trx: { getAccountResources: () => new Promise(() => {}), getAccount: () => new Promise(() => {}) } }) } }, address)
  const result = await Promise.race([pending, new Promise(resolve => setTimeout(() => resolve('hung'), 25))])
  assert.equal(guarded, 1); assert.equal(result, null)
})

test('AI ABI resolution never chooses the first file for an ambiguous contract name', () => {
  const resolve = method('_aiResolveCallTarget', { Web3, util: {}, helper: {} })
  const target = { compilersArtefacts: { __last: { visitContracts: cb => ['A.sol', 'B.sol'].forEach((file, index) => cb({ file, name: 'Twin', object: { abi: index ? abi.slice(0, 1) : abi } })) } } }
  assert.throws(() => resolve.call(target, { contractName: 'Twin' }), /Multiple source files/)
  assert.equal(resolve.call(target, { contractName: 'Twin', abi }).abi, abi)
})

// Exercise the module boundary as well as extracted methods: moved helpers must
// retain their real imports and constructor encoding, before the remote call.
test('lazy deployment estimator preserves the bytecode and constructor encoder', async () => {
  const Module = require('node:module')
  const filename = require.resolve('../src/app/udapp/ai-energy-estimates')
  const loaded = new Module(filename, module)
  loaded.filename = filename; loaded.paths = module.paths
  const nativeRequire = loaded.require.bind(loaded)
  // Resolve the build alias; all local helpers retain their actual imports.
  loaded.require = name => name === '@remix-project/remix-lib'
    ? { execution: { txHelper, walletProviderAdapter: { withWalletTimeout: value => value, WALLET_ERROR_CODES: {} } } }
    : nativeRequire(name)
  loaded._compile(fs.readFileSync(filename, 'utf8'), filename)
  const estimates = loaded.exports
  let observed
  const tronWeb = { transactionBuilder: { deployConstantContract: async input => { observed = input; return { result: false } } } }
  const result = await estimates._aiEstimateDeploymentEnergy.call({ blockchain: { web3: () => tronWeb } }, {
    environment: { provider: 'injected', network: { known: true } },
    selectedContract: { evm: { bytecode: { object: '60006000' } }, abi: [{ type: 'constructor', inputs: [{ type: 'uint256' }] }] },
    args: ['42'], from: address, valueSun: 0n
  })
  assert.equal(result.status, 'unavailable')
  assert.match(result.reason, /provider rejected/)
  assert.equal(observed.input, '0x60006000' + '2a'.padStart(64, '0'))
  assert.equal(observed.ownerAddress, address)
})


test('QA203 real TronWeb absence and transport errors remain distinct at signed expiration boundaries', async () => {
  const intelligence = await import('../src/app/udapp/ai-transaction-intelligence.js')
  const lookup = method('aiGetTransactionStatus', {
    ...require('../src/app/lib/tron-transaction-history'), requireUserPermission: async () => {},
    loadAITransactionIntelligence: async () => intelligence,
    walletProviderAdapter: { withWalletTimeout: value => value, WALLET_NODE_TIMEOUT_MS: 100, WALLET_ERROR_CODES: {} }
  })
  for (const fault of ['absent', 'transaction-offline', 'receipt-offline', 'other-error']) {
    const rpc = new TronWeb({ fullHost: 'https://nile.trongrid.io' })
    const requests = []
    rpc.fullNode.request = async path => {
      requests.push(path)
      if ((fault === 'transaction-offline' && path === 'wallet/gettransactionbyid') || (fault === 'receipt-offline' && path === 'wallet/gettransactioninfobyid')) throw new Error('Network Error')
      if (fault === 'other-error' && path === 'wallet/gettransactionbyid') throw new Error('Transaction not found upstream: offline')
      return {}
    }
    const environment = { provider: 'injected', network: { id: 'nile', known: true }, endpoint: 'https://nile.trongrid.io' }
    const context = { provider: rpc, endpoint: environment.endpoint }
    const host = { _aiEnvironmentSnapshot: async () => environment, _aiTransactionRpcContext: () => context,
      _aiCompareTransactionRpcContexts: (a, b) => ({ ok: a === b }), _transactionHistoryContext: () => ({ provider: 'injected', networkId: 'nile' }) }
    const expiration = Date.now() + 60000
    const result = await lookup.call(host, { txHash: 'd'.repeat(64), transactionExpiration: expiration })
    assert.equal(result.status, fault === 'absent' ? 'not_found' : 'unknown', fault)
    if (fault === 'absent') for (const delta of [-1, 0, 1]) {
      assert.equal(intelligence.normalizeAITransactionStatus({ txHash: 'd'.repeat(64), transaction: null, receipt: {}, transactionExpiration: expiration, now: expiration + delta }).status, delta < 0 ? 'not_found' : 'expired')
    }
    assert.deepEqual([...new Set(requests)].sort(), ['wallet/gettransactionbyid', 'wallet/gettransactioninfobyid'])
  }
})
