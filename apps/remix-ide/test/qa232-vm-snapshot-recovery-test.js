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
const key = storage.VM_SNAPSHOT_STORAGE_KEY
const item = { id: 'new', label: 'Saved state', createdAt: 1, accounts: [] }
const malformed = ['broken {', '', '{}', 'null', '42', '"text"', 'true']
const backupValues = () => Object.keys(window.localStorage).filter(k => k.startsWith(key + '.corrupt-backup')).map(k => window.localStorage.getItem(k))
for (const raw of malformed) {
  test(`QA232 II-6 S1/S2: preserve and recover malformed snapshot history ${JSON.stringify(raw)}`, () => {
    window.localStorage.clear(); window.localStorage.setItem(key, raw)
    assert.throws(() => storage.listPersistedVMSnapshots(), /invalid data.*Repair/i)
    assert.equal(window.localStorage.getItem(key), raw)
    assert.deepEqual(backupValues(), [])
    assert.deepEqual(storage.persistVMSnapshot(item), { persisted: true, evicted: [] })
    assert.deepEqual(backupValues(), [raw])
    assert.deepEqual(load('app/udapp/vm-snapshot-storage.js').listPersistedVMSnapshots(), [item])
    assert.equal(storage.savePersistedVMSnapshot({ ...item, label: 'Updated' }), true)
    assert.deepEqual(backupValues(), [raw])
    assert.equal(storage.getPersistedVMSnapshot(item.id).label, 'Updated')
    assert.equal(storage.deletePersistedVMSnapshot(item.id), true)
    assert.deepEqual(storage.listPersistedVMSnapshots(), [])
  })
}
test('QA232 II-6 S3: separate corrupt incidents preserve earlier backups and reuse identical bytes', () => {
  window.localStorage.clear()
  for (const raw of ['bad one', 'bad two', 'bad one']) {
    window.localStorage.setItem(key, raw)
    assert.equal(storage.savePersistedVMSnapshot(item), true)
  }
  assert.deepEqual(backupValues().sort(), ['bad one', 'bad two'])
})
test('QA232 II-6 S4: unavailable read never masquerades as corruption or overwrites unknown history', () => {
  window.localStorage.clear(); window.localStorage.setItem(key, JSON.stringify([item]))
  const get = window.Storage.prototype.getItem
  window.Storage.prototype.getItem = function (k) { if (k === key) throw new Error('SecurityError'); return get.call(this, k) }
  try {
    assert.throws(() => storage.listPersistedVMSnapshots(), /could not be read/)
    assert.deepEqual(storage.persistVMSnapshot({ ...item, id: 'second' }), { persisted: false, evicted: [] })
    assert.equal(get.call(window.localStorage, key), JSON.stringify([item]))
    assert.deepEqual(backupValues(), [])
  } finally { window.Storage.prototype.getItem = get }
})
for (const fault of ['backup-throw', 'backup-silent', 'replacement-throw']) {
  test(`QA232 II-6 S5: ${fault} preserves original and retry recovers`, () => {
    window.localStorage.clear(); window.localStorage.setItem(key, 'broken {')
    const set = window.Storage.prototype.setItem
    window.Storage.prototype.setItem = function (k, v) {
      if (fault === 'backup-silent' && k.startsWith(key + '.corrupt-backup')) return
      if ((fault === 'backup-throw' && k.startsWith(key + '.corrupt-backup')) || (fault === 'replacement-throw' && k === key)) throw new Error('QuotaExceededError')
      return set.call(this, k, v)
    }
    try {
      assert.deepEqual(storage.persistVMSnapshot(item), { persisted: false, evicted: [] })
      assert.equal(window.localStorage.getItem(key), 'broken {')
    } finally { window.Storage.prototype.setItem = set }
    assert.equal(storage.savePersistedVMSnapshot(item), true)
    assert.deepEqual(backupValues(), ['broken {'])
  })
}
test('QA232 II-6 S6: recovery does not alter newest-five, duplicate, get, delete or clear semantics', () => {
  for (const count of [4, 5, 6]) {
    window.localStorage.clear()
    let result
    for (let i = 1; i <= count; i++) result = storage.persistVMSnapshot({ id: String(i) })
    assert.deepEqual(storage.listPersistedVMSnapshots().map(s => s.id), Array.from({ length: Math.min(5, count) }, (_, i) => String(count - i)))
    assert.deepEqual(result.evicted, count === 6 ? [{ id: '1' }] : [])
    assert.equal(storage.deletePersistedVMSnapshot('absent'), false)
    assert.equal(storage.getPersistedVMSnapshot('absent'), null)
    assert.equal(storage.savePersistedVMSnapshot({ id: String(count), label: 'changed' }), true)
    assert.equal(storage.listPersistedVMSnapshots().length, Math.min(5, count))
    assert.equal(storage.clearPersistedVMSnapshots(), true)
    assert.deepEqual(storage.listPersistedVMSnapshots(), [])
  }
})
test('QA232 II-6 S7: Repair is scoped, preserves bytes, and is a no-op on a valid history', () => {
  window.localStorage.clear(); window.localStorage.setItem('unrelated-workspace', 'keep')
  window.localStorage.setItem(key, 'broken {')
  assert.equal(storage.repairPersistedVMSnapshots(), true)
  assert.deepEqual(storage.listPersistedVMSnapshots(), [])
  assert.deepEqual(backupValues(), ['broken {'])
  storage.savePersistedVMSnapshot(item)
  const healthy = window.localStorage.getItem(key)
  assert.equal(storage.repairPersistedVMSnapshots(), true)
  assert.equal(window.localStorage.getItem(key), healthy)
  assert.equal(window.localStorage.getItem('unrelated-workspace'), 'keep')
})
const source = fs.readFileSync(path.resolve(__dirname, '../src/app/udapp/run-tab.js'), 'utf8')
const stubs = {}
for (const match of source.matchAll(/(?:from\s+|require\()['"]([^'"]+)['"]/g)) stubs[match[1]] = {}
Object.assign(stubs, {
  '../../../../../libs/remix-ui/i18n/messages': require('../../../libs/remix-ui/i18n/messages'),
  '@remixproject/engine-web': { ViewPlugin: class {} },
  '@remix-project/remix-lib': { execution: {}, util: {} },
  './vm-snapshot-storage.js': storage,
  '../ui/permission-security': { requireUserPermission: async () => {} }
})
const { RunTab } = load('app/udapp/run-tab.js', stubs)
const { html: yo } = require('../../../libs/remix-ui/i18n/dom')
let toast
const ui = load('app/udapp/execution-tools-ui.js', { './vm-snapshot-storage.js': storage, '../tabs/styles/run-tab-styles': {}, '../ui/tooltip': value => { toast = value } })
const runtime = require('../../../libs/remix-ui/i18n')
const tick = () => new Promise(resolve => setImmediate(resolve))
const byId = id => document.querySelector(`[data-id="${id}"]`)
function api () {
  const instance = Object.create(RunTab.prototype)
  instance._assertReviewModeAllowsChainWrite = () => {}
  instance.event = { trigger: () => {} }; instance._clearPublishedDeployment = () => {}
  instance.blockchain = { getProvider: () => 'vm', createVMSnapshot: async () => item, listVMSnapshots: async () => [item], deleteVMSnapshot: () => true, importVMSnapshot: async () => ({ id: item.id, snapshot: item }) }
  instance._createCollapsibleModule = ({ content }) => { const card = yo`<div>${content}</div>`; document.body.replaceChildren(card); return card }
  return instance
}
test('QA232 II-6 S8: actual RunTab save/import recover and delete remains usable', async () => {
  const instance = api()
  for (const operation of ['aiSaveVMSnapshot', 'aiImportVMSnapshot']) {
    window.localStorage.clear(); window.localStorage.setItem(key, '{}')
    const result = await instance[operation]({ snapshot: item })
    assert.equal(result.persisted, true)
    assert.doesNotMatch(result.message, /unavailable|full/)
    assert.equal((await instance.aiListVMSnapshots()).ok, true)
    assert.deepEqual(backupValues(), ['{}'])
    assert.equal((await instance.aiDeleteVMSnapshot({ id: item.id })).ok, true)
    assert.deepEqual(storage.listPersistedVMSnapshots(), [])
  }
})
test('QA272: capture errors are localized without persisting incomplete state or translating upstream text', async () => {
  const instance = api()
  const { uiErrorMessage, englishMessage } = require('../../../libs/remix-ui/i18n/messages')
  const { t } = require('../../../libs/remix-ui/i18n/runtime')
  window.localStorage.clear(); storage.savePersistedVMSnapshot(item)
  const before = window.localStorage.getItem(key)
  instance.blockchain.createVMSnapshot = async () => { throw Object.assign(new Error('internal detail'), { code: 'VM_SNAPSHOT_INCOMPLETE_STORAGE' }) }
  for (const locale of ['en', 'zh-CN', 'zh-TW']) {
    runtime.setLocale(locale)
    await assert.rejects(() => instance.aiSaveVMSnapshot(), error => {
      const message = uiErrorMessage(error)
      assert.match(englishMessage(message), /Nothing was saved/)
      assert.doesNotMatch(englishMessage(message), /internal detail/)
      if (locale !== 'en') assert.doesNotMatch(t(message), /Nothing was saved/)
      return true
    })
    assert.equal(window.localStorage.getItem(key), before)
  }
  runtime.setLocale('en')
  const upstream = new Error('unrecognized provider error')
  instance.blockchain.createVMSnapshot = async () => { throw upstream }
  await assert.rejects(() => instance.aiSaveVMSnapshot(), error => error === upstream)
})
test('QA232 II-6 S7/S10: Repair UI cancels safely, repairs on confirmation, and localizes diagnostics', async () => {
  const instance = api(); const confirm = window.confirm
  try {
    for (const language of ['en', 'zh-CN', 'zh-TW']) {
      runtime.setLocale(language)
      window.localStorage.clear(); window.localStorage.setItem(key, 'broken {')
      ui.renderVMSnapshots.call(instance); await tick()
      const repair = byId('vmSnapshotRepair')
      assert.ok(repair && !repair.hidden)
      assert.ok(repair.textContent.trim())
      assert.doesNotMatch(byId('vmSnapshotList').textContent, /No VM snapshots/)
      if (language !== 'en') {
        assert.doesNotMatch(repair.textContent, /Repair/)
        assert.doesNotMatch(byId('vmSnapshotList').textContent, /invalid data/)
      }
      window.confirm = () => false
      await repair.onclick()
      assert.equal(window.localStorage.getItem(key), 'broken {')
      assert.deepEqual(backupValues(), [])
      window.confirm = () => true
      await repair.onclick()
      assert.deepEqual(storage.listPersistedVMSnapshots(), [])
      assert.deepEqual(backupValues(), ['broken {'])
      assert.ok(repair.hidden)
      assert.equal((await instance.aiListVMSnapshots()).snapshots[0].id, item.id, 'live VM state was not cleared')
      assert.ok(toast)
    }
  } finally { window.confirm = confirm; runtime.setLocale('en') }
})
test('QA232 II-6 S4: denied localStorage property remains unknown, not invalid data', () => {
  const descriptor = Object.getOwnPropertyDescriptor(window, 'localStorage')
  Object.defineProperty(window, 'localStorage', { configurable: true, get: () => { throw new Error('SecurityError') } })
  try {
    assert.throws(() => storage.listPersistedVMSnapshots(), /could not be read/)
    assert.deepEqual(storage.persistVMSnapshot(item), { persisted: false, evicted: [] })
    assert.equal(storage.repairPersistedVMSnapshots(), false)
  } finally { Object.defineProperty(window, 'localStorage', descriptor) }
})
test('QA232 II-6 S5/S7: failed explicit Repair retains raw data and offers retry, not false success', async () => {
  window.localStorage.clear(); window.localStorage.setItem(key, 'broken {')
  const instance = api()
  ui.renderVMSnapshots.call(instance); await tick()
  const confirm = window.confirm; const set = window.Storage.prototype.setItem
  window.confirm = () => true
  window.Storage.prototype.setItem = () => { throw new Error('QuotaExceededError') }
  try {
    await byId('vmSnapshotRepair').onclick()
    assert.equal(window.localStorage.getItem(key), 'broken {')
    assert.deepEqual(backupValues(), [])
    assert.equal(byId('vmSnapshotRepair').hidden, false)
    assert.match(require('../../../libs/remix-ui/i18n/messages').englishMessage(toast), /could not be repaired.*original data was not replaced/)
  } finally { window.confirm = confirm; window.Storage.prototype.setItem = set }
})
