/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')
require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'CommonJS', target: 'ES2020' } })
const { JSDOM } = require(require.resolve('jsdom', { paths: [path.dirname(require.resolve('nightwatch/package.json'))] }))
const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://qa.invalid' })
for (const key of ['window', 'document', 'Element', 'Node', 'HTMLElement', 'MutationObserver']) global[key] = dom.window[key]
const txHelper = require('../../../libs/remix-lib/src/execution/txHelper.ts')
const txFormat = require('../../../libs/remix-lib/src/execution/txFormat.ts')
const txIntegerUtils = require('../../../libs/remix-lib/src/execution/txIntegerUtils.ts')
const util = require('../../../libs/remix-lib/src/util.ts')
const remix = { util, execution: { txHelper, txFormat, txIntegerUtils, walletProviderAdapter: { withWalletTimeout: p => p } } }
function load (file, stubs = {}, expose = '') {
  const filename = path.resolve(__dirname, '../src', file)
  const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8') + expose, { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText
  const m = new Module(filename, module); m.filename = filename; m.paths = Module._nodeModulePaths(path.dirname(filename))
  const normal = m.require.bind(m)
  m.require = name => name !== '../app/lib/transaction-attempt-context' && Object.hasOwn(stubs, name) ? stubs[name] : normal(name)
  m._compile(compiled, filename)
  return m.exports
}
let alertBody
const Multi = load('app/ui/multiParamManager.js', { '@remix-project/remix-lib': remix, '../../universal-dapp-styles': {}, './copy-to-clipboard': () => '', './modal-dialog-custom': { alert: (_, body) => { alertBody = body } } })
const { html: yo } = require('../../../libs/remix-ui/i18n/dom')
const Universal = load('app/ui/universal-dapp-ui.js', {
  '@remix-project/remix-lib': { ...remix, execution: { ...remix.execution, txFormat: { ...txFormat, decodeResponse: r => r } } },
  './multiParamManager': Multi,
  '../../universal-dapp-styles': {},
  '../../lib/helper': load('lib/helper.js', { '@remix-project/remix-lib': remix }),
  './copy-to-clipboard': () => '',
  './TreeView': class { render (value) { return yo`<span>${String(value)}</span>` } },
  './sendTxCallbacks': { getCallBacksWithContext: () => ({ confirmationCb () {}, continueCb () {}, promptCb () {} }) }
})
const Settings = load('app/tabs/runTab/settings.js', { '@remix-project/remix-lib': remix, '../styles/run-tab-styles': {}, '../../ui/copy-to-clipboard': () => '', '../../ui/modal-dialog-custom': {}, '../../ui/modaldialog': {}, '../../ui/tooltip': {}, '../../../lib/helper.js': { isNumeric: x => /^\d$/.test(x) }, '../../../lib/helper': {}, '../../../global/registry': {} })
const proxyAlerts = []
const dropdownStubs = { './model/uups-proxy': require('../src/app/tabs/runTab/model/uups-proxy-core').createUUPSProxyHelpers(remix), '@remix-project/remix-lib': remix, '../../../publishToStorage': {}, '../styles/run-tab-styles': {}, '../../ui/modal-dialog-custom': { alert: (...args) => proxyAlerts.push(args) }, '../../ui/confirmDialog': {}, '../../ui/modaldialog': {}, '../../ui/multiParamManager': Multi, '../../../lib/helper': {}, '../../../lib/query-params': {}, '../../ui/tooltip': () => {} }
const Dropdown = load('app/tabs/runTab/contractDropdown.js', dropdownStubs)
const proxyContractFactory = require('../src/app/tabs/runTab/model/uups-proxy-contract')
const history = require('../src/app/lib/tron-transaction-history')
const { normalizeTronResourceUsage } = require('../src/app/lib/tron-resource-accounting')
const { renderHistoryRow, filterHistoryEntries } = load('app/udapp/transaction-history-view.js', { '@remix-project/remix-lib': remix, '../ui/copy-to-clipboard': () => '' })
let loggerCopiedValue
const loggerCopy = getContent => {
  const button = document.createElement('button')
  button.onclick = () => { loggerCopiedValue = getContent() }
  return button
}
const logger = load('app/ui/txLogger.js', { '../../lib/events': {}, './modal-dialog-custom': {}, './transaction-display': load('app/ui/transaction-display.js', { '@remix-project/remix-lib': remix }), '@remix-project/remix-lib': remix, '../../../../../libs/remix-ui/debugger-ui/src/lib/debug-trace-capability': {}, '../../lib/helper': { shortenHexData: x => x }, './copy-to-clipboard': loggerCopy, '../../global/registry': {} }, '\nmodule.exports.testing = { createTable, tronExplorerLink, renderCall, log }').testing
const address = 'TVm22VuHmhxAuxN9f1LfpmrJTWS8aAYG9R'

function proxyReadClient (client = {}) {
  const implementation = '0x' + 'ab'.repeat(20)
  client.eth = {
    getCode: async () => '0x6000',
    getStorageAt: async (_address, slot) => { assert.equal(slot, '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc'); return '0x' + '0'.repeat(24) + implementation.slice(2) }
  }
  client.fullNode = {
    request: async (url, body, verb) => {
      assert.equal(url, 'jsonrpc'); assert.equal(verb, 'post')
      const result = body.method === 'eth_getCode' ? await client.eth.getCode(...body.params) : await client.eth.getStorageAt(...body.params)
      return { jsonrpc: '2.0', id: body.id, result }
    }
  }
  return client
}

test('proxy interface transport failures never fall back to a legacy write', async () => {
  for (const mode of ['429', '503', 'throw', 'estimation', 'legacy-revert', 'vm-error-object', 'vm-out-of-gas', 'vm-lookup-error', 'injected-revert', 'nile-execution-revert', 'modern']) {
    const ui = Object.create(Dropdown.prototype)
    const writes = []
    const logs = []
    ui.proxyDeploymentInProgress = true
    ui.runView = { isReviewModeEnabled: () => false, _deploymentExecutionContext: () => ({}), _isDeploymentContextCurrent: () => true }
    ui.logCallback = (text) => logs.push(text)
    const client = proxyReadClient()
    ui.blockchain = {
      web3: () => client,
      getProvider: () => mode === 'legacy-revert' || mode.startsWith('vm-') ? 'vm' : 'injected',
      runTx: (tx, confirmation, continuation, prompt, done) => {
        if (!tx.useCall) { writes.push(tx); return }
        if (mode === 'throw') throw new Error('network unavailable')
        if (mode === 'estimation') return continuation(new Error('node unavailable'), () => {}, () => {})
        // Match runTx's real VM callback shape; execResult is not exposed.
        if (mode === 'legacy-revert' || mode === 'injected-revert') return done('VM error: revert.\n', { result: '0x', transactionHash: '0x1234' })
        if (mode === 'vm-error-object') return done(new Error('VM error: revert.\n'), { result: '0x', transactionHash: '0x1234' })
        if (mode === 'vm-out-of-gas') return done('VM error: out of gas.\n', { result: '0x', transactionHash: '0x1234' })
        if (mode === 'vm-lookup-error') return done(new Error('Simulator lookup failed'), { result: '0x', transactionHash: '0x1234' })
        if (mode === 'nile-execution-revert') return done('Send transaction failed: REVERT opcode executed')
        if (mode === 'modern') return done(null, {}, null, Buffer.from(require('ethers').utils.defaultAbiCoder.encode(['string'], ['5.0.0']).slice(2), 'hex'))
        done(Object.assign(new Error('Request failed with status code ' + mode), { response: { status: Number(mode) } }))
      }
    }
    await ui.upgradeUUPSProxy({ name: 'Target', abi: [], object: {} }, address, { proxyAddress: address }, {}, () => {})
    if (mode === 'legacy-revert' || mode === 'vm-error-object' || mode === 'nile-execution-revert' || mode === 'modern') {
      assert.equal(writes.length, 1, mode)
      assert.equal(writes[0].data.funAbi.name, mode === 'modern' ? 'upgradeToAndCall' : 'upgradeTo', mode)
    } else {
      assert.equal(writes.length, 0, mode + ' has no upgrade request')
      assert.equal(ui.proxyDeploymentInProgress, false, mode + ' releases the busy lock')
      assert.equal(logs.filter(x => x.includes('No upgrade transaction was sent')).length, 1, mode + ' reports one refusal')
    }
  }
})

test('all Review mode deployment refusals release the proxy operation lock', () => {
  for (const method of ['deployContract', 'deployUUPSProxy', 'upgradeUUPSProxy']) {
    const ui = Object.create(Dropdown.prototype)
    ui.runView = { isReviewModeEnabled: () => true }
    ui.proxyDeploymentInProgress = true
    ui[method]()
    assert.equal(ui.proxyDeploymentInProgress, false, method)
  }
})

function param (abi, value, expanded = false) {
  let sent = null
  const view = new Multi(true, { name: 'probe', inputs: abi, stateMutability: 'pure' }, (_, values) => { sent = values }, 'arguments')
  const root = view.render(); document.body.replaceChildren(root)
  if (expanded) { view.switchMethodViewOn(); view.multiFields.querySelector('input').value = value } else view.basicInputField.value = value
  ;(expanded ? view.contractActionsContainerMulti : view.contractActionsContainerSingle).querySelector('button[data-id="probe - call"]').click()
  return { view, root, sent }
}

test('parameter disclosure uses keyboard-native buttons, preserves values and restores focus', () => {
  const { view, root } = param([{ type: 'uint256', name: 'value' }], '"9007199254740993"')
  const expand = root.querySelector('[data-id="expandMethodParameters"]')
  const collapse = root.querySelector('[data-id="collapseMethodParameters"]')
  assert.equal(expand.tagName, 'BUTTON')
  assert.equal(collapse.tagName, 'BUTTON')
  assert.equal(expand.type, 'button')
  assert.equal(expand.getAttribute('aria-expanded'), 'false')
  assert.equal(collapse.getAttribute('aria-expanded'), 'true')
  assert.equal(document.getElementById(expand.getAttribute('aria-controls')), view.contractActionsContainerMulti)
  expand.click()
  assert.equal(view.contractActionsContainerSingle.style.display, 'none')
  const input = view.multiFields.querySelector('input')
  assert.equal(document.activeElement, input)
  assert.equal(input.value, '"9007199254740993"')
  input.value = '42'; collapse.click()
  assert.equal(view.contractActionsContainerMulti.style.display, 'none')
  assert.equal(view.basicInputField.value, '"42"')
  assert.equal(document.activeElement, expand)
  const noArgs = param([], '')
  assert.equal(noArgs.view.expandButton.style.visibility, 'hidden', 'no invisible icon-only control enters the tab order for zero-argument methods')
  noArgs.root.querySelector('[data-id="expandMethodParameters"]').click()
  assert.equal(document.activeElement, noArgs.root.querySelector('[data-id="collapseMethodParameters"]'), 'zero-argument methods keep a visible keyboard focus target')
})

test('parameter disclosure keeps its compact width instead of inheriting action button sizing', () => {
  const css = require('../src/universal-dapp-styles')
  const StyledMulti = load('app/ui/multiParamManager.js', { '@remix-project/remix-lib': remix, '../../universal-dapp-styles': css, './copy-to-clipboard': () => '', './modal-dialog-custom': {} })
  for (const readOnly of [false, true]) {
    const view = new StyledMulti(readOnly, { name: 'probe', inputs: [{ type: 'uint256', name: 'value' }] }, () => {}, 'uint256 value')
    const root = view.render()
    if (readOnly) root.classList.add(css.constant)
    document.body.replaceChildren(root)
    assert.equal(window.getComputedStyle(view.expandButton).width, '12px')
    assert.equal(window.getComputedStyle(view.expandButton).marginLeft, '4px')
    assert.equal(window.getComputedStyle(root.querySelector('[data-id="collapseMethodParameters"]')).width, '100%')
    assert.equal(window.getComputedStyle(view.contractActionsContainerSingle.querySelector('button')).width, '100px')
  }
})

test('parameter switching replaces empty/missing values and never exposes stale fields after invalid syntax', () => {
  const { view, root } = param([{ type: 'string', name: 'text' }, { type: 'bool', name: 'flag' }], '"old",false')
  const inputs = view.multiFields.querySelectorAll('input')
  view.switchMethodViewOn(); view.switchMethodViewOff()
  view.basicInputField.value = '"",false'
  view.switchMethodViewOn()
  assert.deepEqual([...inputs].map(input => input.value), ['""', '"false"'])
  view.switchMethodViewOff(); view.basicInputField.value = '"new"'; view.switchMethodViewOn()
  assert.deepEqual([...inputs].map(input => input.value), ['"new"', ''])
  inputs.forEach(input => { input.value = '' }); view.switchMethodViewOff()
  assert.equal(view.basicInputField.value, '')
  view.switchMethodViewOn(); assert.deepEqual([...inputs].map(input => input.value), ['', ''])
  view.switchMethodViewOff(); view.basicInputField.value = '"broken'
  view.switchMethodViewOn()
  assert.equal(view.contractActionsContainerSingle.style.display, 'flex')
  assert.equal(view.contractActionsContainerMulti.style.display, 'none')
  assert.match(root.querySelector('[data-id="abiParameterError"]').textContent, /Check argument syntax/)
  assert.equal(document.activeElement, view.basicInputField)
})

