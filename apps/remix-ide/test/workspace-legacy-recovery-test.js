'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { scanTree, synchronizeTree, STORAGE_MARKER_PATH } = require('../src/lib/workspace-storage/migration')
const { createLegacyRecovery } = require('../src/lib/workspace-storage/legacy-recovery')
// Load the real lazy CJS consumer through the CI source-mutation boundary.
require('../src/lib/workspace-storage/legacy-recovery-copy')

function scoped (root) {
  const resolve = input => {
    const target = path.resolve(root, String(input).replace(/^\/+/, ''))
    assert.ok(target === root || target.startsWith(root + path.sep))
    return target
  }
  return Object.fromEntries(['stat', 'readdir', 'readFile', 'writeFile', 'mkdir', 'rmdir', 'unlink'].map(method => [method, (input, ...args) => fs[method](resolve(input), ...args)]))
}
async function fixture (t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qa221-legacy-recovery-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const legacyRoot = path.join(root, 'legacy'); const activeRoot = path.join(root, 'active')
  for (const name of [legacyRoot, activeRoot]) fs.mkdirSync(name)
  fs.mkdirSync(path.join(legacyRoot, '.workspaces', '原项目', 'empty'), { recursive: true })
  fs.writeFileSync(path.join(legacyRoot, '.workspaces', '原项目', 'A.txt'), 'original')
  const legacy = scoped(legacyRoot); const active = scoped(activeRoot)
  const source = await scanTree(legacy, '/', { includeContent: true })
  await synchronizeTree(active, '/', source)
  const migration = { targetStore: 'tronide-workspaces-v1-recovery-test', sourceFingerprint: source.fingerprint }
  fs.writeFileSync(path.join(activeRoot, STORAGE_MARKER_PATH.slice(1)), JSON.stringify({ version: 1, targetStore: migration.targetStore }))
  let id = 0; let writes = 0
  const write = active.writeFile
  active.writeFile = (...args) => { writes++; return write(...args) }
  const recovery = createLegacyRecovery({ activeFs: active, migration, openLegacy: async () => legacy, whenIdle: async () => {}, assertWritable () {}, newId: () => String(++id) })
  const change = () => {
    fs.writeFileSync(path.join(legacyRoot, '.workspaces', '原项目', 'A.txt'), 'late old-tab edit')
    fs.writeFileSync(path.join(legacyRoot, '.workspaces', '原项目', 'QA_OldTab.sol'), 'contract QA_OldTab {}')
    fs.writeFileSync(path.join(legacyRoot, '.workspaces', '原项目', 'odd\\name.bin'), Buffer.from([0, 128, 255]))
    fs.writeFileSync(path.join(activeRoot, '.workspaces', '原项目', 'A.txt'), 'new active edit')
  }
  return { legacyRoot, activeRoot, legacy, active, migration, recovery, change, writes: () => writes }
}

