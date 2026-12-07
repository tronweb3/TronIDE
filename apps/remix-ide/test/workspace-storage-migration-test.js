/*
 * Copyright 2026 [TronIDE]
 * Licensed under the Apache License, Version 2.0.
 */

'use strict'

const test = require('tape')
const fs = require('fs')
const os = require('os')
const path = require('path')
const {
  MIGRATION_STATE_KEY,
  sanitizeState,
  loadMigrationState,
  saveMigrationState
} = require('../src/lib/workspace-storage/migration-state')
const {
  ACTIVE_STORE_MISSING,
  scanTree,
  synchronizeTree,
  randomStoreName,
  openOrMigrateWorkspaceStorage: migrate
} = require('../src/lib/workspace-storage/migration')

// These filesystem-copy tests use an explicit state adapter. Native metadata
// transaction boundaries are covered by workspace-migration-metadata-test.js
// and actual browser startup tests, not this scoped POSIX fixture.
function openOrMigrateWorkspaceStorage (options) {
  return migrate({
    ...options,
    stateStore: {
      load: async () => loadMigrationState(options.storage),
      save: async value => saveMigrationState(options.storage, value)
    }
  })
}

function temporaryDirectory (prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function cleanup (...directories) {
  directories.forEach((directory) => fs.rmSync(directory, { recursive: true, force: true }))
}

function memoryStorage () {
  const values = new Map()
  return {
    getItem: (key) => values.has(key) ? values.get(key) : null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
    values
  }
}

function scopedNodeFs (root) {
  const scoped = (value) => {
    const relative = String(value || '/').replace(/^\/+/, '')
    const resolved = path.resolve(root, relative)
    if (resolved !== root && !resolved.startsWith(root + path.sep)) throw new Error('path escaped fake BrowserFS root')
    return resolved
  }
  return {
    stat: (value, callback) => fs.stat(scoped(value), callback),
    readdir: (value, callback) => fs.readdir(scoped(value), callback),
    readFile: (value, ...args) => fs.readFile(scoped(value), ...args),
    writeFile: (value, ...args) => fs.writeFile(scoped(value), ...args),
    mkdir: (value, callback) => fs.mkdir(scoped(value), callback),
    rmdir: (value, callback) => fs.rmdir(scoped(value), callback),
    unlink: (value, callback) => fs.unlink(scoped(value), callback)
  }
}

function fakeBrowserFS (legacyRoot, storesRoot) {
  const stores = new Map()
  return {
    FileSystem: {},
    getFileSystem (config, callback) {
      if (config.fs === 'LocalStorage') return callback(null, { root: legacyRoot, kind: 'legacy' })
      if (config.fs === 'IndexedDB') {
        const name = config.options.storeName
        if (!stores.has(name)) {
          const root = path.join(storesRoot, name)
          fs.mkdirSync(root, { recursive: true })
          stores.set(name, { root, kind: 'indexeddb', name })
        }
        return callback(null, stores.get(name))
      }
      callback(new Error(`unsupported fake file system ${config.fs}`))
    },
    initialize (root) { this.root = root },
    BFSRequire (name) {
      if (name !== 'fs') throw new Error(`unsupported fake BrowserFS module ${name}`)
      return scopedNodeFs(this.root.root)
    },
    stores
  }
}

test('migration state is versioned, bounded, and fail closed on corrupt input', (t) => {
  const storage = memoryStorage()
  const fingerprint = 'a'.repeat(64)
  const state = saveMigrationState(storage, {
    phase: 'copying',
    targetStore: 'tronide-workspaces-v1-0011',
    sourceFingerprint: fingerprint,
    fileCount: 2,
    directoryCount: 1,
    totalBytes: 42
  }, 123)
  t.equal(state.updatedAt, 123, 'state records its last update')
  t.deepEqual(loadMigrationState(storage), state, 'valid state round-trips')
  storage.setItem(MIGRATION_STATE_KEY, '{broken')
  t.equal(loadMigrationState(storage), null, 'invalid JSON is ignored')
  t.equal(sanitizeState({ version: 1, phase: 'active', targetStore: '../escape', sourceFingerprint: fingerprint }), null, 'unsafe target stores cannot become active')
  t.equal(sanitizeState({ version: 1, phase: 'active', targetStore: 'safe', sourceFingerprint: 'short' }), null, 'active state requires a complete fingerprint')
  const legacyMigrationSource = fs.readFileSync(path.join(__dirname, '../src/migrateFileSystem.js'), 'utf8')
  t.ok(legacyMigrationSource.includes("normalized !== '.tronide-workspace-storage-v1'"), 'the internal IndexedDB marker cannot leak into legacy recovery workspaces')
  const filePanelSource = fs.readFileSync(path.join(__dirname, '../src/app/panels/file-panel.js'), 'utf8')
  t.ok(filePanelSource.includes('userRootEntries') && filePanelSource.includes('STORAGE_MARKER_PATH'), 'the storage marker does not suppress first-run default workspace creation')
  t.end()
})

test('tree migration preserves Unicode, binary files, empty directories, and exact target shape', async (t) => {
  const sourceRoot = temporaryDirectory('tronide-storage-source-')
  const targetRoot = temporaryDirectory('tronide-storage-target-')
  try {
    fs.mkdirSync(path.join(sourceRoot, '.workspaces', '示例', 'contracts'), { recursive: true })
    fs.mkdirSync(path.join(sourceRoot, '.workspaces', '示例', 'empty'), { recursive: true })
    fs.mkdirSync(path.join(sourceRoot, '.workspaces', '示例', '.git', 'objects'), { recursive: true })
    fs.writeFileSync(path.join(sourceRoot, '.workspaces', '示例', 'contracts', 'Token.sol'), 'contract Token {}\n')
    fs.writeFileSync(path.join(sourceRoot, '.workspaces', '示例', '.git', 'objects', 'binary'), Buffer.from([0, 1, 2, 127, 128, 255]))

    fs.mkdirSync(path.join(targetRoot, 'stale', 'nested'), { recursive: true })
    fs.writeFileSync(path.join(targetRoot, 'stale', 'nested', 'old.sol'), 'remove me')
    fs.writeFileSync(path.join(targetRoot, '.workspaces'), 'wrong type')

    const source = await scanTree(fs, sourceRoot, { includeContent: true })
    await synchronizeTree(fs, targetRoot, source)
    const target = await scanTree(fs, targetRoot)

    t.equal(target.fingerprint, source.fingerprint, 'target manifest exactly matches the source')
    t.deepEqual(fs.readFileSync(path.join(targetRoot, '.workspaces', '示例', '.git', 'objects', 'binary')), Buffer.from([0, 1, 2, 127, 128, 255]), 'binary Git data remains byte-for-byte identical')
    t.ok(fs.statSync(path.join(targetRoot, '.workspaces', '示例', 'empty')).isDirectory(), 'empty directories are retained')
    t.notOk(fs.existsSync(path.join(targetRoot, 'stale')), 'stale staging paths are removed')
  } finally {
    cleanup(sourceRoot, targetRoot)
  }
  t.end()
})

test('workspace migration activates only a verified IndexedDB store and reopens it on later boots', async (t) => {
  const legacyRoot = temporaryDirectory('tronide-storage-legacy-')
  const storesRoot = temporaryDirectory('tronide-storage-idb-')
  try {
    fs.mkdirSync(path.join(legacyRoot, '.workspaces', 'default_workspace', 'contracts'), { recursive: true })
    fs.writeFileSync(path.join(legacyRoot, '.workspaces', 'default_workspace', 'contracts', 'Counter.sol'), 'contract Counter {}')
    const storage = memoryStorage()
    const browserFS = fakeBrowserFS(legacyRoot, storesRoot)
    const cryptoObject = { getRandomValues: (bytes) => bytes.fill(7) }
    const progress = []

    const first = await openOrMigrateWorkspaceStorage({
      browserFS,
      storage,
      targetWindow: {},
      cryptoObject,
      onProgress: (event) => progress.push(event.phase)
    })

    t.ok(first.migrated, 'the first boot migrates the legacy tree')
    t.equal(first.state.phase, 'active', 'activation happens after verification')
    t.equal(first.state.targetStore, randomStoreName(cryptoObject), 'the staging store uses a stable safe identifier')
    t.deepEqual(fs.readFileSync(path.join(first.fileSystem.root, '.workspaces', 'default_workspace', 'contracts', 'Counter.sol'), 'utf8'), 'contract Counter {}', 'the active IndexedDB store contains the workspace')
    t.match(fs.readFileSync(path.join(first.fileSystem.root, '.tronide-workspace-storage-v1'), 'utf8'), /"version":1/, 'the active store carries an independently verified marker')
    t.deepEqual(progress.filter((phase, index) => index === 0 || phase !== progress[index - 1]), ['scanning', 'copying', 'verifying', 'active'], 'progress exposes every user-visible migration phase')

    const second = await openOrMigrateWorkspaceStorage({ browserFS, storage, targetWindow: {}, cryptoObject })
    t.notOk(second.migrated, 'later boots skip the legacy migration')
    t.equal(second.state.targetStore, first.state.targetStore, 'later boots reopen the exact active store')
  } finally {
    cleanup(legacyRoot, storesRoot)
  }
  t.end()
})

test('a display callback failure after activation retains the active state and blocks a stale bootstrap fallback', async (t) => {
  const legacyRoot = temporaryDirectory('tronide-active-progress-')
  const storesRoot = temporaryDirectory('tronide-active-progress-target-')
  try {
    fs.writeFileSync(path.join(legacyRoot, 'A.txt'), 'preserved')
    const storage = memoryStorage(); let error
    try {
      await openOrMigrateWorkspaceStorage({ browserFS: fakeBrowserFS(legacyRoot, storesRoot), storage, targetWindow: {}, onProgress: event => { if (event.phase === 'active') throw new Error('display failed') } })
    } catch (caught) { error = caught }
    t.equal(error.message, 'display failed', 'the failure remains visible')
    t.equal(error.workspaceStorageActivated, true, 'bootstrap receives an explicit no-downgrade signal')
    t.equal(loadMigrationState(storage).phase, 'active', 'a completed activation is not overwritten with failed state')
  } finally { cleanup(legacyRoot, storesRoot) }
  t.end()
})

for (const phase of ['verifying', 'active']) {
  test(`QA251 #40 actual bootstrap only permits legacy fallback before activation: ${phase}`, async (t) => {
    const legacyRoot = temporaryDirectory('qa251-bootstrap-legacy-')
    const storesRoot = temporaryDirectory('qa251-bootstrap-target-')
    let service
    try {
      fs.writeFileSync(path.join(legacyRoot, 'A.txt'), 'PRESERVED LEGACY')
      const storage = memoryStorage(); const browserFS = fakeBrowserFS(legacyRoot, storesRoot)
      browserFS.install = () => {}
      const original = new Error('synthetic progress callback failure')
      let caught
      try {
        service = await require('../src/lib/workspace-storage/bootstrap').bootstrapWorkspaceStorage({
          browserFS,
          targetWindow: {},
          storage,
          navigatorObject: { locks: { request: (_name, _options, callback) => Promise.resolve(callback({ name: 'qa251' })) } },
          stateStore: { load: async () => loadMigrationState(storage), save: async value => saveMigrationState(storage, value) },
          onProgress: event => { if (event.phase === phase) throw original }
        })
      } catch (error) { caught = error }
      if (phase === 'active') {
        t.equal(caught, original, 'activated storage cannot be hidden by legacy fallback')
        t.equal(service, undefined, 'no writable legacy service is exposed')
        t.equal(loadMigrationState(storage).phase, 'active', 'activation remains authoritative')
        t.equal(browserFS.root.kind, 'indexeddb', 'the newer root is not replaced')
      } else {
        t.equal(caught, undefined, 'pre-activation failure can safely retain legacy mode')
        t.equal(service?.mode, 'legacy-localstorage')
        t.equal(service?.fallbackError, original)
        t.equal(browserFS.root.kind, 'legacy')
      }
      t.equal(fs.readFileSync(path.join(legacyRoot, 'A.txt'), 'utf8'), 'PRESERVED LEGACY')
    } finally { service?.release(); cleanup(legacyRoot, storesRoot); t.end() }
  })
}

test('an active migration state never falls back silently when its IndexedDB store disappears', async (t) => {
  const legacyRoot = temporaryDirectory('tronide-storage-legacy-missing-')
  const storesRoot = temporaryDirectory('tronide-storage-idb-missing-')
  try {
    const storage = memoryStorage()
    saveMigrationState(storage, {
      phase: 'active',
      targetStore: 'tronide-workspaces-v1-missing',
      sourceFingerprint: 'b'.repeat(64),
      fileCount: 1,
      directoryCount: 1,
      totalBytes: 10
    })
    const browserFS = fakeBrowserFS(legacyRoot, storesRoot)
    let error
    try {
      await openOrMigrateWorkspaceStorage({ browserFS, storage, targetWindow: {} })
    } catch (caught) {
      error = caught
    }
    t.equal(error && error.code, ACTIVE_STORE_MISSING, 'missing IndexedDB data opens recovery instead of a stale legacy snapshot')
    t.equal(loadMigrationState(storage).phase, 'active', 'the authoritative active pointer is not silently downgraded')
  } finally {
    cleanup(legacyRoot, storesRoot)
  }
  t.end()
})

for (const count of [0, 1, 2]) {
  test(`QA221 #7: migration preserves bytes with ${count} literal backslashes and reports only changed names`, async (t) => {
    const legacyRoot = temporaryDirectory('tronide-legacy-names-')
    const storesRoot = temporaryDirectory('tronide-legacy-name-stores-')
    try {
      const original = `odd${'\\'.repeat(count)}name.sol`
      const expected = `odd${'%5C'.repeat(count)}name.sol`
      const folder = '.workspaces/示例/contracts'
      fs.mkdirSync(path.join(legacyRoot, folder), { recursive: true })
      fs.writeFileSync(path.join(legacyRoot, folder, original), Buffer.from([0, 128, 255, 10]))
      const storage = memoryStorage(); const browserFS = fakeBrowserFS(legacyRoot, storesRoot)
      const first = await openOrMigrateWorkspaceStorage({ browserFS, storage, targetWindow: {} })
      t.equal(first.state.phase, 'active', 'legacy names do not block migration')
      t.deepEqual(fs.readFileSync(path.join(first.fileSystem.root, folder, expected)), Buffer.from([0, 128, 255, 10]), 'target keeps exact binary bytes')
      t.deepEqual(fs.readFileSync(path.join(legacyRoot, folder, original)), Buffer.from([0, 128, 255, 10]), 'original legacy file remains untouched')
      t.deepEqual(first.renamedPaths, count ? [{ from: `${folder}/${original}`, to: `${folder}/${expected}` }] : [], 'report names the exact changed path only')
      const second = await openOrMigrateWorkspaceStorage({ browserFS, storage, targetWindow: {} })
      t.notOk(second.migrated, 'second startup opens the active store')
      t.deepEqual(second.renamedPaths, first.renamedPaths, 'report remains available after reload')
    } catch (error) { t.fail(error.stack) } finally { cleanup(legacyRoot, storesRoot) }
    t.end()
  })
}

test('QA221 #7: nested legacy names cannot overwrite encoded-name collisions or alter normal paths', async (t) => {
  const legacyRoot = temporaryDirectory('tronide-legacy-collision-')
  const storesRoot = temporaryDirectory('tronide-legacy-collision-stores-')
  try {
    const base = '.workspaces/工作\\区/dir\\name'
    fs.mkdirSync(path.join(legacyRoot, base, 'empty\\folder'), { recursive: true })
    for (const [name, bytes] of Object.entries({ 'odd\\name.sol': 'renamed', 'odd%5Cname.sol': 'existing', 'odd%5Cname~recovered-1.sol': 'also existing', 'normal.sol': 'normal' })) fs.writeFileSync(path.join(legacyRoot, base, name), bytes)
    const storage = memoryStorage(); const browserFS = fakeBrowserFS(legacyRoot, storesRoot)
    const before = fs.readdirSync(path.join(legacyRoot, base)).sort()
    const result = await openOrMigrateWorkspaceStorage({ browserFS, storage, targetWindow: {} })
    const dest = path.join(result.fileSystem.root, '.workspaces/工作%5C区/dir%5Cname')
    t.equal(fs.readFileSync(path.join(dest, 'odd%5Cname~recovered-2.sol'), 'utf8'), 'renamed', 'new names do not overwrite either existing collision')
    t.equal(fs.readFileSync(path.join(dest, 'odd%5Cname.sol'), 'utf8'), 'existing', 'literal encoded name preserved')
    t.equal(fs.readFileSync(path.join(dest, 'odd%5Cname~recovered-1.sol'), 'utf8'), 'also existing', 'literal suffix preserved')
    t.equal(fs.readFileSync(path.join(dest, 'normal.sol'), 'utf8'), 'normal', 'normal basename preserved')
    t.ok(fs.statSync(path.join(dest, 'empty%5Cfolder')).isDirectory(), 'empty legacy directory preserved')
    t.deepEqual(fs.readdirSync(path.join(legacyRoot, base)).sort(), before, 'legacy directory entries unchanged')
    t.equal(result.renamedPaths.length, 7, 'report covers renamed workspace, directory, empty directory and four descendants')
    const { normalizeRelativePath } = require('../src/lib/workspace-storage/migration')
    for (const input of ['odd\\name.sol', 'x/../y', './bad', 'x//bad']) t.throws(() => normalizeRelativePath(input), /unsafe/, `ordinary path rejection remains for ${input}`)
  } catch (error) { t.fail(error.stack) } finally { cleanup(legacyRoot, storesRoot) }
  t.end()
})

test('QA221 #7 active marker validation accepts old format but rejects corrupt rename reports', async (t) => {
  const { assertStorageMarker } = require('../src/lib/workspace-storage/migration')
  const store = 'tronide-workspaces-v1-marker-test'
  for (const value of [null, {}, [{ from: '../outside', to: 'safe.sol' }], [{ from: 'bad\\name.sol', to: '../unsafe' }], [{ from: 'same.sol', to: 'same.sol' }]]) {
    const fileSystem = { readFile: (_, encoding, callback) => callback(null, JSON.stringify({ version: 1, targetStore: store, renamedPaths: value })) }
    try { await assertStorageMarker(fileSystem, store); t.fail('invalid report accepted') } catch (error) { t.equal(error.code, ACTIVE_STORE_MISSING, 'invalid report cannot certify an active store') }
  }
  t.equal(await assertStorageMarker({ readFile: (_, encoding, callback) => callback(null, JSON.stringify({ version: 1, targetStore: store })) }, store), true, 'old marker API and format retained')
  const ioError = new Error('actual backend unreadable')
  try { await assertStorageMarker({ readFile: (_, encoding, callback) => callback(ioError) }, store); t.fail('read error accepted') } catch (error) { t.equal(error, ioError, 'I/O failure remains the original error') }
  t.end()
})

test('QA221 #7: interrupted renamed copies stay inactive and safely resume the same staging store', async (t) => {
  const legacyRoot = temporaryDirectory('tronide-legacy-resume-')
  const storesRoot = temporaryDirectory('tronide-legacy-resume-stores-')
  try {
    fs.mkdirSync(path.join(legacyRoot, '.workspaces', 'source'), { recursive: true })
    fs.writeFileSync(path.join(legacyRoot, '.workspaces', 'source', 'odd\\name.txt'), 'source bytes')
    const storage = memoryStorage(); const browserFS = fakeBrowserFS(legacyRoot, storesRoot)
    const requireFs = browserFS.BFSRequire
    let rejectCopy = true
    browserFS.BFSRequire = function (name) {
      const fileSystem = requireFs.call(this, name)
      if (this.root.kind === 'indexeddb') {
        const write = fileSystem.writeFile
        fileSystem.writeFile = (file, ...args) => {
          if (rejectCopy && file.endsWith('/odd%5Cname.txt')) return args[args.length - 1](new Error('synthetic target write failure'))
          return write(file, ...args)
        }
      }
      return fileSystem
    }
    try { await openOrMigrateWorkspaceStorage({ browserFS, storage, targetWindow: {} }); t.fail('copy failure was ignored') } catch (error) { t.match(error.message, /target write failure/, 'initial copy failure is preserved') }
    const failed = loadMigrationState(storage)
    t.equal(failed.phase, 'failed', 'incomplete copy never becomes active')
    t.equal(fs.readFileSync(path.join(legacyRoot, '.workspaces', 'source', 'odd\\name.txt'), 'utf8'), 'source bytes', 'failure does not change original data')
    rejectCopy = false
    const result = await openOrMigrateWorkspaceStorage({ browserFS, storage, targetWindow: {} })
    t.equal(result.state.targetStore, failed.targetStore, 'retry resumes the same unchanged-source target')
    t.equal(result.state.phase, 'active', 'retry activates only after verification')
    t.equal(fs.readFileSync(path.join(result.fileSystem.root, '.workspaces', 'source', 'odd%5Cname.txt'), 'utf8'), 'source bytes', 'retry retains exact bytes')
    t.deepEqual(result.renamedPaths, [{ from: '.workspaces/source/odd\\name.txt', to: '.workspaces/source/odd%5Cname.txt' }], 'retry retains a complete report')
  } finally { cleanup(legacyRoot, storesRoot) }
  t.end()
})