test('expanded string fields round-trip spaces, quotes, escapes and embedded numeric text', () => {
  for (const value of ['  spaces  ', 'a"b', 'line1\nline2', '123,456', '[unfinished', 'a\\b']) {
    const { view } = param([{ type: 'string', name: 'text' }], JSON.stringify(value))
    view.switchMethodViewOn(); view.switchMethodViewOff()
    assert.deepEqual(txFormat.parseFunctionParams(view.basicInputField.value), [value])
    view.switchMethodViewOn(); view.multiFields.querySelector('input').value = value.includes('\n') ? JSON.stringify(value) : value
    assert.deepEqual(txFormat.parseFunctionParams(view.getMultiValsString()), [value])
  }
})

test('unsafe integer dialog is localized, preserves the exact value and still blocks bare expanded inputs', () => {
  const { setLocale } = require('../../../libs/remix-ui/i18n')
  for (const locale of ['zh-CN', 'zh-TW']) {
    setLocale(locale)
    for (const expanded of [false, true]) {
      const rejected = param([{ type: 'uint256', name: 'sourceName' }], '9007199254740993', expanded)
      assert.equal(rejected.sent, null)
      assert.match(alertBody.textContent, /sourceName/)
      assert.match(alertBody.textContent, /9007199254740993/)
      assert.doesNotMatch(alertBody.textContent, /exceeds|double quotes|Multiple inputs/)
    }
    assert.notEqual(param([{ type: 'uint256', name: 'sourceName' }], '"9007199254740993"').sent, null)
  }
  setLocale('en')
})

test('01/07/08: simple and expanded inputs reject invalid bool; large integer guidance and tuple structure stay lightweight', () => {
  for (const expanded of [false, true]) {
    const bad = param([{ type: 'bool', name: 'flag' }], 'falsee', expanded)
    assert.equal(bad.sent, null); assert.match(bad.root.textContent, /Enter true or false/)
    assert.notEqual(param([{ type: 'bool', name: 'flag' }], 'false', expanded).sent, null)
    const tuple = param([{ type: 'tuple', name: 'item', components: [{ name: 'amount', type: 'uint256' }, { name: 'recipient', type: 'address' }] }], `["42","${address}"]`, expanded)
    assert.match(tuple.root.querySelector('[data-id="tupleInputHint"]').textContent, /amount: uint256, recipient: address/)
  }
  param([{ type: 'uint256', name: 'n' }], '9007199254740993')
  assert.match(alertBody.textContent, /double quotes/)
  assert.notEqual(param([{ type: 'uint256', name: 'n' }], '"9007199254740993"').sent, null)
})

test('02: settings preserve TRX decimals, balance checks and unit switching use exact SUN', async () => {
  const fields = Object.fromEntries(['value', 'gasLimit', 'tokenId', 'tokenValue'].map(id => [id, { value: '0', validity: {} }]))
  fields.unit = { options: [{ dataset: { unit: 'mwei' } }], selectedIndex: 0 }
  const ui = Object.create(Settings.prototype)
  ui.el = { querySelector: key => fields[key.slice(1)] }; ui.setFieldValidationError = () => {}
  fields.value.value = '1.5'; assert.equal(ui.validateValue(), ''); assert.equal(fields.value.value, '1.5'); assert.equal(ui.getValueInSunBN().toString(), '1500000')
  let prevented = false; ui.validateInputKey({ key: '.', preventDefault: () => { prevented = true }, stopImmediatePropagation () {} }); assert.equal(prevented, false)
  fields.value.value = '0.000001'; assert.equal(ui.validateValue(), ''); assert.equal(ui.getValueInSunBN().toString(), '1')
  fields.unit.options[0].dataset.unit = 'wei'; assert.match(ui.validateValue(), /integer/)
  assert.equal(fields.value.value, '0.000001')
})

test('03: changed inputs and failed calls clear old output; a late response cannot restore it', () => {
  const callbacks = []
  const ui = new Universal({ getInputs: () => 'address a', getCurrentNetworkStatus: () => ({ network: { name: 'VM' } }), getProvider: () => 'vm', runOrCallContractMethod: (...args) => callbacks.push(args[10]) }, () => {})
  const root = ui.getCallButton({ funABI: { name: 'echoAddress', stateMutability: 'pure', inputs: [{ type: 'address', name: 'a' }] }, contractName: 'Probe' })
  document.body.replaceChildren(root)
  const input = root.querySelector('input'); const button = root.querySelector('button'); const output = root.querySelector('[data-id="contractCallResult"]')
  input.value = address; button.click(); callbacks[0](address); assert.equal(output.textContent, address)
  input.value = 'not-an-address'; input.dispatchEvent(new window.Event('input', { bubbles: true })); assert.equal(output.textContent, '')
  button.click(); assert.equal(output.textContent, '', 'encoding failure has no new output')
  callbacks[0]('late old address'); assert.equal(output.textContent, '')
})

function lowLevelInstance (withFallback = true) {
  const calls = []
  const blockchain = {
    context: () => 'vm',
    getInputs: () => '',
    getCurrentNetworkStatus: () => ({ network: { id: 'vm', name: 'VM' } }),
    getProvider: () => 'vm',
    runOrCallContractMethod: (...args) => calls.push(args)
  }
  const ui = new Universal(blockchain, () => {})
  const abi = [
    { type: 'function', name: 'set', stateMutability: 'nonpayable', inputs: [{ type: 'uint256', name: 'v' }], outputs: [] },
    { type: 'function', name: 'value', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] }
  ]
  if (withFallback) abi.push({ type: 'fallback', stateMutability: 'payable' })
  document.body.innerHTML = '<input id="value" value="0"><input id="tokenValue" value="0"><select id="unit"><option value="trx">TRX</option><option value="sun">SUN</option></select>'
  const root = ui.renderInstanceFromABI(abi, '0x' + '11'.repeat(20), 'Probe')
  document.body.append(root)
  const calldata = txHelper.encodeFunctionId(abi[0]) + '2a'.padStart(64, '0')
  root.querySelector('#deployAndRunLLTxCalldata').value = calldata
  return { root, calls, calldata, send: () => root.querySelector('#deployAndRunLLTxSendTransaction').click() }
}

test('low-level known selectors do not require an unrelated fallback function', () => {
  const h = lowLevelInstance(false)
  h.send()
  assert.equal(h.calls.length, 1)
  assert.equal(h.calls[0][2].name, 'set')
  assert.equal(h.calls[0][6], 'raw:0x' + '2a'.padStart(64, '0'))
})

test('low-level value validation shares exact TRX/SUN parsing and treats decimal zero as zero', () => {
  const h = lowLevelInstance()
  for (const value of ['0', '00', '0.0', '0.000000']) {
    document.querySelector('#value').value = value
    const before = h.calls.length
    h.send()
    assert.equal(h.calls.length, before + 1, value)
  }
  for (const value of ['0.000001', '1.5', '-1', '1.0000001']) {
    document.querySelector('#value').value = value
    const before = h.calls.length
    h.send()
    assert.equal(h.calls.length, before, value + ' cannot invoke a nonpayable method')
  }
  document.querySelector('#value').value = '0.0'
  document.querySelector('#unit').value = 'sun'
  const before = h.calls.length
  h.send()
  assert.equal(h.calls.length, before, 'fractional SUN remains invalid')
})

test('low-level writes invalidate read results and ignore an older pending read response', () => {
  const h = lowLevelInstance()
  const read = [...h.root.querySelectorAll('button')].find(button => button.textContent.trim() === 'value')
  read.click()
  h.calls[0][10]('0')
  const result = h.root.querySelector('[data-contract-call-result="read"]')
  assert.equal(result.textContent, '0')
  h.send()
  assert.match(result.textContent, /outdated/)
  h.calls[0][10]('late old result')
  assert.match(result.textContent, /outdated/)
})

function atAddress (provider, lookup) {
  const ui = Object.create(Dropdown.prototype); const events = []
  let selectedProvider = provider
  const web3 = { eth: { getCode: lookup }, trx: { getContract: lookup } }
  ui.blockchain = { web3: () => web3, getProvider: () => selectedProvider, getCurrentNetworkStatus: () => ({ network: { id: 'nile' } }) }
  ui.selectContractNames = document.createElement('select'); ui.selectContractNames.innerHTML = '<option>Probe</option>'
  ui.atAddressButtonInput = document.createElement('input'); ui.atAddressButtonInput.value = address
  ui.actualAtAddressButton = document.createElement('button'); ui.atAddressError = document.createElement('div')
  ui.event = { trigger: (...args) => events.push(args) }
  ui.dropdownLogic = { config: { get: () => 'Probe.sol' }, loadContractFromAddress: (_, confirm, callback) => callback(null, 'instance') }
  ui.getSelectedContract = () => ({ object: { abi: [] } }); ui.loadType = 'sol'
  return { ui, events, switchProvider: () => { selectedProvider = 'other' } }
}

test('05/06: reject no-code addresses inline, recover valid address, keep existing instances and reject late context', async () => {
  for (const provider of ['vm', 'injected']) {
    const empty = atAddress(provider, async () => provider === 'vm' ? '0x' : {})
    await empty.ui.loadFromAddress(); assert.match(empty.ui.atAddressError.textContent, /No contract/); assert.deepEqual(empty.events, [])
    const valid = atAddress(provider, async () => provider === 'vm' ? '0x1234' : { bytecode: '1234' })
    await valid.ui.loadFromAddress(); assert.equal(valid.events.at(-1)[0], 'newContractInstanceAdded')
  }
  const invalid = atAddress('vm', async () => '0x1234'); invalid.ui.atAddressButtonInput.value = 'not-an-address'; invalid.ui.atAddressChanged()
  assert.equal(invalid.ui.actualAtAddressButton.disabled, true); assert.match(invalid.ui.atAddressError.textContent, /valid TRON address/)
  invalid.ui.atAddressButtonInput.value = ''; invalid.ui.atAddressChanged(); assert.equal(invalid.ui.atAddressError.textContent, '')
  let finish
  const late = atAddress('vm', () => new Promise(resolve => { finish = resolve }))
  const promise = late.ui.loadFromAddress(); late.switchProvider(); finish('0x1234'); await promise; assert.deepEqual(late.events, [])
  const offline = atAddress('injected', async () => { throw new Error('offline') }); await offline.ui.loadFromAddress(); assert.match(offline.ui.atAddressError.textContent, /try again/)
})

test('04/10: actual transaction table has canonical explorer URL and known resource use, never invented zeros', () => {
  const blockchain = { getProvider: () => 'injected', getCurrentNetworkStatus: () => ({ network: { id: 'nile' } }) }
  const table = logger.createTable({ blockchain, hash: '0x' + 'a'.repeat(64), data: { envMode: 'injected' }, status: 'SUCCESS', receipt: { energyUsageTotal: '7101', netUsage: '314' } })
  assert.equal(table.querySelector('a').href, 'https://nile.tronscan.org/#/transaction/' + 'a'.repeat(64))
  const rows = [...table.querySelectorAll('tr')].map(row => [...row.querySelectorAll('td')].map(cell => cell.textContent.trim()))
  assert.ok(rows.some(([key, value]) => key === 'Energy' && value === '7101')); assert.ok(rows.some(([key, value]) => key === 'Bandwidth' && value === '314'))
  const unknown = logger.createTable({ blockchain, hash: 'a'.repeat(64), data: { envMode: 'injected' }, receipt: {} })
  assert.doesNotMatch(unknown.textContent, /Energy|Bandwidth/)
  assert.equal(normalizeTronResourceUsage({ receipt: { energy_usage_total: 7101, net_usage: 314 } }).netUsage, '314')
})

test('09: history preserves zero value, quoted big integers and concrete network without extra controls', () => {
  const entry = history.createTronTransactionHistoryEntry({ hash: 'a'.repeat(64), value: 0, funArgs: ['9007199254740993', false], funAbi: { name: 'store' } }, { status: true }, { provider: 'injected', networkId: 'nile', networkName: 'TRON' })
  assert.equal(entry.valueSun, '0'); assert.equal(entry.arguments, '["9007199254740993",false]')
  const row = renderHistoryRow(entry, {}, () => {})
  assert.match(row.textContent, /Nile/); assert.match(row.textContent, /9007199254740993/); assert.match(row.textContent, /0 SUN/)
  assert.equal(row.querySelectorAll('button').length, 0)
  const long = history.createTronTransactionHistoryEntry({ hash: 'b'.repeat(64), funArgs: ['x'.repeat(3000)] }, { status: true }, { provider: 'injected', networkId: 'nile' })
  history.upsertTronTransactionHistory(long)
  history.upsertTronTransactionHistory(history.createTronTransactionHistoryEntry({ hash: 'b'.repeat(64) }, { status: true }, { provider: 'injected', networkId: 'nile' }))
  assert.equal(history.listTronTransactionHistory({})[0].argumentsTruncated, true)
})

test('11: TRC10 combination has the same actionable message in UI and shared runtime validation', async () => {
  const ui = Object.create(Settings.prototype)
  const { BN } = require('ethereumjs-util')
  const message = await ui.validateTrc10Transfer(new BN(0), new BN(1))
  assert.equal(message, txIntegerUtils.validateTrc10Inputs(0, 1)); assert.match(message, /valid Token ID/)
})

