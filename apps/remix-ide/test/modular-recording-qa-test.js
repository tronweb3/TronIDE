/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')
const { JSDOM } = require(require.resolve('jsdom', { paths: [path.dirname(require.resolve('nightwatch/package.json'))] }))
const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://qa.invalid' })
for (const key of ['window', 'document', 'Element', 'Node', 'HTMLElement', 'MutationObserver']) global[key] = dom.window[key]
const i18n = require('../../../libs/remix-ui/i18n')
const { html: yo } = require('../../../libs/remix-ui/i18n/dom')
function load (relative, stubs = {}) {
  const filename = path.resolve(__dirname, '../src', relative)
  const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText
  const m = new Module(filename, module); m.filename = filename; m.paths = Module._nodeModulePaths(path.dirname(filename))
  const normal = m.require.bind(m)
  m.require = name => Object.hasOwn(stubs, name) ? stubs[name] : normal(name)
  m._compile(compiled, filename)
  return m.exports
}
let prompt
const Recorder = load('app/tabs/runTab/recorder.js', {
  '@remixproject/engine': { Plugin: class {} }, '@remix-project/remix-lib': { EventManager: class {} },
  '../styles/run-tab-styles': {}, '../../ui/modal-dialog-custom': { prompt: (...args) => { prompt = args } },
  '../../ui/modaldialog': {}, '../../ui/confirmDialog': {}, '../../ui/tooltip': () => {}, '../../../lib/helper.js': {}
})
function recording () {
  const disk = {}; const opened = []
  const provider = { type: 'browser', _exists: p => Object.hasOwn(disk, p), set: (p, text, cb) => { disk[p] = text; cb(); return true } }
  const ui = new Recorder(null, { currentPath: () => 'contracts', fileProviderOf: () => provider, openFileContent: p => { opened.push(p); return true } }, { getAll: () => ({ transactions: [{ timestamp: 1 }] }) }, null, {}, null)
  const save = name => new Promise(resolve => ui.saveScenario((_, cb) => cb(name), error => resolve(error)))
  return { ui, disk, opened, save }
}
test('scenario filenames are JSON and every alias opens the canonical, non-clashing path', async () => {
  const { disk, opened, save } = recording()
  for (const name of [' plain ', 'other.sol', 'UPPER.JSON', '../root.json', './nested//../same', './same.json']) assert.equal(await save(name), undefined)
  assert.deepEqual(opened, ['contracts/plain.json', 'contracts/other.sol.json', 'contracts/UPPER.json', 'root.json', 'contracts/same.json', 'contracts/same1.json'])
  for (const content of Object.values(disk)) assert.equal(JSON.parse(content).transactions.length, 1)
  for (const name of ['', '../..', '../../escape', '../', 'dir\\escape', 'bad\0name']) assert.match(await save(name), /inside the current workspace/)
  assert.equal(Object.keys(disk).length, 6, 'invalid paths never write')
})
test('recording dialog localizes its title and directory without changing the path', () => {
  const { ui } = recording()
  for (const [locale, expected] of [['zh-CN', '保存交易记录'], ['zh-TW', '儲存交易記錄']]) {
    i18n.setLocale(locale); ui.triggerRecordButton()
    assert.equal(i18n.t(prompt[0]), expected)
    assert.match(prompt[1].textContent, /contracts/)
    assert.doesNotMatch(prompt[1].textContent, /Save in/)
  }
  i18n.setLocale('en')
})
test('TronBox export includes src/lib and preserves cross-directory imports without earlier exports or tests', async () => {
  const ui = Object.create(Recorder.prototype)
  ui._compiledSolcVersion = () => '0.8.20'
  const sources = {
    'contracts/Base.sol': 'pragma solidity ^0.8.0; contract Base { function ping() public pure returns(uint) { return 7; } }',
    'lib/Lib.sol': 'pragma solidity ^0.8.0; library Lib {}',
    'src/ExportProbe.sol': 'pragma solidity ^0.8.0; import "../contracts/Base.sol"; import "../lib/Lib.sol"; contract ExportProbe is Base {}',
    'tests/Fail_test.sol': 'invalid', 'flattened/Duplicate.sol': 'invalid', '.deps/Bad.sol': 'invalid',
    'custom-export/tronide-export.json': '{}', 'custom-export/contracts/Stale.sol': 'invalid'
  }
  ui.fileManager = { fileProviderOf: () => ({ copyFolderToJson: async (_, cb) => Object.entries(sources).forEach(([path, content]) => cb({ path: '/' + path, content })) }) }
  const scenario = { transactions: [{ timestamp: 1, record: { type: 'constructor', contractName: 'ExportProbe', parameters: [] } }], accounts: {}, abis: {} }
  const files = await ui._buildTronboxFiles(scenario)
  assert.equal(files['contracts/src/ExportProbe.sol'], sources['src/ExportProbe.sol'])
  assert.match(files['migrations/2_deploy_contracts.js'], /artifacts.require\('ExportProbe'\)/)
  assert.ok(!Object.values(files).includes('invalid'))
  const input = { language: 'Solidity', sources: Object.fromEntries(Object.entries(files).filter(([p]) => p.endsWith('.sol')).map(([p, content]) => [p, { content }])), settings: { outputSelection: { '*': { '*': ['abi'] } } } }
  const output = JSON.parse(require('solc').compile(JSON.stringify(input)))
  assert.deepEqual((output.errors || []).filter(e => e.severity === 'error'), [])
  assert.ok(output.contracts['contracts/src/ExportProbe.sol'].ExportProbe)
  sources['contracts/Migrations.sol'] = files['contracts/Migrations.sol']
  const withMigrations = await ui._buildTronboxFiles(scenario)
  assert.equal(withMigrations['contracts/contracts/Migrations.sol'], sources['contracts/Migrations.sol'])
  assert.equal(withMigrations['contracts/Migrations.sol'], undefined, 'do not create competing Migrations artifacts')
  delete sources['src/ExportProbe.sol']; delete sources['lib/Lib.sol']
  const simple = await ui._buildTronboxFiles(scenario)
  assert.equal(simple['contracts/Base.sol'], sources['contracts/Base.sol'], 'contracts-only layout stays unchanged')
})
test('generated samples do not import test files, use per-file suite names and namespace the subject', async () => {
  const disk = {}; let active = 'contracts/testSuite.sol'
  const helper = { createNonClashingNameWithPrefix: (p, _, prefix, cb) => { let n = 0; const base = p.replace(/\.sol$/, ''); while (disk[base + (n || '') + prefix + '.sol']) n++; cb(null, base + (n || '') + prefix + '.sol') } }
  const Logic = load('app/tabs/testTab/testTab.js', { '../../../lib/helper.js': helper, '../../ui/modal-dialog-custom': { alert: message => { throw new Error(message) } } })
  const logic = new Logic({ currentFile: () => active, fileProviderOf: () => ({ set: async (p, content) => { disk[p] = content; return true } }), open: p => { active = p }, syncEditor: () => {} })
  logic.generateTestFile(); await new Promise(resolve => setImmediate(resolve))
  assert.match(disk[active], /import "\.\.\/contracts\/testSuite.sol" as Subject;/)
  assert.match(disk[active], /contract Test_testSuite_test/)
  logic.generateTestFile(); await new Promise(resolve => setImmediate(resolve))
  assert.equal(active, 'tests/newFile_test.sol')
  assert.doesNotMatch(disk[active], /import ".*_test.sol"/)
  logic.generateTestFile(); await new Promise(resolve => setImmediate(resolve))
  assert.equal(active, 'tests/newFile1_test.sol')
  assert.match(disk[active], /contract Test_newFile1_test/)
})
test('tab resize scrolls only the header and never changes selection or page focus', () => {
  const { TabProxy } = load('app/panels/tab-proxy.js', { '@remixproject/engine': { Plugin: class {} }, 'remix-tabs': {}, '../../global/registry': {}, '../../lib/helper': {}, '../ui/tooltip': () => {}, '../ui/modal-dialog-custom': {} })
  const proxy = Object.create(TabProxy.prototype)
  const tabs = yo`<div><div class="header"><remix-tab id="other"></remix-tab><remix-tab id="current"></remix-tab></div></div>`
  tabs.active = 'current'; proxy._view = { filetabs: tabs }
  const header = tabs.firstChild; const active = header.lastChild
  Object.defineProperty(header, 'clientWidth', { value: 300 })
  header.getBoundingClientRect = () => ({ top: 46, left: 100, right: 400 })
  active.getBoundingClientRect = () => ({ top: 108 - header.scrollTop, left: 100, right: 200 })
  proxy.keepActiveTabVisible(); proxy.keepActiveTabVisible()
  assert.equal(header.scrollTop, 62)
  assert.equal(tabs.active, 'current')
  assert.equal(window.scrollY, 0)
})
test('deployment address is persisted, rendered and copied; calls and failed creations never invent it', () => {
  const history = require('../src/app/lib/tron-transaction-history')
  const address = 'TVm22VuHmhxAuxN9f1LfpmrJTWS8aAYG9R'
  let copied
  const { renderHistoryRow } = load('app/udapp/transaction-history-view.js', { '@remix-project/remix-lib': { util: { addressToBase58: x => x } }, '../ui/copy-to-clipboard': (get, title) => yo`<button title=${title} onclick=${() => { copied = get() }}>copy</button>` })
  for (const provider of ['vm', 'injected']) {
    const entry = history.createTronTransactionHistoryEntry({ hash: provider }, { result: 'SUCCESS', contractAddress: address }, { provider, networkId: provider === 'vm' ? 'vm' : 'nile', sessionId: 'test' })
    assert.equal(entry.contractAddress, address)
    history.upsertTronTransactionHistory(entry)
    history.upsertTronTransactionHistory(history.createTronTransactionHistoryEntry({ hash: provider }, { result: 'SUCCESS' }, { provider, networkId: entry.networkId, sessionId: 'test' }))
    const saved = history.listTronTransactionHistory({ provider })[0]
    assert.equal(saved.contractAddress, address, 'later partial receipts preserve the address')
    const row = renderHistoryRow(saved, {}, () => {})
    assert.match(row.querySelector('[data-id="transactionHistoryContractAddress"]').textContent, new RegExp(address))
    row.querySelector('[title="Copy contract address"]').click(); assert.equal(copied, address)
    assert.match(history.exportTronTransactionHistory({ provider }, { format: 'csv' }), /contractAddress/)
  }
  for (const [tx, receipt] of [[{ to: address }, { status: true }], [{}, { status: false }], [{ isCall: true }, { status: true }]]) {
    assert.equal(history.createTronTransactionHistoryEntry({ hash: 'no-create', ...tx }, { contractAddress: address, ...receipt }, { provider: 'vm' }).contractAddress, null)
  }
})

