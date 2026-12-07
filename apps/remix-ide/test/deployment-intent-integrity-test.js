/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const vm = require('node:vm')
const ts = require('typescript')
require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'CommonJS', target: 'ES2020' } })
const txFormat = require('../../../libs/remix-lib/src/execution/txFormat.ts')
const { JSDOM } = require(require.resolve('jsdom', { paths: [path.dirname(require.resolve('nightwatch/package.json'))] }))
const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://qa.invalid' })
for (const key of ['window', 'document', 'Element', 'Node', 'HTMLElement']) global[key] = dom.window[key]
const alerts = []; const dialogs = []
function load (relative, stubs = {}) {
  const filename = path.resolve(__dirname, relative)
  const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText
  const m = new Module(filename, module); m.filename = filename; m.paths = Module._nodeModulePaths(path.dirname(filename))
  const normal = m.require.bind(m)
  m.require = name => Object.hasOwn(stubs, name) ? stubs[name] : normal(name)
  m._compile(compiled, filename)
  return m.exports
}
class Events {
  constructor () { this.handlers = {}; this.emitted = [] }
  register (name, fn) { (this.handlers[name] ||= []).push(fn) }
  trigger (name, args = []) { this.emitted.push([name, ...args]); for (const fn of this.handlers[name] || []) fn(...args) }
}
class Compiler {
  constructor (_version, data) { this.data = data }
  visitContracts (fn) { this.data.contracts.forEach(fn) }
}
const remix = { EventManager: Events, execution: { txFormat, txHelper: { getConstructorInterface: () => ({ inputs: [] }) } } }
const Dropdown = load('../src/app/tabs/runTab/contractDropdown.js', {
  '@remix-project/remix-lib': remix,
  '../../../publishToStorage': {},
  '../styles/run-tab-styles': {},
  '../../ui/modal-dialog-custom': { alert: (...args) => alerts.push(args) },
  '../../ui/confirmDialog': {},
  '../../ui/modaldialog': (...args) => dialogs.push(args),
  '../../ui/multiParamManager': {},
  '../../../lib/helper': {},
  '../../../lib/query-params': {},
  '../../ui/tooltip': () => {},
  './model/uups-proxy': {}
})
const Logic = load('../src/app/tabs/runTab/model/dropdownlogic.js', { '@remix-project/remix-lib': remix, '@remix-project/remix-solidity': { CompilerAbstract: Compiler } })

function fixture () {
  const ui = Object.create(Dropdown.prototype)
  const compiler = {}
  const selected = { name: 'Identity', bytecodeObject: '6000', contract: { file: 'Identity.sol' }, compiler, isOverSizeLimit: () => false }
  const state = { epoch: 1, draft: 'account-A/value-0', fee: '100000000', calls: 0, logs: [], release: null }
  const metadata = new Promise(resolve => { state.release = () => resolve(null) })
  ui.runView = {
    call: () => metadata,
    _deploymentExecutionContext: () => state.epoch,
    _isDeploymentContextCurrent: epoch => epoch === state.epoch,
    settingsUI: { transactionValueDraft: () => state.draft, el: { querySelector: () => ({ value: state.fee }) } }
  }
  ui.dropdownLogic = { compilersArtefacts: { __last: compiler }, getCompilerContracts: () => ({}) }
  ui.blockchain = { getProvider: () => 'vm', deployContractAndLibraries: () => { state.calls++ } }
  ui.logCallback = message => state.logs.push(message)
  ui.proxyDeploymentInProgress = false
  return { ui, state, selected }
}

test('manual deployment keeps a stable metadata handoff without an extra prompt', async () => {
  const { ui, state, selected } = fixture(); const before = alerts.length
  const pending = ui.createInstance(selected, []); state.release(); await pending
  assert.equal(state.calls, 1); assert.equal(alerts.length, before)
})

for (const changed of ['environment', 'account-or-value', 'fee', 'artifact', 'failed-compilation']) {
  test(`manual deployment refuses ${changed} changes while metadata is pending`, async () => {
    const { ui, state, selected } = fixture(); const before = alerts.length
    const pending = ui.createInstance(selected, [])
    if (changed === 'environment') state.epoch++
    if (changed === 'account-or-value') state.draft = 'account-B/value-100'
    if (changed === 'fee') state.fee = '200000000'
    if (changed === 'artifact') ui.dropdownLogic.compilersArtefacts.__last = {}
    if (changed === 'failed-compilation') delete ui.dropdownLogic.compilersArtefacts.__last
    state.release(); await pending
    assert.equal(state.calls, 0); assert.equal(ui.proxyDeploymentInProgress, false)
    assert.equal(alerts.length, before + 1); assert.match(alerts.at(-1)[1], /settings changed/)
  })
}

