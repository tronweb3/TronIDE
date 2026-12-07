/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const { compileFunction } = require('node:vm')
const fs = require('node:fs')
const Module = require('node:module')
const test = require('node:test')
const assert = require('node:assert/strict')
const root = require('node:path').resolve(__dirname, '../../..')
const ts = require('typescript')
const solc = require('solc')
require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'CommonJS', target: 'ES2020' } })
const execution = {
  txHelper: require('../../../libs/remix-lib/src/execution/txHelper.ts'),
  runtimeFacade: require('../../../libs/remix-lib/src/execution/runtimeFacade.ts')
}
const intelligence = import('../src/app/udapp/ai-transaction-intelligence.js')
const address = 'TCrDi83pUoK17GbwxN1SckM3YNXzahWvoN'
function methods (file, names, deps = {}) {
  const ast = ts.createSourceFile(file, fs.readFileSync(root + '/' + file, 'utf8'), ts.ScriptTarget.Latest, true)
  const found = []
  function visit (n) { if (ts.isMethodDeclaration(n) && names.includes(n.name.getText(ast))) found.push(n.getText(ast)); ts.forEachChild(n, visit) }
  visit(ast); assert.equal(found.length, names.length)
  return compileFunction('return class {' + found.join('\n') + '}', Object.keys(deps))(...Object.values(deps))
}
const Logic = methods('apps/remix-ide/src/app/tabs/runTab/model/dropdownlogic.js', ['getCompiledContracts', 'getSelectedContract', 'getCompilerContracts'], { txHelper: execution.txHelper })
const RunTab = methods('apps/remix-ide/src/app/udapp/run-tab.js', ['_aiSelectedContract', 'aiListContracts', 'aiPreflightTransaction', '_aiInteger', '_aiArtifactFingerprint', '_aiAssertApprovalSnapshot', 'aiDeploy', '_aiEncodeArgs', '_aiTxMeta'], {
  requireUserPermission: async () => {},
  loadAITransactionIntelligence: () => intelligence,
  Web3: require('web3'),
  execution,
  validateTronDeploymentMetadata: require('../../../libs/remix-lib/src/execution/tron-deployment-validation.ts').validateTronDeploymentMetadata,
  TRONWEB_SAFE_CALL_VALUE_MAX: BigInt(Number.MAX_SAFE_INTEGER),
  AI_WALLET_WRITE_TIMEOUT_MS: 1000,
  normalizeTronContractAddress: value => value,
  transactionStatus: require('../src/app/ui/transaction-status')
})
const compilerInput = {
  language: 'Solidity',
  sources: {
    'v1/Pool.sol': { content: 'pragma solidity ^0.8.0; contract Pool { uint public value=17; }' },
    'v2/Pool.sol': { content: 'pragma solidity ^0.8.0; contract Pool { uint public value=29; }' },
    'Entry.sol': { content: 'pragma solidity ^0.8.0; import {Pool as A} from "./v1/Pool.sol"; import {Pool as B} from "./v2/Pool.sol";' }
  },
  settings: { outputSelection: { '*': { '*': ['abi', 'evm.bytecode', 'evm.deployedBytecode', 'metadata'] } } }
}
const { sources } = compilerInput
const output = JSON.parse(solc.compile(JSON.stringify(compilerInput)))
assert.deepEqual((output.errors || []).filter(e => e.severity === 'error'), [])
const artifacts = Object.entries(output.contracts).flatMap(([file, contracts]) => Object.entries(contracts).map(([name, object]) => ({ file, name, object })))
function fixture (entries = artifacts) {
  const compiler = { visitContracts: cb => { for (const c of entries)cb(c) }, getData: () => ({ contracts: output.contracts }) }
  const logic = new Logic(); logic.compilersArtefacts = { __last: compiler }
  const tab = new RunTab(); tab.compilersArtefacts = logic.compilersArtefacts; tab._aiDropdownLogic = () => logic; tab.blockchain = { getProvider: () => 'vm' }
  return tab
}
test('D1 no compilation remains distinct', () => { const f = fixture(); delete f.compilersArtefacts.__last; assert.throws(() => f._aiSelectedContract('Pool'), /Nothing compiled/) })
test('D1 zero matching definitions honestly says missing', () => assert.throws(() => fixture([])._aiSelectedContract('Pool'), /No compiled contract/))
test('D1 one definition remains selectable without a source key', () => assert.equal(fixture([artifacts[0]])._aiSelectedContract('Pool').contract.file, 'v1/Pool.sol'))
for (const count of [2, 3]) {
  test(`D1 ${count} same-name definitions report ambiguity with source paths`, () => {
    const entries = count === 2 ? artifacts : [...artifacts, { ...artifacts[0], file: 'v3/Pool.sol' }]
    let error; try { fixture(entries)._aiSelectedContract('Pool') } catch (e) { error = e }
    assert.ok(error); assert.match(error.message, /Several|Multiple|ambiguous/i); for (const c of entries)assert.ok(error.message.includes(c.file)); assert.match(error.message, /source_file/)
  })
}
for (const c of artifacts) {
  test('D2 exact source selects actual compiled artifact ' + c.file, () => {
    const selected = fixture()._aiSelectedContract('Pool', c.file)
    assert.equal(selected.contract.file, c.file); assert.equal(selected.bytecodeObject, c.object.evm.bytecode.object)
  })
}
test('D2 absent explicit source never falls back even when name is unique', () => assert.throws(() => fixture([artifacts[0]])._aiSelectedContract('Pool', 'v2/Pool.sol'), /No compiled contract|not found/i))
test('D4 duplicate deployment list includes exact source paths', async () => {
  const result = await fixture().aiListContracts(); assert.equal(result.ok, true)
  for (const c of artifacts)assert.ok(JSON.stringify(result).includes(c.file), c.file + ' must be discoverable')
})
test('D4 a unique contract listing remains available', async () => {
  const result = await fixture([artifacts[0]]).aiListContracts(); assert.equal(result.ok, true); assert.match(JSON.stringify(result), /Pool/)
  assert.deepEqual(result.contracts, ['Pool'], 'retain the existing raw-name API alongside display labels')
})