test('Mermaid actually parses dollar-prefixed contracts, members and inheritance', async () => {
  const mermaid = (await import('mermaid')).default
  const { solToMermaid } = require('../src/app/tabs/solidity-uml')
  const text = solToMermaid('contract $Base {} contract $Vault is $Base { uint public $value; function $read() public {} }')
  assert.match(text, /class `\$Vault`/)
  assert.match(text, /`\$Base` <\|-- `\$Vault`/)
  assert.ok(await mermaid.parse(text))
})

test('TronBox export preserves compiled optimizer settings and prefers recorded settings over later compiles', async () => {
  const vm = require('node:vm')
  const ui = Object.create(Recorder.prototype)
  const metadata = { compiler: { version: '0.8.20+commit.test' }, settings: { optimizer: { enabled: true, runs: 777 }, evmVersion: 'istanbul', compilationTarget: { 'Probe.sol': 'Probe' } } }
  ui.compilersArtefacts = { __last: { getData: () => ({ contracts: { 'Probe.sol': { Probe: { metadata: JSON.stringify(metadata) } } } }) } }
  ui.fileManager = { fileProviderOf: () => null }
  const scenario = { transactions: [{ timestamp: 1, record: { type: 'constructor', contractName: 'Probe', parameters: [] } }] }
  const compileConfig = async () => {
    const files = await ui._buildTronboxFiles(scenario)
    const context = { module: { exports: {} }, process: { env: {} } }
    vm.runInNewContext(files['tronbox-config.js'], context)
    return { config: JSON.parse(JSON.stringify(context.module.exports.compilers.solc)), metadata: JSON.parse(files['tronide-export.json']) }
  }
  const first = await compileConfig()
  assert.deepEqual(first.config.settings, { optimizer: { enabled: true, runs: 777 }, evmVersion: 'istanbul' })
  assert.deepEqual(first.metadata.solc.settings, first.config.settings)
  scenario.transactions[0].record.compiler = { version: '0.8.20', settings: first.config.settings }
  metadata.settings.optimizer.runs = 200
  assert.equal((await compileConfig()).config.settings.optimizer.runs, 777)
  scenario.transactions.push({ timestamp: 2, record: { type: 'constructor', contractName: 'Probe', parameters: [], compiler: { version: '0.8.20', settings: { optimizer: { enabled: false, runs: 200 } } } } })
  await assert.rejects(ui._buildTronboxFiles(scenario), /different compiler settings/)
})