test('QA221 #3 unchanged legacy source causes no recovery writes', async t => {
  const f = await fixture(t)
  assert.equal((await f.recovery.check()).changed, false)
  assert.equal(f.writes(), 0)
  assert.deepEqual(fs.readdirSync(path.join(f.activeRoot, '.workspaces')), ['原项目'])
})
test('QA221 #3 recovery copies changed legacy work into separate workspaces and acknowledges only that snapshot', async t => {
  const f = await fixture(t); f.change()
  const before = await scanTree(f.legacy, '/', { legacyNames: true })
  const preview = await f.recovery.check()
  assert.equal(preview.changed, true)
  const result = await f.recovery.recover(preview.fingerprint)
  assert.equal(result.workspaces.length, 1)
  const recovered = path.join(f.activeRoot, '.workspaces', result.workspaces[0])
  assert.notEqual(result.workspaces[0], '原项目')
  assert.equal(fs.readFileSync(path.join(recovered, 'A.txt'), 'utf8'), 'late old-tab edit')
  assert.equal(fs.readFileSync(path.join(recovered, 'QA_OldTab.sol'), 'utf8'), 'contract QA_OldTab {}')
  assert.deepEqual(fs.readFileSync(path.join(recovered, 'odd%5Cname.bin')), Buffer.from([0, 128, 255]))
  assert.deepEqual(fs.readdirSync(path.join(recovered, 'empty')), [])
  assert.equal(fs.readFileSync(path.join(f.activeRoot, '.workspaces', '原项目', 'A.txt'), 'utf8'), 'new active edit')
  assert.equal((await scanTree(f.legacy, '/', { legacyNames: true })).fingerprint, before.fingerprint)
  assert.equal((await f.recovery.check()).changed, false)
  assert.deepEqual((await f.recovery.recover(preview.fingerprint)).workspaces, [], 'the acknowledged snapshot is not copied twice')
  const reopened = createLegacyRecovery({ activeFs: f.active, migration: f.migration, openLegacy: async () => f.legacy, whenIdle: async () => {}, assertWritable () {} })
  assert.equal((await reopened.check()).changed, false)
  fs.writeFileSync(path.join(f.legacyRoot, '.workspaces', '原项目', 'A.txt'), 'another later edit')
  assert.equal((await reopened.check()).changed, true)
})
test('QA221 #3 preview drift refuses to copy or acknowledge a different legacy snapshot', async t => {
  const f = await fixture(t); f.change()
  const preview = await f.recovery.check()
  fs.writeFileSync(path.join(f.legacyRoot, '.workspaces', '原项目', 'A.txt'), 'changed after preview')
  await assert.rejects(f.recovery.recover(preview.fingerprint), /changed/)
  assert.deepEqual(fs.readdirSync(path.join(f.activeRoot, '.workspaces')), ['原项目'])
  assert.equal((await f.recovery.check()).changed, true)
})

test('QA251 #41 a source edit during snapshot reading is rejected before any recovery copy', async t => {
  const f = await fixture(t); f.change()
  const preview = await f.recovery.check()
  const read = f.legacy.readFile
  let edited = false
  f.legacy.readFile = (file, ...args) => {
    const callback = args.pop()
    return read(file, ...args, (error, bytes) => {
      if (!edited && file.endsWith('/A.txt')) {
        edited = true
        fs.writeFileSync(path.join(f.legacyRoot, '.workspaces', '原项目', 'A.txt'), 'NEWER AFTER SNAPSHOT READ')
      }
      callback(error, bytes)
    })
  }
  await assert.rejects(f.recovery.recover(preview.fingerprint), /changed while reading/)
  assert.equal(edited, true)
  assert.equal(f.writes(), 0)
  assert.deepEqual(fs.readdirSync(path.join(f.activeRoot, '.workspaces')), ['原项目'])
  assert.equal(fs.readFileSync(path.join(f.activeRoot, '.workspaces', '原项目', 'A.txt'), 'utf8'), 'new active edit')
})
test('QA221 #3 failed copy retains original sources and does not acknowledge recovery', async t => {
  const f = await fixture(t); f.change()
  const preview = await f.recovery.check()
  const write = f.active.writeFile
  f.active.writeFile = (name, ...args) => name.endsWith('/QA_OldTab.sol') ? args.at(-1)(new Error('synthetic copy failure')) : write(name, ...args)
  await assert.rejects(f.recovery.recover(preview.fingerprint), /copy failure/)
  assert.equal((await f.recovery.check()).changed, true)
  assert.equal(fs.readFileSync(path.join(f.activeRoot, '.workspaces', '原项目', 'A.txt'), 'utf8'), 'new active edit')
  assert.equal(fs.readFileSync(path.join(f.legacyRoot, '.workspaces', '原项目', 'A.txt'), 'utf8'), 'late old-tab edit')
})
test('QA221 #3 metadata and durability failures cannot become a successful acknowledgement', async t => {
  for (const fail of ['metadata', 'durability']) {
    const f = await fixture(t); f.change()
    const preview = await f.recovery.check()
    if (fail === 'metadata') {
      const write = f.active.writeFile
      f.active.writeFile = (name, ...args) => name === STORAGE_MARKER_PATH ? args.at(-1)(new Error('metadata write failed')) : write(name, ...args)
    }
    const recovery = createLegacyRecovery({ activeFs: f.active, migration: f.migration, openLegacy: async () => f.legacy, whenIdle: async () => { if (fail === 'durability') throw new Error('durability failed') }, assertWritable () {}, newId: () => 'failure' })
    await assert.rejects(recovery.recover(preview.fingerprint), /failed/)
    assert.equal((await f.recovery.check()).changed, true)
  }
})
test('QA221 #3 ordinary files at legacy root are copied without touching current root files', async t => {
  const f = await fixture(t)
  fs.writeFileSync(path.join(f.legacyRoot, 'old-root.txt'), 'root source')
  fs.writeFileSync(path.join(f.activeRoot, 'old-root.txt'), 'active root remains')
  const preview = await f.recovery.check()
  const result = await f.recovery.recover(preview.fingerprint)
  const rootCopy = result.workspaces.find(name => name.startsWith('legacy-root-'))
  assert.ok(rootCopy)
  assert.equal(fs.readFileSync(path.join(f.activeRoot, '.workspaces', rootCopy, 'old-root.txt'), 'utf8'), 'root source')
  assert.equal(fs.readFileSync(path.join(f.activeRoot, 'old-root.txt'), 'utf8'), 'active root remains')
})

