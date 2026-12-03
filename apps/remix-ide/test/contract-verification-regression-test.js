/* Copyright © 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const Module = require('module')
const ts = require('typescript')
const crypto = require('node:crypto')
const solc = require('solc')
const { flattenSolidity } = require('../src/app/lib/solidity-flattener')
const { JSDOM } = require(require.resolve('jsdom', { paths: [path.dirname(require.resolve('nightwatch/package.json'))] }))
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://qa.invalid/' })
for (const key of ['window', 'document', 'Element', 'Node', 'HTMLElement']) global[key] = dom.window[key]
const { englishMessage } = require('../../../libs/remix-ui/i18n/messages')
const history = require('../src/app/lib/tron-verification-history')
const registry = { get: () => null }
const filename = path.resolve(__dirname, '../src/app/tabs/contract-verification-tab.js')
const loaded = new Module(filename, module)
loaded.filename = filename
loaded.paths = Module._nodeModulePaths(path.dirname(filename))
const normalRequire = loaded.require.bind(loaded)
loaded.require = name => name === '@remixproject/engine-web' ? { ViewPlugin: class {} } : name === '../../global/registry' ? registry : normalRequire(name)
loaded._compile(ts.transpileModule(fs.readFileSync(process.env.TRONIDE_QA_CV_SOURCE || filename, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText, filename)
const { ContractVerificationTab } = loaded.exports
const ADDRESS = 'TEwY6oE1BFCg3JsdTVoRrxx4gVLQgZxUHG'
const MAIN = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.6; contract Probe { function value() external pure returns(uint256) { return 11; } }'
function compile (sources) {
  const output = JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', sources, settings: { optimizer: { enabled: false, runs: 200 }, outputSelection: { '*': { '*': ['*'], '': ['ast'] } } } })))
  assert.deepEqual((output.errors || []).filter(e => e.severity === 'error'), [])
  return output
}
function fixture (sources = { 'Probe.sol': { content: MAIN } }, entry = 'Probe.sol', name = 'Probe') {
  const output = compile(sources)
  const tab = new ContractVerificationTab()
  const compilation = { source: { sources }, asts: output.sources, contracts: output.contracts, contract: output.contracts[entry][name], contractName: name, fileName: entry, compilerVersion: solc.version(), deployable: true, selection: tab.contractChoiceId(entry, name) }
  const current = structuredClone(sources)
  tab.getLatestCompilation = () => compilation
  tab._workspaceName = 'qa'
  tab.state.workspaceReady = true
  tab.state.network = 'nile'
  tab.state.contractAddress = ADDRESS
  tab.call = async (_, method, key) => { if (method === 'readFile' && current[key]) return current[key].content; throw new Error('File not found') }
  return { tab, compilation, current, sources }
}
function flatten (sources, entry) {
  const output = compile(sources)
  return flattenSolidity({ sources, asts: output.sources, entry, resolveImport: (_, spec) => spec.replace(/^\.\//, '') })
}

test('checklist navigation expands and focuses the existing checklist, while ordinary opening stays collapsed', async () => {
  const f = fixture()
  f.compilation.choices = []
  const previous = window.requestAnimationFrame
  window.requestAnimationFrame = cb => { cb(); return 0 }
  try {
    f.tab._active = true
    document.body.appendChild(f.tab.render())
    const checklist = () => f.tab.el.querySelector('[data-id="contractVerificationPackageChecklist"]').closest('details')
    assert.equal(checklist().open, false)
    await f.tab.showChecklist()
    assert.equal(checklist().open, true)
    assert.equal(document.activeElement, checklist().querySelector('summary'))
    f.tab.update()
    assert.equal(checklist().open, true)
    checklist().open = false
    checklist().dispatchEvent(new window.Event('toggle'))
    f.tab.update()
    assert.equal(checklist().open, false, 'manual collapse remains respected')
  } finally { f.tab.el?.remove(); window.requestAnimationFrame = previous }
})

test('flatten rejects file-scoped using across imports and keeps contract-local using compilable', () => {
  const sources = {
    'A.sol': { content: 'pragma solidity ^0.8.0; library L1 { function bump(uint x) internal pure returns(uint){return x+1;} } using L1 for uint; contract A { function one(uint x) external pure returns(uint){return x.bump();} }' },
    'B.sol': { content: 'pragma solidity ^0.8.0; import "./A.sol"; library L2 { function bump(uint x) internal pure returns(uint){return x+2;} } using L2 for uint; contract B { function two(uint x) external pure returns(uint){return x.bump();} }' }
  }
  compile(sources)
  assert.throws(() => flatten(sources, 'B.sol'), /file-scoped using.*Download JSON/)
  assert.throws(() => flattenSolidity({ sources, entry: 'B.sol', resolveImport: (_, spec) => spec.slice(2) }), /file-scoped using.*Download JSON/)
  assert.ok(compile({ 'Flat.sol': { content: flatten({ 'A.sol': sources['A.sol'] }, 'A.sol').content } }).contracts['Flat.sol'].A)
  const local = Object.fromEntries(Object.entries(sources).map(([path, file]) => [path, { content: file.content.replace(/using (L[12]) for uint; contract ([AB]) \{/, 'contract $2 { using $1 for uint;') }]))
  assert.ok(compile({ 'Flat.sol': { content: flatten(local, 'B.sol').content } }).contracts['Flat.sol'].B)
})

test('flatten resolves escaped import literals through compiler source ranges', () => {
  for (const [directive, parent] of [
    ['import "./\\x41.sol";', 'A'],
    ['import { A as AliasA } from "./\\u0041.sol";', 'AliasA'],
    ['import "./A.sol";', 'A']
  ]) {
    const sources = {
      'A.sol': { content: 'pragma solidity ^0.8.0; contract A {}' },
      'B.sol': { content: '// 中文 before import: byte offsets differ\npragma solidity ^0.8.0; ' + directive + ' contract B is ' + parent + ' {}' }
    }
    const result = flatten(sources, 'B.sol')
    assert.ok(compile({ 'Flat.sol': { content: result.content } }).contracts['Flat.sol'].B)
    assert.equal((result.content.match(/contract A/g) || []).length, 1)
  }
})

test('CV-01 blocks stale root/dependency sources, unsaved edits and a delayed response; recompilation restores exports', async () => {
  const f = fixture()
  assert.ok(await f.tab.createVerificationPackage())
  f.current['Probe.sol'].content = MAIN.replace('return 11', 'return 99')
  await assert.rejects(f.tab.createVerificationPackage(), /Source changed/)
  assert.equal(f.tab.state.packageText, '')
  assert.equal(f.tab.state.sourceStale, true)
  let rpcCalls = 0
  f.tab.verifyCompilationAgainstChain = async () => { rpcCalls++; return { ok: true, verified: true, found: true } }
  await f.tab.checkStatus()
  assert.equal(rpcCalls, 0, 'stale source cannot query/claim a match')
  f.current['Probe.sol'].content = MAIN
  f.tab.state.compileNeedsSuccess = false
  assert.ok(await f.tab.createVerificationPackage())
  f.tab.verifyCompilationAgainstChain = async () => {
    f.current['Probe.sol'].content = MAIN + '\n// changed while checking'
    return { ok: true, verified: true, found: true, address: ADDRESS, networkId: 'nile' }
  }
  await f.tab.checkStatus()
  assert.match(englishMessage(f.tab.state.status), /Source changed/)
  assert.equal(f.tab._verificationEvidence, null)

  const dep = fixture({ 'Probe.sol': { content: MAIN.replace('contract Probe', 'import "./Lib.sol"; contract Probe') }, 'Lib.sol': { content: 'pragma solidity ^0.8.6; library Lib {}' } })
  dep.current['Lib.sol'].content += '\n// edited import'
  await assert.rejects(dep.tab.createVerificationPackage(), /Source changed/)
  const fresh = fixture()
  registry.get = key => key === 'editor' ? { api: { sessions: { 'browser/Probe.sol': {} }, get: () => MAIN + '// unsaved' } } : null
  fresh.tab._onSourceEdited()
  assert.equal(fresh.tab.state.sourceStale, true)
  registry.get = () => null
})

test('CV-02 exported Standard JSON recompiles with ABI, metadata and identical runtime', async () => {
  const { tab, compilation } = fixture()
  const pkg = JSON.parse(await tab.createVerificationPackage())
  assert.equal(pkg.standardJsonInput.settings.compilationTarget, undefined)
  const output = JSON.parse(solc.compile(JSON.stringify(pkg.standardJsonInput)))
  assert.deepEqual((output.errors || []).filter(e => e.severity === 'error'), [])
  assert.deepEqual(output.contracts['Probe.sol'].Probe.abi, compilation.contract.abi)
  assert.equal(output.contracts['Probe.sol'].Probe.evm.deployedBytecode.object, compilation.contract.evm.deployedBytecode.object)
})

test('CV-03 removes directive spans, not same-line declarations or multiline import suffixes', () => {
  const sources = {
    'Lib.sol': { content: 'pragma solidity ^0.8.6; library Lib { function v() internal pure returns(uint){return 1;} }' },
    'Inline.sol': { content: 'pragma solidity ^0.8.6; import {\n Lib\n} from "./Lib.sol"; contract Inline { function v() external pure returns(uint){return Lib.v();} }' }
  }
  const result = flatten(sources, 'Inline.sol')
  assert.match(result.content, /contract Inline/)
  assert.match(result.content, /library Lib/)
  assert.ok(compile({ 'Flat.sol': { content: result.content } }).contracts['Flat.sol'].Inline)
})

test('CV-04 compiler-resolved named/namespace aliases preserve semantics and Unicode offsets', () => {
  for (const imported of ['import {MathLib as AliasLib} from "./Lib.sol";', 'import * as NS from "./Lib.sol";', 'import "./Lib.sol" as NS;']) {
    const alias = imported.includes('AliasLib') ? 'AliasLib' : 'NS.MathLib'
    const sources = {
      'Lib.sol': { content: '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.6; library MathLib { struct Item {uint n;} function increment(uint n) internal pure returns(uint){return n+1;} }' },
      'Alias.sol': { content: `// SPDX-License-Identifier: MIT\npragma solidity ^0.8.6; ${imported}\n// 中文 😀\ncontract AliasProbe { function value(uint n) external pure returns(uint){ ${alias}.Item memory item = ${alias}.Item(n); return ${alias}.increment(item.n); } function shadow(uint MathLib) external pure returns(uint){return MathLib;} }` }
    }
    const result = flatten(sources, 'Alias.sol')
    assert.match(result.content, /return MathLib\.increment/)
    assert.match(result.content, /return MathLib;/, 'shadowing parameter must not be rewritten')
    const output = compile({ 'Flat.sol': { content: result.content } })
    assert.equal(output.contracts['Flat.sol'].AliasProbe.abi.length, 2)
  }
})

test('CV-05 license/import markers in escaped strings are untouched', () => {
  const source = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.6; contract Literal { function text() external pure returns(string memory){return "// SPDX-License-Identifier: EXAMPLE";} function other() external pure returns(string memory){return "import \\\"./Fake.sol\\\"; /* SPDX-License-Identifier: STRING */";} }'
  const result = flatten({ 'Literal.sol': { content: source } }, 'Literal.sol')
  assert.ok(result.content.includes('return "// SPDX-License-Identifier: EXAMPLE";'))
  compile({ 'Flat.sol': { content: result.content } })
})