test('manual deployment rechecks the warning confirmation rather than binding only before it', async () => {
  const { ui, state, selected } = fixture(); selected.isOverSizeLimit = () => true
  const pending = ui.createInstance(selected, []); state.release(); await pending
  assert.equal(state.calls, 0)
  const warning = dialogs.at(-1); assert.equal(warning[0], 'Contract code size over limit')
  state.epoch++; warning[2].fn()
  assert.equal(state.calls, 0)
})

test('manual deployment rechecks after an energy estimate; unchanged estimates still deploy', async () => {
  for (const change of [false, true]) {
    const { ui, state, selected } = fixture()
    let releaseEstimate
    let started
    const estimating = new Promise(resolve => { started = resolve })
    ui.runView._aiEnvironmentSnapshot = async () => ({ provider: 'injected' })
    ui.runView._aiEstimateDeploymentEnergy = () => new Promise(resolve => {
      releaseEstimate = () => resolve({ status: 'unavailable' })
      started()
    })
    const pending = ui.createInstance(selected, []); state.release()
    await estimating
    if (change) state.epoch++
    releaseEstimate(); await pending
    assert.equal(state.calls, change ? 0 : 1)
  }
})

const { TransactionAttemptLogger } = require('../src/app/udapp/transaction-attempt-logger')
const i18n = require('../../../libs/remix-ui/i18n')
for (const [label, input, expected] of [
  ['zero arguments', '', []],
  ['scalar', '7', ['7']],
  ['safe integer minus one', '9007199254740990', ['9007199254740990']],
  ['safe integer boundary', '9007199254740991', ['9007199254740991']],
  ['integer above Number precision', '9007199254740992', ['9007199254740992']],
  ['quoted uint256 maximum', '"115792089237316195423570985008687907853269984665640564039457584007913129639935"', ['115792089237316195423570985008687907853269984665640564039457584007913129639935']],
  ['nested and escaped arguments', '["9007199254740993", ["quoted, value"]], "hello\\\"world"', [['9007199254740993', ['quoted, value']], 'hello"world']],
  ['existing array caller', ['7'], ['7']]
]) {
  test(`QA214 manual ${label} is estimated without changing the deployment input or creating a failed attempt`, async () => {
    const { ui, state, selected } = fixture()
    const root = document.createElement('div'); document.body.append(root)
    const logger = new TransactionAttemptLogger(node => root.append(node))
    ui.logCallback = (message, context) => logger.log(message, context)
    const estimates = []; const deployments = []
    ui.runView._aiEnvironmentSnapshot = async () => ({ provider: 'injected' })
    ui.runView._aiEstimateDeploymentEnergy = async request => {
      estimates.push(request)
      return { status: 'available', energyRequired: '100', energyAvailable: '0', estimatedEnergyCostSun: '1000', bandwidthBytes: null, estimatedTotalCostSun: null }
    }
    ui.blockchain.deployContractAndLibraries = (...args) => deployments.push(args)
    const pending = ui.createInstance(selected, input); state.release(); await pending
    assert.equal(estimates.length, 1)
    assert.deepEqual(estimates[0].args, expected)
    assert.equal(deployments.length, 1)
    assert.equal(deployments[0][1], input, 'the authoritative encoder still receives the original input')
    assert.equal(logger.attempts.length, 0, 'an advisory estimate is not a submitted transaction')
    assert.match(root.textContent, /100 Energy/)
    assert.match(root.textContent, /energy burn only: 1000 SUN/)
    assert.match(root.textContent, /Bandwidth is not included/)
    assert.match(root.textContent, /account energy available: 0/)
    for (const [locale, pattern] of [['zh-CN', /仅估算能量燃烧费用/], ['zh-TW', /僅估算能量燃燒費用/], ['en', /energy burn only/]]) {
      i18n.setLocale(locale)
      assert.match(root.textContent, pattern)
      assert.match(root.textContent, /1000 SUN/)
    }
    root.remove()
  })
}