test('QA221 #3 recovery reserves a new directory atomically instead of overwriting a name created after a stat', async t => {
  const f = await fixture(t); f.change()
  const occupied = path.join(f.activeRoot, '.workspaces', '原项目-legacy-recovered-collision')
  fs.mkdirSync(occupied); fs.writeFileSync(path.join(occupied, 'A.txt'), 'unrelated workspace')
  const stat = f.active.stat
  // A stale absence response must not authorize replacement of existing data.
  f.active.stat = (name, callback) => name.endsWith('-collision') ? callback(Object.assign(new Error('stale missing'), { code: 'ENOENT' })) : stat(name, callback)
  const recovery = createLegacyRecovery({ activeFs: f.active, migration: f.migration, openLegacy: async () => f.legacy, whenIdle: async () => {}, assertWritable () {}, newId: () => 'collision' })
  const result = await recovery.recover((await recovery.check()).fingerprint)
  assert.equal(fs.readFileSync(path.join(occupied, 'A.txt'), 'utf8'), 'unrelated workspace')
  assert.equal(result.workspaces[0], '原项目-legacy-recovered-collision-1')
})

test('QA221 #3 independent BrowserFS facade never replaces the active global filesystem', () => {
  const bfs = require('../src/assets/js/browserfs.min.js')
  const { createDetachedFileSystem } = require('../src/lib/workspace-storage/browserfs-factory')
  const active = new bfs.FileSystem.InMemory(); bfs.initialize(active)
  const globalFs = bfs.BFSRequire('fs'); globalFs.writeFileSync('/active', 'active bytes')
  const independent = createDetachedFileSystem(bfs, new bfs.FileSystem.InMemory())
  independent.writeFileSync('/legacy', 'legacy bytes')
  assert.equal(globalFs.getRootFS(), active)
  assert.equal(globalFs.readFileSync('/active', 'utf8'), 'active bytes')
  assert.equal(independent.readFileSync('/legacy', 'utf8'), 'legacy bytes')
  assert.equal(globalFs.existsSync('/legacy'), false)
  assert.equal(independent.existsSync('/active'), false)
})

test('QA221 #3 changes during copying retain copies but do not hide newer legacy edits', async t => {
  const f = await fixture(t); f.change()
  let changed = false
  const recovery = createLegacyRecovery({
    activeFs: f.active,
    migration: f.migration,
    openLegacy: async () => f.legacy,
    assertWritable () {},
    whenIdle: async () => {
      if (!changed && fs.readdirSync(path.join(f.activeRoot, '.workspaces')).some(name => name.includes('-legacy-recovered-'))) {
        changed = true
        fs.writeFileSync(path.join(f.legacyRoot, '.workspaces', '原项目', 'A.txt'), 'newest old-tab edit')
      }
    }
  })
  await assert.rejects(recovery.recover((await recovery.check()).fingerprint), error => {
    assert.match(error.message, /changed during recovery/)
    assert.equal(error.recoveredWorkspaces.length, 1)
    const copy = path.join(f.activeRoot, '.workspaces', error.recoveredWorkspaces[0], 'A.txt')
    assert.equal(fs.readFileSync(copy, 'utf8'), 'late old-tab edit')
    return true
  })
  assert.equal((await recovery.check()).changed, true)
})