test('CV-06 preserves full SPDX expressions, provenance and copyright without inventing a mixed license', () => {
  const sources = {
    'Lib.sol': { content: '/* Copyright 2026 Example\n SPDX-License-Identifier: Apache-2.0 */\npragma solidity ^0.8.6; library Lib {}' },
    'Mixed.sol': { content: '// SPDX-License-Identifier: MIT OR GPL-3.0-only\npragma solidity ^0.8.6; import "./Lib.sol"; contract Mixed {}' }
  }
  const result = flatten(sources, 'Mixed.sol')
  assert.equal(result.mixedLicenses, true)
  assert.match(result.content, /Original license: Apache-2.0/)
  assert.match(result.content, /Original license: MIT OR GPL-3.0-only/)
  assert.match(result.content, /Copyright 2026 Example/)
  assert.doesNotMatch(result.content, /SPDX-License-Identifier:/)
  compile({ 'Flat.sol': { content: result.content } })
})

test('ambiguous flattening fails closed instead of producing silently incorrect scopes', () => {
  const sources = {
    'A.sol': { content: 'pragma solidity ^0.8.6; library Lib {}' },
    'B.sol': { content: 'pragma solidity ^0.8.6; library Lib {}' },
    'Main.sol': { content: 'pragma solidity ^0.8.6; import {Lib as A} from "./A.sol"; import {Lib as B} from "./B.sol"; contract Main {}' }
  }
  assert.throws(() => flatten(sources, 'Main.sol'), /duplicate name.*Download JSON/)
})