for (const mode of ['malformed-quote', 'malformed-tuple', 'raw-calldata', 'rpc-unavailable']) {
  test(`QA214 advisory ${mode} does not bypass or block the ordinary deployment encoder`, async () => {
    const { ui, state, selected } = fixture()
    let estimates = 0
    ui.runView._aiEnvironmentSnapshot = async () => ({ provider: 'injected' })
    ui.runView._aiEstimateDeploymentEnergy = async () => { estimates++; throw new Error('Synthetic estimator unavailable') }
    const args = { 'malformed-quote': '"unterminated', 'malformed-tuple': '[1', 'raw-calldata': 'raw:0x1234', 'rpc-unavailable': '7' }[mode]
    const pending = ui.createInstance(selected, args); state.release(); await pending
    assert.equal(state.calls, 1, 'normal encoding/validation remains authoritative; this fixture does not sign')
    assert.equal(estimates, mode === 'rpc-unavailable' ? 1 : 0, 'never estimate malformed or raw constructor data as parsed arguments')
  })
}

for (const [label, estimate, expected] of [
  ['zero total', { energyRequired: '0', bandwidthBytes: '0', energyAvailable: '0', estimatedTotalCostSun: '0' }, /Estimated total resource burn: 0 SUN/],
  ['known total', { energyRequired: '100', bandwidthBytes: '20', estimatedTotalCostSun: '1040' }, /Estimated total resource burn: 1040 SUN/],
  ['unknown usage or prices', { energyRequired: '100' }, /usage or price data is incomplete/]
]) {
  test(`QA214 manual estimate labels ${label} without completing another waiting attempt`, async () => {
    const { ui, state, selected } = fixture()
    const root = document.createElement('div'); document.body.append(root)
    const logger = new TransactionAttemptLogger(node => root.append(node))
    const waiting = logger.log('creation of Identity pending...')
    ui.logCallback = (message, context) => logger.log(message, context)
    ui.runView._aiEnvironmentSnapshot = async () => ({ provider: 'injected' })
    ui.runView._aiEstimateDeploymentEnergy = async () => ({ status: 'available', ...estimate })
    const pending = ui.createInstance(selected, ''); state.release(); await pending
    assert.equal(logger.attempts.length, 1)
    assert.equal(waiting.status, 'pending')
    assert.match(root.textContent, expected)
    assert.doesNotMatch(root.textContent, /Failed/)
    root.remove()
  })
}

test('failed compilation, workspace transition and last-source close invalidate deployment; Home navigation does not', () => {
  for (const event of ['solidity:compilationFailed', 'filePanel:setWorkspace', 'fileManager:noFileSelected']) {
    const handlers = {}; const artefacts = {}
    // Match Engine 0.3.42: the first callback for a listener/event wins.
    const runView = { on: (plugin, name, fn) => { handlers[plugin + ':' + name] ||= fn } }
    const logic = new Logic(artefacts, {}, {}, runView)
    let cleared = 0; let refreshed = 0; let unpublished = 0; let reset = 0
    runView.contractDropdownUI = { dropdownLogic: logic }
    runView.event = { trigger: name => { if (name === 'clearInstance') cleared++ } }
    runView._refreshExecutionPanels = () => refreshed++
    runView._clearPublishedDeployment = () => unpublished++
    runView.dappWorkbenchCard = { resetProject: () => reset++ }
    const source = ts.createSourceFile('run-tab.js', fs.readFileSync(path.resolve(__dirname, '../src/app/udapp/run-tab.js'), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
    let handler
    const visit = (node) => {
      if (ts.isBinaryExpression(node) && node.left.getText(source) === 'this._onWorkspaceChanged' && ts.isArrowFunction(node.right)) handler = node.right.getText(source)
      ts.forEachChild(node, visit)
    }
    visit(source)
    assert.ok(handler, 'load the actual workspace cleanup callback')
    runView.on('filePanel', 'setWorkspace', vm.compileFunction(`return (${handler})`).call(runView))
    const data = { contracts: [{ name: 'Identity', file: 'Identity.sol', object: { abi: [], evm: { bytecode: { object: '6000' }, deployedBytecode: { object: '6000' } } } }] }
    const compile = () => handlers['solidity:compilationFinished']('Identity.sol', { target: 'Identity.sol' }, '0.8.20', data)
    compile(); assert.equal(logic.getSelectedContract('Identity', '0.8.20').name, 'Identity')
    handlers['fileManager:noFileSelected']({ reason: 'navigation' })
    assert.equal(logic.getSelectedContract('Identity', '0.8.20').name, 'Identity')
    handlers[event](); assert.equal(logic.getSelectedContract('Identity', '0.8.20'), null)
    if (event === 'filePanel:setWorkspace') assert.deepEqual([cleared, refreshed, unpublished, reset], [1, 1, 1, 1], 'artifact invalidation must not swallow existing workspace cleanup')
    assert.equal(logic.event.emitted.at(-1)[1], false)
    compile(); assert.equal(logic.getSelectedContract('Identity', '0.8.20').name, 'Identity')
  }
})