test('QA221 #3 concurrent recovery is rejected and busy state clears after failure', async t => {
  const f = await fixture(t); f.change()
  let release; let blocked = true
  let opened
  const opening = new Promise(resolve => { opened = resolve })
  const recovery = createLegacyRecovery({
    activeFs: f.active,
    migration: f.migration,
    assertWritable () {},
    whenIdle: async () => {},
    openLegacy: async () => {
      if (blocked) await new Promise(resolve => { release = resolve; opened() })
      return f.legacy
    }
  })
  const pending = recovery.recover('wrong preview')
  await opening
  await assert.rejects(recovery.recover('wrong preview'), /already in progress/)
  blocked = false; release()
  await assert.rejects(pending, /changed after/)
  assert.equal((await recovery.recover((await recovery.check()).fingerprint)).workspaces.length, 1)
})

test('QA221 #3 unreadable or corrupt recovery metadata fails closed without copies', async t => {
  const f = await fixture(t); f.change()
  for (const value of ['', ['a'.repeat(64)], 'not-a-fingerprint']) {
    fs.writeFileSync(path.join(f.activeRoot, STORAGE_MARKER_PATH.slice(1)), JSON.stringify({ version: 1, targetStore: f.migration.targetStore, legacyRecoveryFingerprint: value }))
    await assert.rejects(f.recovery.check(), error => error.code === 'TRONIDE_ACTIVE_WORKSPACE_STORE_MISSING')
  }
  const read = f.active.readFile
  f.active.readFile = (name, ...args) => name === STORAGE_MARKER_PATH ? args.at(-1)(new Error('metadata unreadable')) : read(name, ...args)
  await assert.rejects(f.recovery.check(), /metadata unreadable/)
  assert.deepEqual(fs.readdirSync(path.join(f.activeRoot, '.workspaces')), ['原项目'])
})

test('QA221 #3 an unacknowledged marker in the mirror cannot hide recovery after its durable write fails', async t => {
  const f = await fixture(t); f.change()
  const preview = await f.recovery.check()
  const write = f.active.writeFile
  let failed = false
  f.active.writeFile = (name, ...args) => {
    if (name === STORAGE_MARKER_PATH) failed = true
    return write(name, ...args)
  }
  // As with AsyncMirror, the new marker is readable synchronously before its
  // persistence acknowledgement; failure must remain visible, not mean done.
  const recovery = createLegacyRecovery({ activeFs: f.active, migration: f.migration, openLegacy: async () => f.legacy, assertWritable () {}, whenIdle: async () => { if (failed) throw new Error('marker commit aborted') } })
  await assert.rejects(recovery.recover(preview.fingerprint), /marker commit aborted/)
  await assert.rejects(recovery.check(), /marker commit aborted/)
  failed = false
  assert.equal((await recovery.check()).changed, false, 'only a subsequently acknowledged marker suppresses recovery')
})

test('QA221 #3 removed legacy files and empty workspaces never delete newer current data', async t => {
  const f = await fixture(t)
  fs.unlinkSync(path.join(f.legacyRoot, '.workspaces', '原项目', 'A.txt'))
  fs.mkdirSync(path.join(f.legacyRoot, '.workspaces', '旧空工作区'))
  const preview = await f.recovery.check()
  assert.equal(preview.changed, true)
  const result = await f.recovery.recover(preview.fingerprint)
  assert.equal(result.workspaces.length, 2)
  const originalCopy = result.workspaces.find(name => name.startsWith('原项目-'))
  const emptyCopy = result.workspaces.find(name => name.startsWith('旧空工作区-'))
  assert.deepEqual(fs.readdirSync(path.join(f.activeRoot, '.workspaces', originalCopy)), ['empty'])
  assert.deepEqual(fs.readdirSync(path.join(f.activeRoot, '.workspaces', emptyCopy)), [])
  assert.equal(fs.readFileSync(path.join(f.activeRoot, '.workspaces', '原项目', 'A.txt'), 'utf8'), 'original')
  assert.equal((await f.recovery.check()).changed, false)
})