test('CV-07 package preview/copy never reset verified/failed history or checked time', async () => {
  window.localStorage.clear()
  for (const verified of [true, false]) {
    const { tab, compilation } = fixture()
    tab.recordVerificationResult({ ok: true, found: verified, verified, address: ADDRESS, networkId: 'nile', onChainBytecode: verified ? '6000' : '' }, { sourceFingerprint: tab.getCompilationFingerprint(compilation) })
    const before = JSON.stringify(history.listTronVerificationHistory())
    for (let i = 0; i < 3; i++) tab.setPackageReference(await tab.createVerificationPackage())
    assert.equal(JSON.stringify(history.listTronVerificationHistory()), before)
  }
})

test('CV-08 packages bind actual chain evidence to address, network and build, explicitly distinguish not checked', async () => {
  const { tab, compilation } = fixture()
  assert.equal(JSON.parse(await tab.createVerificationPackage()).verificationEvidence.status, 'not-checked')
  const onChainBytecode = compilation.contract.evm.deployedBytecode.object
  tab.recordVerificationResult({ ok: true, found: true, verified: true, address: ADDRESS, networkId: 'nile', matchMode: 'exact', onChainBytecode, endpoint: 'https://nile.trongrid.io/jsonrpc' }, { sourceFingerprint: tab.getCompilationFingerprint(compilation) })
  const e = JSON.parse(await tab.createVerificationPackage()).verificationEvidence
  assert.equal(e.status, 'verified')
  assert.equal(e.onChainRuntimeBytecode, onChainBytecode)
  assert.equal(e.onChainRuntimeSha256, crypto.createHash('sha256').update(Buffer.from(onChainBytecode, 'hex')).digest('hex'))
  assert.equal(e.blockTag, 'latest')
  assert.equal(e.blockNumber, null, 'must not invent block provenance')
  assert.ok(Date.parse(e.checkedAt))
  tab.setNetwork('shasta')
  assert.equal(JSON.parse(await tab.createVerificationPackage()).verificationEvidence.status, 'not-checked')
  tab.setNetwork('nile')
  assert.equal(JSON.parse(await tab.createVerificationPackage()).verificationEvidence.status, 'not-checked')
})