test('B02: DApp preview reads the selected directory and rejects late workspace results', async () => {
  const reads = []
  let resolveRead
  let workspace = 'qa'
  const { renderDappWorkbench } = load('app/udapp/dapp-workbench-ui.js', {
    './dapp-preview-window': { openDappPreviewWindow: async (_, read) => { await read(); return { opened: true } } }
  })
  const root = renderDappWorkbench.call({
    _activeWorkspaceName: () => workspace,
    _createCollapsibleModule: ({ content }) => content,
    aiExportDappProject: ({ dir }) => { reads.push(dir); return new Promise(resolve => { resolveRead = resolve }) },
    aiInspectDappProject: async () => ({ ok: true })
  })
  const directory = root.querySelector('[data-id="dappDirectory"]')
  const preview = root.querySelector('[data-id="dappOpenPreview"]')
  const status = root.querySelector('[data-id="dappWorkbenchStatus"]')
  directory.value = 'custom-dapp'
  await root.querySelector('[data-id="dappInspect"]').onclick()
  const opening = preview.onclick()
  resolveRead({ ok: true, files: { 'preview.html': 'current' } }); await opening
  assert.deepEqual(reads, ['custom-dapp']); assert.match(status.textContent, /opened/)
  directory.value = 'missing'
  await root.querySelector('[data-id="dappInspect"]').onclick()
  const invalid = preview.onclick(); resolveRead({ ok: false }); await invalid
  assert.deepEqual(reads, ['custom-dapp', 'missing']); assert.match(status.textContent, /invalid/)
  const late = preview.onclick(); workspace = 'another'; root.resetProject()
  resolveRead({ ok: true, files: { 'preview.html': 'stale' } }); await late
  assert.equal(status.textContent, 'Workspace changed. Check the current project.')
})

test('B03: dynamic node status follows both Chinese locales without translating endpoint data', () => {
  const { setLocale } = require('../../../libs/remix-ui/i18n')
  const { renderFullNodeWizardState } = load('app/udapp/tronbox-fullnode-integration.js')
  const instance = { _fullNodeWizardState: { status: 'ready', endpoint: 'https://qa.invalid', network: 'nile', health: { ok: true, chainParameterCount: 4 }, message: 'Read-only FullNode diagnostics completed.' } }
  for (const field of ['Status', 'Endpoint', 'Network', 'Identity', 'Health', 'Message']) instance['fullNodeWizard' + field] = document.createElement('div')
  renderFullNodeWizardState(instance)
  for (const locale of ['zh-CN', 'zh-TW']) {
    setLocale(locale)
    assert.match(instance.fullNodeWizardEndpoint.textContent, /https:\/\/qa.invalid/)
    assert.doesNotMatch(instance.fullNodeWizardMessage.textContent, /diagnostics completed/)
    assert.doesNotMatch(instance.fullNodeWizardHealth.textContent, /Read-only health/)
    assert.match(instance.fullNodeWizardHealth.textContent, /4/)
  }
  setLocale('en')
})

test('O03: restore preview identifies destination and skipped paths without overwrite controls', async () => {
  let dialog
  const { confirmWorkspaceRestore } = load('app/udapp/workspace-restore-preview.js', { '../ui/modaldialog': (...args) => { dialog = args } })
  const preview = { files: [{ targetPath: 'new.sol', conflict: false }, { targetPath: '<existing>.sol', conflict: true }] }
  const approved = confirmWorkspaceRestore(preview, 'qa-target')
  assert.match(dialog[1].textContent, /qa-target/); assert.match(dialog[1].textContent, /Add 1 file/); assert.match(dialog[1].textContent, /Skip: <existing>.sol/)
  assert.equal(dialog[1].querySelector('existing'), null, 'paths are text, never HTML')
  dialog[3].fn(); assert.equal(await approved, false)
  const empty = confirmWorkspaceRestore({ files: [preview.files[1]] }, 'qa-target')
  assert.equal(dialog[2].label, 'Close'); dialog[2].fn(); assert.equal(await empty, false)
})

test('O04: transaction history shows bandwidth and distinguishes zero fee from unknown', () => {
  const row = entry => renderHistoryRow({ provider: 'injected', ...entry }, {}, () => {}).textContent
  assert.match(row({ resourceUsage: { netUsage: '707' }, actualFeeSun: '0' }), /Bandwidth: 707/)
  assert.match(row({ actualFeeSun: '0' }), /Transaction fee \(SUN\): 0/)
  assert.match(row({}), /Transaction fee \(SUN\): Unknown/)
})

test('O01/B01: snapshot row keeps account count and cancellation does not restore', async () => {
  const { renderVMSnapshots } = load('app/udapp/execution-tools-ui.js', { '../tabs/styles/run-tab-styles': {}, '../ui/tooltip': () => {} })
  let restored = 0
  let approved = false
  const originalConfirm = window.confirm
  window.confirm = message => { assert.match(message, /Recorder journal will be cleared/); return approved }
  const instance = { _createCollapsibleModule: ({ content }) => content, aiListVMSnapshots: async () => ({ snapshots: [{ id: 'qa', label: 'qa', accountCount: 16 }] }), aiRestoreVMSnapshot: async () => { restored++; return { ok: true } } }
  renderVMSnapshots.call(instance)
  await new Promise(resolve => setImmediate(resolve))
  assert.match(instance.vmSnapshotCard.textContent, /16 accounts/)
  await instance.vmSnapshotCard.querySelector('[data-id="vmSnapshotRestore"]').onclick()
  assert.equal(restored, 0)
  approved = true
  await instance.vmSnapshotCard.querySelector('[data-id="vmSnapshotRestore"]').onclick()
  assert.equal(restored, 1)
  window.confirm = originalConfirm
})

test('B06: a late old-network history response cannot replace the new environment', async () => {
  const { renderTransactionHistory } = load('app/udapp/execution-tools-ui.js', {
    '../tabs/styles/run-tab-styles': {},
    '../ui/tooltip': () => {},
    './transaction-history-view': { filterHistoryEntries, renderHistoryRow: entry => yo`<details>${entry.contractName}</details>` }
  })
  const callbacks = []
  let network = 'nile'
  const instance = { _createCollapsibleModule: ({ content }) => content, _transactionHistoryContext: () => ({ provider: network, sessionId: 'qa' }), aiListTransactionHistory: () => new Promise(resolve => callbacks.push(resolve)) }
  renderTransactionHistory.call(instance)
  network = 'vm'; const current = instance._renderTransactionHistory()
  callbacks[1]({ entries: [{ contractName: 'current VM', provider: 'vm', sessionId: 'qa' }] }); await current
  callbacks[0]({ entries: [{ contractName: 'stale Nile', provider: 'injected' }] })
  await new Promise(resolve => setImmediate(resolve))
  assert.match(instance.transactionHistoryCard.textContent, /current VM/)
  assert.doesNotMatch(instance.transactionHistoryCard.textContent, /stale Nile/)
})

test('same-name contracts bind selection to the exact compiler source file', () => {
  const Logic = load('app/tabs/runTab/model/dropdownlogic.js', { '@remix-project/remix-lib': remix, '@remix-project/remix-solidity': {} })
  const contracts = ['A.sol', 'B.sol'].map((file, index) => ({ file, name: 'Twin', object: { abi: [{ type: 'function', name: index ? 'second' : 'first', inputs: [] }], evm: { bytecode: { object: String(index + 1) }, deployedBytecode: {} } } }))
  const compiler = { visitContracts: callback => { for (const contract of contracts) { if (callback(contract)) return } }, getContract: () => contracts[0] }
  const logic = Object.create(Logic.prototype); logic.compilersArtefacts = { v1: compiler, __last: compiler }
  assert.equal(logic.getSelectedContract('Twin', 'v1'), null, 'ambiguous AI names must not select the first artifact')
  assert.equal(logic.getSelectedContract('Twin', 'v1', 'B.sol').abi[0].name, 'second')
  assert.equal(logic.getSelectedContract('Missing', 'v1'), null)
  const ui = Object.create(Dropdown.prototype)
  ui.dropdownLogic = logic; ui.selectContractNames = document.createElement('select')
  for (const method of ['enableAtAddress', 'enableContractNames', 'setInputParamsPlaceHolder', 'setCompFailsVisible']) ui[method] = () => {}
  ui.updateCompiledContracts(true, compiler, 'v1')
  assert.equal(new Set([...ui.selectContractNames.options].map(option => option.value)).size, 2)
  ui.selectContractNames.selectedIndex = 1
  assert.equal(ui.getSelectedContract().contract.file, 'B.sol')
  assert.equal(ui.getSelectedContract().bytecodeObject, '2')
})

test('At Address discards a lookup if the ABI editor changes while awaiting the node', async () => {
  let finish; let content = '[{"type":"function","name":"old","inputs":[]}]'
  const pending = atAddress('vm', () => new Promise(resolve => { finish = resolve }))
  pending.ui.dropdownLogic.config.get = () => 'Probe.abi'
  pending.ui.dropdownLogic.editor = { currentContent: () => content }
  const lookup = pending.ui.loadFromAddress()
  content = '[]'; finish('0x1234'); await lookup
  assert.deepEqual(pending.events, [], 'the old address lookup cannot register a new ABI')
})

test('ABI file selection accepts case variants without reusing a Solidity compilation', () => {
  const ui = Object.create(Dropdown.prototype)
  for (const field of ['createPanel', 'orLabel', 'contractNamesContainer', 'abiLabel']) ui[field] = document.createElement('div')
  ui.selectContractNames = document.createElement('select')
  ui.atAddressButtonInput = document.createElement('input')
  ui.atAddressButtonInput.value = 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb'
  let enabled = false
  ui.enableAtAddress = value => { enabled = value }
  for (const file of ['Probe.abi', 'Probe.ABI', 'nested/Probe.AbI']) {
    ui.dropdownLogic = { config: { get: () => file } }
    ui.changeCurrentFile(file)
    assert.equal(ui.loadType, 'abi', file)
    assert.equal(ui.contractNamesContainer.style.display, 'block', file)
    assert.equal(ui.createPanel.style.display, 'none', file)
    assert.equal(enabled, true, file)
    assert.equal(ui.lastCompilationMatchesCurrentFile({}), false, file)
  }
  for (const file of ['notxabi', 'Probe.abi.json', null]) {
    ui.changeCurrentFile(file)
    assert.equal(ui.loadType, 'other', String(file))
    assert.equal(enabled, false, String(file))
  }
})

test('ABI address loading parses the editor for case variants, not similar suffixes', () => {
  const Logic = load('app/tabs/runTab/model/dropdownlogic.js', { '@remix-project/remix-lib': remix, '@remix-project/remix-solidity': {} })
  const logic = Object.create(Logic.prototype)
  const abi = [{ type: 'function', name: 'readValue', inputs: [] }]
  logic.editor = { currentContent: () => JSON.stringify(abi) }
  for (const file of ['Probe.abi', 'Probe.ABI', 'nested/Probe.AbI', 'notxabi', 'Probe.abi.json', null]) {
    logic.config = { get: () => file }
    let confirmed = false
    let result
    logic.loadContractFromAddress('unused', proceed => { confirmed = true; proceed() }, (...args) => { result = args })
    const isABI = ['Probe.abi', 'Probe.ABI', 'nested/Probe.AbI'].includes(file)
    assert.equal(confirmed, isABI, String(file))
    assert.deepEqual(result, isABI ? [null, 'abi', abi] : [null, 'instance'], String(file))
  }
})

test('transaction JSON round-trip preserves zero indexes, blocks and transfer metadata', () => {
  const entry = history.createTronTransactionHistoryEntry({ hash: 'c'.repeat(64), tokenValue: 0, feeLimit: 0 }, { blockNumber: 0, transactionIndex: 0, status: true }, { provider: 'vm', networkId: 'vm' })
  const delivered = JSON.parse(JSON.stringify(entry))
  assert.equal(delivered.transactionIndex, '0'); assert.equal(delivered.blockNumber, '0')
  assert.equal(delivered.evidence.blockNumber, '0'); assert.equal(delivered.tokenValue, '0'); assert.equal(delivered.feeLimitSun, '0')
})

test('transaction history clear reports a storage refusal instead of silently doing nothing', async () => {
  const messages = []
  const { renderTransactionHistory } = load('app/udapp/execution-tools-ui.js', { '../tabs/styles/run-tab-styles': {}, '../ui/tooltip': message => messages.push(message), './transaction-history-view': { filterHistoryEntries, renderHistoryRow: () => yo`<div></div>` } })
  const instance = { _createCollapsibleModule: ({ content }) => content, _transactionHistoryContext: () => ({ provider: 'vm' }), aiListTransactionHistory: async () => ({ entries: [] }), aiClearTransactionHistory: async () => ({ ok: false, message: 'Local history could not be cleared.' }) }
  const old = window.confirm; window.confirm = () => true
  try {
    renderTransactionHistory.call(instance)
    await instance.transactionHistoryCard.querySelector('[data-id="transactionHistoryClear"]').onclick()
    assert.equal(messages.length, 1)
  } finally { window.confirm = old }
})

