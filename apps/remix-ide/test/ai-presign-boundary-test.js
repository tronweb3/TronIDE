'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const transactionStatus = require('../src/app/ui/transaction-status')
const source = fs.readFileSync(path.resolve(__dirname, '../src/app/udapp/run-tab.js'), 'utf8')
const chat = fs.readFileSync(path.resolve(__dirname, '../../../libs/remix-code-reader/src/components/Chat/index.js'), 'utf8')
const load = name => import(`../../../libs/remix-code-reader/src/services/${name}.js`)
const intelligencePromise = import('../src/app/udapp/ai-transaction-intelligence.js')
const address = 'TCrDi83pUoK17GbwxN1SckM3YNXzahWvoN'

function method (name, bindings) {
  const start = source.search(new RegExp('\n  (?:async )?' + name + ' \\(')) + 1
  const end = source.slice(start + 1).search(/\n  (?:async )?[A-Za-z_$][\w$]* \(/)
  assert.ok(start > 0 && end > 0)
  return new Function(...Object.keys(bindings), 'return ({' + source.slice(start, start + 1 + end) + '\n})')(...Object.values(bindings))[name]
}

async function runEntry (operation, mode) {
  const intelligence = await intelligencePromise
  const environment = { provider: 'injected', network: { id: 'nile', known: true }, endpoint: 'https://nile.trongrid.io' }
  const input = operation === 'deploy' ? { contractName: 'Boundary', args: [] } : { address, contractName: 'Boundary', method: 'store', args: ['7'], readOnly: false }
  const intent = { operation, target: operation === 'deploy' ? { contractName: 'Boundary' } : { address, method: 'store', args: ['7'] }, from: address, environment }
  const estimate = { expiresAt: Date.now() + (mode === 'expired-40-seconds' ? -10000 : 30000), contextFingerprint: JSON.stringify(intelligence.createAITransactionEnvironmentFingerprint(environment)) }
  input.approvalSnapshot = intelligence.createAIApprovalSnapshot({ ...intent, resourceEstimate: estimate })
  input.approvalDeadline = Date.now() + 120000
  let calls = 0; let deploymentMeta
  const target = {
    _assertReviewModeAllowsChainWrite: () => { if (mode === 'review') throw new Error('Review mode is enabled.') },
    _createAITransactionCancelState: () => null,
    _assertAITransactionActive: () => {},
    _assertExternalTransactionNetworkAllowed: async () => false,
    _aiTxMeta: () => ({}),
    _aiSelectedContract: () => ({ name: 'Boundary', abi: [], bytecodeObject: '6000' }),
    _aiResolveCallTarget: () => ({ abi: [{ type: 'function', name: 'store', inputs: [{ type: 'uint256' }], stateMutability: 'nonpayable' }] }),
    _aiResolveMethod: abi => abi[0],
    _aiResolveFrom: async () => address,
    _aiEncodeArgs: () => '[]',
    _deploymentExecutionContext: () => ({}),
    _isDeploymentContextCurrent: () => false,
    _aiDropdownLogic: () => ({ getCompilerContracts: () => ({}) }),
    call: async () => null,
    aiPreflightTransaction: async () => {
      const currentEnv = mode === 'network' ? { ...environment, network: { id: 'shasta', known: true } } : environment
      return { ready: true, from: address, environment: currentEnv, approvalSnapshot: intelligence.createAIApprovalSnapshot({ ...intent, from: mode === 'account' ? 'other-account' : address, environment: currentEnv }) }
    },
    blockchain: {
      getProvider: () => 'injected',
      deployContractAndLibraries: (_contract, _args, _metadata, _contracts, callbacks, _confirmation, txMeta) => {
        deploymentMeta = txMeta
        calls++
        if (mode === 'wallet-rejected') callbacks.finalCb('Transaction cancelled: declined in wallet. Nothing was broadcast.', null, null, { walletRejected: true, broadcastStarted: false, nothingSent: true })
        else if (mode.startsWith('compatibility')) callbacks.finalCb('Deployment blocked: P-256 precompile (0x100) requires OSAKA.', null, null, { compatibilityRejected: true, broadcastStarted: false, nothingSent: true, priorTransactions: mode === 'compatibility-prior' })
        else if (mode === 'after-entry-error') callbacks.finalCb(new Error('provider response unavailable'))
        else callbacks.finalCb(null, { name: 'Boundary', contract: { file: 'Boundary.sol' } }, address, { transactionHash: 'a'.repeat(64) })
      },
      runOrCallContractMethod: (...args) => {
        calls++
        if (mode === 'wallet-rejected') return args.at(-1)('Transaction cancelled: declined in wallet. Nothing was broadcast.', { walletRejected: true, broadcastStarted: false, nothingSent: true })
        args.at(-1)(mode === 'after-entry-error' ? new Error('provider response unavailable') : null, { transactionHash: 'a'.repeat(64) })
      }
    }
  }
  const bindings = { requireUserPermission: async () => {}, loadAITransactionIntelligence: async () => intelligence, AI_WALLET_WRITE_TIMEOUT_MS: 1000, normalizeTronContractAddress: value => value, transactionStatus, util: {} }
  target._aiAssertApprovalSnapshot = method('_aiAssertApprovalSnapshot', bindings)
  let result; let error
  try { result = await method(operation === 'deploy' ? 'aiDeploy' : 'aiCallMethod', bindings).call(target, input) } catch (failure) { error = failure }
  return { result, error, calls, deploymentMeta, estimate }
}

for (const operation of ['deploy', 'write']) for (const mode of ['expired-40-seconds', 'network', 'account', 'review']) test(`QA194 ${operation} ${mode} returns proven no-submission evidence`, async () => {
  const { result, error, calls } = await runEntry(operation, mode)
  assert.equal(calls, 0)
  assert.equal(error, undefined, 'a proven pre-sign rejection crosses the plugin boundary as structured data')
  assert.equal(result?.ok, false)
  assert.equal(result?.code, 'NOT_READY')
  assert.equal(result?.phase, 'before_submission')
  assert.equal(result?.nothingSent, true)
})

for (const operation of ['deploy', 'write']) test(`QA194 ${operation} provider entry keeps conservative uncertainty`, async () => {
  const { result, error, calls } = await runEntry(operation, 'after-entry-error')
  assert.equal(calls, 1)
  assert.equal(result, undefined)
  assert.match(error?.message || '', /provider response unavailable/)
})

test('QA194 canonical error producers preserve Review and import outcomes', async () => {
  const protocol = await load('aiTaskProtocol')
  for (const code of ['REVIEW_MODE', 'IMPORT_ROLLED_BACK', 'IMPORT_PARTIAL']) assert.equal(protocol.createToolErrorResult({ code, summary: 'Known outcome', retryable: false }).code, code)
})

test('QA194 real Chat producers do not poison same-task writes after a pre-sign refusal', async () => {
  const protocol = await load('aiTaskProtocol')
  const policies = await load('aiToolPolicies')
  const { AITaskRuntime } = await load('aiTaskRuntime')
  const { getAITaskNetworkIssue } = await load('aiTaskEntries')
  for (const name of ['deploy_contract', 'write_contract']) for (const refusal of ['NOT_READY', 'USER_REJECTED']) {
    const start = chat.indexOf(`    if (name === '${name}') {`, chat.indexOf('  _executeAiTool ='))
    const end = chat.indexOf("    if (name === '", start + 8)
    const execute = new (Object.getPrototypeOf(async function () {}).constructor)('name', 'input', 'createToolSuccessResult', 'createToolErrorResult', 'AI_TOOL_ERROR_CODE', 'uiMessage', 'getAITaskNetworkIssue', 'const { plugin } = this.props;\n' + chat.slice(start, end))
    let attempt = 0
    const fixture = { _revealPlugin: async () => {}, _confirmToolAction: async () => true, _confirmMainnetChainWrite: async () => true, props: { plugin: { call: async (_plugin, method) => method === 'aiPreflightTransaction' ? { ready: true, environment: { network: { id: 'nile' } } } : ++attempt === 1 ? { ok: false, code: refusal, phase: 'before_submission', nothingSent: true, message: refusal === 'NOT_READY' ? 'Estimate expired; nothing was sent.' : 'Transaction cancelled; nothing was sent.' } : { ok: true, address, txHash: 'a'.repeat(64) } } } }
    const { canonicalizeAIToolExecutionResult } = await load('aiToolExecutionResult')
    const runtime = new AITaskRuntime({ executeTool: async () => canonicalizeAIToolExecutionResult(name, await execute.call(fixture, name, { contract_name: 'Boundary', address, method: 'store' }, protocol.createToolSuccessResult, protocol.createToolErrorResult, protocol.AI_TOOL_ERROR_CODE, value => value, getAITaskNetworkIssue)) })
    const policy = policies.getAIToolPolicy(name)
    const first = await runtime.runStep({ taskId: name, stepId: 'expired', toolName: name, policy })
    const second = await runtime.runStep({ taskId: name, stepId: 'fresh-preflight', toolName: name, policy })
    assert.equal(first.result.code, refusal)
    if (refusal === 'USER_REJECTED') assert.equal(first.step.status, 'cancelled')
    assert.notEqual(first.step.status, 'uncertain')
    assert.notEqual(second.blocked, true)
    assert.equal(second.result.ok, true)
    assert.equal(attempt, 2)
  }
})

for (const operation of ['deploy', 'write']) test(`QA258 ${operation} wallet refusal crosses the plugin boundary as proven cancellation`, async () => {
  const { result, error, calls } = await runEntry(operation, 'wallet-rejected')
  assert.equal(calls, 1)
  assert.equal(error, undefined)
  assert.equal(result?.code, 'USER_REJECTED')
  assert.equal(result?.phase, 'before_submission')
  assert.equal(result?.nothingSent, true)
})

test('QA258 cancellation evidence never overrides an existing transaction identity or uncertain submission', () => {
  const proof = { walletRejected: true, broadcastStarted: false, nothingSent: true }
  assert.equal(transactionStatus.isWalletRejectedBeforeBroadcast(proof), true)
  for (const extra of [{ priorTransactions: true }, { broadcastStarted: true }, { broadcastUncertain: true }, { receiptPending: true }, { transactionHash: 'abc' }, { txID: 'abc' }, { receipt: { transactionHash: 'abc' } }, { nothingSent: false }, { walletRejected: false }, { broadcastStarted: undefined }]) {
    assert.equal(transactionStatus.isWalletRejectedBeforeBroadcast({ ...proof, ...extra }), false, JSON.stringify(extra))
  }
  assert.equal(transactionStatus.isWalletRejectedBeforeBroadcast(undefined), false)
})

test('QA261 local compatibility refusal crosses AI plugin boundary without creating uncertainty', async () => {
  const { result, error, calls } = await runEntry('deploy', 'compatibility')
  assert.equal(calls, 1, 'orchestration starts, but the runner has not submitted')
  assert.equal(error, undefined)
  assert.equal(result.code, 'NOT_READY')
  assert.equal(result.phase, 'before_submission')
  assert.equal(result.nothingSent, true)
  assert.match(result.message, /P-256.*OSAKA/)
  const prior = await runEntry('deploy', 'compatibility-prior')
  assert.equal(prior.result, undefined)
  assert.match(prior.error.message, /Deployment blocked/, 'earlier library submission remains conservative')
})

test('QA261 no-submission evidence is invalidated by every transaction identity and uncertainty marker', () => {
  const proof = { compatibilityRejected: true, broadcastStarted: false, nothingSent: true }
  assert.equal(transactionStatus.isCompatibilityRejectedBeforeBroadcast(proof), true)
  for (const extra of [{ priorTransactions: true }, { broadcastStarted: true }, { broadcastUncertain: true }, { receiptPending: true }, { transactionHash: 'a' }, { txID: 'a' }, { txHash: 'a' }, { receipt: {} }, { tx: {} }, { nothingSent: false }, { compatibilityRejected: false }, { broadcastStarted: undefined }]) {
    assert.equal(transactionStatus.isCompatibilityRejectedBeforeBroadcast({ ...proof, ...extra }), false, JSON.stringify(extra))
  }
  assert.equal(transactionStatus.isCompatibilityRejectedBeforeBroadcast(new Error('Deployment blocked: P-256')), false, 'text alone is never proof')
})

test('QA259 AI deployment forwards the exact approved estimate expiry to the compatibility consent gate', async () => {
  const result = await runEntry('deploy', 'control')
  assert.equal(result.error, undefined)
  assert.equal(result.deploymentMeta.compatibilityApprovalExpiresAt, result.estimate.expiresAt)
})
