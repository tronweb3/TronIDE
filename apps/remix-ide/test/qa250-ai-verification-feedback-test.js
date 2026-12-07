/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')
const solc = require('solc')
const { JSDOM } = require(require.resolve('jsdom', { paths: [path.dirname(require.resolve('nightwatch/package.json'))] }))
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://qa78.invalid/' })
for (const key of ['window', 'document', 'Element', 'Node', 'HTMLElement']) global[key] = dom.window[key]
const filename = path.resolve(__dirname, '../src/app/tabs/contract-verification-tab.js')
const loaded = new Module(filename, module); loaded.filename = filename; loaded.paths = Module._nodeModulePaths(path.dirname(filename))
const normal = loaded.require.bind(loaded)
loaded.require = name => name === '@remixproject/engine-web' ? { ViewPlugin: class {} } : name === '../../global/registry' ? { get: () => null } : normal(name)
loaded._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText, filename)
const { ContractVerificationTab } = loaded.exports
const ADDRESS = 'TEwY6oE1BFCg3JsdTVoRrxx4gVLQgZxUHG'
const MAIN = 'pragma solidity ^0.8.0; contract Probe { function value() external pure returns(uint) { return 78; } }'
const source = { sources: { 'A.sol': { content: MAIN }, 'B.sol': { content: MAIN } } }
const output = JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', sources: source.sources, settings: { outputSelection: { '*': { '*': ['*'], '': ['ast'] } } } })))
assert.deepEqual((output.errors || []).filter(e => e.severity === 'error'), [])
function fixture (render = true) {
  window.localStorage.clear(); document.body.replaceChildren()
  const tab = new ContractVerificationTab()
  const compilation = { source, asts: output.sources, contracts: output.contracts, contract: output.contracts['A.sol'].Probe, contractName: 'Probe', fileName: 'A.sol', compilerVersion: solc.version(), deployable: true, selection: tab.contractChoiceId('A.sol', 'Probe') }
  compilation.choices = tab.getCompilationChoices(output.contracts)
  tab.getLatestCompilation = () => compilation
  tab._workspaceName = 'qa78'; tab.state.workspaceReady = true; tab.state.network = 'nile'; tab.state.contractAddress = ADDRESS
  tab.call = async (_, method, key) => { assert.equal(method, 'readFile'); return source.sources[key].content }
  tab.readOnChainRuntime = async () => ({ bytecode: compilation.contract.evm.deployedBytecode.object, source: 'synthetic' })
  if (render) document.body.appendChild(tab.render())
  return { tab, compilation }
}
const chat = fs.readFileSync(path.resolve(__dirname, '../../../libs/remix-code-reader/src/components/Chat/index.js'), 'utf8')
const start = chat.indexOf("    if (name === 'check_verification') {", chat.indexOf('  _executeAiTool ='))
const end = chat.indexOf("    if (name === '", start + 8)
assert.ok(start > 0 && end > start)
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
const execute = new AsyncFunction('name', 'input', 'createToolErrorResult', 'AI_TOOL_ERROR_CODE', 'const { plugin } = this.props;\n' + chat.slice(start, end))
async function producer (input, call) {
  const protocol = await import('../../../libs/remix-code-reader/src/services/aiTaskProtocol.js')
  const adapter = await import('../../../libs/remix-code-reader/src/services/aiToolExecutionResult.js')
  const raw = await execute.call({ props: { plugin: { call: async (plugin, method, args) => { assert.equal(plugin, 'contractVerification'); assert.equal(method, 'aiCheckVerification'); return call(args) } } } }, 'check_verification', { address: ADDRESS, network: 'nile', ...input }, protocol.createToolErrorResult, protocol.AI_TOOL_ERROR_CODE)
  return adapter.canonicalizeAIToolExecutionResult('check_verification', raw)
}
for (const mode of ['exact', 'mismatch', 'node error']) {
  test('QA250 #78 current ' + mode + ' immediately refreshes already-rendered persisted history', async () => {
    const { tab } = fixture()
    if (mode !== 'exact') tab.readOnChainRuntime = async () => { if (mode === 'node error') throw new Error('QA transport refused'); return { bytecode: '60006000', source: 'synthetic' } }
    const result = await tab.aiCheckVerification({ address: ADDRESS, network: 'nile' })
    const status = mode === 'exact' ? 'verified' : mode === 'mismatch' ? 'failed' : 'unknown'
    assert.equal(tab.getVerificationHistory()[0].status, status)
    assert.equal(tab.el.querySelector('[data-id="contractVerificationTaskHistoryEntry"]')?.getAttribute('data-status'), status)
    assert.equal(result.verified === true, mode === 'exact')
  })
}
test('QA250 #78 lookup misses remain failed through real tab, Chat producer and canonical result without RPC or history', async () => {
  const { tab } = fixture(); let reads = 0
  tab.readOnChainRuntime = async () => { reads++; assert.fail('lookup failure must not read chain') }
  for (const target of [{ contract_name: 'Missing' }, { source_file: 'Missing.sol' }, { contract_name: 'Probe' }]) {
    const result = await producer(target, opts => tab.aiCheckVerification(opts))
    assert.equal(result.ok, false); assert.match(result.summary, /compiled contract matches/)
  }
  assert.equal(reads, 0); assert.deepEqual(tab.getVerificationHistory(), [])
})
test('QA250 #78 explicit plugin failure remains failed independently of message wording', async () => {
  for (const response of [{ ok: false, message: 'No compiled contract matches contract_name and source_file.' }, { ok: false, message: 'More than one compiled contract matches. Provide contract_name and source_file.' }, { ok: false, message: 'A neutral diagnostic without error keywords' }, { ok: false, code: 'STALE_CONTEXT', message: 'Verification finished after the source changed.' }, null]) {
    const result = await producer({}, async () => response)
    assert.equal(result.ok, false)
  }
})
test('QA250 #78 a valid explicit artifact stays successful without changing panel selection', async () => {
  const { tab, compilation } = fixture(false)
  const result = await producer({ contract_name: 'Probe', source_file: 'B.sol' }, opts => tab.aiCheckVerification(opts))
  // B.sol has different metadata; comparison is completed, not a lookup error.
  assert.equal(result.ok, true); assert.match(result.summary, /metadata differs/)
  assert.equal(tab.getLatestCompilation(), compilation); assert.equal(tab.getVerificationHistory()[0].sourceFile, 'B.sol')
  assert.equal(tab.el, null)
})
test('QA251 #30 explicit missing contract name cannot fall back to the only contract in an existing source file', async () => {
  const { tab } = fixture(false); let reads = 0
  tab.readOnChainRuntime = async () => { reads++; return { bytecode: output.contracts['A.sol'].Probe.evm.deployedBytecode.object, source: 'synthetic' } }
  const result = await producer({ contract_name: 'Missing', source_file: 'B.sol' }, opts => tab.aiCheckVerification(opts))
  assert.equal(reads, 0, 'a named artifact miss never reads the chain or silently selects another contract')
  assert.equal(result.ok, false); assert.deepEqual(tab.getVerificationHistory(), [])
})
test('QA251 #30 matching explicit name and file keep successful verification behavior', async () => {
  const { tab } = fixture(false)
  const result = await producer({ contract_name: 'Probe', source_file: 'B.sol' }, opts => tab.aiCheckVerification(opts))
  assert.equal(result.ok, true); assert.equal(tab.getVerificationHistory()[0].sourceFile, 'B.sol')
})
for (const changed of ['network', 'address', 'source artifact']) {
  test('QA250 #78 late comparison does not write history or refresh a changed ' + changed, async () => {
    const { tab } = fixture(); let release; let entered
    const started = new Promise(resolve => { entered = resolve })
    tab.readOnChainRuntime = async () => { entered(); return new Promise(resolve => { release = resolve }) }
    const pending = tab.aiCheckVerification({ address: ADDRESS, network: 'nile' }); await started
    if (changed === 'network') tab.setNetwork('shasta')
    else if (changed === 'address') tab.setContractAddress('')
    else tab.getLatestCompilation = () => null
    let updates = 0; tab.update = () => { updates++ }
    release({ bytecode: output.contracts['A.sol'].Probe.evm.deployedBytecode.object, source: 'synthetic' })
    const result = await pending; assert.equal(result.ok, false)
    assert.deepEqual(tab.getVerificationHistory(), []); assert.equal(updates, 0)
  })
}
test('QA250 #78 history write failure refreshes warning without discarding comparison evidence', async () => {
  const { tab } = fixture(); const original = window.Storage.prototype.setItem
  window.Storage.prototype.setItem = function (key, value) { if (key === 'tronide.contractVerification.tasks.v1') throw new Error('QA storage full'); return original.call(this, key, value) }
  try {
    const result = await tab.aiCheckVerification({ address: ADDRESS, network: 'nile' }); assert.equal(result.verified, true)
    assert.ok(tab.el.querySelector('[data-id="contractVerificationHistoryWarning"]'))
    assert.deepEqual(tab.getVerificationHistory(), [])
  } finally { window.Storage.prototype.setItem = original }
})