test('EX-07: real call details display and copy VM byte returns as ABI-consumable hex', () => {
  const { utils } = require('ethers')
  const encoded = utils.defaultAbiCoder.encode(['uint256'], [42])
  const bytes = utils.arrayify(encoded)
  const padded = Buffer.concat([Buffer.from([255]), Buffer.from(bytes), Buffer.from([255])])
  const cases = [
    ['VM Uint8Array', bytes, encoded],
    ['Buffer subarray', padded.subarray(1, -1), encoded],
    ['legacy number array', Array.from(bytes), encoded],
    ['existing hex string', encoded, encoded],
    ['empty VM bytes', new Uint8Array(), '0x'],
    ['empty legacy bytes', [], '0x'],
    ['no return field', undefined, null]
  ]
  for (const [name, returnValue, expected] of cases) {
    const original = JSON.stringify(returnValue)
    const block = document.createElement('div')
    block.className = 'block'
    const row = logger.renderCall({ blockchain: { getProvider: () => 'vm' } }, {
      tx: { hash: '0x' + 'a'.repeat(64), from: address, input: '0x1234', returnValue, isCall: true },
      resolvedData: { contractName: 'ReturnControl', fn: 'read()', params: {} }
    })
    block.appendChild(row)
    document.body.replaceChildren(block)
    row.querySelector(':scope > div').click()
    const outputRow = [...row.querySelectorAll('tr')].find(element => element.firstElementChild.textContent.trim() === 'output')
    if (expected === null) {
      assert.equal(outputRow, undefined, name)
      continue
    }
    assert.equal(outputRow.lastElementChild.textContent.trim(), expected, name + ' visible raw bytes')
    loggerCopiedValue = undefined
    outputRow.querySelector('button').click()
    assert.equal(loggerCopiedValue, expected, name + ' copy callback bytes')
    if (expected !== '0x') assert.equal(utils.defaultAbiCoder.decode(['uint256'], loggerCopiedValue)[0].toString(), '42', name + ' independent consumer')
    assert.equal(JSON.stringify(returnValue), original, name + ' must not mutate receipt bytes')
  }
})

test('receipt detail lookup and cache ignore another transaction hash', async () => {
  const hash = 'ab'.repeat(32)
  let lookups = 0
  let resolver
  const { makeUdapp } = load('app/udapp/make-udapp.js', {
    '../../global/registry': { put: () => {} },
    '@remix-project/remix-lib': { util: { tConvertLogs: () => {} }, execution: { EventsDecoder: class {} } }
  })
  const blockchain = {
    event: { register: () => {} },
    executionContext: { isVM: () => false },
    web3: () => ({
      trx: {
        getUnconfirmedTransactionInfo: async () => {
          const foreign = ++lookups === 1
          return { id: foreign ? 'cd'.repeat(32) : '0x' + hash.toUpperCase(), blockNumber: 12, fee: foreign ? 999 : 10, contract_address: '41' + (foreign ? '1' : '2').repeat(40), receipt: { result: 'SUCCESS' } }
        }
      }
    }),
    getTxListener: ({ api }) => { resolver = api.resolveReceipt; return { startListening: () => {} } },
    startListening: () => {}
  }
  makeUdapp(blockchain, {}, () => {})
  const resolveReceipt = () => new Promise((resolve, reject) => resolver({ hash, contractAddress: '0x' + '2'.repeat(40) }, (error, receipt) => error ? reject(error) : resolve(receipt)))
  const receipt = await resolveReceipt()
  assert.equal(lookups, 2)
  assert.equal(receipt.contractAddress, '0x' + '2'.repeat(40))
  assert.equal(receipt.feeSun, '10')
  assert.deepEqual(await resolveReceipt(), receipt)
  assert.equal(lookups, 2, 'only the matching receipt is cached')
})

