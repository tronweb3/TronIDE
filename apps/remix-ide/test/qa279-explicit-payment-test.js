'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const { compileFunction } = require('node:vm')
const ts = require('typescript')
const { BN } = require('ethereumjs-util')
require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'CommonJS', target: 'ES2020' } })
const readSource = filename => fs.readFileSync(filename, 'utf8')
const root = path.resolve(__dirname, '../../..')
const panelFile = root + '/apps/remix-ide/src/app/udapp/run-tab.js'
const panelSource = readSource(panelFile)
const ast = ts.createSourceFile(panelFile, panelSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
const properties = []
function visit (node) {
  if (ts.isPropertyAssignment(node) && node.name.getText(ast) === 'getExtendValue') properties.push(node.initializer.getText(ast))
  ts.forEachChild(node, visit)
}
visit(ast); assert.equal(properties.length, 1)
const sourceFile = root + '/apps/remix-ide/src/blockchain/blockchain.js'
const source = readSource(sourceFile)
const stubs = {}
for (const m of source.matchAll(/(?:from\s+|require\()['"]([^'"]+)['"]/g)) stubs[m[1]] = {}
stubs['ethereumjs-util'] = require('ethereumjs-util')
stubs.async = require('async')
for (const file of ['../app/lib/workspace-output-scopes', '../app/lib/transaction-attempt-context', '../app/ui/transaction-status', './transaction-network-security', './deployment-operation-context']) stubs[file] = require(path.resolve(path.dirname(sourceFile), file))
stubs['@remix-project/remix-lib'] = { execution: { runtimeFacade: require(root + '/libs/remix-lib/src/execution/runtimeFacade.ts') }, helpers: {} }
const subject = new Module(sourceFile, module); subject.filename = sourceFile; subject.paths = Module._nodeModulePaths(path.dirname(sourceFile))
const normal = subject.require.bind(subject); subject.require = name => Object.hasOwn(stubs, name) ? stubs[name] : normal(name)
subject._compile(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, sourceFile)
const Blockchain = subject.exports
const { EventManager } = require('./helpers/recorder-model-fixture')
const status = require('../src/app/ui/transaction-status')
async function fixture ({ operation = 'deploy', payment = {}, badPanel = false, badFee, afterEntry = false, initialReview = false, failureStage, failureMode = 'callback', duplicate = false, enteredThrow = false, conflict } = {}) {
  const sent = []; const errors = []; const reads = []; const events = []
  const fields = { tokenId: badPanel === 'missing' ? '1000002' : '1000001', tokenValue: badPanel === 'overbalance' ? '99999999' : '20', userFeePer: '55', originEnergy: '10000000' }
  const before = JSON.stringify(fields)
  const target = { settingsUI: { validateTrc10Fields: async () => { reads.push('panelTokenValidation'); return badPanel ? 'No asset' : '' }, validateValueExtend: field => { reads.push(field); return badFee === field ? 'Invalid ' + field : '' } } }
  const api = compileFunction('return ' + properties[0], ['BN', '$']).call(target, BN, selector => ({ val: () => fields[selector.slice(1)] }))
  const chain = Object.create(Blockchain.prototype)
  chain.event = new EventManager(); chain.event.register('initiatingTransaction', () => events.push('initiating'))
  chain.executionContext = { isVM: () => true, getProvider: () => 'vm', web3: () => ({}) }
  chain.web3 = () => ({})
  chain.transactionContextAPI = { getExtendValue: api }
  if (initialReview) chain._bindReviewCancellation = () => { throw Error('Review blocked') }
  const args = { from: 'sender', value: '0', gasLimit: 100000000, useCall: false, ...(operation === 'write' ? { to: '0x' + '12'.repeat(20) } : {}), ...payment, data: { dataHex: '00', funAbi: { type: operation === 'write' ? 'function' : 'constructor', name: 'probe', inputs: [] }, funArgs: [] } }
  const stageFields = { getGasLimit: 'gasLimit', getValue: 'value', getAddress: 'from' }
  if (failureStage) {
    if (stageFields[failureStage]) delete args[stageFields[failureStage]]
    chain.transactionContextAPI[failureStage] = done => {
      if (failureMode === 'throw') throw Error('No asset')
      done('No asset', conflict); if (duplicate) done(null, '1')
    }
  }
  if (enteredThrow) chain.event.register('initiatingTransaction', () => { throw Error('No asset') })
  if (duplicate) {
    delete args.gasLimit
    // Inject at the callback-style getter itself. The real UI's cbOnce would
    // hide this duplicate from the shared-stage guard and make the mutant inert.
    chain.transactionContextAPI.getGasLimit = done => { done(null, 100000000); done(null, 100000000) }
  }
  const result = await new Promise(resolve => {
    chain.txRunner = {
      rawRun: (tx, _confirmation, _continue, _prompt, done) => {
        sent.push(tx)
        if (afterEntry) return done('No asset', { broadcastUncertain: true })
        queueMicrotask(() => resolve({ kind: 'runner-entry', tx }))
      }
    }
    chain.runTx(args, () => {}, () => {}, () => {}, (error, txResult) => { errors.push(error); resolve({ kind: 'completion', error, txResult }) })
  })
  assert.equal(JSON.stringify(fields), before, 'panel input bytes are not rewritten')
  return { result, sent, errors, reads, events }
}
for (const operation of ['deploy', 'write']) {
  for (const [mode, payment] of [['no-token', { tokenId: '0x0', tokenValue: '0x0' }], ['positive', { value: '7', tokenId: '0xf4241', tokenValue: '0x4' }]]) {
    for (const badPanel of ['missing', 'overbalance']) {
      test(`QA279 actual getExtendValue→runTx ${operation} ${mode} ignores unrelated ${badPanel} panel tokens`, async () => {
        const f = await fixture({ operation, payment, badPanel })
        assert.equal(f.sent.length, 1, 'the approved explicit operation reaches the runner once')
        assert.equal(f.result.kind, 'runner-entry')
        assert.equal(f.sent[0].value, payment.value || '0'); assert.equal(f.sent[0].tokenId, payment.tokenId); assert.equal(f.sent[0].tokenValue, payment.tokenValue)
        assert.equal(f.sent[0].userFeePercentage, 55); assert.equal(f.sent[0].originEnergyLimit, 10000000)
        assert.equal(f.reads.includes('panelTokenValidation'), false)
        assert.deepEqual(f.reads, ['userFeePer', 'originEnergy'])
      })
    }
  }
}
for (const operation of ['deploy', 'write']) {
  test('QA279 actual consumer valid panel control ' + operation, async () => {
    const f = await fixture({ operation, payment: { tokenId: '0x0', tokenValue: '0x0' } })
    assert.equal(f.sent.length, 1); assert.equal(f.sent[0].tokenId, '0x0'); assert.equal(f.sent[0].tokenValue, '0x0')
    assert.equal(f.sent[0].userFeePercentage, 55); assert.equal(f.sent[0].originEnergyLimit, 10000000)
  })
}
for (const [mode, payment] of [['manual', {}], ['partial-id', { tokenId: '0x0' }], ['partial-value', { tokenValue: '0x0' }]]) {
  test('QA279 ' + mode + ' retains panel validation and authoritative zero-send evidence', async () => {
    const f = await fixture({ payment, badPanel: 'missing' })
    assert.equal(f.sent.length, 0); assert.equal(f.result.error, 'No asset'); assert.ok(f.reads.includes('panelTokenValidation'))
    assert.equal(status.isPreflightRejectedBeforeBroadcast(f.result.txResult), true)
  })
}
for (const badFee of ['userFeePer', 'originEnergy']) {
  test('QA279 actual consumer still rejects invalid ' + badFee + ' before any runner entry', async () => {
    const f = await fixture({ payment: { tokenId: '0x0', tokenValue: '0x0' }, badFee })
    assert.equal(f.sent.length, 0); assert.equal(f.events.length, 0); assert.equal(f.result.error, 'Invalid ' + badFee)
    assert.equal(status.isPreflightRejectedBeforeBroadcast(f.result.txResult), true)
  })
}
test('QA279 initial Review refusal proves zero entry', async () => {
  const f = await fixture({ initialReview: true })
  assert.equal(f.sent.length, 0); assert.equal(status.isPreflightRejectedBeforeBroadcast(f.result.txResult), true)
})
test('QA279 identical No asset text after entry remains uncertain, never a local preflight refusal', async () => {
  const f = await fixture({ payment: { tokenId: '0x0', tokenValue: '0x0' }, afterEntry: true })
  assert.equal(f.sent.length, 1); assert.equal(f.result.error, 'No asset')
  assert.equal(f.result.txResult.broadcastUncertain, true)
  assert.equal(status.isPreflightRejectedBeforeBroadcast(f.result.txResult), false)
})

for (const failureStage of ['getGasLimit', 'getValue', 'getAddress', 'getExtendValue']) {
  for (const failureMode of ['callback', 'throw']) {
    test(`QA279 actual ${failureStage} ${failureMode} has zero runner entry and typed proof`, async () => {
      const f = await fixture({ failureStage, failureMode })
      assert.equal(f.sent.length, 0); assert.equal(f.events.length, 0); assert.match(String(f.result.error), /No asset/)
      assert.equal(status.isPreflightRejectedBeforeBroadcast(f.result.txResult), true)
    })
  }
}
for (const payment of [{ tokenId: '0x0', tokenValue: '0x1' }, { tokenId: '0xf4241', tokenValue: '-1' }, { tokenId: '0xf4241', tokenValue: '0.5' }]) {
  test('QA279 effective explicit payment still reaches actual runtime validation ' + JSON.stringify(payment), async () => {
    const f = await fixture({ payment, badPanel: 'missing' })
    assert.equal(f.sent.length, 0); assert.ok(f.result.error)
    assert.equal(status.isPreflightRejectedBeforeBroadcast(f.result.txResult), true)
  })
}
test('QA279 duplicate preflight completion cannot enter twice', async () => {
  let f
  await assert.doesNotReject(async () => { f = await fixture({ payment: { tokenId: '0x0', tokenValue: '0x0' }, duplicate: true }) }, 'a duplicate preflight callback must not leak a framework exception')
  assert.equal(f.sent.length, 1); assert.equal(f.events.length, 1)
})
test('QA279 effectful initiating event error stays unknown, not preflight proof', async () => {
  const f = await fixture({ payment: { tokenId: '0x0', tokenValue: '0x0' }, enteredThrow: true })
  assert.equal(f.events.length, 1); assert.equal(f.sent.length, 0)
  assert.equal(status.isPreflightRejectedBeforeBroadcast(f.result.txResult), false)
})
for (const conflict of [{ transactionHash: 'ab'.repeat(32) }, { txID: 'ab'.repeat(32) }, { txHash: 'ab'.repeat(32) }, { txid: 'ab'.repeat(32) }, { receipt: {} }, { tx: {} }, { priorTransactions: true }, { broadcastUncertain: true }, { receiptPending: true }]) {
  test('QA279 preserves contrary evidence from preflight callback ' + JSON.stringify(conflict), async () => {
    const f = await fixture({ failureStage: 'getGasLimit', conflict })
    assert.equal(f.sent.length, 0)
    for (const [key, value] of Object.entries(conflict)) assert.equal(f.result.txResult[key], value)
    assert.equal(status.isPreflightRejectedBeforeBroadcast(f.result.txResult), false)
  })
}

function panelMethod (name, bindings) {
  let member
  function visit (node) { if (ts.isMethodDeclaration(node) && node.name.getText(ast) === name) member = node; ts.forEachChild(node, visit) }
  visit(ast); assert.ok(member, name)
  return compileFunction('return ({' + member.getText(ast) + '})[' + JSON.stringify(name) + ']', Object.keys(bindings))(...Object.values(bindings))
}
const intelligenceFile = root + '/apps/remix-ide/src/app/udapp/ai-transaction-intelligence.js'
const intelligenceModule = new Module(intelligenceFile, module); intelligenceModule.filename = intelligenceFile; intelligenceModule.paths = Module._nodeModulePaths(path.dirname(intelligenceFile))
intelligenceModule._compile(ts.transpileModule(readSource(intelligenceFile), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText, intelligenceFile)
const intelligence = intelligenceModule.exports
const i18n = require('../../../libs/remix-ui/i18n/runtime')
async function aiBoundary (operation, result, message = 'No asset', { unexpected = false, estimation = false } = {}) {
  let calls = 0; let executions = 0
  const runEstimate = (continueCb, done) => {
    const file = root + '/libs/remix-lib/src/execution/txRunnerWeb3.ts'
    const tree = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
    const declaration = tree.statements.find(n => ts.isClassDeclaration(n) && n.name.text === 'TxRunnerWeb3')
    const member = declaration.members.find(n => n.name?.getText(tree) === 'runInNode')
    const code = ts.transpileModule('class Runner { ' + member.getText(tree) + ' }', { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText
    const Runner = compileFunction(code + ';return Runner', ['TRANSACTION_CANCELLED_ERROR', 'takeVMPreExecutionFailure'])('Cancelled', error => require(root + '/libs/remix-lib/src/execution/pre-execution-failure').takeVMPreExecutionFailure(error))
    const runner = new Runner()
    runner._api = { isVM: () => true, config: { getUnpersistedProperty: () => false }, detectNetwork: cb => cb(null, { name: 'VM' }) }
    runner.getWeb3 = () => ({ eth: { estimateGas: (_tx, cb) => cb(Error('No asset')) } })
    runner.currentblockGasLimit = () => 100
    runner._executeTx = () => { executions++ }
    runner.runInNode('sender', undefined, '0x00', '0', 0, 0, 100, false, 1, null, () => {}, continueCb, () => {}, done)
  }
  const abi = [{ type: 'function', name: 'f', inputs: [], stateMutability: 'payable' }]
  const target = {
    _createAITransactionCancelState: () => null,
    _assertAITransactionActive: () => {},
    _assertReviewModeAllowsChainWrite: () => {},
    _assertExternalTransactionNetworkAllowed: async () => false,
    _aiAssertApprovalSnapshot: async () => ({ from: 'sender' }),
    _aiTxMeta: () => ({ value: '0', tokenId: '0x0', tokenValue: '0x0' }),
    _aiResolveFrom: async () => 'sender',
    _aiEncodeArgs: () => '[]',
    _aiSelectedContract: () => ({ name: 'PaymentProbe', abi: [], bytecodeObject: '6000' }),
    _aiDropdownLogic: () => ({ getCompilerContracts: () => ({}) }),
    _deploymentExecutionContext: () => ({}),
    _isDeploymentContextCurrent: () => false,
    _aiResolveCallTarget: () => ({ abi }),
    _aiResolveMethod: () => abi[0],
    _aiRevertReason: async () => null,
    blockchain: {
      getProvider: () => 'vm',
      deployContractAndLibraries: (_c, _a, _m, _cs, callbacks) => { calls++; if (estimation) return runEstimate(callbacks.continueCb, (error, proof) => callbacks.finalCb(error, undefined, undefined, proof)); callbacks.finalCb(message, undefined, undefined, result) },
      runOrCallContractMethod: (...args) => { calls++; if (estimation) return runEstimate(args[12], args.at(-1)); args.at(-1)(message, result) }
    }
  }
  const bindings = { requireUserPermission: async () => {}, loadAITransactionIntelligence: async () => intelligence, AI_WALLET_WRITE_TIMEOUT_MS: 1000, normalizeTronContractAddress: value => value, transactionStatus: status, util: { addressToHex: x => x } }
  const input = operation === 'deploy' ? { contractName: 'PaymentProbe' } : { address: '0x' + '12'.repeat(20), contractName: 'PaymentProbe', method: 'f' }
  let output; let error
  try { output = await panelMethod(operation === 'deploy' ? 'aiDeploy' : 'aiCallMethod', bindings).call(target, input) } catch (e) { error = e }
  assert.equal(calls, 1); assert.equal(executions, 0)
  if (unexpected) { assert.equal(output, undefined); assert.ok(error); return { error } }
  return output
}
const proof = { preflightRejected: true, broadcastStarted: false, nothingSent: true }
for (const operation of ['deploy', 'write']) {
  for (const message of ['No asset', 'VM error: reverted before signing']) {
    test('QA279 actual AI ' + operation + ' honors producer proof before message classification ' + message, async () => {
      const output = await aiBoundary(operation, proof, message)
      assert.equal(output.code, 'NOT_READY'); assert.equal(output.nothingSent, true); assert.equal(output.phase, 'before_submission')
      assert.match(output.message, /nothing was sent/); assert.ok(output.message.includes(message))
    })
  }
  for (const conflict of [{ transactionHash: 'ab'.repeat(32) }, { txID: 'ab'.repeat(32) }, { txHash: 'ab'.repeat(32) }, { txid: 'ab'.repeat(32) }, { receipt: {} }, { tx: {} }, { priorTransactions: true }, { broadcastUncertain: true }, { receiptPending: true }]) {
    test('QA279 actual AI ' + operation + ' never treats conflicting proof as zero-send ' + JSON.stringify(conflict), async () => {
      await aiBoundary(operation, { ...proof, ...conflict }, 'No asset', { unexpected: true })
    })
  }
  test('QA279 actual AI ' + operation + ' same No asset without proof stays unknown', async () => { await aiBoundary(operation, undefined, 'No asset', { unexpected: true }) })
}
for (const [locale, phrase] of [['en', 'nothing was sent'], ['zh-CN', '未发送任何交易'], ['zh-TW', '未傳送任何交易']]) {
  test('QA279 authored no-send wrapper localizes only its own text ' + locale, () => {
    i18n.setLocale(locale)
    try {
      const foreign = 'Insufficient TRC10 balance.'
      const error = Error(foreign)
      for (const operation of ['deploy', 'write']) {
        const output = intelligence.formatAIPreflightFailure(operation, error)
        assert.ok(output.includes(phrase)); assert.ok(output.includes(foreign)); assert.equal(error.message, foreign)
      }
      const safe = intelligence.formatAIPreflightFailure('write', Error('https://provider.invalid/path?api_key=SYNTHETIC token=SYNTHETIC Bearer SYNTHETIC'))
      assert.equal(safe.includes('SYNTHETIC'), false)
    } finally { i18n.setLocale('en') }
  })
}
const settingsFile = root + '/apps/remix-ide/src/app/tabs/runTab/settings.js'
const settingsAST = ts.createSourceFile(settingsFile, readSource(settingsFile), ts.ScriptTarget.Latest, true)
let settingsMethod
function visitSettings (node) {
  if (ts.isCallExpression(node) && node.expression.getText(settingsAST) === 'registerMessages') i18n.registerMessages(compileFunction('return (' + node.arguments[0].getText(settingsAST) + ')')())
  if (ts.isMethodDeclaration(node) && node.name.getText(settingsAST) === 'validateTrc10Transfer') settingsMethod = node
  ts.forEachChild(node, visitSettings)
}
visitSettings(settingsAST); assert.ok(settingsMethod)
const validateTransfer = compileFunction('return ({' + settingsMethod.getText(settingsAST) + '}).validateTrc10Transfer', ['txIntegerUtils', 't', 'uiMessage'])(require(root + '/libs/remix-lib/src/execution/txIntegerUtils.ts'), i18n.t, i18n.uiMessage)
for (const [locale, balanceText, networkText] of [['en', 'Insufficient TRC10 balance.', 'Unable to verify the TRC10 balance. Check the network and try again.'], ['zh-CN', 'TRC10 代币余额不足。', '无法核验 TRC10 代币余额，请检查网络后重试。'], ['zh-TW', 'TRC10 代幣餘額不足。', '無法核驗 TRC10 代幣餘額，請檢查網路後重試。']]) {
  test('QA279 actual panel transfer reasons distinguish balance and network ' + locale, async () => {
    i18n.setLocale(locale)
    const target = { getSelectedAccount: () => 'sender', blockchain: { getProvider: () => 'vm', getTokenBalance: async () => new BN(3) } }
    try {
      assert.equal(i18n.t(await validateTransfer.call(target, new BN(1000001), new BN(4))), balanceText)
      assert.equal(i18n.t(await validateTransfer.call(target, new BN(1000001), new BN(3))), '')
      assert.equal(i18n.t(await validateTransfer.call(target, new BN(1000001), new BN(2))), '')
      target.blockchain.getTokenBalance = async () => { throw Error('synthetic query failure') }
      assert.equal(i18n.t(await validateTransfer.call(target, new BN(1000001), new BN(4))), networkText)
      assert.equal(i18n.t(await validateTransfer.call(target, new BN(0), new BN(0))), '')
      assert.equal(i18n.t(await validateTransfer.call(target, new BN(1000001), new BN(0))), i18n.t('Enter a positive Token value, or clear the Token ID.'))
    } finally { i18n.setLocale('en') }
  })
}

for (const operation of ['deploy', 'write']) {
  for (const uncertain of [false, true]) {
    test(`QA279 actual AI→Chat→Task ${operation} uncertain=${uncertain} preserves same-task safety`, async () => {
      const protocol = await import('../../../libs/remix-code-reader/src/services/aiTaskProtocol.js')
      const { getAIToolPolicy } = await import('../../../libs/remix-code-reader/src/services/aiToolPolicies.js')
      const { AITaskRuntime } = await import('../../../libs/remix-code-reader/src/services/aiTaskRuntime.js')
      const { getAITaskNetworkIssue } = await import('../../../libs/remix-code-reader/src/services/aiTaskEntries.js')
      const { canonicalizeAIToolExecutionResult } = await import('../../../libs/remix-code-reader/src/services/aiToolExecutionResult.js')
      const chatFile = root + '/libs/remix-code-reader/src/components/Chat/index.js'
      const chatAst = ts.createSourceFile(chatFile, fs.readFileSync(chatFile, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.JSX)
      let member
      function find (node) { if (ts.isPropertyDeclaration(node) && node.name.getText(chatAst) === '_executeAiTool') member = node; ts.forEachChild(node, find) }
      find(chatAst); assert.ok(member)
      const name = operation === 'deploy' ? 'deploy_contract' : 'write_contract'
      let calls = 0; let approvals = 0
      const target = {
        _revealPlugin: async () => {},
        _confirmToolAction: async () => { approvals++; return true },
        _confirmMainnetChainWrite: async () => true,
        props: {
          plugin: {
            call: async (_plugin, method) => {
              if (method === 'aiPreflightTransaction') return { ready: true, environment: { network: { id: 'vm' } } }
              calls++
              if (calls === 1) {
                const output = await aiBoundary(operation, uncertain ? undefined : proof, 'No asset', { unexpected: uncertain })
                if (uncertain) throw output.error
                return output
              }
              return { ok: true, address: '0x' + '12'.repeat(20), txHash: 'ab'.repeat(32) }
            }
          }
        }
      }
      const bindings = { ...protocol, getAITaskNetworkIssue, uiMessage: x => x }
      const execute = compileFunction('return (' + member.initializer.getText(chatAst) + ')', Object.keys(bindings)).call(target, ...Object.values(bindings))
      const runtime = new AITaskRuntime({ executeTool: async () => canonicalizeAIToolExecutionResult(name, await execute(name, { contract_name: 'PaymentProbe', address: '0x' + '12'.repeat(20), method: 'f' })) })
      const policy = getAIToolPolicy(name)
      const first = await runtime.runStep({ taskId: 'qa279', stepId: 'first', toolName: name, policy })
      const second = await runtime.runStep({ taskId: 'qa279', stepId: 'explicitly-approved-correction', toolName: name, policy })
      assert.equal(first.result.code, uncertain ? 'TX_UNKNOWN' : 'NOT_READY')
      assert.equal(first.step.status === 'uncertain', uncertain)
      if (uncertain) { assert.equal(second.blocked, true); assert.equal(calls, 1); assert.equal(approvals, 1) } else {
        assert.notEqual(second.blocked, true); assert.equal(second.result.ok, true); assert.equal(calls, 2); assert.equal(approvals, 2)
      }
    })
  }
}

for (const [mode, payment, expected] of [['manual-valid', {}, { tokenId: '0xf4241', tokenValue: '0x14' }], ['partial-valid-id', { tokenId: '0xf4241' }, { tokenId: '0xf4241', tokenValue: '0x14' }], ['partial-valid-value', { tokenValue: '0x4' }, { tokenId: '0xf4241', tokenValue: '0x4' }]]) {
  test('QA279 ordinary/partial valid panel retains exactly its intended payment ' + mode, async () => {
    const f = await fixture({ payment })
    assert.equal(f.sent.length, 1); assert.ok(f.reads.includes('panelTokenValidation'))
    assert.equal(f.sent[0].tokenId, expected.tokenId); assert.equal(f.sent[0].tokenValue, expected.tokenValue)
  })
}

for (const operation of ['deploy', 'write']) {
  test('QA279 actual VM estimate refusal travels through AI ' + operation + ' without false unknown', async () => {
    const output = await aiBoundary(operation, undefined, 'No asset', { estimation: true })
    assert.ok(output, 'a proven estimate refusal must return structured NOT_READY')
    assert.equal(output.code, 'NOT_READY'); assert.equal(output.nothingSent, true); assert.match(output.message, /No asset/)
  })
}

const libraryFixtureFile = root + '/apps/remix-ide/test/qa259-library-operation-test.js'
const libraryFixtureSource = fs.readFileSync(libraryFixtureFile, 'utf8')
const libraryFixtureBoundary = libraryFixtureSource.indexOf("\ntest('QA259 operation Cancel")
assert.ok(libraryFixtureBoundary > 0)
const libraryFixtureModule = new Module(libraryFixtureFile, module)
libraryFixtureModule.filename = libraryFixtureFile; libraryFixtureModule.paths = Module._nodeModulePaths(path.dirname(libraryFixtureFile))
const libraryFixtureRequire = libraryFixtureModule.require.bind(libraryFixtureModule)
libraryFixtureModule.require = name => name === 'node:fs' ? { ...fs, readFileSync: (file, ...args) => file === sourceFile ? readSource(file) : fs.readFileSync(file, ...args) } : libraryFixtureRequire(name)
libraryFixtureModule._compile(libraryFixtureSource.slice(0, libraryFixtureBoundary) + '\nmodule.exports = {make}', libraryFixtureFile)
for (const [failureAt, proven] of [[1, true], [2, true], [1, false]]) {
  test(`QA279 actual library operation failure at ${failureAt} proven=${proven} preserves only real prior effects`, async () => {
    const f = libraryFixtureModule.exports.make({ contract: 'Nested', txMeta: { value: '0', tokenId: '0x0', tokenValue: '0x0' } })
    let attempts = 0; let confirmed = 0
    f.chain.runTx = (_args, _confirm, _continue, _prompt, done) => {
      attempts++
      if (attempts === failureAt) return done(Error('No asset'), proven ? proof : undefined)
      confirmed++
      done(null, { transactionHash: String(attempts).repeat(64), receipt: { status: true, contractAddress: '0x' + String(attempts).repeat(40) } })
    }
    const result = await f.run()
    assert.ok(result[0]); assert.equal(attempts, failureAt); assert.equal(confirmed, failureAt - 1)
    assert.equal(status.isPreflightRejectedBeforeBroadcast(result[3]), failureAt === 1 && proven)
    if (failureAt === 1 && proven) assert.notEqual(result[3].priorTransactions, true)
    else {
      assert.equal(result[3].priorTransactions, true)
      assert.equal(result[3].libraryTransactions.length, confirmed)
      if (confirmed) assert.equal(result[3].libraryTransactions[0].transactionHash, '1'.repeat(64))
    }
  })
}

test('QA279 actual field renderer retains owned reasons across a language switch while callback stays string-only', async () => {
  let member
  function find (node) { if (ts.isMethodDeclaration(node) && node.name.getText(settingsAST) === 'validateTrc10Fields') member = node; ts.forEachChild(node, find) }
  find(settingsAST); assert.ok(member)
  const fields = { tokenId: '1000001', tokenValue: '4' }; let displayed
  const target = {
    el: { querySelector: selector => ({ value: fields[selector.slice(1)] }) },
    validateValueExtend: () => '',
    transactionValueDraft: () => 'same',
    accountContext: () => ({}),
    sameAccountContext: () => true,
    getSelectedAccount: () => 'sender',
    blockchain: { getProvider: () => 'vm', getTokenBalance: async () => new BN(3) },
    validateTrc10Transfer: validateTransfer,
    setFieldValidationError: (_field, value) => { displayed = value }
  }
  const validate = compileFunction('return ({' + member.getText(settingsAST) + '}).validateTrc10Fields', ['BN', 't', 'isUiMessage'])(BN, i18n.t, i18n.isUiMessage)
  i18n.setLocale('zh-CN')
  try {
    assert.equal(await validate.call(target), 'TRC10 代币余额不足。', 'transaction callback consumes a localized string, never a descriptor')
    assert.equal(i18n.isUiMessage(displayed), true, 'live UI field keeps its owned source descriptor')
    i18n.setLocale('zh-TW'); assert.equal(i18n.t(displayed), 'TRC10 代幣餘額不足。')
    i18n.setLocale('en'); assert.equal(i18n.t(displayed), 'Insufficient TRC10 balance.')
  } finally { i18n.setLocale('en') }
})