function transactionFixture (entries = artifacts) {
  const tab = fixture(entries); const sends = []; const metadata = []
  Object.assign(tab, {
    _aiEnvironmentSnapshot: async () => ({ provider: 'vm', network: { id: 'vm', known: true }, selectedAccount: address }),
    _aiResolveFrom: async () => address,
    _aiPanelFeeLimit: () => '400000000',
    _aiBalance: async () => '1000',
    _aiEstimateDeploymentEnergy: async () => ({ status: 'unavailable', reason: 'VM estimator is not applicable to this source-identity fixture.' }),
    _assertReviewModeAllowsChainWrite: () => {},
    _createAITransactionCancelState: () => ({}),
    _assertAITransactionActive: () => {},
    _assertExternalTransactionNetworkAllowed: async () => false,
    _deploymentExecutionContext: () => ({}),
    _isDeploymentContextCurrent: () => false,
    call: async (...input) => { metadata.push(input); return null }
  })
  tab.blockchain.deployContractAndLibraries = (selected, encodedArgs, _metadata, _contracts, callbacks) => {
    sends.push({ selected, encodedArgs })
    callbacks.finalCb(null, selected, address, { transactionHash: 'a'.repeat(64) })
  }
  return { tab, sends, metadata }
}

for (const artifact of artifacts) {
  test('D2/D3 real preflight and deployment preserve the selected source ' + artifact.file, async () => {
    const f = transactionFixture(); const input = { operation: 'deploy', contractName: 'Pool', sourceFile: artifact.file, args: [] }
    const report = await f.tab.aiPreflightTransaction(input)
    assert.equal(report.ready, true, report.summary)
    assert.equal(report.target.sourceFile, artifact.file)
    assert.equal(report.approvalSnapshot.target.sourceFile, artifact.file)
    const result = await f.tab.aiDeploy({ ...input, approvalSnapshot: report.approvalSnapshot, approvalDeadline: Date.now() + 60000 })
    assert.equal(result.ok, true, result.message)
    assert.equal(f.sends.length, 1)
    assert.equal(f.sends[0].selected.contract.file, artifact.file)
    assert.equal(f.sends[0].selected.bytecodeObject, artifact.object.evm.bytecode.object)
    assert.deepEqual(f.metadata[0], ['compilerMetadata', 'deployMetadataOf', 'Pool', artifact.file])
  })
}