test('receipt detail timeout does not cache a fallback address over later matching evidence', async () => {
  const FakeTimers = require(require.resolve('@sinonjs/fake-timers', { paths: [path.resolve(__dirname, '../../../libs/remix-lib')] }))
  const clock = FakeTimers.install({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  try {
    const hash = 'ab'.repeat(32)
    let foreign = true
    let lookups = 0
    let resolver
    const { makeUdapp } = load('app/udapp/make-udapp.js', {
      '../../global/registry': { put: () => {} },
      '@remix-project/remix-lib': { util: { tConvertLogs: () => {} }, execution: { EventsDecoder: class {} } }
    })
    makeUdapp({
      event: { register: () => {} },
      executionContext: { isVM: () => false },
      web3: () => ({
        trx: {
          getUnconfirmedTransactionInfo: async () => {
            lookups++
            return { id: foreign ? 'cd'.repeat(32) : hash, blockNumber: 12, fee: 10, contract_address: '41' + '2'.repeat(40), receipt: { result: 'SUCCESS' } }
          }
        }
      }),
      getTxListener: ({ api }) => { resolver = api.resolveReceipt; return { startListening: () => {} } },
      startListening: () => {}
    }, {}, () => {})
    const resolveReceipt = () => new Promise((resolve, reject) => resolver({ hash, contractAddress: '0x' + '2'.repeat(40) }, (error, receipt) => error ? reject(error) : resolve(receipt)))
    const first = resolveReceipt()
    await clock.tickAsync(8100)
    assert.equal((await first).status, undefined, 'fallback address alone has no known execution status')
    const priorLookups = lookups
    foreign = false
    const recovered = await resolveReceipt()
    assert.equal(lookups, priorLookups + 1, 'a fresh lookup must not hit the incomplete cache entry')
    assert.equal(recovered.status, 'SUCCESS')
    assert.equal(recovered.feeSun, '10')
  } finally { clock.uninstall() }
})

test('expanding an extra argument rejects it without altering either parameter view', () => {
  const view = new Multi(true, { name: 'sum', inputs: [{ name: 'a', type: 'uint256' }, { name: 'b', type: 'uint256' }] }, () => {}, 'uint256 a, uint256 b')
  document.body.appendChild(view.render())
  view.basicInputField.value = '7,8'
  view.switchMethodViewOn(); view.switchMethodViewOff()
  const before = [...view.multiFields.querySelectorAll('input')].map(e => e.value)
  view.basicInputField.value = '7,8,9'
  view.switchMethodViewOn()
  assert.equal(view.basicInputField.value, '7,8,9')
  assert.equal(view.contractActionsContainerMulti.style.display, 'none')
  assert.deepEqual([...view.multiFields.querySelectorAll('input')].map(e => e.value), before)
  assert.match(view.parameterError.textContent, /syntax/)
})

test('late receipt clears only its unchanged submitted value form', () => {
  const ui = Object.create(Settings.prototype)
  ui.el = document.createElement('div')
  for (const [id, value] of Object.entries({ value: '12', tokenId: '1000001', tokenValue: '3', unit: 'trx', txorigin: 'accountA' })) {
    const input = document.createElement('input'); input.id = id; input.value = value; ui.el.appendChild(input)
  }
  ui._transactionDrafts = new WeakMap()
  ui.setFieldValidationError = () => {}
  let context = { provider: 'injected', host: 'nile', network: 'Nile' }
  ui.accountContext = () => context
  const capture = () => { const tx = {}; ui._transactionDrafts.set(tx, { values: ui.transactionValueDraft(), context }); return tx }
  const normal = capture(); ui.resetSubmittedValueDraft(normal)
  assert.deepEqual(['value', 'tokenId', 'tokenValue'].map(id => ui.el.querySelector('#' + id).value), ['0', '0', '0'])
  for (const id of ['value', 'tokenId', 'tokenValue', 'unit', 'txorigin']) {
    const tx = capture(); ui.el.querySelector('#' + id).value = 'later-' + id
    const expected = ui.transactionValueDraft(); ui.resetSubmittedValueDraft(tx)
    assert.equal(ui.transactionValueDraft(), expected, id)
  }
  const tx = capture(); context = { ...context, host: 'shasta', network: 'Shasta' }
  const expected = ui.transactionValueDraft(); ui.resetSubmittedValueDraft(tx)
  assert.equal(ui.transactionValueDraft(), expected)
  ui.resetSubmittedValueDraft({}); assert.equal(ui.transactionValueDraft(), expected)
})

test('expanded argument labels target unique inputs across repeated contract cards', () => {
  const allIds = new Set()
  for (let i = 0; i < 2; i++) {
    const view = new Multi(true, { name: 'sum', inputs: [{ name: 'a', type: 'uint256' }, { name: 'b', type: 'uint256' }] }, () => {}, 'uint256 a, uint256 b')
    document.body.appendChild(view.render())
    view.multiFields.querySelectorAll('input').forEach(field => {
      assert.ok(field.id)
      assert.ok(!allIds.has(field.id))
      allIds.add(field.id)
      assert.equal(field.labels.length, 1)
      assert.equal(field.labels[0].control, field)
    })
  }
})

test('late balance validation cannot change errors or approve a replaced form', async () => {
  const BN = require('ethereumjs-util').BN
  const ui = Object.create(Settings.prototype)
  ui.el = document.createElement('div')
  for (const [id, value] of Object.entries({ value: '999', tokenId: '1000002', tokenValue: '1', unit: 'trx', txorigin: 'accountA' })) {
    const input = document.createElement('input'); input.id = id; input.value = value; ui.el.appendChild(input)
  }
  let release
  const errors = {}
  ui.setFieldValidationError = (id, error = '') => { errors[id] = error }
  ui.validateValue = () => { errors.value = ''; return '' }
  ui.validateValueExtend = () => ''
  ui.getSelectedAccount = () => ui.el.querySelector('#txorigin').value
  ui.getValueInSunBN = () => new BN(ui.el.querySelector('#value').value).muln(1000000)
  ui.accountContext = () => ({ provider: 'injected', host: 'nile', network: 'Nile' })
  ui.blockchain = { getBalanceInEther: (_account, cb) => { release = () => cb(null, 10) }, toWei: n => String(BigInt(n) * 1000000n) }
  const pending = ui.validateTrxBalance()
  ui.el.querySelector('#value').value = '0'
  await ui.validateTrxBalance()
  release()
  assert.match(await pending, /inputs changed/)
  assert.equal(errors.value, '')
  ui.validateTrc10Transfer = () => new Promise(resolve => { release = () => resolve('No asset') })
  const tokenPending = ui.validateTrc10Fields()
  ui.el.querySelector('#tokenValue').value = '0'
  errors.tokenValue = 'newer error'
  release()
  assert.match(await tokenPending, /inputs changed/)
  assert.equal(errors.tokenValue, 'newer error')
})

test('TRC10 balance modal uses the shipped BN constructor and updates only after a successful write', () => {
  const modal = load('app/ui/modal-dialog-custom.js', {
    './modaldialog.js': (_title, body) => body,
    './styles/modal-dialog-custom-styles': {},
    '../../lib/helper.js': { shortenAddress: value => value },
    '@remix-project/remix-lib': remix
  })
  const writes = []; const errors = []
  const provider = { setTRC10Balance: (...args) => writes.push(args) }
  const body = modal.promptTRC10Creation('0x5B38Da6a701c568545dCfcB03FcB875f56beddC4', {}, provider, error => errors.push(error))
  document.body.replaceChildren(body)
  document.querySelector('#promptTokenId').value = '1000009'
  document.querySelector('#promptTokenVal').value = '23'
  document.querySelector('#promptTokenSet').click()
  assert.equal(writes.length, 1)
  assert.deepEqual(writes[0].slice(1, 3), ['1000009', '23'])
  assert.equal(document.querySelector('#promptTokenId1000009'), null)
  writes[0][3]()
  assert.match(document.querySelector('#promptTokenId1000009').textContent, /23/)
  document.querySelector('#promptTokenVal').value = ''
  document.querySelector('#promptTokenSet').click()
  assert.equal(writes.length, 1)
  assert.equal(errors[0], 'Token value must be a positive number')
  document.querySelector('#promptTokenId').value = '01000009'
  document.querySelector('#promptTokenVal').value = '5'
  document.querySelector('#promptTokenSet').click()
  assert.deepEqual(writes[1].slice(1, 3), ['1000009', '5'])
  writes[1][3]()
  assert.equal(document.querySelectorAll('#promptTokens > div').length, 1)
  assert.match(document.querySelector('#promptTokenId1000009').textContent, /5/)
})

test('proxy retry retains the original context and account for both second-step entry points', async () => {
  for (const method of ['deployUUPSProxy', 'upgradeUUPSProxy']) {
    for (const mutation of ['unchanged', 'network', 'workspace', 'epoch', 'account', 'walletAccount', 'provider']) {
      const ui = Object.create(Dropdown.prototype)
      let current = { provider: 'injected', network: { id: 'nile' }, workspace: 'A', contextEpoch: 1 }
      let account = address
      let wallet = proxyReadClient({ defaultAddress: { base58: address } })
      let retry
      let writes = 0
      let probes = 0
      const deployedContracts = []
      ui.runView = {
        isReviewModeEnabled: () => false,
        settingsUI: { getSelectedAccount: () => account },
        _deploymentExecutionContext: () => ({ ...current }),
        _isDeploymentContextCurrent: captured => captured.workspace === current.workspace && captured.network.id === current.network.id && captured.contextEpoch === current.contextEpoch
      }
      ui.logCallback = (_text, context) => { if (context?.retry) retry = context.retry }
      ui.blockchain = {
        getProvider: () => 'injected',
        web3: () => wallet,
        deployContractAndLibraries: (_contract, _args, _metadata, _libraries, callbacks) => {
          deployedContracts.push(_contract)
          writes++
          callbacks.statusCb('creation of Proxy pending...')
          callbacks.finalCb(new Error('synthetic pre-broadcast refusal'))
        },
        runTx: (tx, _confirmation, _continuation, _prompt, done) => {
          if (!tx.useCall) { writes++; return done(new Error('synthetic pre-broadcast refusal'), { walletRejected: true, broadcastStarted: false, nothingSent: true }) }
          probes++
          done(null, {}, null, Buffer.from(require('ethers').utils.defaultAbiCoder.encode(['string'], ['5.0.0']).slice(2), 'hex'))
        }
      }
      const target = { name: 'Target', abi: [], object: {}, metadata: '{}' }
      const plan = { proxyAddress: address, initializerData: '0x' }
      const preparedProxy = proxyContractFactory.createProxyContract(target, remix.execution.txHelper)
      await ui[method](target, address, plan, {}, () => {}, undefined, preparedProxy)
      assert.equal(writes, 1, method + ' initial second step')
      assert.equal(typeof retry, 'function', method + ' exposes a retry closure')
      if (mutation === 'network') current = { ...current, network: { id: 'shasta' } }
      if (mutation === 'workspace') current = { ...current, workspace: 'B' }
      if (mutation === 'epoch') current = { ...current, contextEpoch: 2 }
      if (mutation === 'account') account = 'TAnotherAccount'
      if (mutation === 'walletAccount') wallet.defaultAddress.base58 = 'TAnotherAccount'
      if (mutation === 'provider') wallet = { ...wallet }
      const previousProbes = probes
      if (mutation === 'unchanged') {
        await retry()
        assert.equal(writes, 2, method + ' valid retry is still available')
        if (method === 'deployUUPSProxy') {
          assert.equal(deployedContracts[0], preparedProxy)
          assert.equal(deployedContracts[1], preparedProxy, 'retry reuses the already-prepared artifact without another download')
        }
      } else {
        assert.throws(retry, /context changed/, method + ' ' + mutation)
        assert.equal(writes, 1, method + ' stale retry sends nothing')
        assert.equal(probes, previousProbes, method + ' stale retry does not even query old addresses on the new chain')
      }
    }
  }
})

test('QA214 actual proxy retry buttons reuse the implementation through the Blockchain status producer', async () => {
  const { TransactionAttemptLogger } = require('../src/app/udapp/transaction-attempt-logger')
  const source = fs.readFileSync(path.resolve(__dirname, '../src/blockchain/blockchain.js'), 'utf8')
  const stubs = {}
  for (const match of source.matchAll(/(?:from\s+|require\()['"]([^'"]+)['"]/g)) stubs[match[1]] = {}
  stubs['ethereumjs-util'] = require('ethereumjs-util')
  stubs['@remix-project/remix-lib'] = { ...remix, execution: { ...remix.execution, runtimeFacade: {} }, helpers: {} }
  stubs['./transaction-network-security'] = require('../src/blockchain/transaction-network-security')
  stubs['../app/tabs/runTab/model/recorded-compiler'] = require('../src/app/tabs/runTab/model/recorded-compiler')
  stubs['../app/ui/transaction-status'] = require('../src/app/ui/transaction-status')
  const Blockchain = load('blockchain/blockchain.js', stubs)
  for (const method of ['deployUUPSProxy', 'upgradeUUPSProxy']) {
    for (const outcome of ['refused', 'reverted', 'unknown']) {
      const ui = Object.create(Dropdown.prototype)
      const chain = Object.create(Blockchain.prototype)
      const logger = new TransactionAttemptLogger(node => document.body.append(node))
      const writes = []
      const wallet = proxyReadClient({ defaultAddress: { base58: address } })
      ui.blockchain = chain
      ui.runView = {
        isReviewModeEnabled: () => false,
        settingsUI: { getSelectedAccount: () => address },
        _deploymentExecutionContext: () => ({ provider: 'injected', network: { id: 'nile' }, workspace: 'A', contextEpoch: 1 }),
        _isDeploymentContextCurrent: () => true
      }
      ui.logCallback = (message, context) => logger.log(message, context)
      chain.getProvider = () => 'injected'
      chain.web3 = () => wallet
      chain.runTx = (tx, _confirm, _continue, _prompt, done) => {
        if (tx.useCall) return done(null, {}, null, Buffer.from(require('ethers').utils.defaultAbiCoder.encode(['string'], ['5.0.0']).slice(2), 'hex'))
        writes.push(tx)
        if (writes.length > 1) return // second wallet request remains pending
        const result = outcome === 'refused'
          ? { walletRejected: true, broadcastStarted: false, nothingSent: true }
          : { transactionHash: 'd'.repeat(64), receipt: { status: false }, ...(outcome === 'unknown' ? { broadcastUncertain: true } : {}) }
        done(new Error(outcome), result)
      }
      const target = { name: 'ExistingImplementation', abi: [], object: {}, metadata: '{}' }
      const plan = { proxyAddress: address, initializerData: '0x' }
      const proxy = proxyContractFactory.createProxyContract(target, remix.execution.txHelper)
      await ui[method](target, address, plan, {}, () => {}, undefined, proxy)
      assert.equal(writes.length, 1, method + '/' + outcome)
      assert.equal(logger.attempts.length, 1, 'pending and completion must retain one identity through the UI wrapper')
      const first = logger.attempts[0]
      assert.equal(first.status, outcome === 'unknown' ? 'unknown' : 'error')
      const retry = first.root.querySelector('[data-id=transactionAttemptRetry]')
      assert.equal(Boolean(retry), outcome !== 'unknown')
      if (!retry) continue
      retry.click()
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(writes.length, 2)
      assert.equal(writes[1].to, writes[0].to)
      assert.equal(writes[1].data.dataHex, writes[0].data.dataHex, 'reuse the existing implementation and exact second-step calldata')
      assert.equal(logger.attempts.length, 2)
      assert.equal(logger.attempts[1].context.retryOf, first.number)
      assert.equal(logger.attempts[1].status, 'pending')
      if (method === 'deployUUPSProxy') assert.equal(writes[1].data.contractName, 'ERC1967Proxy', 'never redeploy the implementation')
    }
  }
})

test('implementation receipt cannot authorize either proxy step for a new account', async () => {
  for (const type of ['deploy', 'upgrade']) {
    for (const mutation of ['unchanged', 'selected-account', 'wallet-account', 'both']) {
      const ui = Object.create(Dropdown.prototype)
      const compiler = {}
      const wallet = proxyReadClient({ defaultAddress: { base58: address } })
      const selected = { name: 'Target', bytecodeObject: '6000', contract: { file: 'Target.sol' }, compiler, isOverSizeLimit: () => false }
      const origin = { provider: 'injected', workspace: 'A', network: { id: 'nile' }, contextEpoch: 1 }
      const registrations = []
      const nextSteps = []
      const logs = []
      let account = address
      let completion
      ui.runView = {
        isReviewModeEnabled: () => false,
        call: async () => null,
        settingsUI: { getSelectedAccount: () => account, transactionValueDraft: () => account },
        _deploymentExecutionContext: () => ({ ...origin }),
        _isDeploymentContextCurrent: captured => captured.contextEpoch === origin.contextEpoch && captured.workspace === origin.workspace
      }
      ui.dropdownLogic = { compilersArtefacts: { __last: compiler }, getCompilerContracts: () => ({}) }
      ui.blockchain = {
        getProvider: () => 'injected',
        web3: () => wallet,
        deployContractAndLibraries: (_contract, _args, _metadata, _libraries, callbacks) => { completion = callbacks }
      }
      ui.logCallback = (message, context) => logs.push({ message, context })
      ui.registerContractInstance = (...args) => registrations.push(args)
      ui.deployUUPSProxy = ui.upgradeUUPSProxy = (...args) => nextSteps.push(args)
      ui.proxyDeploymentInProgress = true
      const alertCount = proxyAlerts.length
      await ui.createInstance(selected, [], { type, proxyAddress: address, initializerData: '0x' })
      assert.ok(completion, 'the initial implementation operation started normally')
      if (mutation === 'selected-account' || mutation === 'both') account = 'TAnotherAccount'
      if (mutation === 'wallet-account' || mutation === 'both') wallet.defaultAddress.base58 = 'TAnotherAccount'
      // Match Blockchain.createContract: first report success, then pass its
      // real implementation address to the parent operation's callback.
      completion.statusCb('creation of Target succeeded.', { phase: 'success', operation: 'creation of Target' })
      completion.finalCb(null, selected, address)
      assert.equal(registrations.length, 1, 'the successful implementation remains visible')
      assert.deepEqual(logs.map(entry => entry.context.phase), ['success'], 'the mined first transaction is not reclassified as failed')
      if (mutation === 'unchanged') {
        assert.equal(nextSteps.length, 1, type + ' continues normally')
        const inherited = nextSteps[0][5]
        assert.equal(inherited.account, address)
        assert.equal(inherited.walletAccount, address)
        assert.equal(inherited.walletProvider, wallet)
        assert.equal(proxyAlerts.length, alertCount)
      } else {
        assert.equal(nextSteps.length, 0, type + ' does not start a new-account proxy step')
        assert.equal(ui.proxyDeploymentInProgress, false)
        assert.equal(proxyAlerts.length, alertCount + 1)
        assert.equal(proxyAlerts.at(-1)[0], 'Implementation deployed')
        assert.match(proxyAlerts.at(-1)[1], /proxy step was not sent/)
      }
    }
  }
})

function proxyPreparationFixture (artifactModule) {
  const stubs = { ...dropdownStubs, './model/uups-proxy-contract': artifactModule }
  const DeferredDropdown = load('app/tabs/runTab/contractDropdown.js', stubs)
  const ui = Object.create(DeferredDropdown.prototype)
  const compiler = {}
  const selected = { name: 'Target', abi: [], bytecodeObject: '6000', contract: { file: 'Target.sol' }, compiler, isOverSizeLimit: () => false }
  const state = {
    context: { provider: 'injected', workspace: 'A', contextEpoch: 1 },
    wallet: { defaultAddress: { base58: address } },
    account: address,
    value: '0',
    fee: '400000000',
    metadata: 0,
    writes: 0
  }
  ui.runView = {
    isReviewModeEnabled: () => false,
    call: async () => { state.metadata++; return null },
    settingsUI: {
      getSelectedAccount: () => state.account,
      transactionValueDraft: () => JSON.stringify([state.account, state.value]),
      el: { querySelector: () => ({ value: state.fee }) }
    },
    _deploymentExecutionContext: () => ({ ...state.context }),
    _isDeploymentContextCurrent: captured => captured.contextEpoch === state.context.contextEpoch && captured.workspace === state.context.workspace && captured.provider === state.context.provider
  }
  ui.dropdownLogic = { compilersArtefacts: { __last: compiler }, getCompilerContracts: () => ({}) }
  ui.blockchain = {
    getProvider: () => state.context.provider,
    web3: () => state.wallet,
    deployContractAndLibraries: () => { state.writes++ }
  }
  ui.logCallback = () => {}
  ui.proxyDeploymentInProgress = true
  return { ui, state, selected, stubs }
}

test('proxy artifact loading precedes all writes and rechecks every original intent field', async () => {
  for (const change of ['unchanged', 'provider', 'workspace', 'epoch', 'wallet', 'account', 'wallet-account', 'value', 'fee', 'artifact']) {
    let release
    const { ui, state, selected } = proxyPreparationFixture(new Promise(resolve => { release = () => resolve(proxyContractFactory) }))
    const pending = ui.createInstance(selected, [], { type: 'deploy', initializerData: '0x' })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(state.writes, 0, 'no implementation may be sent while its proxy artifact is unavailable')
    assert.equal(state.metadata, 0, 'the loader is the actual awaited pre-write boundary')
    if (change === 'provider') state.context.provider = 'vm'
    if (change === 'workspace') state.context.workspace = 'B'
    if (change === 'epoch') state.context.contextEpoch++
    if (change === 'wallet') state.wallet = { ...state.wallet }
    if (change === 'account') state.account = 'TAnotherAccount'
    if (change === 'wallet-account') state.wallet.defaultAddress.base58 = 'TAnotherAccount'
    if (change === 'value') state.value = '42'
    if (change === 'fee') state.fee = '1000000'
    if (change === 'artifact') ui.dropdownLogic.compilersArtefacts.__last = {}
    release()
    await pending
    assert.equal(state.writes, change === 'unchanged' ? 1 : 0, change)
    if (change !== 'unchanged') assert.equal(ui.proxyDeploymentInProgress, false, change + ' releases busy')
  }
})

test('a failed proxy artifact load sends nothing and a new user attempt retries the loader', async () => {
  let rejectLoad
  const { ui, state, selected, stubs } = proxyPreparationFixture(new Promise((resolve, reject) => { rejectLoad = reject }))
  const pending = ui.createInstance(selected, [], { type: 'deploy', initializerData: '0x' })
  await new Promise(resolve => setImmediate(resolve))
  rejectLoad(new Error('synthetic chunk transport failure'))
  await pending
  assert.equal(state.writes, 0)
  assert.equal(state.metadata, 0)
  assert.equal(ui.proxyDeploymentInProgress, false)
  assert.match(proxyAlerts.at(-1)[1], /No transaction was sent/)
  stubs['./model/uups-proxy-contract'] = proxyContractFactory
  ui.proxyDeploymentInProgress = true
  await ui.createInstance(selected, [], { type: 'deploy', initializerData: '0x' })
  assert.equal(state.writes, 1)
  assert.equal(state.metadata, 1)
})

function addressRecordingFixture (extraABI = []) {
  const { EventManager } = require('../../../libs/remix-lib/src/eventManager.ts')
  const helper = load('lib/helper.js', { '@remix-project/remix-lib': remix })
  const Recorder = load('app/tabs/runTab/model/recorder.js', {
    '@remix-project/remix-lib': { ...remix, EventManager },
    '../../../../lib/helper': helper
  })
  const sender = util.addressToHex(address)
  const blockchain = { event: new EventManager(), getAccounts: callback => callback(null, [sender]) }
  const recorder = new Recorder(blockchain)
  const target = helper.addressToString('0x' + 'ab'.repeat(20))
  const router = helper.addressToString('0x' + 'bc'.repeat(20))
  const newTarget = helper.addressToString('0x' + 'cd'.repeat(20))
  const newRouter = helper.addressToString('0x' + 'de'.repeat(20))
  const targetABI = [{ type: 'constructor', inputs: [], stateMutability: 'nonpayable' }, ...extraABI]
  const forwardABI = { type: 'function', name: 'forward', inputs: [{ name: 'nextValue', type: 'uint256' }], outputs: [], stateMutability: 'nonpayable' }
  const routerABI = [{ type: 'constructor', inputs: [{ name: 'targetAddress', type: 'address' }], stateMutability: 'nonpayable' }, forwardABI]
  const record = (timestamp, contractName, abi, funAbi, parameters, to, created) => {
    let payload
    const input = Array.isArray(parameters) ? parameters.map(value => JSON.stringify(value)).join(',') : parameters
    txFormat.buildData(contractName, { evm: { bytecode: { object: '6000' } } }, {}, !to, funAbi, input, (error, data) => {
      assert.ifError(error)
      payload = { ...data, contractABI: abi }
    })
    assert.ok(payload, 'the actual txFormat producer encoded the submitted arguments')
    blockchain.event.trigger('initiatingTransaction', [timestamp, { from: sender, to, value: '0' }, payload])
    blockchain.event.trigger('transactionExecuted', [null, sender, to, payload.dataHex, false, { receipt: { status: true, contractAddress: created && Buffer.from(created.slice(2), 'hex') } }, timestamp, payload])
    return payload
  }
  record(100, 'Target', targetABI, targetABI[0], [], null, target)
  const replay = scenario => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Recorder did not settle its caller within 1s')), 1000)
    recorder.run(scenario.transactions, scenario.accounts, {}, scenario.abis, scenario.linkReferences, () => {}, () => {}, () => {}, () => {}, () => {}, () => {}, null, error => {
      clearTimeout(timer)
      error ? reject(new Error(error)) : resolve()
    })
  })
  return { recorder, blockchain, record, replay, target, router, newTarget, newRouter, targetABI, routerABI, forwardABI }
}

test('Recorder address identity survives real encoding, JSON, replay and TronBox consumers', async () => {
  const { utils } = require('ethers')
  const exporter = require('../src/app/tabs/runTab/model/tronbox-export')
  for (const representation of ['checksum', 'lower-hex', 'upper-hex', 'tron-hex', 'upper-tron-hex', 'base58']) {
    const f = addressRecordingFixture()
    const variants = {
      checksum: f.target,
      'lower-hex': f.target.toLowerCase(),
      'upper-hex': '0x' + f.target.slice(2).toUpperCase(),
      'tron-hex': '41' + f.target.slice(2).toLowerCase(),
      'upper-tron-hex': '41' + f.target.slice(2).toUpperCase(),
      base58: util.addressToBase58(f.target)
    }
    const argument = variants[representation]
    const payload = f.record(200, 'Router', f.routerABI, f.routerABI[0], [argument], null, f.router)
    f.record(300, 'Router', f.routerABI, f.forwardABI, ['73'], f.router)
    assert.deepEqual(payload.funArgs, [argument], 'recording never rewrites the producer payload')
    const scenario = JSON.parse(JSON.stringify(f.recorder.getAll()))
    const approvedJSON = JSON.stringify(scenario)
    assert.deepEqual(scenario.transactions[1].record.parameters, ['created{100}'], representation)
    assert.equal(scenario.transactions[2].record.to, 'created{200}')
    const values = new Map([[f.target.toLowerCase(), 0], [f.newTarget.toLowerCase(), 0]])
    let replayedTarget
    f.blockchain.runTx = (tx, confirmation, continuation, prompt, done) => {
      if (!tx.to) {
        if (tx.data.contractName === 'Router') {
          replayedTarget = utils.defaultAbiCoder.decode(['address'], '0x' + tx.data.dataHex.replace(/^0x/, '').slice(4))[0]
        }
        return done(null, { receipt: { status: true } }, Buffer.from((tx.data.contractName === 'Target' ? f.newTarget : f.newRouter).slice(2), 'hex'))
      }
      assert.equal(tx.to, f.newRouter, 'the replay call targets its newly created router')
      const decoded = new utils.Interface([f.forwardABI]).decodeFunctionData('forward', tx.data.dataHex)
      values.set(replayedTarget.toLowerCase(), decoded[0].toNumber())
      done(null, { receipt: { status: true } })
    }
    await f.replay(scenario)
    assert.equal(replayedTarget, f.newTarget, representation + ' is encoded against the replay deployment')
    assert.equal(values.get(f.target.toLowerCase()), 0, 'the old target remains untouched')
    assert.equal(values.get(f.newTarget.toLowerCase()), 73, 'the new target receives the replayed write')
    assert.equal(JSON.stringify(scenario), approvedJSON, 'replay leaves the approved JSON unchanged')

    const migration = exporter.scenarioToMigration(scenario)
    const migrated = new Map([[f.target, 0], [f.newTarget, 0]])
    let migrationTarget
    const instances = {
      Target: { address: f.newTarget },
      Router: { address: f.newRouter, forward: value => migrated.set(migrationTarget, Number(value)) }
    }
    const artifacts = Object.fromEntries(Object.keys(instances).map(name => [name, { name, deployed: async () => instances[name] }]))
    const migrationModule = { exports: null }
    require('node:vm').runInNewContext(migration, { module: migrationModule, artifacts: { require: name => artifacts[name] } })
    await migrationModule.exports({
      deploy: async (artifact, target) => { if (artifact.name === 'Router') migrationTarget = target }
    }, 'nile', [])
    assert.equal(migrationTarget, f.newTarget, 'the actual generated TronBox migration uses its new deployment')
    assert.equal(migrated.get(f.target), 0)
    assert.equal(migrated.get(f.newTarget), 73)
  }
})

test('Recorder normalizes only ABI address leaves in real nested arguments', async () => {
  const { utils } = require('ethers')
  const f = addressRecordingFixture()
  const base58 = util.addressToBase58(f.target)
  const hex = f.target.toLowerCase()
  const external = util.addressToBase58(f.router)
  const constructorABI = {
    type: 'constructor',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'targets', type: 'address[2]' },
      { name: 'groups', type: 'tuple[]', components: [{ name: 'target', type: 'address' }, { name: 'label', type: 'string' }, { name: 'data', type: 'bytes' }] },
      { name: 'external', type: 'address' },
      { name: 'text', type: 'string' },
      { name: 'raw', type: 'bytes' }
    ]
  }
  const parameters = [[base58, '41' + hex.slice(2)], [['0x' + hex.slice(2).toUpperCase(), base58, hex]], external, base58, hex]
  f.record(200, 'Router', [constructorABI], constructorABI, parameters, null, f.router)
  const scenario = JSON.parse(JSON.stringify(f.recorder.getAll()))
  assert.deepEqual(scenario.transactions[1].record.parameters, [['created{100}', 'created{100}'], [['created{100}', base58, hex]], external, base58, hex])
  assert.deepEqual(parameters, [[base58, '41' + hex.slice(2)], [['0x' + hex.slice(2).toUpperCase(), base58, hex]], external, base58, hex], 'original arrays are unchanged')
  let decoded
  f.blockchain.runTx = (tx, confirmation, continuation, prompt, done) => {
    if (tx.data.contractName === 'Target') return done(null, { receipt: { status: true } }, Buffer.from(f.newTarget.slice(2), 'hex'))
    decoded = utils.defaultAbiCoder.decode(constructorABI.inputs.map(txHelper.makeFullTypeDefinition), '0x' + tx.data.dataHex.replace(/^0x/, '').slice(4))
    done(null, { receipt: { status: true } }, Buffer.from(f.newRouter.slice(2), 'hex'))
  }
  await f.replay(scenario)
  assert.deepEqual([...decoded[0]], [f.newTarget, f.newTarget])
  assert.equal(decoded[1][0][0], f.newTarget)
  assert.equal(decoded[1][0][1], base58, 'string containing a created address stays literal')
  assert.equal(decoded[1][0][2], hex, 'bytes containing a created address stay literal')
  assert.equal(decoded[2], f.router, 'external addresses are not relocated')
  assert.equal(decoded[3], base58)
  assert.equal(decoded[4], hex)

  const migration = require('../src/app/tabs/runTab/model/tronbox-export').scenarioToMigration(scenario)
  const migrationModule = { exports: null }
  let migrationParameters
  require('node:vm').runInNewContext(migration, {
    module: migrationModule,
    artifacts: { require: name => ({ name, deployed: async () => ({ address: name === 'Target' ? f.newTarget : f.newRouter }) }) }
  })
  await migrationModule.exports({ deploy: async (artifact, ...args) => { if (artifact.name === 'Router') migrationParameters = args } }, 'nile', [])
  assert.deepEqual(JSON.parse(JSON.stringify(migrationParameters)), [[f.newTarget, f.newTarget], [[f.newTarget, base58, hex]], external, base58, hex], 'TronBox resolves only the nested address leaves from the same JSON')

  const fresh = addressRecordingFixture()
  const literal = ['created{100}', 'created{missing}', 'not-an-address', external]
  assert.deepEqual(fresh.recorder._tokenizeCreatedAddresses(literal, literal.map(() => ({ type: 'address' }))), literal, 'existing markers and unknown addresses are not rewritten')
  assert.deepEqual(fresh.recorder._tokenizeCreatedAddresses([{ target: base58, label: base58, data: hex }], [{ type: 'tuple', components: constructorABI.inputs[1].components }]), [{ target: 'created{100}', label: base58, data: hex }], 'named tuples use the same type-aware walk')
})