test('CV-09/10 readable expandable history and consistent invalid/empty address guards', () => {
  const { tab, compilation } = fixture()
  compilation.choices = [{ id: compilation.selection, ...compilation }]
  tab.getVerificationHistory = () => [{ address: ADDRESS, contractName: 'Probe', network: 'nile', status: 'verified', updatedAt: 42, compilerVersion: '0.8.20', sourceFingerprint: 'build-one', sourceFile: 'Probe.sol' }]
  for (const address of ['', 'not-an-address', ADDRESS]) {
    tab.state.contractAddress = address
    const view = tab.renderComponent()
    for (const id of ['contractVerificationCheckStatus', 'contractVerificationGeneratePackage', 'contractVerificationCopyPackage', 'contractVerificationDownloadPackage']) assert.equal(view.querySelector(`[data-id="${id}"]`).disabled, address !== ADDRESS)
    const row = view.querySelector('[data-id="contractVerificationTaskHistoryEntry"]')
    assert.match(row.querySelector('summary').textContent, /TEwY6o…gZxUHG/)
    assert.match(row.querySelector('details').textContent, /build-one/)
  }
})

test('verification history exposes older records, resets filters and localizes destructive confirmation', () => {
  window.localStorage.clear()
  const { tab, compilation } = fixture()
  compilation.choices = [{ id: compilation.selection, ...compilation }]
  for (let index = 0; index < 17; index++) {
    history.upsertTronVerificationHistory(history.createTronVerificationHistoryEntry({ address: ADDRESS, network: 'nile', workspace: index < 10 ? 'qa' : 'other', sourceFingerprint: `build-${index}`, status: 'verified', updatedAt: index + 1 }))
  }
  let view
  tab.update = () => { view = tab.renderComponent(); document.body.replaceChildren(view) }
  const rows = () => view.querySelectorAll('[data-id="contractVerificationTaskHistoryEntry"]')
  const older = () => view.querySelector('[data-id="contractVerificationShowOlder"]')
  tab.update()
  assert.equal(rows().length, 8)
  assert.match(older().textContent, /8\/17/)
  older().click(); assert.equal(rows().length, 16)
  older().click(); assert.equal(rows().length, 17); assert.equal(older(), null)
  view.querySelector('[data-id="contractVerificationHistoryWorkspaceFilter"]').click()
  assert.equal(rows().length, 8); assert.match(older().textContent, /8\/10/)
  older().click(); assert.equal(rows().length, 10); assert.equal(older(), null)
  tab.applyWorkspaceContext('other'); tab.update()
  assert.equal(rows().length, 7)
  const i18n = require('../../../libs/remix-ui/i18n')
  const originalConfirm = window.confirm
  try {
    for (const locale of ['zh-CN', 'zh-TW']) {
      i18n.setLocale(locale)
      let prompt
      window.confirm = message => { prompt = message; return false }
      assert.equal(tab.clearVerificationHistory(), false)
      assert.match(prompt, /清[空除]/)
      assert.doesNotMatch(prompt, /Clear local/)
      assert.equal(history.listTronVerificationHistory({ limit: 50 }).length, 17)
    }
    window.confirm = () => true
    assert.equal(tab.clearVerificationHistory(), true)
    assert.equal(view.querySelector('[data-id="contractVerificationTaskHistory"]'), null)
  } finally { window.confirm = originalConfirm; i18n.setLocale('en') }
})


