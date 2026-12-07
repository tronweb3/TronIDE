/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')
const solc = require('solc')
const { TronWeb } = require('tronweb')
const { JSDOM } = require(require.resolve('jsdom', { paths: [path.dirname(require.resolve('nightwatch/package.json'))] }))
const root = path.resolve(__dirname, '../../..')
const unsupported = 'The DApp generator does not support function-type ABI parameters. Use an interface without function parameters.'
const invalidType = 'Invalid ABI parameter type. Use the original compiler ABI.'
const address = 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8'
const options = { address, network: 'nile', contractName: 'CallbackBox', generatedAt: '2026-10-15T00:00:00Z' }

function load (relative, stubs = {}, source) {
  const filename = path.join(root, relative)
  const loaded = new Module(filename, module)
  loaded.filename = filename
  loaded.paths = Module._nodeModulePaths(path.dirname(filename))
  const normal = loaded.require.bind(loaded)
  loaded.require = name => Object.hasOwn(stubs, name) ? stubs[name] : normal(name)
  loaded._compile(ts.transpileModule(source || fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, filename)
  return loaded.exports
}
const workbench = load('libs/remix-code-reader/src/services/tron-dapp-workbench.js')
function compile (callback) {
  const source = `// SPDX-License-Identifier: MIT
pragma solidity >=0.8.20 <0.9.0;
contract CallbackBox {
  function get() external pure returns (uint256) { return 73; }
  ${callback ? 'function invoke(function(uint256) external returns(uint256) callback, uint256 n) external returns(uint256) { return callback(n); }' : 'function invoke(uint256 n) external pure returns(uint256) { return n; }'}
}`
  const result = JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', sources: { 'CallbackBox.sol': { content: source } }, settings: { outputSelection: { '*': { '*': ['abi'] } } } })))
  assert.deepEqual((result.errors || []).filter(error => error.severity === 'error'), [])
  return result.contracts['CallbackBox.sol'].CallbackBox.abi
}
const normalAbi = compile(false)
const callbackAbi = compile(true)
const entry = (parameter, field = 'inputs') => ({ type: 'function', name: 'unused', stateMutability: 'pure', inputs: [], outputs: [], [field]: [parameter] })

// Only the transport is synthetic: generated app.js uses the installed SDK's
// contract construction, ABI encoder, request builder, and return decoder.
async function consumeGetter (project) {
  const dom = new JSDOM(project.files['index.html'], { url: 'https://qa.invalid/', runScripts: 'outside-only' })
  const wallet = new TronWeb({ fullHost: 'https://nile.trongrid.io' })
  wallet.setAddress(address)
  const calls = []
  for (const provider of [wallet.fullNode, wallet.solidityNode, wallet.eventServer]) {
    provider.request = async (endpoint, payload, method) => {
      assert.equal(endpoint, 'wallet/triggerconstantcontract')
      assert.equal(payload.function_selector, 'get()')
      assert.equal(method, 'post')
      calls.push({ endpoint, payload })
      return { result: { result: true }, constant_result: [73n.toString(16).padStart(64, '0')] }
    }
  }
  wallet.trx.sign = wallet.trx.sendRawTransaction = async () => assert.fail('No signing or sending is allowed in this source test')
  try {
    dom.window.tronWeb = wallet
    dom.window.eval(project.files['app.js'])
    const card = [...dom.window.document.querySelectorAll('.function-card')].find(card => card.querySelector('.signature').textContent === 'get()')
    assert.ok(card)
    await card.querySelector('button').onclick()
    return { result: card.querySelector('pre').textContent, calls }
  } finally { dom.window.close() }
}

test('legal compiled callback ABI exposes the SDK limitation; ordinary generated getter remains usable', async () => {
  assert.equal(callbackAbi.find(item => item.name === 'invoke').inputs[0].type, 'function')
  const wallet = new TronWeb({ fullHost: 'https://nile.trongrid.io' })
  for (const provider of [wallet.fullNode, wallet.solidityNode, wallet.eventServer]) provider.request = async () => assert.fail('Contract construction must not send an RPC')
  assert.throws(() => wallet.contract(callbackAbi, address), /unknown function/)
  const project = workbench.buildDappProject({ ...options, abi: normalAbi })
  assert.equal(workbench.validateDappProject(project.files).ok, true)
  const consumed = await consumeGetter(project)
  assert.equal(String(JSON.parse(consumed.result)), '73')
  assert.equal(consumed.calls.length, 1)
})

test('shared producer rejects function types, arrays, nested tuple inputs and outputs without altering the ABI', () => {
  const parameters = [
    { type: 'function' }, { type: 'function[]' }, { type: 'function[2][]' },
    { type: 'tuple', components: [{ type: 'uint256' }, { type: 'function' }] },
    { type: 'tuple[]', components: [{ type: 'tuple[2]', components: [{ type: 'function[][3]' }] }] }
  ]
  const cases = [callbackAbi]
  for (const parameter of parameters) for (const field of ['inputs', 'outputs']) cases.push([...normalAbi, entry(parameter, field)])
  for (const type of ['constructor', 'event', 'error']) cases.push([...normalAbi, { type, ...(type === 'constructor' ? {} : { name: 'Callback' }), inputs: [{ type: 'function' }] }])
  for (const abi of cases) {
    const before = JSON.stringify(abi)
    for (const consume of [workbench.sanitizeAbi, workbench.dappFunctions, abi => workbench.buildDappProject({ ...options, abi })]) {
      assert.throws(() => consume(abi), { message: unsupported }, before)
      assert.equal(JSON.stringify(abi), before, 'Rejection must not drop methods or rewrite function to bytes24')
    }
  }
})

test('malformed function-type spelling keeps the existing invalid-type classification', () => {
  for (const type of ['function[0]', 'function[01]', 'function[-1]', 'function[2]junk', 'function ', 'function(uint256)']) {
    assert.throws(() => workbench.buildDappProject({ ...options, abi: [...normalAbi, entry({ type })] }), { message: invalidType })
  }
})

test('supported neighboring types and the parameter label function do not poison the getter', async () => {
  const inputs = [
    { name: 'function', type: 'uint256' }, { name: 'destination', type: 'address' },
    { name: 'opaque', type: 'bytes24' }, { name: 'raw', type: 'bytes' },
    { name: 'flag', type: 'bool' }, { name: 'label', type: 'string' },
    { name: 'values', type: 'int256[][2]' },
    { name: 'pairs', type: 'tuple[]', components: [{ name: 'value', type: 'uint256' }, { name: 'enabled', type: 'bool' }] }
  ]
  const abi = [...normalAbi, { type: 'function', name: 'neighbors', stateMutability: 'pure', inputs, outputs: [] }]
  const before = JSON.stringify(abi)
  const project = workbench.buildDappProject({ ...options, abi })
  assert.deepEqual(project.manifest.contract.abi, abi)
  assert.equal(JSON.stringify(abi), before)
  const consumed = await consumeGetter(project)
  assert.equal(String(JSON.parse(consumed.result)), '73')
  assert.equal(consumed.calls.length, 1)
})

// A consistent legacy package, not merely a changed manifest: update both
// embedded ABI copies and the generated signature table to the old ABI.
function legacyFiles () {
  const project = workbench.buildDappProject({ ...options, abi: normalAbi })
  const manifest = { ...project.manifest, contract: { ...project.manifest.contract, abi: callbackAbi } }
  const literal = JSON.stringify(manifest, null, 2).replace(/</g, '\\u003c')
  const rebind = source => source.replace(/\nconst MANIFEST = [\s\S]*?\nconst PREVIEW_ONLY = /, () => '\nconst MANIFEST = ' + literal + '\nconst FUNCTION_SIGNATURES = ' + JSON.stringify(['get()', 'invoke(function,uint256)'], null, 2) + '\nconst PREVIEW_ONLY = ')
  const preview = project.files['preview.html'].replace(/\.srcdoc=("[\s\S]*")<\/script>/, (_match, source) => '.srcdoc=' + JSON.stringify(rebind(JSON.parse(source))).replace(/</g, '\\u003c') + '</script>')
  return { ...project.files, 'dapp-manifest.json': literal, 'app.js': rebind(project.files['app.js']), 'preview.html': preview }
}

test('legacy generated packages fail inspection, summary and delivery with the unsupported-type reason', () => {
  const files = legacyFiles()
  for (const inspect of [workbench.validateDappProject, workbench.dappProjectSummary, workbench.assessDappProjectDelivery]) {
    const result = inspect(files)
    assert.equal(result.ok, false)
    assert.deepEqual(result.errors, [unsupported], 'The failure is ABI compatibility, not an inconsistent embedded manifest')
  }
})

// Source-integration layer, not a public-browser test. RunTab and the UI are
// real modules; permissions, compiler-artifact registry, and file I/O are host
// adapters. No compiler/plugin bus, wallet, storage fault, or network is used.
const hostDom = new JSDOM('<!doctype html><body></body>', { url: 'https://qa.invalid/' })
for (const key of ['window', 'document', 'Element', 'Node', 'HTMLElement', 'MutationObserver']) global[key] = hostDom.window[key]
const i18n = require('../../../libs/remix-ui/i18n/runtime')
const { html: yo } = require('../../../libs/remix-ui/i18n/dom')
const runPath = 'apps/remix-ide/src/app/udapp/run-tab.js'
const runSource = fs.readFileSync(path.join(root, runPath), 'utf8')
const runStubs = {}
for (const match of runSource.matchAll(/(?:from\s+|require\()['"]([^'"]+)['"]/g)) runStubs[match[1]] = {}
Object.assign(runStubs, {
  '@remixproject/engine-web': { ViewPlugin: class {} },
  '@remix-project/remix-lib': { execution: {}, util: {} },
  '../ui/permission-security': { requireUserPermission: async () => {} },
  '../../../../../libs/remix-ui/i18n/dom': require('../../../libs/remix-ui/i18n/dom'),
  '../../../../../libs/remix-ui/i18n': require('../../../libs/remix-ui/i18n'),
  '../../../../../libs/remix-code-reader/src/services/tron-dapp-workbench.js': workbench
})
const { RunTab } = load(runPath, runStubs)
const { renderDappWorkbench } = require('../src/app/udapp/dapp-workbench-ui')
function host (abi, saved = {}) {
  const instance = Object.create(RunTab.prototype)
  const effects = { baseline: 0, confirm: 0, write: 0 }
  instance.compilersArtefacts = { get: () => null, __last: { visitContracts: callback => callback({ name: 'CallbackBox', object: { abi } }) } }
  instance._aiEnvironmentSnapshot = async () => ({ network: { id: 'nile' } })
  instance._activeWorkspaceName = () => 'qa'
  instance._transactionHistoryContext = () => ({ networkId: 'nile' })
  instance.fileManager = {
    exists: async () => Object.keys(saved).length > 0,
    readdir: async dir => Object.fromEntries(Object.keys(saved).map(name => [dir + '/' + name, { path: dir + '/' + name }])),
    readFile: async file => saved[file.slice(file.indexOf('/') + 1)],
    open: async () => {}
  }
  instance._captureDappProjectWriteBaseline = async () => { effects.baseline++; return {} }
  instance._writeDappProjectFiles = async (_dir, files) => { effects.write++; saved = files }
  window.confirm = () => { effects.confirm++; return true }
  instance._createCollapsibleModule = ({ id, content }) => {
    const card = yo`<div data-id="${id}">${content}</div>`
    document.body.replaceChildren(card)
    return card
  }
  return { instance, effects }
}
const byId = id => document.querySelector(`[data-id="${id}"]`)

test('RunTab source entry rejects default compiled and explicit ABI; old project inspect/export remain explicitly invalid', async () => {
  assert.equal((await host(normalAbi).instance.aiBuildDappProject(options)).ok, true)
  await assert.rejects(host(callbackAbi).instance.aiBuildDappProject(options), { message: unsupported })
  await assert.rejects(host(normalAbi).instance.aiBuildDappProject({ ...options, abi: callbackAbi }), { message: unsupported })
  for (const abi of [normalAbi, callbackAbi]) {
    const { instance } = host(abi, abi === normalAbi ? workbench.buildDappProject({ ...options, abi }).files : legacyFiles())
    for (const method of ['aiInspectDappProject', 'aiExportDappProject']) {
      const result = await instance[method]()
      assert.equal(result.ok, abi === normalAbi)
      assert.deepEqual(result.validation.errors, abi === normalAbi ? [] : [unsupported])
      if (abi === callbackAbi) assert.equal(result.delivery.staticOk, false)
    }
  }
})

test('actual DApp UI source blocks generation before confirmation/write and localizes failed legacy checks', async () => {
  const messages = {
    en: unsupported,
    'zh-CN': 'DApp 生成器暂不支持 ABI 中的 function 类型参数，请使用不含此类型参数的合约接口。',
    'zh-TW': 'DApp 產生器暫不支援 ABI 中的 function 類型參數，請使用不含此類型參數的合約介面。'
  }
  try {
    for (const [locale, message] of Object.entries(messages)) {
      i18n.setLocale(locale)
      for (const explicit of [false, true]) {
        const { instance, effects } = host(explicit ? normalAbi : callbackAbi, legacyFiles())
        renderDappWorkbench.call(instance)
        byId('dappAddress').value = address
        byId('dappContractName').value = 'CallbackBox'
        byId('dappNetwork').value = 'nile'
        if (explicit) byId('dappAbi').value = JSON.stringify(callbackAbi)
        await byId('dappGenerate').onclick()
        assert.equal(byId('dappWorkbenchStatus').textContent, message)
        assert.deepEqual(effects, { baseline: 0, confirm: 0, write: 0 })
        await byId('dappInspect').onclick()
        assert.ok(byId('dappWorkbenchStatus').textContent.includes(message))
        assert.equal(byId('dappDownload').disabled, true)
        assert.equal(byId('dappOpenPreview').disabled, true)
      }
    }
    i18n.setLocale('en')
    const { instance, effects } = host(normalAbi)
    renderDappWorkbench.call(instance)
    byId('dappAddress').value = address
    byId('dappContractName').value = 'CallbackBox'
    byId('dappNetwork').value = 'nile'
    await byId('dappGenerate').onclick()
    assert.match(byId('dappWorkbenchStatus').textContent, /Generated 6 files/)
    assert.deepEqual(effects, { baseline: 1, confirm: 1, write: 1 })
    assert.equal(byId('dappDownload').disabled, false)
  } finally { i18n.setLocale('en') }
})

// Execute the unchanged Chat dispatch branches with a synthetic plugin bus
// routing to the full RunTab methods above; this is not a model/AI E2E test.
const chatSource = fs.readFileSync(path.join(root, 'libs/remix-code-reader/src/components/Chat/index.js'), 'utf8')
const branchStart = chatSource.indexOf("    if (name === 'preview_dapp_project' || name === 'generate_dapp_project') {")
const branchEnd = chatSource.indexOf("    if (name === 'edit_dapp_project') {", branchStart)
assert.ok(branchStart >= 0 && branchEnd > branchStart)
const aiBranch = load('libs/remix-code-reader/src/components/Chat/dapp-abi-test-branch.js', {}, 'module.exports = async function (name, input, createToolErrorResult, AI_TOOL_ERROR_CODE) { const { plugin } = this.props;\n' + chatSource.slice(branchStart, branchEnd) + '\n}')
const protocol = load('libs/remix-code-reader/src/services/aiTaskProtocol.js')
function dispatch (instance, name, input = {}) {
  const context = {
    props: {
      plugin: {
        call: async (plugin, method, args) => {
          assert.equal(plugin, 'udapp', 'Rejected ABI must never reach fileManager')
          assert.ok(['aiBuildDappProject', 'aiExportDappProject'].includes(method), 'Rejected ABI must not reach writing')
          return instance[method](args)
        }
      }
    },
    _revealPlugin: async () => {},
    _safeWorkspaceDir: () => assert.fail('Rejected ABI must not prepare a workspace write'),
    _captureFileMutationContext: () => assert.fail('Rejected ABI must not prepare a workspace write'),
    _confirmAiAction: () => assert.fail('Rejected ABI must not request write confirmation')
  }
  return aiBranch.call(context, name, input, protocol.createToolErrorResult, protocol.AI_TOOL_ERROR_CODE)
}

test('actual AI source branches report rejection before write preparation and mark legacy exports INVALID', async () => {
  const input = { address, network: 'nile', contract_name: 'CallbackBox' }
  assert.equal((await dispatch(host(normalAbi).instance, 'preview_dapp_project', input)).ok, true)
  for (const name of ['preview_dapp_project', 'generate_dapp_project']) {
    for (const explicit of [false, true]) {
      const result = await dispatch(host(explicit ? normalAbi : callbackAbi).instance, name, { ...input, ...(explicit ? { abi: callbackAbi } : {}) })
      assert.equal(result.ok, false)
      assert.equal(result.code, 'NOT_READY')
      assert.ok(result.summary.includes(unsupported))
      assert.equal(result.retryable, false)
    }
  }
  for (const name of ['inspect_dapp_project', 'export_dapp_project']) {
    const result = await dispatch(host(callbackAbi, legacyFiles()).instance, name)
    assert.equal(result.ok, true, 'Reading an invalid project still succeeds as an inspection tool')
    assert.match(result.summary, /DApp project INVALID/)
    assert.deepEqual(result.data.validation.errors, [unsupported])
    assert.doesNotMatch(result.summary, /export this validated project/)
  }
})

test.after(() => hostDom.window.close())