test('Recorder persists canonical tuple signatures and only recovers unambiguous legacy records', async () => {
  const { utils } = require('ethers')
  const method = {
    type: 'function',
    name: 'configure',
    stateMutability: 'nonpayable',
    outputs: [],
    inputs: [{ name: 'entries', type: 'tuple[]', components: [{ name: 'amount', type: 'uint256' }, { name: 'enabled', type: 'bool' }] }]
  }
  const other = { ...method, inputs: [{ ...method.inputs[0], components: [{ name: 'account', type: 'address' }, { name: 'enabled', type: 'bool' }] }] }
  for (const variant of ['canonical', 'legacy', 'ambiguous-canonical', 'ambiguous-legacy', 'wrong-signature']) {
    const f = addressRecordingFixture(variant.startsWith('ambiguous') ? [method, other] : [method])
    f.record(200, 'Target', f.targetABI, method, [[['73', true]]], f.target)
    const scenario = JSON.parse(JSON.stringify(f.recorder.getAll()))
    assert.equal(scenario.transactions[1].record.inputs, '((uint256,bool)[])', 'the real producer includes tuple components')
    if (variant.endsWith('legacy')) scenario.transactions[1].record.inputs = '(tuple[])'
    if (variant === 'wrong-signature') scenario.transactions[1].record.inputs = '(bytes32)'
    const writes = []
    f.blockchain.runTx = (tx, confirmation, continuation, prompt, done) => {
      if (!tx.to) return done(null, {}, Buffer.from(f.newTarget.slice(2), 'hex'))
      writes.push(new utils.Interface([method]).decodeFunctionData('configure', tx.data.dataHex))
      done(null, {})
    }
    if (variant === 'ambiguous-legacy' || variant === 'wrong-signature') {
      await assert.rejects(f.replay(scenario), /cannot resolve abi/, variant)
      assert.equal(writes.length, 0, 'a missing signature never authorizes a guessed overload')
    } else {
      await f.replay(scenario)
      assert.equal(writes.length, 1, variant)
      assert.equal(writes[0][0][0][0].toString(), '73')
      assert.equal(writes[0][0][0][1], true)
    }
  }
})