test('CV-01 Compile current flushes the editor before binding the persisted compiler input', async () => {
  const { tab } = fixture()
  tab._active = true
  const calls = []
  tab.call = async (_, method) => {
    calls.push(method)
    if (method === 'getCurrentFile') return 'Probe.sol'
    if (method === 'getCurrentWorkspace') return { name: 'qa' }
    if (method === 'readFile') return MAIN
    if (method === 'isActive') return true
    return true
  }
  await tab.compileCurrentFile()
  assert.ok(calls.indexOf('saveCurrentFileChecked') < calls.indexOf('readFile'))
  assert.ok(calls.indexOf('readFile') < calls.indexOf('compile'))
  assert.equal(tab._compileSourceHash, tab.hashText(MAIN))
  tab.clearCompileTimeout()
})

test('CV-01 cached dependency aliases compare the live editor buffer, not just the saved URL', () => {
  const { tab, compilation } = fixture()
  compilation.source.sources = { 'https://example.invalid/Probe.sol': { content: MAIN } }
  registry.get = key => key === 'editor'
    ? { api: { sessions: { '.deps/https/example.invalid/Probe.sol': {} }, get: () => MAIN + '// edit' } }
    : key === 'filemanager' ? { api: { fileProviderOf: () => ({ getPathFromUrl: () => '.deps/https/example.invalid/Probe.sol' }) } } : null
  assert.equal(tab.hasEditedSources(compilation), true)
  registry.get = () => null
})

test('flatten refuses per-file ABI coder conflicts while Standard JSON stays usable', async () => {
  const sources = {
    'A.sol': { content: 'pragma solidity ^0.8.0; pragma abicoder v1; contract A {}' },
    'B.sol': { content: 'pragma solidity ^0.8.0; pragma abicoder v2; import "./A.sol"; contract B is A {}' }
  }
  const h = fixture(sources, 'B.sol', 'B')
  await assert.rejects(h.tab.flattenSources(), /different ABI coder settings.*Download JSON/)
  const json = await h.tab.createVerificationPackage()
  assert.ok(json)
  const parsed = JSON.parse(json)
  const input = parsed.standardJsonInput
  assert.deepEqual(Object.keys(input.sources).sort(), ['A.sol', 'B.sol'], 'JSON preserves the multi-file compilation path')
  assert.ok(compile(input.sources).contracts['B.sol'].B)
  const implicit = structuredClone(sources)
  implicit['B.sol'].content = implicit['B.sol'].content.replace('pragma abicoder v2;', '')
  await assert.rejects(fixture(implicit, 'B.sol', 'B').tab.flattenSources(), /different ABI coder/)
  const same = structuredClone(sources)
  same['A.sol'].content = same['A.sol'].content.replace('abicoder v1', 'experimental ABIEncoderV2')
  const output = await fixture(same, 'B.sol', 'B').tab.flattenSources()
  assert.ok(compile({ 'Flat.sol': { content: output.content } }).contracts['Flat.sol'].B)
})


