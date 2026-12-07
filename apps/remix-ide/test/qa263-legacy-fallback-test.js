'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { bootstrapWorkspaceStorage } = require('../src/lib/workspace-storage/bootstrap')
const { MIGRATION_STATE_KEY, sanitizeState } = require('../src/lib/workspace-storage/migration-state')
const { METADATA_UNAVAILABLE } = require('../src/lib/workspace-storage/migration-metadata')

function fixture (mode, initial = {}) {
  const values = new Map(Object.entries(initial)); const files = new Map(); const opened = []
  const storage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: key => values.delete(key)
  }
  const fs = { writeFileSync: (name, value) => files.set(name, value), readFileSync: name => files.get(name) }
  const browserFS = {
    install: () => {},
    initialize: () => {},
    BFSRequire: () => fs,
    getFileSystem: (config, done) => {
      opened.push(config.fs)
      assert.equal(config.fs, 'LocalStorage', 'fallback never opens or writes a native workspace target')
      if (!values.has('/')) storage.setItem('/', 'synthetic BrowserFS root')
      done(null, { kind: 'legacy' })
    }
  }
  const targetWindow = mode === 'absent' ? {} : { indexedDB: { open: () => { throw new DOMException('Synthetic IDB unavailable', 'SecurityError') } } }
  const options = { browserFS, targetWindow, storage, navigatorObject: { locks: { request: (_name, _options, callback) => Promise.resolve(callback({ name: 'owned synthetic lock' })) } } }
  return { values, files, opened, storage, options, targetWindow }
}

for (const mode of ['absent', 'throws']) {
  for (const envValue of ['true', 'false']) {
    test(`QA263 fresh ${mode} IndexedDB uses editable legacy storage with flag=${envValue} and survives reopen`, async () => {
      const f = fixture(mode)
      const first = await bootstrapWorkspaceStorage({ ...f.options, envValue })
      assert.equal(first.mode, 'legacy-localstorage')
      f.targetWindow.remixFileSystem.writeFileSync('/A.sol', 'exact legacy bytes\r\n')
      assert.equal(f.targetWindow.remixFileSystem.readFileSync('/A.sol'), 'exact legacy bytes\r\n')
      const witness = JSON.parse(f.storage.getItem(MIGRATION_STATE_KEY))
      assert.equal(witness.backend, 'legacy-localstorage')
      assert.equal(sanitizeState(witness), null, 'old migration readers must reject this witness, not silently migrate it')
      first.release()
      const next = await bootstrapWorkspaceStorage({ ...f.options, envValue })
      assert.equal(next.mode, 'legacy-localstorage')
      assert.equal(f.targetWindow.remixFileSystem.readFileSync('/A.sol'), 'exact legacy bytes\r\n')
      next.release()
    })
  }
}

const active = { version: 1, phase: 'active', targetStore: 'known-native-store', sourceFingerprint: 'a'.repeat(64), fileCount: 1, directoryCount: 1, totalBytes: 3, updatedAt: 1 }
for (const initial of [{ '/': 'legacy snapshot with unknown native history' }, { [MIGRATION_STATE_KEY]: JSON.stringify(active) }, { [MIGRATION_STATE_KEY]: '{corrupt' }, { [MIGRATION_STATE_KEY]: JSON.stringify({ ...active, phase: 'failed' }) }]) {
  test('QA263 unavailable native metadata never opens ambiguous or activated legacy data: ' + JSON.stringify(initial), async () => {
    const f = fixture('absent', initial); const before = [...f.values]
    await assert.rejects(bootstrapWorkspaceStorage({ ...f.options, envValue: 'false' }))
    assert.deepEqual(f.opened, [])
    assert.deepEqual([...f.values], before)
    assert.equal(f.targetWindow.tronideWorkspaceStorage, undefined)
  })
}

test('QA263 metadata read/blocked failures and native active state never become permission to downgrade', async () => {
  for (const nativeState of [null, active]) {
    const f = fixture('absent')
    const stateStore = {
      load: async () => {
        if (nativeState) return nativeState
        throw Object.assign(new Error('Read failed after native open'), { code: METADATA_UNAVAILABLE })
      }
    }
    await assert.rejects(bootstrapWorkspaceStorage({ ...f.options, stateStore, envValue: 'false' }))
    assert.deepEqual(f.opened, [])
    assert.deepEqual([...f.values], [])
  }
})

test('QA263 unreadable or unwritable legacy proof never initializes writable legacy storage', async () => {
  for (const method of ['getItem', 'setItem']) {
    const f = fixture('absent')
    f.storage[method] = () => { throw new DOMException('Synthetic storage denial', 'SecurityError') }
    await assert.rejects(bootstrapWorkspaceStorage(f.options))
    assert.deepEqual(f.opened, [])
    assert.equal(f.targetWindow.tronideWorkspaceStorage, undefined)
  }
})