test('Recorder canonical raw constructors preserve values, relocate addresses and reach both consumers', async () => {
  const { utils, BigNumber } = require('ethers')
  const plain = value => Array.isArray(value) ? value.map(plain) : BigNumber.isBigNumber(value) ? value.toString() : value
  for (const mode of ['uint', 'large-integer', 'address', 'tuple-address', 'literal-bytes', 'empty', 'library']) {
    const f = addressRecordingFixture()
    let inputs = [{ type: 'uint256' }]
    let args = [mode === 'large-integer' ? '9007199254740993' : '73']
    let saved = args
    let expected = args
    if (mode === 'address') {
      inputs = [{ type: 'address' }]
      args = [f.target]
      saved = ['created{100}']
      expected = [f.newTarget]
    } else if (mode === 'tuple-address') {
      inputs = [{ type: 'tuple[]', components: [{ type: 'address' }, { type: 'uint256' }, { type: 'string' }, { type: 'bytes' }, { type: 'bool' }] }]
      args = [[[f.target, '9007199254740993', f.target, f.target.toLowerCase(), false]]]
      saved = [[['created{100}', '9007199254740993', f.target, f.target.toLowerCase(), false]]]
      expected = [[[f.newTarget, '9007199254740993', f.target, f.target.toLowerCase(), false]]]
    } else if (mode === 'literal-bytes') {
      inputs = [{ type: 'bytes' }, { type: 'string' }]
      args = [f.target.toLowerCase(), f.target]
      saved = args
      expected = args
    } else if (mode === 'empty') {
      inputs = []
      args = saved = expected = []
    }
    const constructorABI = { type: 'constructor', inputs, stateMutability: 'nonpayable' }
    const types = inputs.map(txHelper.makeFullTypeDefinition)
    const raw = utils.defaultAbiCoder.encode(types, args)
    const payload = f.record(200, 'Router', [constructorABI], constructorABI, 'raw:' + raw, null, f.router)
    assert.equal(payload.dataHex, '6000' + raw.slice(2), 'initial raw deployment bytes are unchanged')
    assert.equal(payload.rawConstructorArgs, undefined, 'canonical bytes have one typed representation, not two competing inputs')
    const scenario = JSON.parse(JSON.stringify(f.recorder.getAll()))
    const recorded = scenario.transactions[1].record
    assert.equal(Object.hasOwn(recorded, 'rawConstructorArgs'), false)
    assert.deepEqual(recorded.parameters, saved, mode)
    assert.equal(recorded.bytecode, '6000', 'creation code is separate from arguments')
    if (mode === 'library') {
      recorded.bytecode = '60' + '_'.repeat(40) + '00'
      recorded.linkReferences = { 'Lib.sol': { L: [{ start: 1, length: 20 }] } }
      scenario.linkReferences = { L: 'created{100}' }
    }
    const approvedJSON = JSON.stringify(scenario)
    let replayed
    f.blockchain.runTx = (tx, confirmation, continuation, prompt, done) => {
      if (tx.data.contractName === 'Target') return done(null, {}, Buffer.from(f.newTarget.slice(2), 'hex'))
      replayed = tx.data.dataHex
      done(null, {}, Buffer.from(f.newRouter.slice(2), 'hex'))
    }
    await f.replay(scenario)
    const expectedCode = mode === 'library' ? '60' + f.newTarget.slice(2).toLowerCase() + '00' : '6000'
    assert.equal(replayed, '0x' + expectedCode + utils.defaultAbiCoder.encode(types, expected).slice(2), mode)
    assert.deepEqual(plain(utils.defaultAbiCoder.decode(types, '0x' + replayed.slice(2 + expectedCode.length))), expected)
    assert.equal(JSON.stringify(scenario), approvedJSON)

    if (mode === 'library') continue // Dedicated existing export tests cover library manifests.
    const migration = require('../src/app/tabs/runTab/model/tronbox-export').scenarioToMigration(scenario)
    const migrationModule = { exports: null }
    let migrationArgs
    require('node:vm').runInNewContext(migration, {
      module: migrationModule,
      artifacts: { require: name => ({ name, deployed: async () => ({ address: name === 'Target' ? f.newTarget : f.newRouter }) }) }
    })
    await migrationModule.exports({
      deploy: async (artifact, ...values) => {
        if (artifact.name === 'Router') migrationArgs = plain(utils.defaultAbiCoder.decode(types, utils.defaultAbiCoder.encode(types, values)))
      }
    }, 'nile', [])
    assert.deepEqual(migrationArgs, expected, 'the real generated TronBox migration uses the same typed identity and values')
  }
})

async function assertRawReplayRefused (replay) {
  // QA251 #4: removing the rejection must fail an assertion, not leave the
  // whole test process hanging on the deliberately non-completing write stub.
  let timeout
  try {
    const result = await Promise.race([
      replay.then(() => ({ status: 'resolved' }), error => ({ status: 'rejected', error })),
      new Promise(resolve => { timeout = setTimeout(() => resolve({ status: 'still pending' }), 1000) })
    ])
    assert.equal(result.status, 'rejected', 'raw constructor replay must reject before any write')
    assert.match(result.error.message, /Raw constructor arguments cannot be safely replayed/)
  } finally { clearTimeout(timeout) }
}

test('Recorder preserves non-canonical constructor bytes but refuses replay before any write', async () => {
  for (const raw of ['0x', '0x' + '49'.padStart(64, '0') + '00']) {
    const f = addressRecordingFixture()
    const constructorABI = { type: 'constructor', inputs: [{ type: 'uint256' }], stateMutability: 'nonpayable' }
    const payload = f.record(200, 'Router', [constructorABI], constructorABI, 'raw:' + raw, null, f.router)
    assert.equal(payload.dataHex, '6000' + raw.slice(2), 'the original raw deployment is not blocked or rewritten')
    const scenario = JSON.parse(JSON.stringify(f.recorder.getAll()))
    assert.equal(scenario.transactions[1].record.rawConstructorArgs, raw)
    assert.deepEqual(scenario.transactions[1].record.parameters, [])
    let writes = 0
    f.blockchain.runTx = () => { writes++ }
    await assertRawReplayRefused(f.replay(scenario))
    assert.equal(writes, 0, 'no preceding deployment is sent in an unreplayable scenario')
  }
})

test('Recorder rejects malformed or misplaced raw constructor tails before any replay write', async () => {
  for (const mutation of [
    record => { record.rawConstructorArgs = null },
    record => { record.rawConstructorArgs = '0x0' },
    record => { record.rawConstructorArgs = '0xzz' },
    record => { record.rawConstructorArgs = '0x0x00' },
    record => { record.rawConstructorArgs = '00' },
    record => { record.type = 'function' },
    record => { record.to = 'created{100}' },
    record => { record.parameters = ['73'] }
  ]) {
    const f = addressRecordingFixture()
    const scenario = JSON.parse(JSON.stringify(f.recorder.getAll()))
    const record = scenario.transactions[0].record
    record.rawConstructorArgs = '0x'
    mutation(record)
    let writes = 0
    f.blockchain.runTx = () => { writes++ }
    await assertRawReplayRefused(f.replay(scenario))
    assert.equal(writes, 0)
  }
})

test('Recorder resolves legal uint and int ABI aliases canonically without guessing duplicate signatures', async () => {
  const { utils } = require('ethers')
  for (const variant of ['canonical', 'legacy', 'ambiguous']) {
    const method = { type: 'function', name: 'set', inputs: [{ type: 'uint' }, { type: 'int' }], outputs: [], stateMutability: 'nonpayable' }
    const sameCanonical = { ...method, inputs: [{ type: 'uint256' }, { type: 'int256' }] }
    const f = addressRecordingFixture(variant === 'ambiguous' ? [method, sameCanonical] : [method])
    f.record(200, 'Target', f.targetABI, method, ['73', '-7'], f.target)
    const scenario = JSON.parse(JSON.stringify(f.recorder.getAll()))
    assert.equal(scenario.transactions[1].record.inputs, '(uint256,int256)')
    if (variant === 'legacy') scenario.transactions[1].record.inputs = '(uint,int)'
    const writes = []
    f.blockchain.runTx = (tx, confirmation, continuation, prompt, done) => {
      if (!tx.to) return done(null, {}, Buffer.from(f.newTarget.slice(2), 'hex'))
      writes.push(new utils.Interface([method]).decodeFunctionData('set', tx.data.dataHex).map(value => value.toString()))
      done(null, {})
    }
    if (variant === 'ambiguous') {
      await assert.rejects(f.replay(scenario), /cannot resolve abi/)
      assert.deepEqual(writes, [])
    } else {
      await f.replay(scenario)
      assert.deepEqual(writes, [['73', '-7']], variant)
    }
  }
})