test('flatten preserves compiler-resolved NatSpec aliases without rewriting prose or strings', () => {
  for (const [directive, base, doc] of [
    ['import { A as Alias } from "./A.sol";', 'Alias', 'Alias'],
    ['import { A, A as Alias } from "./A.sol";', 'A', 'Alias'],
    ['import * as NS from "./A.sol";', 'NS.A', 'NS.A']
  ]) {
    const result = flatten({
      'A.sol': { content: 'pragma solidity ^0.8.0; contract A { /// Return one.\n function f() public virtual returns(uint){return 1;} }' },
      'B.sol': { content: '// 中文 source offsets\npragma solidity ^0.8.0; ' + directive + ' contract B is ' + base + ' { /// @inheritdoc ' + doc + '\n function f() public override returns(uint){return 2;} string public note = "@inheritdoc Alias"; }' }
    }, 'B.sol')
    assert.ok(compile({ 'Flat.sol': { content: result.content } }).contracts['Flat.sol'].B)
    assert.match(result.content, /\/\/\/ @inheritdoc A\s/)
    assert.match(result.content, /"@inheritdoc Alias"/)
  }
})


test('flatten follows imports after CR-only line comments and emits a consumable file', () => {
  const sources = {
    'A.sol': { content: '// SPDX-License-Identifier: MIT\rpragma solidity ^0.8.0;\rcontract A {}' },
    'B.sol': { content: '// SPDX-License-Identifier: MIT\rpragma solidity ^0.8.0;\rimport "./A.sol";\rcontract B is A {}' }
  }
  const result = flatten(sources, 'B.sol')
  assert.ok(compile({ 'Flat.sol': { content: result.content } }).contracts['Flat.sol'].B)
  assert.doesNotMatch(result.content, /import "\.\/A.sol"/)
})

test('verification history read failures never overwrite stored records with a new empty journal', () => {
  const originalGet = window.Storage.prototype.getItem
  window.localStorage.setItem(history.STORAGE_KEY, JSON.stringify([{ key: 'prior', status: 'verified' }]))
  window.Storage.prototype.getItem = function (key) { if (key === history.STORAGE_KEY) throw new Error('temporarily unreadable'); return originalGet.call(this, key) }
  try {
    assert.equal(history.upsertTronVerificationHistory(history.createTronVerificationHistoryEntry({ address: ADDRESS, network: 'nile' })), false)
  } finally { window.Storage.prototype.getItem = originalGet }
  assert.equal(JSON.parse(window.localStorage.getItem(history.STORAGE_KEY))[0].key, 'prior')
})

test('verification history persistence failures have visible feedback without discarding the verification result', () => {
  const f = fixture(); f.compilation.choices = []; const originalSet = window.Storage.prototype.setItem
  window.Storage.prototype.setItem = function () { throw new Error('quota exceeded') }
  try {
    f.tab._recordVerificationHistory({ status: 'verified' })
    const root = f.tab.render()
    assert.match(root.querySelector('[data-id="contractVerificationHistoryWarning"]')?.textContent || '', /history.*unavailable|history.*saved/i)
  } finally { window.Storage.prototype.setItem = originalSet }
})


test('QA205 metadata-only differences have an honest non-verified classification and user message', () => {
  const { verifyRuntimeBytecode } = require('../src/app/lib/tron-contract-verifier')
  const { tab, compilation } = fixture()
  const variants = [compile({ 'contracts/Probe.sol': { content: MAIN } }).contracts['contracts/Probe.sol'].Probe, compile({ 'Probe.sol': { content: MAIN + '\n// ordinary comment' } }).contracts['Probe.sol'].Probe]
  for (const variant of variants) {
    const result = verifyRuntimeBytecode({ contract: compilation.contract, onChainBytecode: variant.evm.deployedBytecode.object, network: 'nile', address: ADDRESS })
    assert.equal(result.verified, false)
    assert.equal(result.matchMode, 'metadata-only')
    assert.match(tab.verificationMessage(result), /executable.*matches.*metadata differs/i)
    assert.doesNotMatch(tab.verificationMessage(result), /Source mismatch/)
  }
})

