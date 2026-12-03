/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')

const loaders = {
  loadZKTeachingKit: 'zkTeachingKitPromise',
  loadEncryptedSyncModule: 'encryptedSyncModulePromise',
  loadAITransactionIntelligence: 'aiTransactionIntelligencePromise',
  loadTronBoxFullNodeUi: 'tronBoxFullNodeUiPromise',
  loadTronBoxTaskRunnerModule: 'tronBoxTaskRunnerModulePromise',
  loadAIEnergyEstimates: 'aiEnergyEstimatesPromise',
  loadConditionalCapabilitiesModule: 'conditionalCapabilitiesModulePromise',
  loadDappProjectWorkbenchModule: 'dappProjectWorkbenchModulePromise',
  loadDappWorkbenchUiModule: 'dappWorkbenchUiModulePromise'
}

// Execute the actual module-level loader declarations, not a substitute loader.
// Only the async import transport is replaced, so tests include its memoization.
function loadSourceLoaders (importModule, relative = '../src/app/udapp/run-tab.js', selected = loaders) {
  const filename = path.resolve(__dirname, relative)
  const source = ts.createSourceFile(filename, fs.readFileSync(filename, 'utf8'), ts.ScriptTarget.Latest, true)
  const names = new Set([...Object.keys(selected), ...Object.values(selected)])
  const declarations = source.statements.filter(statement => ts.isVariableStatement(statement) && statement.declarationList.declarations.some(declaration => ts.isIdentifier(declaration.name) && names.has(declaration.name.text)))
  assert.equal(declarations.length, names.size, 'all real loader and cache declarations are included')
  const code = declarations.map(statement => statement.getText(source)).join('\n') + '\nmodule.exports = {' + Object.keys(selected).join(',') + '}'
  const compiled = ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText
  const loaded = new Module(filename, module)
  loaded.filename = filename
  loaded.require = importModule
  loaded._compile(compiled, filename)
  return loaded.exports
}

const tick = () => new Promise(resolve => setImmediate(resolve))

for (const name of Object.keys(loaders)) {
  test(`${name}: failed import is shared while pending and retried on the next action`, async () => {
    let attempts = 0
    let finish
    const sourceLoaders = loadSourceLoaders(() => {
      attempts++
      return new Promise((resolve, reject) => { finish = { resolve, reject } })
    })
    const load = sourceLoaders[name]
    const first = load()
    assert.equal(load(), first, 'concurrent calls share the in-flight import')
    await tick()
    assert.equal(attempts, 1)
    finish.reject(new Error('synthetic chunk unavailable'))
    await assert.rejects(first, /synthetic chunk unavailable/)

    const retry = load()
    retry.catch(() => {})
    assert.notEqual(retry, first, 'a rejected import cannot poison the next explicit action')
    await tick()
    assert.equal(attempts, 2)
    const moduleValue = { available: true }
    finish.resolve(moduleValue)
    assert.equal(await retry, moduleValue)
    assert.equal(load(), retry, 'successful module remains cached')
    assert.equal(attempts, 2)
  })

  test(`${name}: a normal successful import remains cached`, async () => {
    let attempts = 0
    const moduleValue = { available: true }
    const load = loadSourceLoaders(() => { attempts++; return moduleValue })[name]
    const first = load()
    assert.equal(await first, moduleValue)
    assert.equal(load(), first)
    assert.equal(attempts, 1)
  })
}

for (const [file, names] of [
  ['../src/app/files/fileManager.js', { loadTronProjectBundleService: 'tronProjectBundleServicePromise', loadTronProjectBundleLayerStorage: 'tronProjectBundleLayerStoragePromise' }],
  ['../src/app/files/project-bundle-layer-storage.js', { loadService: 'servicePromise' }]
]) {
  for (const name of Object.keys(names)) {
    test(`${file} ${name}: a rejected chunk retries, then caches success`, async () => {
      let calls = 0
      const value = { available: true }
      const load = loadSourceLoaders(() => {
        if (++calls === 1) throw new Error('synthetic unavailable chunk')
        return value
      }, file, names)[name]
      const first = load()
      assert.equal(load(), first)
      await assert.rejects(first, /synthetic unavailable chunk/)
      const second = load()
      assert.notEqual(second, first)
      assert.equal(await second, value)
      assert.equal(await load(), value)
      assert.equal(calls, 2)
    })
  }
}

const { JSDOM } = require(require.resolve('jsdom', { paths: [path.dirname(require.resolve('nightwatch/package.json'))] }))
const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://qa.invalid' })
for (const key of ['window', 'document', 'Element', 'Node', 'HTMLElement', 'MutationObserver']) global[key] = dom.window[key]
const { html: yo } = require('../../../libs/remix-ui/i18n/dom')
const uiFilename = path.resolve(__dirname, '../src/app/udapp/execution-tools-ui.js')
const uiModule = new Module(uiFilename, module)
uiModule.filename = uiFilename
uiModule.paths = Module._nodeModulePaths(path.dirname(uiFilename))
const normalRequire = uiModule.require.bind(uiModule)
uiModule.require = name => name === '../tabs/styles/run-tab-styles' ? {} : name === '../ui/tooltip' ? () => {} : normalRequire(name)
uiModule._compile(fs.readFileSync(uiFilename, 'utf8'), uiFilename)
const ui = uiModule.exports
const byId = id => document.querySelector(`[data-id="${id}"]`)