test('QA214 library rejection and encoding failure settle the actual deployment caller', () => {
  const source = fs.readFileSync(path.resolve(__dirname, '../src/blockchain/blockchain.js'), 'utf8')
  const stubs = {}
  for (const match of source.matchAll(/(?:from\s+|require\()['"]([^'"]+)['"]/g)) stubs[match[1]] = {}
  stubs['ethereumjs-util'] = require('ethereumjs-util')
  const rejected = new Error('Transaction cancelled: declined in wallet. Nothing was broadcast.')
  const encoding = new Error('Constructor arguments are invalid.')
  for (const error of [rejected, encoding]) {
    stubs['@remix-project/remix-lib'] = {
      execution: {
        runtimeFacade: {},
        txFormat: {
          buildData: (_name, _object, _contracts, _deploy, _abi, _args, done) => done(error),
          encodeConstructorCallAndLinkLibraries: (_object, _args, _abi, _refs, _links, done) => done(error)
        }
      },
      helpers: {}
    }
    const Blockchain = load('blockchain/blockchain.js', stubs)
    for (const method of ['deployContractAndLibraries', 'deployContractWithLibrary']) {
      const chain = Object.create(Blockchain.prototype)
      const final = []; const messages = []; let created = 0
      chain.createContract = () => created++
      const selected = { name: 'UsesLibrary', getConstructorInterface: () => ({ inputs: [] }) }
      chain[method](selected, [], {}, {}, { statusCb: value => messages.push(value), finalCb: value => final.push(value) })
      assert.deepEqual(final, [error], method + ' releases the caller through its terminal callback')
      assert.equal(created, 0)
      assert.equal(messages.length, 1)
    }
  }
})

test('QA212 late known and unknown receipts retain the request workspace across decode awaits', () => {
  for (const known of [false, true]) {
    for (const decodeFails of [false, true]) {
      const logged = []
      const command = data => logged.push({ workspace: 'WRONG-current', data })
      command.forWorkspace = (workspace, data) => logged.push({ workspace, data })
      let finish
      const tx = { hash: 'synthetic', pendingTransactionSnapshot: { workspace: 'original' } }
      const self = { txListener: { resolvedTransaction: () => known ? { contractName: 'C' } : null }, _deps: { compilersArtefacts: {} }, eventsDecoder: { parseLogs: (...args) => { finish = args.at(-1) } }, logKnownTX: command, logUnknownTX: command }
      logger.log(self, tx, { status: true })
      if (known) finish(decodeFails ? new Error('synthetic decode failure') : null, [])
      assert.equal(logged.length, 1)
      assert.equal(logged[0].workspace, 'original')
      assert.equal(logged[0].data.tx, tx)
    }
  }
})

test('QA204 actual Blockchain runTx publishes compiler boundaries to the Recorder event', async () => {
  const source = fs.readFileSync(path.resolve(__dirname, '../src/blockchain/blockchain.js'), 'utf8')
  const stubs = {}
  for (const match of source.matchAll(/(?:from\s+|require\()['"]([^'"]+)['"]/g)) stubs[match[1]] = {}
  stubs['ethereumjs-util'] = require('ethereumjs-util')
  stubs['../app/lib/workspace-output-scopes'] = require('../src/app/lib/workspace-output-scopes')
  stubs.async = require('async')
  stubs['./transaction-network-security'] = require('../src/blockchain/transaction-network-security')
  stubs['@remix-project/remix-lib'] = { execution: { runtimeFacade: { createRuntimeFacade: () => ({ validateTransaction: () => ({ ok: true }), createTransactionSummary: () => ({}), createTransactionSnapshot: () => ({}) }) } }, helpers: {} }
  const Blockchain = load('blockchain/blockchain.js', stubs)
  const { EventManager, loadRecorderModel } = require('./helpers/recorder-model-fixture')
  const chain = Object.create(Blockchain.prototype)
  chain.event = new EventManager()
  chain.getAccounts = cb => cb(null, ['sender'])
  chain._bindReviewCancellation = state => state
  chain.executionContext = { isVM: () => true, getProvider: () => 'vm', web3: () => ({}) }
  chain.web3 = () => ({})
  chain.transactionContextAPI = {}
  chain.txRunner = { rawRun: () => {} }
  const recorder = new (loadRecorderModel())(chain)
  const data = { dataHex: '600000', contractName: 'Banner', contractBytecode: '600000', contractABI: [], funAbi: { type: 'constructor', inputs: [] }, funArgs: [], creationSourceMap: '0:1:0;1:1:0', runtimeSourceMap: '2:1:0', deployedBytecode: '00' }
  const published = new Promise(resolve => chain.event.register('initiatingTransaction', (_timestamp, _tx, payload) => resolve(payload)))
  chain.runTx({ from: 'sender', value: 0, gasLimit: 400000000, useCall: false, data }, () => {}, () => {}, () => {}, error => { if (error) throw error })
  const payload = await published
  assert.equal(payload.creationSourceMap, data.creationSourceMap)
  assert.equal(payload.runtimeSourceMap, data.runtimeSourceMap)
  assert.equal(payload.deployedBytecode, data.deployedBytecode)
  const record = recorder.getAll().transactions[0].record
  assert.equal(record.creationSourceMap, data.creationSourceMap)
  assert.deepEqual(record.deployedBytecode, { object: '00', sourceMap: '2:1:0' })
})

test('QA258 Blockchain preserves runner cancellation metadata through actual constructor completion', () => {
  const source = fs.readFileSync(path.resolve(__dirname, '../src/blockchain/blockchain.js'), 'utf8')
  const stubs = {}
  for (const match of source.matchAll(/(?:from\s+|require\()['"]([^'"]+)['"]/g)) stubs[match[1]] = {}
  stubs['ethereumjs-util'] = require('ethereumjs-util')
  stubs['./transaction-network-security'] = require('../src/blockchain/transaction-network-security')
  stubs['@remix-project/remix-lib'] = { execution: { runtimeFacade: {} }, helpers: {} }
  const Blockchain = load('blockchain/blockchain.js', stubs)
  const chain = Object.create(Blockchain.prototype)
  const proof = { walletRejected: true, broadcastStarted: false, nothingSent: true }
  chain.runTx = (_args, _confirmation, _continue, _prompt, done) => done('declined', proof)
  let actual
  chain.createContract({ name: 'C' }, null, null, null, null, (...args) => { actual = args }, null, () => {})
  assert.equal(actual[0], 'creation of C errored: declined')
  assert.equal(actual[3], proof)
})

test('QA258 a constructor refusal does not claim that earlier library transactions were never sent', () => {
  const source = fs.readFileSync(path.resolve(__dirname, '../src/blockchain/blockchain.js'), 'utf8')
  const stubs = {}
  for (const match of source.matchAll(/(?:from\s+|require\()['"]([^'"]+)['"]/g)) stubs[match[1]] = {}
  stubs['ethereumjs-util'] = require('ethereumjs-util')
  stubs['../app/tabs/runTab/model/recorded-compiler'] = require('../src/app/tabs/runTab/model/recorded-compiler')
  stubs['./transaction-network-security'] = require('../src/blockchain/transaction-network-security')
  stubs['@remix-project/remix-lib'] = {
    execution: {
      runtimeFacade: {},
      txFormat: {
        buildData: (_name, _object, _contracts, _deploy, _abi, _args, done, _status, deployLibrary) => {
          deployLibrary({ data: {} }, () => done(null, {}))
        }
      }
    },
    helpers: {}
  }
  const Blockchain = load('blockchain/blockchain.js', stubs)
  const chain = Object.create(Blockchain.prototype)
  const proof = { walletRejected: true, broadcastStarted: false, nothingSent: true }
  chain.runTx = (_args, _confirmation, _continue, _prompt, done) => done(null, {})
  chain.createContract = (_contract, _data, _continue, _prompt, _confirmation, finish) => finish('declined', null, null, proof)
  let result
  chain.deployContractAndLibraries({ name: 'C', getConstructorInterface: () => ({}) }, [], null, {}, { statusCb: () => {}, finalCb: (_error, _contract, _address, value) => { result = value } })
  assert.equal(result.priorTransactions, true)
  assert.equal(require('../src/app/ui/transaction-status').isWalletRejectedBeforeBroadcast(result), false)
})

test('QA250-92 an inactive account is labelled only when both resource and account RPCs succeed empty', () => {
  const ui = Object.create(Settings.prototype)
  ui.el = document.createElement('div'); ui.el.innerHTML = '<div id="accountSummary"></div>'
  ui.blockchain = { getProvider: () => 'injected' }
  for (const [resources, account, inactive] of [[{}, {}, true], [{}, { address }, false], [null, {}, false], [{}, null, false]]) {
    ui.renderAccountSummary(resources, account)
    assert.equal(ui.el.querySelectorAll('[data-id=walletAccountInactive]').length, inactive ? 1 : 0)
    assert.match(ui.el.querySelector('[data-id=walletResources]').textContent, resources ? /0 Energy.*0 Bandwidth/ : /— Energy.*— Bandwidth/)
  }
  ui.renderAccountSummary({}, {}, true)
  assert.equal(ui.el.querySelectorAll('[data-id=walletAccountInactive]').length, 0)
})

test('QA258 actual library linking preserves first-signature cancellation without hiding earlier submissions', async () => {
  const source = fs.readFileSync(path.resolve(__dirname, '../src/blockchain/blockchain.js'), 'utf8')
  const stubs = {}
  for (const match of source.matchAll(/(?:from\s+|require\()['"]([^'"]+)['"]/g)) stubs[match[1]] = {}
  stubs['ethereumjs-util'] = require('ethereumjs-util')
  stubs['../app/ui/transaction-status'] = require('../src/app/ui/transaction-status')
  stubs['../app/tabs/runTab/model/recorded-compiler'] = require('../src/app/tabs/runTab/model/recorded-compiler')
  stubs['./transaction-network-security'] = require('../src/blockchain/transaction-network-security')
  stubs['@remix-project/remix-lib'] = { execution: { runtimeFacade: {}, txFormat }, helpers: {} }
  const Blockchain = load('blockchain/blockchain.js', stubs)
  const compiled = JSON.parse(require('solc').compile(JSON.stringify({ language: 'Solidity', sources: { 'C.sol': { content: 'pragma solidity ^0.8.0; library L1 { function f(uint x) external pure returns(uint) { return x+1; } } library L2 { function f(uint x) external pure returns(uint) { return x+2; } } contract C { uint public value; constructor(uint x) { value=L2.f(L1.f(x)); } }' } }, settings: { outputSelection: { '*': { '*': ['abi', 'evm.bytecode', 'evm.deployedBytecode'] } } } })))
  assert.deepEqual((compiled.errors || []).filter(e => e.severity === 'error'), [])
  for (const [refuseAt, proof, cancelled] of [
    [1, { walletRejected: true, broadcastStarted: false, nothingSent: true }, true],
    [2, { walletRejected: true, broadcastStarted: false, nothingSent: true }, false],
    [3, { walletRejected: true, broadcastStarted: false, nothingSent: true }, false],
    [1, { walletRejected: true, broadcastStarted: true, transactionHash: 'a'.repeat(64) }, false],
    [1, undefined, false]
  ]) {
    const contracts = JSON.parse(JSON.stringify(compiled.contracts))
    const object = contracts['C.sol'].C
    const chain = Object.create(Blockchain.prototype)
    let calls = 0
    chain.runTx = (_args, _confirmation, _continue, _prompt, done) => {
      calls++
      if (calls === refuseAt) done('declined', proof)
      else done(null, { receipt: { status: true, contractAddress: '0x' + String(calls).repeat(40) } })
    }
    const result = await new Promise(resolve => chain.deployContractAndLibraries({ name: 'C', object, getConstructorInterface: () => object.abi.find(a => a.type === 'constructor') }, '7', null, contracts, { statusCb: () => {}, finalCb: (...args) => resolve(args) }))
    assert.match(String(result[0]), /declined/)
    assert.equal(calls, refuseAt, 'no later transaction is attempted after the refusal')
    assert.equal(require('../src/app/ui/transaction-status').isWalletRejectedBeforeBroadcast(result[3]), cancelled, 'only a first-library pre-broadcast refusal proves the whole operation sent nothing')
    if (refuseAt > 1) assert.equal(result[3]?.priorTransactions, true, 'earlier library submissions prevent a false no-broadcast claim')
    if (proof?.transactionHash) assert.equal(result[3]?.transactionHash, proof.transactionHash, 'broadcast evidence is retained')
  }
})

test('QA261 real Blockchain compatibility guard proves no runner entry for callback and thrown refusal', async () => {
  const source = fs.readFileSync(path.resolve(__dirname, '../src/blockchain/blockchain.js'), 'utf8')
  const stubs = {}
  for (const match of source.matchAll(/(?:from\s+|require\()['"]([^'"]+)['"]/g)) stubs[match[1]] = {}
  stubs['ethereumjs-util'] = require('ethereumjs-util')
  stubs.async = require('async')
  stubs['../app/ui/transaction-status'] = require('../src/app/ui/transaction-status')
  stubs['../app/lib/workspace-output-scopes'] = { captureWorkspaceOutputId: () => null }
  stubs['@remix-project/remix-lib'] = { execution: { runtimeFacade: {} }, helpers: {} }
  const Blockchain = load('blockchain/blockchain.js', stubs)
  for (const thrown of [false, true]) {
    const chain = Object.create(Blockchain.prototype)
    let entered = 0
    chain.transactionContextAPI = {
      validateDeploymentCompatibility: (_data, done, cancelState, expiresAt) => {
        assert.equal(expiresAt, 1234)
        assert.equal(cancelState.isCancelled(), true, 'the original caller cancellation reaches the confirmation guard')
        const error = new Error('Deployment blocked: P-256 precompile (0x100) requires OSAKA.')
        if (thrown) throw error
        done(error)
      }
    }
    chain.txRunner = { rawRun: () => { entered++ } }
    const actual = await new Promise(resolve => chain.runTx({ data: {}, useCall: false, compatibilityApprovalExpiresAt: 1234, cancelState: { isCancelled: () => true } }, null, null, null, (...args) => resolve(args)))
    assert.match(actual[0].message, /P-256/)
    assert.equal(entered, 0)
    assert.equal(stubs['../app/ui/transaction-status'].isCompatibilityRejectedBeforeBroadcast(actual[1]), true)
  }
})

test('QA261 actual library linking preserves compatibility refusal without hiding earlier submissions', async () => {
  const source = fs.readFileSync(path.resolve(__dirname, '../src/blockchain/blockchain.js'), 'utf8')
  const stubs = {}
  for (const match of source.matchAll(/(?:from\s+|require\()['"]([^'"]+)['"]/g)) stubs[match[1]] = {}
  stubs['ethereumjs-util'] = require('ethereumjs-util')
  stubs['../app/ui/transaction-status'] = require('../src/app/ui/transaction-status')
  stubs['../app/tabs/runTab/model/recorded-compiler'] = require('../src/app/tabs/runTab/model/recorded-compiler')
  stubs['./transaction-network-security'] = require('../src/blockchain/transaction-network-security')
  stubs['@remix-project/remix-lib'] = { execution: { runtimeFacade: {}, txFormat }, helpers: {} }
  const Blockchain = load('blockchain/blockchain.js', stubs)
  const compiled = JSON.parse(require('solc').compile(JSON.stringify({ language: 'Solidity', sources: { 'C.sol': { content: 'pragma solidity ^0.8.0; library L1 { function f(uint x) external pure returns(uint) { return x+1; } } library L2 { function f(uint x) external pure returns(uint) { return x+2; } } contract C { uint public value; constructor(uint x) { value=L2.f(L1.f(x)); } }' } }, settings: { outputSelection: { '*': { '*': ['abi', 'evm.bytecode', 'evm.deployedBytecode'] } } } })))
  assert.deepEqual((compiled.errors || []).filter(e => e.severity === 'error'), [])
  for (const [refuseAt, proof, cancelled] of [
    [1, { compatibilityRejected: true, broadcastStarted: false, nothingSent: true }, true],
    [2, { compatibilityRejected: true, broadcastStarted: false, nothingSent: true }, false],
    [3, { compatibilityRejected: true, broadcastStarted: false, nothingSent: true }, false],
    [1, { compatibilityRejected: true, broadcastStarted: true, transactionHash: 'a'.repeat(64) }, false],
    [1, undefined, false]
  ]) {
    const contracts = JSON.parse(JSON.stringify(compiled.contracts))
    const object = contracts['C.sol'].C
    const chain = Object.create(Blockchain.prototype)
    let calls = 0
    chain.runTx = (_args, _confirmation, _continue, _prompt, done) => {
      assert.equal(_args.compatibilityApprovalExpiresAt, 1234, 'all library and constructor attempts retain the original expiry')
      calls++
      if (calls === refuseAt) done('declined', proof)
      else done(null, { receipt: { status: true, contractAddress: '0x' + String(calls).repeat(40) } })
    }
    const result = await new Promise(resolve => chain.deployContractAndLibraries({ name: 'C', object, getConstructorInterface: () => object.abi.find(a => a.type === 'constructor') }, '7', null, contracts, { statusCb: () => {}, finalCb: (...args) => resolve(args) }, undefined, { compatibilityApprovalExpiresAt: 1234 }))
    assert.match(String(result[0]), /declined/)
    assert.equal(calls, refuseAt, 'no later transaction is attempted after the refusal')
    assert.equal(require('../src/app/ui/transaction-status').isCompatibilityRejectedBeforeBroadcast(result[3]), cancelled, 'only a first-library pre-broadcast refusal proves the whole operation sent nothing')
    if (refuseAt > 1) assert.equal(result[3]?.priorTransactions, true, 'earlier library submissions prevent a false no-broadcast claim')
    if (proof?.transactionHash) assert.equal(result[3]?.transactionHash, proof.transactionHash, 'broadcast evidence is retained')
  }
})