test('QA205 malformed and arbitrary trailers never become metadata-only diagnostics', () => {
  const { compareBytecode } = require('../src/app/lib/tron-contract-verifier')
  const fake = ['aa0001', 'a164736f6c63430008010008', 'a264736f6c634300080164736f6c63430008020014', 'a163626164430008010009', 'a164736f6c6343000801ff000a']
  for (const suffix of fake) {
    const result = compareBytecode('60016002' + suffix, '60016002a164736f6c6343000802000a')
    assert.equal(result.matched, false)
    assert.notEqual(result.matchMode, 'metadata-only', suffix)
  }
})

test('QA205 returned: factory child metadata is diagnosed without claiming source or executable verification', () => {
  const { compareBytecode, verifyRuntimeBytecode } = require('../src/app/lib/tron-contract-verifier')
  const factory = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.6; contract Child { function value() external pure returns(uint) { return 11; } } contract Factory { function make() external returns(address) { return address(new Child()); } }'
  const { tab, compilation } = fixture({ 'Factory.sol': { content: factory } }, 'Factory.sol', 'Factory')
  const original = compilation.contract.evm.deployedBytecode.object
  const changed = compile({ 'Factory.sol': { content: factory + '\n// changed comment' } }).contracts['Factory.sol'].Factory.evm.deployedBytecode.object
  const result = verifyRuntimeBytecode({ contract: compilation.contract, onChainBytecode: changed, network: 'nile', address: ADDRESS })
  assert.equal(result.verified, false)
  assert.equal(result.matchMode, 'embedded-metadata')
  assert.match(tab.verificationMessage(result), /not proof of executable equality/)
  assert.equal(tab.recordVerificationResult(result), history.VERIFICATION_STATUS.METADATA)
  assert.equal(tab.getVerificationHistory()[0].status, 'metadata-differs')
  assert.equal(compareBytecode(original, original).matched, true)
  assert.equal(compareBytecode(original, original).matchMode, 'exact')
  const different = compile({ 'Factory.sol': { content: factory.replace('return 11', 'return 12') } }).contracts['Factory.sol'].Factory.evm.deployedBytecode.object
  assert.equal(different.length, original.length)
  assert.equal(compareBytecode(original, different).matchMode, 'mismatch')
  for (const compilerKey of ['74726f6e', '69706673']) {
    const trailer = hash => 'a164' + compilerKey + '5820' + hash.repeat(32) + '0028'
    assert.equal(compareBytecode('60016002' + trailer('ab'), '60016002' + trailer('cd')).matchMode, 'metadata-only')
    assert.equal(compareBytecode('60016002' + trailer('ab'), '60016003' + trailer('cd')).matchMode, 'mismatch')
  }
})

test('QA205 factory selection survives both compile preparation and completion, but never a workspace switch', async () => {
  const { tab, compilation } = fixture()
  tab._active = true
  tab.state.contractSelection = compilation.selection
  tab.state.packageText = 'obsolete package'
  tab.call = async (_, method) => {
    if (method === 'getCurrentFile') return 'Probe.sol'
    if (method === 'getCurrentWorkspace') return { name: 'qa' }
    if (method === 'readFile') return MAIN
    return true
  }
  await tab.compileCurrentFile()
  assert.equal(tab.state.contractSelection, compilation.selection)
  assert.equal(tab.state.packageText, '')
  assert.equal(tab.state.compileNeedsSuccess, true)
  tab._acceptCompilerEvents = true
  tab._onCompilationFinished('Probe.sol', compilation.source)
  await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(tab.state.compiling, false)
  assert.equal(tab.state.compileNeedsSuccess, false)
  assert.equal(tab.state.contractSelection, compilation.selection)
  tab.applyWorkspaceContext('other')
  assert.equal(tab.state.contractSelection, '')
  tab.clearCompileTimeout()
})

test('QA205 history records the selected factory rather than the first child artifact', () => {
  const tab = new ContractVerificationTab()
  tab._workspaceName = 'qa-history-selection'
  const make = name => ({ evm: { bytecode: { object: '6001' } }, metadata: '{}' })
  const contracts = { 'Factory.sol': { Child: make('Child'), Factory: make('Factory') } }
  registry.get = name => name === 'compilersartefacts' ? { api: { get: () => ({ languageversion: 'fixture', getContracts: () => contracts, getSourceCode: () => ({ sources: { 'Factory.sol': { content: 'contract Child {} contract Factory {}' } } }) }) } } : null
  try {
    tab.selectContract(tab.contractChoiceId('Factory.sol', 'Factory'))
    const entry = tab._recordVerificationHistory({ address: ADDRESS, network: 'nile', status: history.VERIFICATION_STATUS.METADATA })
    assert.equal(entry.contractName, 'Factory')
    assert.equal(entry.sourceFile, 'Factory.sol')
  } finally { registry.get = () => null }
})