function syncInstance () {
  return {
    _encryptedSyncController: null,
    _createCollapsibleModule: ({ id, content }) => {
      const card = yo`<div data-id="${id}">${content}</div>`
      document.body.replaceChildren(card)
      return card
    }
  }
}

function cryptoModule () {
  let unlocked = false
  const outbox = { list: () => [] }
  const controller = {
    outbox,
    status: () => ({ hasKey: unlocked, outbox: { pending: 0 } }),
    close: () => { unlocked = false },
    unlock: async () => { unlocked = true }
  }
  return {
    generateSyncSalt: () => 'fixture-salt',
    syncBytesToBase64: salt => salt,
    createEncryptedSyncOutbox: () => outbox,
    createEncryptedSyncController: () => controller
  }
}

function sourceControllerGetter (loadEncryptedSyncModule) {
  const filename = path.resolve(__dirname, '../src/app/udapp/run-tab.js')
  const source = ts.createSourceFile(filename, fs.readFileSync(filename, 'utf8'), ts.ScriptTarget.Latest, true)
  const runTab = source.statements.find(statement => ts.isClassDeclaration(statement) && statement.name.text === 'RunTab')
  const method = runTab.members.find(member => member.name && member.name.getText(source) === '_getEncryptedSyncController')
  const loaded = new Module(filename, module)
  loaded.filename = filename
  loaded.require = () => loadEncryptedSyncModule
  loaded._compile('const loadEncryptedSyncModule = require("loader"); module.exports = ({' + method.getText(source) + '})._getEncryptedSyncController', filename)
  return loaded.exports
}

test('encrypted sync handles initial loader failure and unlocks on a fresh explicit retry', async () => {
  let attempts = 0
  const loaded = cryptoModule()
  const load = loadSourceLoaders(() => {
    if (++attempts === 1) throw new Error('synthetic chunk unavailable')
    return loaded
  }).loadEncryptedSyncModule
  const instance = syncInstance()
  instance._getEncryptedSyncController = sourceControllerGetter(load)
  ui.renderEncryptedSync.call(instance, { loadEncryptedSyncModule: load })
  await tick()
  assert.equal(attempts, 1)
  assert.match(byId('encryptedSyncStatus').textContent, /Backup tools could not load.*Unlock again/)
  assert.equal(byId('encryptedSyncQueue').disabled, true)
  byId('encryptedSyncPassphrase').value = 'synthetic-recovery-passphrase'
  await byId('encryptedSyncUnlock').onclick()
  assert.equal(attempts, 2, 'retry actually invokes the import transport again')
  assert.equal(byId('encryptedSyncQueue').disabled, false)
  assert.match(byId('encryptedSyncStatus').textContent, /Unlocked for this tab/)
  assert.equal(byId('encryptedSyncPassphrase').value, '')
  assert.equal(byId('encryptedSyncUnlock').disabled, false)
})

test('late initial loader failure does not replace a newer unlock result', async () => {
  let rejectInitial
  let calls = 0
  const initial = new Promise((resolve, reject) => { rejectInitial = reject })
  const loaded = cryptoModule()
  const instance = syncInstance()
  instance._getEncryptedSyncController = async () => {
    if (++calls === 1) return initial
    instance._encryptedSyncController = loaded.createEncryptedSyncController()
    return instance._encryptedSyncController
  }
  ui.renderEncryptedSync.call(instance, { loadEncryptedSyncModule: async () => loaded })
  byId('encryptedSyncPassphrase').value = 'synthetic-recovery-passphrase'
  await byId('encryptedSyncUnlock').onclick()
  const newerStatus = byId('encryptedSyncStatus').textContent
  rejectInitial(new Error('late synthetic failure'))
  await tick()
  assert.match(newerStatus, /Unlocked for this tab/)
  assert.equal(byId('encryptedSyncStatus').textContent, newerStatus)
  assert.equal(byId('encryptedSyncQueue').disabled, false)
})

function debuggerApiWithCoreTransport (loadCore) {
  const filename = path.resolve(__dirname, '../../../libs/remix-ui/debugger-ui/src/lib/api/debugger-api.ts')
  const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, esModuleInterop: true }
  }).outputText
  const loaded = new Module(filename, module)
  loaded.filename = filename
  loaded.require = name => {
    if (name === '@remix-project/remix-debug') return loadCore()
    if (name === 'web3') return class Web3 {}
    if (name === './receipt-normalization') return {}
    if (name === '../debug-trace-capability') return { debugTraceCapabilityForProvider: () => ({ supported: true }) }
    throw new Error('Unexpected debugger dependency: ' + name)
  }
  loaded._compile(compiled, filename)
  const Api = loaded.exports.DebuggerApiMixin(class {})
  const api = new Api()
  api.call = async () => ({ name: 'custom' })
  api.initDebuggerApi()
  api._web3 = { eth: { getTransactionReceipt: async hash => ({ transactionHash: hash }) } }
  return api
}