test('TronBox scaffold follows the Migrations declaration and never overwrites a same-name user file', async () => {
  const ui = Object.create(Recorder.prototype)
  ui._compiledSolcVersion = () => '0.8.20'
  const sources = { 'Migrations.sol': 'pragma solidity ^0.8.0; // contract Migrations {}\ncontract MigrationHelper {}' }
  ui.fileManager = { fileProviderOf: () => ({ copyFolderToJson: async (_, cb) => Object.entries(sources).forEach(([path, content]) => cb({ path, content })) }) }
  const scenario = { transactions: [{ timestamp: 1, record: { type: 'constructor', contractName: 'MigrationHelper', parameters: [] } }], abis: {} }
  const original = sources['Migrations.sol']
  await assert.rejects(ui._buildTronboxFiles(scenario), /Migrations.sol does not declare/)
  assert.equal(sources['Migrations.sol'], original)
  delete sources['Migrations.sol']; sources['src/CustomMigration.sol'] = require('../src/app/tabs/runTab/model/tronbox-export').MIGRATIONS_SOL
  const files = await ui._buildTronboxFiles(scenario)
  assert.equal(files['contracts/Migrations.sol'], undefined)
  assert.equal(files['contracts/src/CustomMigration.sol'], sources['src/CustomMigration.sol'])
  assert.match(files['migrations/1_initial_migration.js'], /require\('Migrations'\)/)
  assert.match(files['.gitignore'], /^\.env\n\.env\.\*/)
  assert.match(files['README.md'], /current workspace sources, which may differ from the recording/)
  const output = JSON.parse(require('solc').compile(JSON.stringify({ language: 'Solidity', sources: { 'CustomMigration.sol': { content: sources['src/CustomMigration.sol'] } }, settings: { outputSelection: { '*': { '*': ['abi'] } } } })))
  assert.ok(output.contracts['CustomMigration.sol'].Migrations)
})