for (const change of ['source', 'artifact', 'expired']) {
  test('D3 approval refuses ' + change + ' changes without a deployment call', async () => {
    // Identical ABI and bytecode deliberately make a source-only switch
    // distinguishable only if the real approval snapshot binds that source.
    const entries = [structuredClone(artifacts[0]), { ...structuredClone(artifacts[0]), file: 'v2/Pool.sol' }]
    const f = transactionFixture(entries); const input = { operation: 'deploy', contractName: 'Pool', sourceFile: 'v1/Pool.sol', args: [] }
    const report = await f.tab.aiPreflightTransaction(input)
    assert.equal(report.ready, true, report.summary)
    if (change === 'source') input.sourceFile = 'v2/Pool.sol'
    if (change === 'artifact') entries[0].object.evm.bytecode.object = artifacts[1].object.evm.bytecode.object
    const result = await f.tab.aiDeploy({ ...input, approvalSnapshot: report.approvalSnapshot, approvalDeadline: Date.now() + (change === 'expired' ? -1 : 60000) })
    assert.equal(result.ok, false); assert.equal(result.code, 'NOT_READY'); assert.equal(result.nothingSent, true)
    assert.equal(f.sends.length, 0)
    assert.match(result.message, change === 'expired' ? /expired/ : /changed after approval/)
  })
}

test('D1 an ambiguous preflight cannot dispatch, and an explicit source does not bypass constructor validation', async () => {
  const f = transactionFixture()
  const ambiguous = await f.tab.aiPreflightTransaction({ operation: 'deploy', contractName: 'Pool', args: [] })
  assert.equal(ambiguous.ready, false); assert.match(ambiguous.summary, /Several compiled files.*source_file/)
  const badArgs = await f.tab.aiPreflightTransaction({ operation: 'deploy', contractName: 'Pool', sourceFile: 'v1/Pool.sol', args: ['42'] })
  assert.equal(badArgs.ready, false); assert.match(badArgs.summary, /expects 0 argument/)
  assert.deepEqual(f.sends, [])
})

test('D1 an explicitly selected interface reports no bytecode, not missing compilation', async () => {
  const result = JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', sources: { 'Interface.sol': { content: 'pragma solidity ^0.8.0; interface Pool { function value() external view returns(uint); }' } }, settings: { outputSelection: { '*': { '*': ['abi', 'evm.bytecode', 'evm.deployedBytecode'] } } } })))
  const entry = { name: 'Pool', file: 'Interface.sol', object: result.contracts['Interface.sol'].Pool }
  const f = transactionFixture([entry, { ...entry, file: 'copy/Interface.sol' }])
  const report = await f.tab.aiPreflightTransaction({ operation: 'deploy', contractName: 'Pool', sourceFile: entry.file })
  assert.equal(report.ready, false); assert.match(report.summary, /no deployable bytecode/)
})

for (const sourceFile of ['', 0, {}, ['v1/Pool.sol']]) {
  test('D2 an invalid explicit source key cannot fall back to a unique match: ' + JSON.stringify(sourceFile), () => {
    assert.throws(() => fixture([artifacts[0]])._aiSelectedContract('Pool', sourceFile), /source_file/)
  })
}

const chatSource = fs.readFileSync(root + '/libs/remix-code-reader/src/components/Chat/index.js', 'utf8')
const chatAst = ts.createSourceFile('Chat.jsx', chatSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.JSX)
let executeTool
function visitChat (node) { if (ts.isPropertyDeclaration(node) && node.name.getText(chatAst) === '_executeAiTool') executeTool = node.initializer; ts.forEachChild(node, visitChat) }
visitChat(chatAst); assert.ok(executeTool)
async function chatProducer (name, input, tab, extra = {}) {
  const branch = executeTool.body.statements.find(node => ts.isIfStatement(node) && node.expression.getText(chatAst) === `name === '${name}'`)
  assert.ok(branch)
  const protocol = await import('../../../libs/remix-code-reader/src/services/aiTaskProtocol.js')
  const { getAITaskNetworkIssue } = await import('../../../libs/remix-code-reader/src/services/aiTaskEntries.js')
  const bindings = { ...protocol, ...require('../../../libs/remix-code-reader/src/services/aiFilePrivacy.js'), getAITaskNetworkIssue, uiMessage: value => value }
  const run = compileFunction('return async function(name,input){const {plugin}=this.props;' + branch.getText(chatAst) + '}', Object.keys(bindings))(...Object.values(bindings))
  const events = new Map(); const approvals = []
  const chat = {
    _isMounted: true,
    _captureAISourceDisclosure: (path, required) => require('../../../libs/remix-code-reader/src/services/aiSourceDisclosure.js').captureAISourceDisclosure(chat, path, required),
    _revealPlugin: async () => {},
    _safeWorkspacePath: value => value,
    _compilerEnvNote: () => '',
    _confirmToolAction: async proposal => { approvals.push(proposal); return true },
    _confirmMainnetChainWrite: async () => true,
    props: {
      plugin: {
        on: (plugin, event, callback) => events.set(event, callback),
        off: (plugin, event) => events.delete(event),
        call: async (plugin, method, ...args) => {
          if (method === 'captureFileDisclosureContext') return 'source-bound'
          if (method === 'readFile') return sources[args[0]]?.content
          if (method === 'exists') return true
          if (method === 'compile') return events.get('compilationFinished')(args[0], { target: args[0], sources }, 'synthetic-event-real-solc-output', output)
          assert.equal(plugin, 'udapp'); return tab[method](...args)
        }
      }
    },
    ...extra
  }
  return { result: await run.call(chat, name, input), approvals }
}