function debuggerCoreFixture () {
  return {
    init: { web3DebugNode: () => null, extendWeb3: () => {} },
    TransactionDebugger: class {
      constructor () {
        this.debugger = { traceManager: { getTrace: async hash => ({ hash, structLogs: [] }) } }
      }
    }
  }
}

test('debugger registration and capability checks do not load the trace core', async () => {
  let imports = 0
  const api = debuggerApiWithCoreTransport(() => { imports++; return debuggerCoreFixture() })
  assert.equal(imports, 0, 'startup registration must not fetch the heavy trace implementation')
  assert.deepEqual(await api.getDebugTraceCapability(), { supported: true })
  assert.equal(imports, 0, 'unsupported-provider capability checks need no trace core')
  assert.deepEqual(await api.getTrace('0xnormal'), { hash: '0xnormal', structLogs: [] })
  assert.ok(imports > 0, 'the real trace API loads its dependency on demand')
})

test('a failed debugger core import rejects the action without poisoning an explicit retry', async () => {
  let imports = 0
  const api = debuggerApiWithCoreTransport(() => {
    if (++imports === 1) throw new Error('synthetic debugger chunk unavailable')
    return debuggerCoreFixture()
  })
  await assert.rejects(api.getTrace('0xfirst'), /synthetic debugger chunk unavailable/)
  assert.equal(imports, 1)
  assert.deepEqual(await api.getTrace('0xretry'), { hash: '0xretry', structLogs: [] })
  assert.ok(imports > 1, 'retry actually re-enters the import transport')
})

function executionToolRetryMethod () {
  const filename = path.resolve(__dirname, '../src/app/udapp/run-tab.js')
  const source = ts.createSourceFile(filename, fs.readFileSync(filename, 'utf8'), ts.ScriptTarget.Latest, true)
  const runTab = source.statements.find(statement => ts.isClassDeclaration(statement) && statement.name.text === 'RunTab')
  const method = runTab.members.find(member => member.name?.getText(source) === '_offerExecutionToolRetry')
  const loaded = new Module(filename, module)
  loaded.filename = filename
  loaded.require = () => require('../../../libs/remix-ui/i18n/dom')
  loaded._compile('const { html: yo, i18nText } = require("dom"); module.exports = ({' + method.getText(source) + '})._offerExecutionToolRetry', filename)
  return loaded.exports
}

for (const expanded of [false, true]) {
  test(`failed execution UI offers a gesture-only retry retaining expanded=${expanded} and focus`, () => {
    const retry = executionToolRetryMethod()
    const makeCard = () => {
      const card = yo`<div data-id="testCard"><button data-id="testCardToggle" aria-expanded="false">Tool</button><div data-id="testCardBody" hidden></div></div>`
      const toggle = card.querySelector('button')
      toggle.onclick = () => { const open = toggle.getAttribute('aria-expanded') !== 'true'; toggle.setAttribute('aria-expanded', String(open)); card.lastElementChild.hidden = !open }
      return card
    }
    const original = makeCard(); document.body.append(original)
    if (expanded) original.querySelector('button').click()
    let renders = 0
    const instance = { card: original, renderTool () { renders++; this.card = makeCard() } }
    retry.call(instance, original, 'renderTool', 'card')
    assert.equal(renders, 0, 'transport recovery requires an explicit user action')
    const button = original.querySelector('[data-id="executionToolRetry"]')
    assert.equal(button.textContent, 'Retry')
    button.click()
    assert.equal(renders, 1)
    assert.equal(original.isConnected, false)
    assert.equal(instance.card.isConnected, true)
    assert.equal(instance.card.querySelector('button').getAttribute('aria-expanded'), String(expanded))
    assert.equal(instance.card.lastElementChild.hidden, !expanded)
    assert.equal(document.activeElement, instance.card.querySelector('button'))
    button.click()
    assert.equal(renders, 1, 'an old retry cannot remount or discard a newer panel')
    instance.card.remove()
  })
}

test('late execution-tool failure never adds a retry to a detached or replaced panel', () => {
  const retry = executionToolRetryMethod()
  const card = yo`<div data-id="testCard"><div data-id="testCardBody"></div></div>`
  retry.call({ card }, card, 'unused', 'card')
  assert.equal(card.querySelector('button'), null)
  document.body.append(card)
  retry.call({ card: document.createElement('div') }, card, 'unused', 'card')
  assert.equal(card.querySelector('button'), null)
  card.remove()
})
