/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')
const EventEmitter = require('node:events')
require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'CommonJS', target: 'ES2020' } })
const { CompilerAbstract } = require('../../../libs/remix-solidity/src/compiler/compiler-abstract.ts')
const solc = require('solc')
const sources = Object.fromEntries(['A', 'B'].map(name => [name + '.sol', { content: 'pragma solidity ^0.8.0; contract Twin { function ' + name.toLowerCase() + '() external pure returns(uint) { return 1; } }' }]))
const output = JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', sources, settings: { outputSelection: { '*': { '*': ['abi', 'metadata', 'evm.bytecode', 'evm.deployedBytecode'] } } } })))
assert.deepEqual((output.errors || []).filter(error => error.severity === 'error'), [])
// Reuse only test setup, not tests or copied product methods. The whole source
// modules load; an optional external source copy supports targeted mutations.
const harnessPath = require.resolve('./deploy-interaction-qa-test.js')
const prelude = fs.readFileSync(harnessPath, 'utf8').split('\ntest(')[0]
const harness = new Module(harnessPath, module)
harness.filename = harnessPath; harness.paths = Module._nodeModulePaths(path.dirname(harnessPath))
harness._compile(prelude.replace("fs.readFileSync(filename, 'utf8')", "fs.readFileSync(process.env.TRONIDE_QA_DROPDOWN_SOURCE && filename.endsWith('/contractDropdown.js') ? process.env.TRONIDE_QA_DROPDOWN_SOURCE : filename, 'utf8')") + '\nmodule.exports = { Dropdown, Universal, remix };', harnessPath)
const { Dropdown, Universal, remix } = harness.exports
Object.defineProperty(global, 'navigator', { configurable: true, writable: true, value: window.navigator })
const React = require('react'); const ReactDOM = require('react-dom'); const { act } = require('react-dom/test-utils')
const rootPath = path.resolve(__dirname, '../../..')
function load (relative, stubs = {}) {
  const filename = path.join(rootPath, relative)
  const override = process.env.TRONIDE_QA_SELECTION_SOURCE
  const source = fs.readFileSync(override && filename.endsWith(process.env.TRONIDE_QA_SELECTION_TARGET || '<none>') ? override : filename, 'utf8')
  const loaded = new Module(filename, module); loaded.filename = filename; loaded.paths = Module._nodeModulePaths(path.dirname(filename))
  const normal = loaded.require.bind(loaded)
  loaded.require = name => Object.hasOwn(stubs, name) ? stubs[name] : normal(name)
  loaded._compile(ts.transpileModule(source, { fileName: filename, compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true } }).outputText, filename)
  return loaded.exports
}
const compiler = new CompilerAbstract('solidity', output, { sources })
const Logic = load('apps/remix-ide/src/app/tabs/runTab/model/dropdownlogic.js', { '@remix-project/remix-solidity': { CompilerAbstract }, '@remix-project/remix-lib': remix })
function logic () {
  const selected = Object.create(Logic.prototype)
  selected.compilersArtefacts = { solidity: compiler, __last: compiler }
  return selected
}
function compilePanel () {
  const CompileTab = load('apps/remix-ide/src/app/tabs/compile-tab.js', {
    'react-dom': {},
    '@remixproject/engine-web': { ViewPlugin: class {} },
    '@remix-ui/solidity-compiler': { parseContracts: (name, contract) => ({ name, abi: contract.abi, bytecode: contract.evm.bytecode }) },
    '@remix-project/remix-solidity': {},
    '../../lib/query-params': class {},
    '../ui/tooltip': () => {},
    '../../global/registry': { get: () => ({ api: { events: new EventEmitter() } }) },
    jquery: () => ({ on () {} })
  })
  const panel = Object.create(CompileTab.prototype)
  Object.assign(panel, {
    data: { eventHandlers: {} },
    editor: { event: { register () {} } },
    compiler: { event: { register () {} }, visitContracts: callback => compiler.visitContracts(callback), getSource: file => sources[file].content },
    compileTabLogic: { event: new EventEmitter(), compiler: { state: { currentVersion: '0.8.20' } }, invalidateCompilation () {} },
    fileManager: { events: new EventEmitter() },
    emit () {},
    on () {},
    renderComponent () {}
  })
  panel.listenToEvents()
  panel.data.eventHandlers.onCompilationFinished(true, output, { target: 'A.sol' })
  return panel
}
test('QA233 #2 compile panel retains both same-name artifacts and recovers after a failure', () => {
  const panel = compilePanel()
  for (const field of ['contractMap', 'contractsDetails']) assert.deepEqual(Object.keys(panel[field]), ['A.sol:Twin', 'B.sol:Twin'])
  for (const file of ['A.sol', 'B.sol']) assert.deepEqual(panel.contractsDetails[file + ':Twin'].abi, output.contracts[file].Twin.abi)
  panel.data.eventHandlers.onCompilationFinished(false, { errors: [{ severity: 'error' }] }, { target: 'A.sol' })
  assert.deepEqual(Object.keys(panel.contractMap), [])
  panel.resetResults()
  assert.deepEqual(Object.keys(panel.contractsDetails), [])
  panel.data.eventHandlers.onCompilationFinished(true, output, { target: 'A.sol' })
  assert.deepEqual(Object.keys(panel.contractMap), ['A.sol:Twin', 'B.sol:Twin'])
})
test('QA233 #2 dropdown uses the real early-stopping compiler visitor without losing an artifact', () => {
  const panel = logic()
  assert.deepEqual(panel.getCompiledContracts(compiler).map(contract => contract.file), ['A.sol', 'B.sol'])
  assert.equal(panel.getSelectedContract('Twin', 'solidity'), null)
  for (const file of ['A.sol', 'B.sol']) assert.equal(panel.getSelectedContract('Twin', 'solidity', file).object, output.contracts[file].Twin)
})
test('QA233 #2/#7 actual selected ABI/bytecode copies, Chinese labels and native button hierarchy', async () => {
  const i18n = require('../../../libs/remix-ui/i18n')
  const i18nReact = load('libs/remix-ui/i18n/react.tsx')
  const copies = []
  const { CopyToClipboard } = load('libs/remix-ui/clipboard/src/lib/copy-to-clipboard/copy-to-clipboard.tsx', {
    './copy-to-clipboard.css': {},
    '../../../../i18n/react': i18nReact,
    'copy-to-clipboard': value => { copies.push(value); return true },
    'react-bootstrap': { OverlayTrigger: ({ children }) => children, Tooltip: () => null }
  })
  const { ContractSelection } = load('libs/remix-ui/solidity-compiler/src/lib/contract-selection.tsx', {
    '../../../i18n/react': i18nReact,
    '@remix-ui/publish-to-storage': { PublishToStorage: () => null },
    '@remix-ui/tree-view': {},
    '@remix-ui/clipboard': { CopyToClipboard },
    './css/style.css': {}
  })
  const panel = compilePanel(); const root = document.createElement('div'); document.body.appendChild(root)
  try {
    i18n.setLocale('zh-CN')
    await act(async () => ReactDOM.render(React.createElement(ContractSelection, { contractMap: panel.contractMap, contractsDetails: panel.contractsDetails }), root))
    const select = root.querySelector('select')
    assert.deepEqual([...select.options].map(option => option.value), ['A.sol:Twin', 'B.sol:Twin'])
    for (const file of ['A.sol', 'B.sol']) {
      await act(async () => { select.value = file + ':Twin'; select.dispatchEvent(new window.Event('change', { bubbles: true })) })
      assert.equal(root.querySelectorAll('button button').length, 0)
      const abiButton = root.querySelector('button[aria-label="将 ABI 复制到剪贴板"]')
      const bytecodeButton = root.querySelector('button[aria-label="将字节码复制到剪贴板"]')
      assert.ok(abiButton); assert.ok(bytecodeButton)
      await act(async () => abiButton.click())
      assert.deepEqual(JSON.parse(copies.at(-1)), output.contracts[file].Twin.abi)
      await act(async () => bytecodeButton.click())
      assert.equal(copies.at(-1), output.contracts[file].Twin.evm.bytecode.object)
    }
  } finally { await act(async () => ReactDOM.unmountComponentAtNode(root)); root.remove(); i18n.setLocale('en') }
})
for (const file of ['A.sol', 'B.sol']) {
  test(`QA233 #2 At Address uses the contract name in the actual instance card for ${file}`, async () => {
    const ui = Object.create(Dropdown.prototype)
    const web3 = { eth: { getCode: async () => '0x1234' } }
    const blockchain = { getInputs: () => '', context: () => 'vm', web3: () => web3, getProvider: () => 'vm', getCurrentNetworkStatus: () => ({ network: { name: 'VM' } }) }
    const renderer = new Universal(blockchain, () => {})
    const cards = []
    ui.blockchain = blockchain
    ui.selectContractNames = document.createElement('select')
    ui.selectContractNames.innerHTML = `<option value="${file}:Twin" data-contract-name="Twin" data-contract-file="${file}" compiler="solidity">Twin (${file})</option>`
    ui.atAddressButtonInput = document.createElement('input'); ui.atAddressButtonInput.value = 'TVm22VuHmhxAuxN9f1LfpmrJTWS8aAYG9R'
    ui.actualAtAddressButton = document.createElement('button'); ui.atAddressError = document.createElement('div')
    ui.dropdownLogic = logic(); ui.dropdownLogic.config = { get: () => file }; ui.loadType = 'sol'
    ui.event = { trigger: (name, args) => { if (name === 'newContractInstanceAdded') cards.push(renderer.renderInstance(...args)) } }
    await ui.loadFromAddress()
    assert.equal(cards.length, 1)
    const title = cards[0].querySelector('.input-group-text').textContent
    assert.match(title, /^\s*Twin at /)
    assert.doesNotMatch(title, /\.sol:Twin/)
    assert.equal(cards[0].querySelector('[data-id="universalDappUiTitleExpander"]').getAttribute('aria-label'), 'Expand Twin contract instance')
  })
}
for (const count of [0, 1, 2]) {
  test(`QA251 #44 actual contract labels disambiguate ${count} equal basenames`, async () => {
    const { ContractSelection } = load('libs/remix-ui/solidity-compiler/src/lib/contract-selection.tsx', {
      '../../../i18n/react': load('libs/remix-ui/i18n/react.tsx'),
      '@remix-ui/publish-to-storage': { PublishToStorage: () => null },
      '@remix-ui/tree-view': {},
      '@remix-ui/clipboard': { CopyToClipboard: () => null },
      './css/style.css': {}
    })
    const files = ['left/Shared.sol', 'right/Shared.sol'].slice(0, count)
    const contractMap = Object.fromEntries(files.map(file => [file + ':Twin', { name: 'Twin', file }]))
    const details = Object.fromEntries(files.map(file => [file + ':Twin', { abi: [], bytecode: { object: '6000' } }]))
    const before = JSON.stringify([contractMap, details])
    const root = document.createElement('div'); document.body.appendChild(root)
    try {
      await act(async () => ReactDOM.render(React.createElement(ContractSelection, { contractMap, contractsDetails: details }), root))
      const options = [...root.querySelectorAll('select option')]
      assert.deepEqual(options.map(option => [option.value, option.textContent]), files.map(file => [file + ':Twin', `Twin (${count > 1 ? file : 'Shared.sol'})`]))
      assert.equal(JSON.stringify([contractMap, details]), before)
    } finally { await act(async () => ReactDOM.unmountComponentAtNode(root)); root.remove() }
  })
}