test('QA263 disabled switch records proven legacy ownership before opening an existing local root', async () => {
  const f = fixture('absent', { '/': 'known pre-activation legacy root' }); let recorded = false
  const stateStore = {
    load: async () => null,
    recordLegacyOnly: async knownEmpty => { assert.equal(knownEmpty, true); recorded = true }
  }
  const getFileSystem = f.options.browserFS.getFileSystem
  f.options.browserFS.getFileSystem = (config, done) => { assert.equal(recorded, true); getFileSystem(config, done) }
  const result = await bootstrapWorkspaceStorage({ ...f.options, stateStore, envValue: 'false' })
  assert.equal(result.mode, 'legacy-localstorage'); result.release()
})

test('QA263 returned explicit snapshot access requires confirmation and never records a legacy-only witness', async () => {
  for (const mode of ['absent', 'throws']) for (const envValue of ['true', 'false']) {
    const f = fixture(mode, { '/': 'old root' }); let error
    try { await bootstrapWorkspaceStorage({ ...f.options, envValue }) } catch (caught) { error = caught }
    assert.equal(typeof error?.openWorkspaceLegacySnapshot, 'function')
    await assert.rejects(error.openWorkspaceLegacySnapshot(false), /confirm/i)
    assert.deepEqual(f.opened, []); assert.equal(f.storage.getItem(MIGRATION_STATE_KEY), null)
    const service = await error.openWorkspaceLegacySnapshot(true)
    assert.equal(service.mode, 'legacy-localstorage'); assert.equal(service.legacySnapshot, true)
    assert.equal(f.storage.getItem(MIGRATION_STATE_KEY), null)
    assert.deepEqual(f.opened, ['LocalStorage']); service.release()
  }
})

test('QA263 returned rejects known pointers and pointer drift before or during snapshot access', async () => {
  for (const initial of [{ [MIGRATION_STATE_KEY]: JSON.stringify(active), '/': 'root' }, { [MIGRATION_STATE_KEY]: '{corrupt', '/': 'root' }]) {
    const f = fixture('absent', initial); let error
    try { await bootstrapWorkspaceStorage(f.options) } catch (caught) { error = caught }
    assert.equal(error?.openWorkspaceLegacySnapshot, undefined); assert.deepEqual(f.opened, [])
  }
  for (const point of ['before', 'during']) {
    const f = fixture('absent', { '/': 'root' }); let error
    try { await bootstrapWorkspaceStorage(f.options) } catch (caught) { error = caught }
    assert.equal(typeof error?.openWorkspaceLegacySnapshot, 'function')
    if (point === 'before') f.storage.setItem(MIGRATION_STATE_KEY, JSON.stringify(active))
    if (point === 'during') {
      const original = f.options.browserFS.getFileSystem
      f.options.browserFS.getFileSystem = (config, done) => original(config, (err, fs) => { f.storage.setItem(MIGRATION_STATE_KEY, JSON.stringify(active)); done(err, fs) })
    }
    await assert.rejects(error.openWorkspaceLegacySnapshot(true), /changed|safe/i)
    assert.equal(f.targetWindow.tronideWorkspaceStorage, undefined)
  }
})

test('QA263 returned rejects snapshot edit after the lease is lost', async () => {
  const f = fixture('absent', { '/': 'root' }); let heartbeat
  f.options.navigatorObject = {}
  f.options.timers = { arbitrationDelay: 0, setInterval: fn => { heartbeat = fn; return 1 }, clearInterval: () => {} }
  let error
  try { await bootstrapWorkspaceStorage(f.options) } catch (caught) { error = caught }
  assert.equal(typeof error?.openWorkspaceLegacySnapshot, 'function')
  f.storage.setItem('tronide_workspace_writer_lease_v1', JSON.stringify({ owner: 'another-tab', expiresAt: Date.now() + 10000 }))
  heartbeat(); await Promise.resolve()
  await assert.rejects(error.openWorkspaceLegacySnapshot(true), /ownership changed/i)
  assert.deepEqual(f.opened, []); assert.equal(f.targetWindow.tronideWorkspaceStorage, undefined)
})

test('QA263 returned refuses to open when the legacy root disappears or is replaced during opening', async () => {
  for (const replacement of [null, 'new unrelated root']) {
    const f = fixture('absent', { '/': 'original root' }); let error
    try { await bootstrapWorkspaceStorage(f.options) } catch (caught) { error = caught }
    const original = f.options.browserFS.getFileSystem
    f.options.browserFS.getFileSystem = (config, done) => original(config, (err, fs) => {
      if (replacement === null) f.storage.removeItem('/')
      else f.storage.setItem('/', replacement)
      done(err, fs)
    })
    await assert.rejects(error.openWorkspaceLegacySnapshot(true), /changed|safe/i)
    assert.equal(f.targetWindow.tronideWorkspaceStorage, undefined)
  }
})