test('D2 actual tool schemas advertise optional exact source_file for preflight and deployment', async () => {
  const { AI_WORKSPACE_TOOLS } = await import('../../../libs/remix-code-reader/src/services/toolsApi.js')
  for (const name of ['preflight_transaction', 'deploy_contract', 'check_verification']) {
    const schema = AI_WORKSPACE_TOOLS.find(tool => tool.name === name).input_schema
    assert.equal(schema.properties.source_file.type, 'string')
    assert.match(schema.properties.source_file.description, /Exact compiler source key/)
    assert.ok(!schema.required.includes('source_file'), 'unique names remain usable without this field')
  }
})

for (const sourceFile of ['v1/Pool.sol', 'v2/Pool.sol']) {
  test('D2 actual Chat preflight/deploy bridges preserve source_file ' + sourceFile, async () => {
    const f = transactionFixture(); const input = { operation: 'deploy', contract_name: 'Pool', source_file: sourceFile }
    const preflight = await chatProducer('preflight_transaction', input, f.tab)
    assert.equal(preflight.result.ok, true, preflight.result.summary)
    const deployed = await chatProducer('deploy_contract', input, f.tab)
    assert.equal(deployed.result.ok, true, deployed.result.summary)
    assert.equal(deployed.approvals[0].preflightReport.target.sourceFile, sourceFile)
    assert.equal(f.sends[0].selected.contract.file, sourceFile)
  })
}

test('D4 both public tool producers expose duplicate source paths from actual compiled artifacts', async () => {
  for (const name of ['compile_contract', 'list_deployable_contracts']) {
    const { result } = await chatProducer(name, { path: 'Entry.sol' }, fixture())
    assert.equal(result.ok, true, result.summary)
    for (const artifact of artifacts) assert.ok(result.summary.includes(artifact.file), result.summary)
  }
})

test('D3 approval and API summaries disclose the selected source without translating or changing its bytes', async () => {
  const filename = require.resolve('../src/app/udapp/ai-preflight-copy.js')
  const loaded = new Module(filename, module); loaded.filename = filename; loaded.paths = module.paths
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText, filename)
  const { createI18n } = require('../../../libs/remix-ui/i18n/runtime')
  const { englishMessage } = require('../../../libs/remix-ui/i18n/messages')
  const report = { target: { sourceFile: 'contracts/中文/Pool.sol' } }; const before = JSON.stringify(report)
  const descriptor = loaded.exports.formatAIPreflightMessage(report)
  const api = (await intelligence).formatAIPreflightSummary(report)
  assert.equal(englishMessage(descriptor), api)
  for (const [locale, label] of [['en', 'Source file'], ['zh-CN', '源文件'], ['zh-TW', '原始檔案']]) {
    const catalogs = locale === 'en' ? {} : { [locale]: require('../../../libs/remix-ui/i18n/locales/' + locale + '.json') }
    const i18n = createI18n({}, catalogs); i18n.setLocale(locale)
    assert.ok(i18n.t(descriptor).includes(label + ': ' + report.target.sourceFile))
  }
  assert.equal(JSON.stringify(report), before)
})

for (const [environment, label] of [['vm', 'JavaScript VM (Tron)'], ['injected', 'Injected wallet'], ['http', 'http'], [undefined, 'undefined']]) {
  test('D4 account and deployment lists preserve their shared provider label: ' + label, async () => {
    const tab = fixture(); tab.blockchain.getProvider = () => environment
    tab.aiListAccounts = async () => ({ ok: true, environment, accounts: [{ address, balanceTrx: '1000' }] })
    for (const name of ['list_accounts', 'list_deployable_contracts']) {
      const { result } = await chatProducer(name, {}, tab)
      assert.equal(result.ok, true)
      assert.ok(result.summary.includes('(env: ' + label + ')'), result.summary)
    }
  })
}