test('QA250 AI checks the selected factory artifact rather than silently selecting the first child', async () => {
  const f = fixture({ 'Factory.sol': { content: 'pragma solidity ^0.8.6; contract Child {} contract Factory { function make() external returns(address) { return address(new Child()); } }' } }, 'Factory.sol', 'Factory')
  const actualGet = ContractVerificationTab.prototype.getLatestCompilation
  registry.get = name => name === 'compilersartefacts' ? { api: { get: () => ({ languageversion: solc.version(), getContracts: () => f.compilation.contracts, getSourceCode: () => f.compilation.source }) } } : null
  f.tab.getLatestCompilation = actualGet
  f.tab.state.contractSelection = f.tab.contractChoiceId('Factory.sol', 'Factory')
  const read = []
  f.tab.readOnChainRuntime = async () => { read.push(f.tab.getLatestCompilation().contractName); return { bytecode: f.compilation.contract.evm.deployedBytecode.object, source: 'synthetic' } }
  try {
    const result = await f.tab.aiCheckVerification({ address: ADDRESS, network: 'nile' })
    assert.equal(result.verified, true)
    assert.deepEqual(read, ['Factory'])
    assert.equal(f.tab.state.contractSelection, f.compilation.selection)
  } finally { registry.get = () => null }
})

test('QA211 explicit AI target records the compared contract without replacing the panel selection', async () => {
  const f = fixture({ 'Pair.sol': { content: 'pragma solidity ^0.8.20; contract Alpha { function value() external pure returns(uint) { return 1; } } contract Zeta { function value() external pure returns(uint) { return 2; } }' } }, 'Pair.sol', 'Alpha')
  registry.get = name => name === 'compilersartefacts' ? { api: { get: () => ({ languageversion: solc.version(), getContracts: () => f.compilation.contracts, getSourceCode: () => f.compilation.source }) } } : null
  f.tab.getLatestCompilation = ContractVerificationTab.prototype.getLatestCompilation
  f.tab.state.contractSelection = f.tab.contractChoiceId('Pair.sol', 'Alpha')
  f.tab.readOnChainRuntime = async () => ({ bytecode: f.compilation.contracts['Pair.sol'].Zeta.evm.deployedBytecode.object, source: 'synthetic' })
  try {
    const result = await f.tab.aiCheckVerification({ address: ADDRESS, network: 'nile', contractName: 'Zeta', sourceFile: 'Pair.sol' })
    assert.equal(result.verified, true)
    assert.equal(f.tab.state.contractSelection, f.tab.contractChoiceId('Pair.sol', 'Alpha'))
    const entries = f.tab.getVerificationHistory({ network: 'nile', address: ADDRESS })
    assert.equal(entries[0].contractName, 'Zeta')
    assert.equal(entries[0].sourceFile, 'Pair.sol')
    const missing = await f.tab.aiCheckVerification({ address: ADDRESS, network: 'nile', contractName: 'Missing' })
    assert.equal(missing.ok, false)
    assert.match(missing.message, /compiled contract/i)
  } finally { registry.get = () => null }
})

test('QA211 compiler load failures are not mislabeled as Solidity errors, and a subsequent compile remains available', () => {
  const { tab } = fixture()
  tab._active = true; tab._acceptCompilerEvents = true
  for (const loadFailure of [true, false]) {
    tab.state.compiling = true; tab._compileRunStarted = true
    tab._onCompilationFailed({ errors: [] }, undefined, undefined, { compilerLoadFailure: loadFailure })
    assert.equal(tab.state.compiling, false)
    if (loadFailure) { assert.match(tab.state.status, /compiler could not be loaded/); assert.doesNotMatch(tab.state.status, /Fix the Solidity/) }
    else assert.match(tab.state.status, /Fix the Solidity compiler errors/)
  }
})