test('TronBox download stays bound to its source workspace through every async stage', async () => {
  for (const stage of ['normal', 'network', 'sources', 'compression', 'round-trip']) {
    let generation = 1; let workspace = 'A'; let downloads = 0; let sourceReads = 0
    const alerts = []
    const change = () => { generation++; workspace = 'B' }
    const provider = { captureMutationContext: () => ({ workspace, generation }) }
    const BoundRecorder = load('app/tabs/runTab/recorder.js', {
      '@remixproject/engine': { Plugin: class {} },
      '@remix-project/remix-lib': { EventManager: class {} },
      '../styles/run-tab-styles': {},
      '../../ui/modal-dialog-custom': { alert: message => alerts.push(message) },
      '../../ui/modaldialog': {},
      '../../ui/confirmDialog': {},
      '../../ui/tooltip': () => {},
      '../../../lib/helper.js': {},
      jszip: class { file () {} async generateAsync () { if (stage === 'compression') change(); return new Blob(['owned']) } }
    })
    const ui = new BoundRecorder(null, { fileProviderOf: () => provider }, { getAll: () => ({ transactions: [{ timestamp: 1 }] }) }, null, {}, null)
    ui._tronboxNetworkMetadata = async () => { if (stage === 'network') change(); return {} }
    ui._buildTronboxFiles = async () => { sourceReads++; if (stage === 'sources') change(); if (stage === 'round-trip') { change(); workspace = 'A' } return { 'contracts/A.sol': 'contract A {}' } }
    const original = URL.createObjectURL
    URL.createObjectURL = () => { downloads++; throw new Error('DOWNLOAD_SENTINEL') }
    try { await ui.exportTronboxProject() } finally { URL.createObjectURL = original }
    assert.equal(downloads, stage === 'normal' ? 1 : 0, stage + ' must not download another context')
    assert.match(alerts[0] || '', stage === 'normal' ? /DOWNLOAD_SENTINEL/ : /workspace changed/i)
    if (stage === 'network') assert.equal(sourceReads, 0, 'do not read new workspace sources')
  }
})
