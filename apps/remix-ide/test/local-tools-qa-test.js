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
const storage = load('app/udapp/vm-snapshot-storage.js')
const historyView = load('app/udapp/transaction-history-view.js', { '../ui/copy-to-clipboard': () => '', '@remix-project/remix-lib': { util: load('../../../libs/remix-lib/src/util.ts') } })
// Execute the complete RunTab class; replace unrelated plugin services only.
const runStubs = {}
const source = fs.readFileSync(path.resolve(__dirname, '../src/app/udapp/run-tab.js'), 'utf8')
for (const match of source.matchAll(/(?:from\s+|require\()['"]([^'"]+)['"]/g)) runStubs[match[1]] = {}
Object.assign(runStubs, {
  '@remixproject/engine-web': { ViewPlugin: class {} },
  '@remix-project/remix-lib': { execution: {}, util: {} },
  './vm-snapshot-storage.js': storage,
  '../ui/permission-security': { requireUserPermission: async () => {} },
  '../../../../../libs/remix-ui/i18n/dom': require('../../../libs/remix-ui/i18n/dom'),
  '../../../../../libs/remix-ui/i18n': require('../../../libs/remix-ui/i18n')
})
const { RunTab } = load('app/udapp/run-tab.js', runStubs)
let toast
const ui = load('app/udapp/execution-tools-ui.js', { './vm-snapshot-storage.js': storage, '../tabs/styles/run-tab-styles': {}, '../ui/tooltip': message => { toast = message } })
const mount = (instance = {}) => Object.assign(instance, { _createCollapsibleModule: ({ id, content }) => {
  const card = yo`<div data-id="${id}">${content}</div>`; document.body.replaceChildren(card); return card
} })
const tick = () => new Promise(resolve => setImmediate(resolve))
const byId = id => document.querySelector(`[data-id="${id}"]`)

test('Groth16 download bounds both a stalled connection and a stalled body', async () => {
  const { fetchGroth16TeachingPackage } = load('../../../libs/remix-code-reader/src/services/zk-groth16-teaching-kit.js')
  for (const body of [false, true]) {
    let signal
    await assert.rejects(fetchGroth16TeachingPackage({
      timeoutMs: 5,
      fetchImpl: async (_url, options) => {
        signal = options.signal
        if (body) return { ok: true, json: () => new Promise(() => {}) }
        return new Promise(() => {})
      }
    }), /download timed out.*Try again/)
    assert.equal(signal.aborted, true)
  }
  await assert.rejects(fetchGroth16TeachingPackage({ fetchImpl: async () => ({ ok: false }) }), /manifest is unavailable/)
})
function api () {
  window.localStorage.clear()
  const instance = Object.create(RunTab.prototype)
  let restored = 0; let cleared = 0
  instance._assertReviewModeAllowsChainWrite = () => {}
  instance.event = { trigger: () => { cleared++ } }; instance._clearPublishedDeployment = () => { cleared++ }
  const snapshot = { id: 'saved-B', label: 'B', createdAt: 1, accounts: [] }
  instance.blockchain = { getProvider: () => 'vm', createVMSnapshot: async () => snapshot, listVMSnapshots: async () => [snapshot], getVMSnapshot: async id => id === snapshot.id ? snapshot : null, restoreVMSnapshot: async value => { restored++; return { id: value.id, snapshot: value } } }
  return { instance, snapshot, calls: () => ({ restored, cleared }) }
}
test('B03: denied snapshot storage stays session-only in metadata and UI feedback', async () => {
  const { instance, snapshot } = api()
  const old = window.Storage.prototype.setItem
  window.Storage.prototype.setItem = () => { throw new Error('QuotaExceededError') }
  try {
    const result = await instance.aiSaveVMSnapshot({ label: 'quota' })
    assert.equal(result.persisted, false)
    assert.equal(result.snapshot.source, 'vm')
    const listed = await instance.aiListVMSnapshots()
    assert.equal(listed.snapshots[0].source, 'vm')
    ui.renderVMSnapshots.call(mount(instance))
    await byId('vmSnapshotCreate').onclick()
    assert.match(require('../../../libs/remix-ui/i18n/messages').englishMessage(toast), /session.*storage/i)
    assert.doesNotMatch(require('../../../libs/remix-ui/i18n/messages').englishMessage(toast), /saved locally/)
  } finally { window.Storage.prototype.setItem = old }
  storage.savePersistedVMSnapshot(snapshot)
  assert.equal((await instance.aiListVMSnapshots()).snapshots[0].source, 'vm+localStorage')
})
test('B04: explicit missing snapshot never restores or exports another saved state', async () => {
  const { instance, snapshot, calls } = api()
  storage.savePersistedVMSnapshot(snapshot)
  assert.equal((await instance.aiRestoreVMSnapshot({ id: 'missing-A' })).ok, false)
  assert.equal((await instance.aiExportVMSnapshot({ id: 'missing-A' })).ok, false)
  assert.deepEqual(calls(), { restored: 0, cleared: 0 })
  assert.equal((await instance.aiExportVMSnapshot()).snapshot.id, 'saved-B')
  assert.equal((await instance.aiRestoreVMSnapshot({ id: 'saved-B' })).ok, true)
})
test('B02: generated and edited salts invalidate the old unlocked controller', async () => {
  let key = false; let closed = 0; let queued = 0
  const controller = { outbox: { list: () => [] }, status: () => ({ hasKey: key, status: key ? 'unlocked' : 'locked' }), close: () => { key = false; closed++ }, unlock: async () => { key = true }, queue: async () => { queued++; return { envelope: {} } } }
  const instance = mount({ _encryptedSyncController: controller, _getEncryptedSyncController: async () => controller, fileManager: { exportWorkspaceBundle: async () => ({}) } })
  ui.renderEncryptedSync.call(instance, { loadEncryptedSyncModule: async () => ({ generateSyncSalt: () => 'new-salt', syncBytesToBase64: x => x }) })
  await tick()
  assert.equal(byId('encryptedSyncQueue').disabled, true)
  assert.equal(byId('encryptedSyncDownload').disabled, false)
  byId('encryptedSyncSalt').value = 'old-salt'
  byId('encryptedSyncPassphrase').value = 'test-passphrase'
  await byId('encryptedSyncUnlock').onclick()
  assert.equal(byId('encryptedSyncQueue').disabled, false)
  await byId('encryptedSyncGenerateSalt').onclick()
  assert.equal(byId('encryptedSyncQueue').disabled, true)
  assert.equal(key, false)
  await byId('encryptedSyncQueue').onclick()
  assert.equal(queued, 0)
  await byId('encryptedSyncUnlock').onclick()
  byId('encryptedSyncSalt').value = 'edited-salt'
  byId('encryptedSyncSalt').dispatchEvent(new window.Event('input'))
  assert.equal(key, false)
  assert.equal(byId('encryptedSyncQueue').disabled, true)
  await byId('encryptedSyncUnlock').onclick()
  assert.equal(byId('encryptedSyncQueue').disabled, false)
  await byId('encryptedSyncClose').onclick()
  assert.equal(byId('encryptedSyncQueue').disabled, true)
  assert.equal(byId('encryptedSyncDownload').disabled, false)
  assert.ok(closed >= 2)
})

test('B01: multi-entry restore requires explicit selection, including cancellation', async () => {
  let dialog
  const preview = load('app/udapp/workspace-restore-preview.js', { '../ui/modaldialog': (title, body, ok, cancel) => {
    document.body.replaceChildren(body)
    dialog = { ok, cancel }; return { hide: () => {} }
  } })
  const entries = [{ id: 'workspace-' + 'a'.repeat(64), createdAt: Date.UTC(2026, 9, 12), envelope: { plaintextBytes: 2048 } }, { id: 'workspace-B', envelope: {} }]
  const pending = preview.selectEncryptedRestoreEntry(entries)
  const select = byId('encryptedRestoreEntry')
  assert.equal(select.value, '', 'do not silently select the first entry')
  assert.match(select.options[1].textContent, /Backup 1.*2026.*2 KB/)
  assert.doesNotMatch(select.options[1].textContent, /aaaa/)
  assert.match(select.options[2].textContent, /workspace-B/)
  select.value = '1'
  dialog.ok.fn()
  assert.equal(await pending, entries[1])
  const cancelled = preview.selectEncryptedRestoreEntry(entries)
  dialog.cancel.fn()
  assert.equal(await cancelled, null)
})

test('backup recovery keeps its file after a wrong phrase and ignores a cancelled pending unlock', async () => {
  let dialog; let hidden = 0
  const preview = load('app/udapp/workspace-restore-preview.js', {
    '../ui/modaldialog': (title, body, ok, cancel) => {
      const submit = document.createElement('button'); submit.id = 'modal-footer-ok'
      document.body.replaceChildren(body, submit)
      dialog = { ok, cancel }; return { container: document.body, hide: () => { hidden++ } }
    }
  })
  const pending = preview.requestRecoveryPassphrase(async phrase => {
    if (phrase !== 'synthetic-correct-phrase') throw new Error('The recovery key is invalid.')
  })
  const input = byId('encryptedRestorePassphrase')
  input.value = 'synthetic-wrong-phrase'
  await dialog.ok.fn()
  assert.equal(hidden, 0)
  assert.equal(input.value, '')
  assert.equal(input.disabled, false)
  assert.match(byId('encryptedRestoreError').textContent, /invalid/)
  input.value = 'synthetic-correct-phrase'
  await dialog.ok.fn()
  assert.equal(await pending, true)
  assert.equal(hidden, 1)

  let finish; let calls = 0
  const cancelled = preview.requestRecoveryPassphrase(() => { calls++; return new Promise(resolve => { finish = resolve }) })
  byId('encryptedRestorePassphrase').value = 'synthetic-correct-phrase'
  const validating = dialog.ok.fn()
  await dialog.ok.fn()
  assert.equal(calls, 1)
  assert.equal(byId('encryptedRestorePassphrase').disabled, true)
  dialog.cancel.fn()
  assert.equal(await cancelled, null)
  finish(); await validating
  assert.equal(hidden, 1, 'late completion cannot reopen/confirm a cancelled restore')
  assert.equal(byId('encryptedRestorePassphrase').value, '')
})

test('O01: snapshot deletion names its target and cancellation does not delete', async () => {
  let deleted = 0; let confirmation
  const instance = mount({ blockchain: { getProvider: () => 'vm' }, aiListVMSnapshots: async () => ({ snapshots: [{ id: 'only-A', label: 'Important A' }] }), aiDeleteVMSnapshot: async () => { deleted++ } })
  ui.renderVMSnapshots.call(instance)
  await tick()
  window.confirm = message => { confirmation = message; return false }
  await byId('vmSnapshotDelete').onclick()
  assert.equal(deleted, 0)
  assert.match(confirmation, /Important A/)
  window.confirm = () => true
  await byId('vmSnapshotDelete').onclick()
  assert.equal(deleted, 1)
})
test('O02/O03: history reveals older rows, resets scope, and confirms global clear explicitly', async () => {
  let context = { provider: 'vm', networkId: 'vm', workspace: 'qa', sessionId: 'current' }
  let cleared = 0; const limits = []; let confirmation
  const rowUI = load('app/udapp/execution-tools-ui.js', { '../tabs/styles/run-tab-styles': {}, '../ui/tooltip': () => {}, './transaction-history-view': { filterHistoryEntries: historyView.filterHistoryEntries, renderHistoryRow: entry => yo`<details data-history-id="${entry.id}"><summary>${entry.id}</summary></details>` } })
  const entries = Array.from({ length: 51 }, (_, i) => ({ id: String(i), ...context }))
  const instance = mount({ _transactionHistoryContext: () => context, aiListTransactionHistory: async ({ limit }) => { limits.push(limit); return { entries: entries.slice(0, limit) } }, aiClearTransactionHistory: async () => { cleared++ } })
  rowUI.renderTransactionHistory.call(instance)
  await tick()
  assert.equal(byId('transactionHistoryList').querySelectorAll('details').length, 50)
  assert.equal(byId('transactionHistoryMore').hidden, false)
  byId('transactionHistoryList').querySelector('details').open = true
  await byId('transactionHistoryMore').onclick()
  assert.equal(byId('transactionHistoryList').querySelectorAll('details').length, 51)
  assert.equal(byId('transactionHistoryList').querySelector('details').open, true)
  assert.equal(byId('transactionHistoryMore').hidden, true)
  context = { ...context, workspace: 'other' }
  await instance._renderTransactionHistory()
  assert.deepEqual(limits, [51, 101, 51])
  window.confirm = message => { confirmation = message; return false }
  await byId('transactionHistoryClear').onclick()
  assert.equal(cleared, 0)
  assert.match(confirmation, /all.*environments/i)
})
test('O04/O05: VM diagnostics follow the provider and public builds expose no helper controls', () => {
  const integration = load('app/udapp/tronbox-fullnode-integration.js')
  let provider = 'vm'
  const instance = mount({ blockchain: { getProvider: () => provider, web3: () => ({ fullNode: { host: 'https://fixture.invalid', request: async () => ({}) } }) } })
  instance._protocolCapabilityContextKey = () => provider
  integration.mountTronBoxFullNodeIntegration(instance)
  assert.equal(byId('fullNodeWizardRefresh').disabled, true)
  assert.match(byId('fullNodeWizardMessage').textContent, /Injected TronWeb/)
  assert.match(byId('tronBoxConnectionHelp').textContent, /TronBox export and read-only FullNode diagnostics/)
  for (const id of ['tronBoxHelperMessage', 'tronBoxHelperStatus', 'tronBoxTaskStatus', 'tronBoxTaskCancel']) assert.equal(byId(id), null, id + ' must not be exposed in the public card')
  provider = 'injected'; integration.renderFullNodeWizardState(instance)
  assert.equal(byId('fullNodeWizardRefresh').disabled, false)
  provider = 'vm'; integration.renderFullNodeWizardState(instance)
  assert.equal(byId('fullNodeWizardRefresh').disabled, true)
})
test('O06: DApp inputs retain visible, associated labels after values are filled', () => {
  const { renderDappWorkbench } = load('app/udapp/dapp-workbench-ui.js', { './dapp-preview-window': {} })
  renderDappWorkbench.call(mount({ _activeWorkspaceName: () => 'qa' }))
  for (const id of ['dappAddress', 'dappContractName', 'dappNetwork', 'dappDirectory', 'dappAbi']) {
    const input = byId(id)
    assert.ok(input.id)
    assert.ok(document.querySelector(`label[for="${input.id}"]`).textContent.trim())
  }
})

test('B03: quota-denied imports warn that restored state will not survive this session', async () => {
  const { instance, snapshot } = api()
  instance.blockchain.importVMSnapshot = async () => ({ id: snapshot.id, snapshot })
  const oldSave = window.Storage.prototype.setItem
  const oldReader = global.FileReader
  window.Storage.prototype.setItem = () => { throw new Error('QuotaExceededError') }
  global.FileReader = class {
    readAsText () { this.result = JSON.stringify(snapshot); this.onload() }
  }
  window.confirm = () => true
  try {
    const result = await instance.aiImportVMSnapshot({ snapshot })
    assert.equal(result.persisted, false)
    assert.equal(result.snapshot.source, 'vm')
    ui.renderVMSnapshots.call(mount(instance))
    Object.defineProperty(byId('vmSnapshotImport'), 'files', { value: [{}] })
    byId('vmSnapshotImport').onchange()
    await tick()
    assert.match(require('../../../libs/remix-ui/i18n/messages').englishMessage(toast), /session.*storage.*Download/)
  } finally { window.Storage.prototype.setItem = oldSave; global.FileReader = oldReader }
})
test('O06: Chinese labels update without clearing filled DApp values', () => {
  const runtime = require('../../../libs/remix-ui/i18n/runtime')
  const { renderDappWorkbench } = load('app/udapp/dapp-workbench-ui.js', { './dapp-preview-window': {} })
  renderDappWorkbench.call(mount({ _activeWorkspaceName: () => 'qa' }))
  byId('dappContractName').value = 'UserProvidedName'
  try {
    runtime.setLocale('zh-CN')
    assert.equal(document.querySelector('label[for="dappAddress"]').textContent, '合约地址')
    assert.equal(byId('dappContractName').value, 'UserProvidedName')
    runtime.setLocale('zh-TW')
    assert.equal(document.querySelector('label[for="dappAddress"]').textContent, '合約地址')
    assert.equal(byId('dappContractName').value, 'UserProvidedName')
  } finally { runtime.setLocale('en') }
})

test('R2-02: sixth persisted snapshot replaces the oldest with visible feedback, not on failed writes', async () => {
  const { instance } = api()
  for (let i = 1; i <= 5; i++) storage.savePersistedVMSnapshot({ id: String(i), label: `point ${i}` })
  instance.blockchain.createVMSnapshot = async () => ({ id: '6', label: 'point 6' })
  const result = await instance.aiSaveVMSnapshot()
  assert.match(result.message, /oldest saved copy was replaced/)
  assert.deepEqual(storage.listPersistedVMSnapshots().map(x => x.id), ['6', '5', '4', '3', '2'])
  assert.equal(storage.getPersistedVMSnapshot('1'), null)
  // Re-saving an existing id neither evicts another copy nor claims it did.
  assert.doesNotMatch((await instance.aiSaveVMSnapshot()).message, /replaced/)
  const old = window.Storage.prototype.setItem
  window.Storage.prototype.setItem = () => { throw new Error('QuotaExceededError') }
  try {
    instance.blockchain.createVMSnapshot = async () => ({ id: '7', label: 'point 7' })
    assert.doesNotMatch((await instance.aiSaveVMSnapshot()).message, /replaced/)
    assert.equal(storage.listPersistedVMSnapshots()[0].id, '6')
  } finally { window.Storage.prototype.setItem = old }
  instance.blockchain.importVMSnapshot = async () => ({ id: 'imported', snapshot: { id: 'imported', label: 'imported' } })
  assert.match((await instance.aiImportVMSnapshot({ snapshot: { id: 'imported' } })).message, /oldest saved copy was replaced/)
  assert.deepEqual(storage.listPersistedVMSnapshots().map(x => x.id), ['imported', '6', '5', '4', '3'])
  ui.renderVMSnapshots.call(mount(instance))
  assert.match(document.body.textContent, /5 newest snapshots survive reload/)
})

test('R2-09: VM-only snapshot actions follow the provider, while downloads stay available', async () => {
  const { instance } = api()
  let provider = 'vm'
  instance.blockchain.getProvider = () => provider
  ui.renderVMSnapshots.call(mount(instance))
  await tick()
  assert.equal(byId('vmSnapshotCreate').disabled, false)
  assert.equal(byId('vmSnapshotRestore').disabled, false)
  provider = 'injected'
  await instance._renderVMSnapshots()
  for (const id of ['vmSnapshotCreate', 'vmSnapshotRestore', 'vmSnapshotImportButton', 'vmSnapshotImport']) assert.equal(byId(id).disabled, true, id)
  assert.equal(byId('vmSnapshotDownload').disabled, false)
  assert.equal(byId('vmSnapshotEnvironmentHint').hidden, false)
  provider = 'vm'
  await instance._renderVMSnapshots()
  assert.equal(byId('vmSnapshotCreate').disabled, false)
  assert.equal(byId('vmSnapshotRestore').disabled, false)
  assert.equal(byId('vmSnapshotEnvironmentHint').hidden, true)
})

test('history read errors remain distinct from empty history and never overwrite it', async () => {
  const history = require('../src/app/lib/tron-transaction-history')
  const entries = [{ id: 'preserved', provider: 'vm', networkId: 'vm', lifecycleStatus: 'success' }]
  const saved = JSON.stringify(entries)
  window.localStorage.setItem(history.STORAGE_KEY, saved)
  const getItem = window.Storage.prototype.getItem
  window.Storage.prototype.getItem = function (key) {
    if (key === history.STORAGE_KEY) throw new Error('SecurityError')
    return getItem.call(this, key)
  }
  try {
    assert.throws(() => history.listTronTransactionHistory(), /unavailable/)
    assert.throws(() => history.exportTronTransactionHistory(), /unavailable/)
    assert.equal(history.upsertTronTransactionHistory({ id: 'new' }), false)
    assert.equal(history.appendTronTransactionHistoryEvent('preserved', 'pending'), false)
    assert.equal(history.bindTronTransactionAttempt('preserved', 'abc'), false)
    assert.equal(history.completeTronTransactionAttempt('preserved'), false)
  } finally { window.Storage.prototype.getItem = getItem }
  assert.equal(window.localStorage.getItem(history.STORAGE_KEY), saved)
  assert.deepEqual(history.listTronTransactionHistory(), entries)
  for (const invalid of ['{', '{}', 'null']) {
    window.localStorage.setItem(history.STORAGE_KEY, invalid)
    assert.throws(() => history.listTronTransactionHistory(), /unavailable/)
    assert.equal(history.upsertTronTransactionHistory({ id: 'new' }), false)
    assert.equal(window.localStorage.getItem(history.STORAGE_KEY), invalid)
  }
  window.localStorage.removeItem(history.STORAGE_KEY)
  assert.deepEqual(history.listTronTransactionHistory(), [])
})

test('history refresh reports read failure inline and recovers without reporting a false zero', async () => {
  let fail = true
  const instance = mount({ _transactionHistoryContext: () => ({ provider: 'vm' }), aiListTransactionHistory: async () => {
    if (fail) throw new Error('Storage unavailable')
    return { entries: [] }
  } })
  const historyUI = load('app/udapp/execution-tools-ui.js', { '../tabs/styles/run-tab-styles': {}, '../ui/tooltip': () => {}, './transaction-history-view': { filterHistoryEntries: historyView.filterHistoryEntries, renderHistoryRow: () => {} } })
  historyUI.renderTransactionHistory.call(instance)
  await tick()
  assert.equal(byId('transactionHistoryError').getAttribute('role'), 'alert')
  assert.match(byId('transactionHistoryError').textContent, /Refresh/)
  assert.equal(byId('transactionHistoryCount').textContent, '')
  assert.doesNotMatch(byId('transactionHistoryList').textContent, /No transactions/)
  fail = false
  await byId('transactionHistoryRefresh').onclick()
  assert.equal(byId('transactionHistoryError'), null)
  assert.match(byId('transactionHistoryList').textContent, /No transactions/)
  assert.match(byId('transactionHistoryCount').textContent, /Showing 0/)
})

test('backup recovery phrase is required, cleared on confirm, and cleared on cancellation', async () => {
  let dialog
  const preview = load('app/udapp/workspace-restore-preview.js', { '../ui/modaldialog': (title, body, ok, cancel) => {
    const submit = document.createElement('button'); submit.id = 'modal-footer-ok'
    document.body.replaceChildren(body, submit)
    dialog = { ok, cancel }; return { container: document.body, hide: () => {} }
  } })
  const pending = preview.requestRecoveryPassphrase()
  const input = byId('encryptedRestorePassphrase')
  assert.equal(input.type, 'password')
  assert.equal(input.required, true)
  assert.equal(input.minLength, 12)
  input.value = 'synthetic-passphrase'
  await dialog.ok.fn()
  assert.equal(await pending, 'synthetic-passphrase')
  assert.equal(input.value, '')
  const cancelled = preview.requestRecoveryPassphrase()
  const cancelInput = byId('encryptedRestorePassphrase')
  cancelInput.value = 'synthetic-passphrase'
  dialog.cancel.fn()
  assert.equal(await cancelled, null)
  assert.equal(cancelInput.value, '')
})

test('F03: denied snapshot reads stay unknown; malformed lists recover on explicit save', async () => {
  const { instance, snapshot } = api()
  storage.savePersistedVMSnapshot({ id: 'old', label: 'Keep me' })
  const original = window.Storage.prototype.getItem
  window.Storage.prototype.getItem = function (key) {
    if (key === storage.VM_SNAPSHOT_STORAGE_KEY) throw new Error('SecurityError')
    return original.call(this, key)
  }
  try {
    const result = await instance.aiListVMSnapshots()
    assert.equal(result.ok, false)
    assert.equal(result.snapshots[0].id, snapshot.id, 'known VM states remain downloadable')
    assert.match(result.message, /could not be read/)
    assert.equal((await instance.aiSaveVMSnapshot()).persisted, false)
    assert.equal(JSON.parse(original.call(window.localStorage, storage.VM_SNAPSHOT_STORAGE_KEY))[0].id, 'old')
    assert.equal((await instance.aiRestoreVMSnapshot({ id: snapshot.id })).ok, true)
    ui.renderVMSnapshots.call(mount(instance))
    await tick()
    assert.match(byId('vmSnapshotList').textContent, /could not be read/)
    assert.doesNotMatch(byId('vmSnapshotList').textContent, /No VM snapshots/)
    instance.blockchain.listVMSnapshots = async () => []
    await instance._renderVMSnapshots()
    assert.doesNotMatch(byId('vmSnapshotList').textContent, /No VM snapshots/)
  } finally { window.Storage.prototype.getItem = original }
  await instance._renderVMSnapshots()
  assert.match(byId('vmSnapshotList').textContent, /Keep me/)
  window.localStorage.clear()
  await instance._renderVMSnapshots()
  assert.match(byId('vmSnapshotList').textContent, /No VM snapshots/)
  for (const corrupt of ['not json', '{}']) {
    window.localStorage.setItem(storage.VM_SNAPSHOT_STORAGE_KEY, corrupt)
    assert.throws(() => storage.listPersistedVMSnapshots(), /invalid data/)
    assert.equal(storage.persistVMSnapshot(snapshot).persisted, true)
    assert.deepEqual(storage.listPersistedVMSnapshots(), [snapshot])
  }
  window.localStorage.clear()
})

test('O01: snapshot saves ignore in-flight and double-click repeats, then recover after failure', async () => {
  let finish; let calls = 0
  const instance = mount({ blockchain: { getProvider: () => 'vm' }, aiListVMSnapshots: async () => ({ ok: true, snapshots: [] }), aiSaveVMSnapshot: () => { calls++; return new Promise(resolve => { finish = resolve }) } })
  ui.renderVMSnapshots.call(instance)
  await tick()
  const button = byId('vmSnapshotCreate')
  byId('vmSnapshotLabel').value = 'one'
  const saving = button.onclick({ detail: 1 })
  assert.equal(button.disabled, true)
  await button.onclick({ detail: 1 })
  await instance._renderVMSnapshots()
  assert.equal(button.disabled, true, 'refresh cannot enable a pending save')
  finish({ ok: true, message: 'Saved' }); await saving
  await button.onclick({ detail: 2 })
  assert.equal(calls, 1)
  assert.equal(button.disabled, false)
  instance.aiSaveVMSnapshot = async () => { throw new Error('VM unavailable') }
  await button.onclick({ detail: 0 })
  assert.equal(button.disabled, false)
  instance.aiSaveVMSnapshot = async () => { calls++; return { ok: true } }
  await button.onclick({ detail: 0 })
  assert.equal(calls, 2, 'a later intentional keyboard save still works')
})

test('F02/F07/O02: DApp changes require regeneration or explicit saved-project selection, with localized empty/partial errors', async () => {
  const runtime = require('../../../libs/remix-ui/i18n/runtime')
  let previews = 0
  const manifest = { contract: { address: 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb', name: 'Stored', network: 'nile', abi: [{ type: 'function', name: 'get' }] } }
  let result = { ok: false, summary: { fileCount: 0 }, validation: { errors: ['Missing index.html.'] } }
  const { renderDappWorkbench } = load('app/udapp/dapp-workbench-ui.js', { './dapp-preview-window': { openDappPreviewWindow: async (_, read) => { await read(); previews++; return { opened: true } } } })
  const instance = mount({ _activeWorkspaceName: () => 'qa', aiInspectDappProject: async () => result, aiExportDappProject: async () => ({ ok: true, manifest, files: {} }) })
  renderDappWorkbench.call(instance)
  try {
    runtime.setLocale('zh-CN')
    await byId('dappInspect').onclick()
    assert.match(byId('dappWorkbenchStatus').textContent, /请先生成 DApp/)
    assert.doesNotMatch(byId('dappWorkbenchStatus').textContent, /Missing/)
    result = { ok: false, summary: { fileCount: 5 }, validation: { errors: ['Missing index.html.'] } }
    await byId('dappInspect').onclick()
    assert.match(byId('dappWorkbenchStatus').textContent, /缺少项目文件：index.html/)
    runtime.setLocale('zh-TW')
    assert.match(byId('dappWorkbenchStatus').textContent, /缺少專案檔案：index.html/)
    runtime.setLocale('en')
    result = { ok: true, summary: { fileCount: 6 }, validation: { manifest } }
    await byId('dappInspect').onclick()
    assert.equal(byId('dappNetwork').value, 'nile')
    assert.deepEqual(JSON.parse(byId('dappAbi').value), manifest.contract.abi)
    await byId('dappOpenPreview').onclick()
    assert.equal(previews, 1)
    byId('dappContractName').value = 'Unsaved'
    byId('dappContractName').dispatchEvent(new window.Event('input'))
    await byId('dappOpenPreview').onclick()
    await byId('dappDownload').onclick()
    assert.equal(previews, 1)
    assert.match(byId('dappWorkbenchStatus').textContent, /Generate the DApp again/)
    await byId('dappInspect').onclick()
    assert.equal(byId('dappContractName').value, 'Stored')
    await byId('dappOpenPreview').onclick()
    assert.equal(previews, 2)
    result = { ok: false, summary: { fileCount: 0 }, validation: { manifest: { contract: { ...manifest.contract, name: 'Invalid' } }, errors: ['Missing index.html.'], warnings: ['could not read'] } }
    await byId('dappInspect').onclick()
    assert.match(byId('dappWorkbenchStatus').textContent, /Invalid DApp/)
    assert.equal(byId('dappContractName').value, 'Stored', 'invalid inspection does not replace the form')
  } finally { runtime.setLocale('en') }
})

test('DApp workspace switches clear results, preserve inputs, and ignore a late inspection', async () => {
  let workspace = 'A'; let finish
  const manifest = { contract: { address: 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb', name: 'Stored', network: 'nile', abi: [] } }
  const { renderDappWorkbench } = load('app/udapp/dapp-workbench-ui.js')
  const instance = mount({ _activeWorkspaceName: () => workspace, aiInspectDappProject: async () => ({ ok: true, summary: { fileCount: 6 }, validation: { manifest } }) })
  const card = renderDappWorkbench.call(instance)
  byId('dappDirectory').value = 'qa-dapp'
  await byId('dappInspect').onclick()
  assert.match(byId('dappWorkbenchStatus').textContent, /checked: 6 files/)
  instance.aiInspectDappProject = () => new Promise(resolve => { finish = resolve })
  const pending = byId('dappInspect').onclick()
  workspace = 'B'; card.resetProject()
  assert.equal(byId('dappDirectory').value, 'qa-dapp')
  assert.equal(byId('dappAddress').value, manifest.contract.address)
  assert.equal(byId('dappProjectFiles').children.length, 0)
  assert.equal(byId('dappFunctionList').textContent, '')
  workspace = 'A'; card.resetProject() // Returning to the same name must not revive the old request.
  finish({ ok: true, summary: { fileCount: 6 }, validation: { manifest } })
  await pending
  assert.equal(byId('dappWorkbenchStatus').textContent, 'Workspace changed. Check the current project.')
  await byId('dappOpenPreview').onclick()
  assert.match(byId('dappWorkbenchStatus').textContent, /Generate the DApp again/)
})

test('F04/F05/F06: test directories normalize root prefixes, reject files, and only discover exact Solidity files', async () => {
  const helper = { removeMultipleSlashes: path => path.replace(/\/{2,}/g, '/'), removeTrailingSlashes: path => path.replace(/\/+$/, '') }
  const provider = { type: 'browser', exists: async path => ['contracts', 'contracts/Storage.sol', 'localhost/tests'].includes(path), isDirectory: async path => path !== 'contracts/Storage.sol' }
  const fm = { fileProviderOf: () => provider, exists: provider.exists, readdir: async () => ({ 'contracts/valid_test.sol': { isDirectory: false }, 'contracts/_test.sol': {}, 'contracts/notes_testXsol': {}, 'contracts/folder_test.sol': { isDirectory: true } }) }
  const Logic = load('app/tabs/testTab/testTab.js', { '../../../lib/helper.js': helper, '../../ui/modal-dialog-custom': {} })
  const logic = new Logic(fm)
  logic.setCurrentPath('/contracts//')
  assert.equal(logic.currentPath, 'contracts')
  assert.equal(await logic.pathExists('contracts'), true)
  assert.equal(await logic.pathExists('contracts/Storage.sol'), false)
  assert.equal(await logic.pathExists('missing'), false)
  assert.equal(await logic.pathExists('localhost/tests'), true)
  const files = await new Promise((resolve, reject) => logic.getTests((err, files) => err ? reject(err) : resolve(files)))
  assert.deepEqual(files, ['browser/contracts/valid_test.sol', 'browser/contracts/_test.sol'])
  // Workspace providers use an empty prefix. A leading slash opens a second
  // Ace session for the same physical file, disconnecting diagnostic Undo.
  provider.type = ''
  const workspaceFiles = await new Promise((resolve, reject) => logic.getTests((err, files) => err ? reject(err) : resolve(files)))
  assert.deepEqual(workspaceFiles, ['contracts/valid_test.sol', 'contracts/_test.sol'])
  provider.type = 'localhost'
  const localhostFiles = await new Promise((resolve, reject) => logic.getTests((err, files) => err ? reject(err) : resolve(files)))
  assert.deepEqual(localhostFiles, ['localhost/contracts/valid_test.sol', 'localhost/contracts/_test.sol'])
  fm.readdir = async () => { throw new Error('read failed') }
  let callbacks = 0
  await logic.getTests(error => { callbacks++; assert.equal(error, 'read failed') })
  assert.equal(callbacks, 1)
})

test('ZK download is single-flight with visible progress and retry after failure', async () => {
  let finish; let attempts = 0
  ui.renderZKTeaching.call(mount(), { loadZKTeachingKit: () => { attempts++; return new Promise((resolve, reject) => { finish = { resolve, reject } }) } })
  const button = byId('zkTeachingDownload')
  const pending = button.onclick()
  assert.equal(button.disabled, true)
  assert.match(byId('zkTeachingStatus').textContent, /Preparing download/)
  await button.onclick(); assert.equal(attempts, 1)
  finish.reject(new Error('synthetic offline')); await pending
  assert.equal(button.disabled, false)
  assert.match(byId('zkTeachingStatus').textContent, /could not be exported/)
  const retry = button.onclick(); assert.equal(attempts, 2)
  finish.reject(new Error('synthetic offline')); await retry
  assert.equal(button.disabled, false)
})


test('history search filters all retained rows before pagination without widening network scope', async () => {
  const { filterHistoryEntries } = historyView
  let context = { provider: 'injected', networkId: 'nile', workspace: 'A' }
  const requests = []
  const entries = Array.from({ length: 80 }, (_, i) => ({ id: String(i), ...context, workspace: i < 60 ? 'B' : 'A', contractName: i === 79 ? 'NeedleContract' : 'Other', hash: 'ab'.repeat(32), contractAddress: '410000000000000000000000000000000000000000' }))
  const original = JSON.stringify(entries)
  const rowUI = load('app/udapp/execution-tools-ui.js', { '../tabs/styles/run-tab-styles': {}, '../ui/tooltip': () => {}, './transaction-history-view': { filterHistoryEntries, renderHistoryRow: entry => yo`<details data-history-id="${entry.id}"><summary>${entry.id}</summary></details>` } })
  const instance = mount({ _transactionHistoryContext: () => context, aiListTransactionHistory: async options => { requests.push(options); return { entries: context.networkId === 'nile' ? entries.slice(0, options.limit) : [] } } })
  rowUI.renderTransactionHistory.call(instance); await tick()
  const count = () => byId('transactionHistoryList').querySelectorAll('details').length
  assert.equal(count(), 50)
  assert.equal(byId('transactionHistoryWorkspaceOnly').checked, false, 'default retains the familiar environment-wide view')
  byId('transactionHistorySearch').value = 'needlecontract'; await byId('transactionHistorySearch').oninput()
  assert.equal(count(), 1, 'search finds a row beyond the first 50 records')
  assert.equal(requests.at(-1).limit, 200)
  assert.equal(requests.at(-1).allNetworks, undefined)
  byId('transactionHistorySearch').value = ''; byId('transactionHistoryWorkspaceOnly').checked = true
  await byId('transactionHistoryWorkspaceOnly').onchange(); assert.equal(count(), 20)
  context = { ...context, workspace: 'B' }; await instance._renderTransactionHistory(); assert.equal(count(), 50)
  assert.equal(byId('transactionHistoryMore').hidden, false)
  await byId('transactionHistoryMore').onclick(); assert.equal(count(), 60)
  context = { ...context, networkId: 'shasta' }; await instance._renderTransactionHistory()
  assert.equal(count(), 0); assert.match(byId('transactionHistoryList').textContent, /No transactions match/)
  assert.equal(filterHistoryEntries(entries, { query: 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb' }).length, 80, 'displayed Base58 addresses are searchable')
  assert.equal(filterHistoryEntries(entries, { query: 'AB'.repeat(32) }).length, 80)
  assert.equal(JSON.stringify(entries), original, 'filters never rewrite stored history')
})

test('filtered transaction export contains all matching rows and discards stale environment results', async () => {
  const entries = Array.from({ length: 60 }, (_, i) => ({ id: `export-${i}`, provider: 'vm', networkId: 'vm', workspace: i === 59 ? 'other' : 'qa', contractName: i === 58 ? 'Exclude' : 'Storage', createdAt: 1, status: 'success' }))
  let context = { provider: 'vm', networkId: 'vm', workspace: 'qa' }; let held
  const instance = mount({ _transactionHistoryContext: () => context, aiListTransactionHistory: async () => { if (held) await held; return { entries } } })
  const blobs = []; const filenames = []
  const oldClick = window.HTMLAnchorElement.prototype.click
  window.URL.createObjectURL = blob => { blobs.push(blob); return 'blob:qa-export' }
  window.URL.revokeObjectURL = () => {}
  window.HTMLAnchorElement.prototype.click = function () { filenames.push(this.download) }
  try {
    const exportUI = load('app/udapp/execution-tools-ui.js', { '../tabs/styles/run-tab-styles': {}, '../ui/tooltip': message => { toast = message }, './transaction-history-view': historyView })
    exportUI.renderTransactionHistory.call(instance)
    await tick()
    byId('transactionHistorySearch').value = 'Storage'; byId('transactionHistoryWorkspaceOnly').checked = true
    await byId('transactionHistoryExport').onclick()
    const downloaded = JSON.parse(await blobs[0].text())
    assert.equal(downloaded.entries.length, 58, 'export is not truncated at the 50 visible rows')
    assert.ok(downloaded.entries.every(entry => entry.workspace === 'qa' && entry.contractName === 'Storage'))
    assert.equal(downloaded.provider, 'vm'); assert.equal(downloaded.filters.query, 'Storage')
    assert.match(filenames[0], /^tronide-transactions-.*\.json$/)
    let release; held = new Promise(resolve => { release = resolve })
    const pending = byId('transactionHistoryExport').onclick()
    context = { ...context, networkId: 'nile' }; release(); await pending
    assert.equal(blobs.length, 1, 'no stale export after a context switch')
  } finally { window.HTMLAnchorElement.prototype.click = oldClick }
})

test('encrypted backup stays single-flight across other status updates and recovers after failure', async () => {
  let exports = 0; let release
  const held = new Promise(resolve => { release = resolve })
  const controller = { outbox: { list: () => [] }, status: () => ({ hasKey: true }), queue: async () => ({ envelope: { plaintextBytes: 10 } }) }
  const instance = mount({ _encryptedSyncController: controller, _getEncryptedSyncController: async () => controller, fileManager: { exportWorkspaceBundle: async () => { exports++; await held; return { manifest: { workspaceName: 'fixture' } } } } })
  ui.renderEncryptedSync.call(instance, { loadEncryptedSyncModule: async () => ({ workspaceSyncId: async name => name }) })
  await tick()
  const first = byId('encryptedSyncQueue').onclick()
  await tick()
  assert.equal(byId('encryptedSyncQueue').disabled, true)
  assert.equal(byId('encryptedSyncQueue').getAttribute('aria-busy'), 'true')
  assert.match(byId('encryptedSyncStatus').textContent, /Encrypting workspace backup/)
  await byId('encryptedSyncQueue').onclick()
  assert.equal(exports, 1, 'duplicate activation cannot capture a second competing backup')
  await byId('encryptedSyncDownload').onclick()
  assert.equal(byId('encryptedSyncQueue').disabled, true, 'another status update cannot re-enable the active operation')
  release()
  await first
  assert.equal(byId('encryptedSyncQueue').disabled, false)
  assert.equal(byId('encryptedSyncQueue').hasAttribute('aria-busy'), false)
  instance.fileManager.exportWorkspaceBundle = async () => { throw new Error('fixture export failed') }
  await byId('encryptedSyncQueue').onclick()
  assert.match(byId('encryptedSyncStatus').textContent, /fixture export failed/)
  assert.equal(byId('encryptedSyncQueue').disabled, false, 'failure releases the existing retry control')
  assert.equal(byId('encryptedSyncQueue').hasAttribute('aria-busy'), false)
})

test('locking during encrypted backup keeps the visible key state after late completion', async () => {
  let key = true; let release
  const held = new Promise(resolve => { release = resolve })
  const controller = { outbox: { list: () => [] }, status: () => ({ hasKey: key }), close: () => { key = false }, queue: async () => { await held; return { envelope: { plaintextBytes: 10 } } } }
  const instance = mount({ _encryptedSyncController: controller, _getEncryptedSyncController: async () => controller, fileManager: { exportWorkspaceBundle: async () => ({ manifest: { workspaceName: 'fixture' } }) } })
  ui.renderEncryptedSync.call(instance, { loadEncryptedSyncModule: async () => ({ workspaceSyncId: async name => name }) })
  await tick()
  const pending = byId('encryptedSyncQueue').onclick()
  await tick()
  await byId('encryptedSyncClose').onclick()
  assert.match(byId('encryptedSyncStatus').textContent, /Locked\. The in-memory recovery key was discarded/)
  release()
  await pending
  assert.match(byId('encryptedSyncStatus').textContent, /Locked\. The in-memory recovery key was discarded/)
  assert.equal(byId('encryptedSyncQueue').disabled, true)
  assert.equal(byId('encryptedSyncQueue').hasAttribute('aria-busy'), false)
})

test('VM snapshots remain readable and deletable in a wallet environment, without restoring VM state', async () => {
  const blockchainSource = fs.readFileSync(path.resolve(__dirname, '../src/blockchain/blockchain.js'), 'utf8')
  const stubs = {}
  for (const match of blockchainSource.matchAll(/(?:from\s+|require\()['"]([^'"]+)['"]/g)) stubs[match[1]] = {}
  stubs['ethereumjs-util'] = require('ethereumjs-util')
  stubs['@remix-project/remix-lib'] = { execution: { runtimeFacade: {} }, helpers: {} }
  const Blockchain = load('blockchain/blockchain.js', stubs)
  const chain = Object.create(Blockchain.prototype)
  const saved = new Map([['saved-B', { id: 'saved-B', label: 'saved snapshot' }]])
  let provider = 'injected'
  chain.getProvider = () => provider
  chain.providers = { vm: {
    listSnapshots: async () => [...saved.values()],
    getSnapshot: async id => saved.get(id) || null,
    deleteSnapshot: id => saved.delete(id)
  } }
  assert.equal((await chain.listVMSnapshots()).length, 1)
  assert.equal((await chain.getVMSnapshot('saved-B')).label, 'saved snapshot')
  await assert.rejects(chain.restoreVMSnapshot('saved-B'), /only available in JavaScript VM/)
  assert.equal(chain.deleteVMSnapshot('saved-B'), true)
  provider = 'vm'
  assert.deepEqual(await chain.listVMSnapshots(), [])
  assert.equal(await chain.getVMSnapshot('saved-B'), null)
  assert.equal(chain.deleteVMSnapshot('missing'), false)
})

test('encrypted backup exposes excluded items in every supported locale without rendering path markup', async () => {
  const i18n = require('../../../libs/remix-ui/i18n')
  let warnings = [{ path: '.env', reason: 'sensitive or generated path' }, { path: 'build/', reason: 'generated directory' }, { path: '<img>.png', reason: 'binary or non-text content' }]
  const controller = { outbox: { list: () => [] }, status: () => ({ hasKey: true }), queue: async () => ({ envelope: { plaintextBytes: 10 } }) }
  const instance = mount({ _encryptedSyncController: controller, _getEncryptedSyncController: async () => controller, fileManager: { exportWorkspaceBundle: async () => ({ manifest: { workspaceName: '测试' }, warnings }) } })
  ui.renderEncryptedSync.call(instance, { loadEncryptedSyncModule: async () => ({ workspaceSyncId: async name => name }) })
  await tick()
  try {
    for (const locale of ['en', 'zh-CN', 'zh-TW']) {
      i18n.setLocale(locale)
      await byId('encryptedSyncQueue').onclick()
      const list = byId('encryptedSyncOmissions')
      assert.ok(list && !list.hidden)
      assert.equal(list.querySelectorAll('li').length, 3)
      for (const item of warnings) assert.ok(list.textContent.includes(item.path))
      assert.equal(list.querySelector('img'), null)
      assert.ok(byId('encryptedSyncStatus').textContent.includes(i18n.t('Excluded {count} item(s) from this source-only backup.', { count: 3 })))
    }
    warnings = []
    await byId('encryptedSyncQueue').onclick()
    assert.equal(byId('encryptedSyncOmissions').hidden, true)
    assert.equal(byId('encryptedSyncOmissions').textContent, '')
  } finally { i18n.setLocale('en') }
})

require('./qa209-review-entrypoints-test')
require('./qa209-local-mcp-boundaries-test')
