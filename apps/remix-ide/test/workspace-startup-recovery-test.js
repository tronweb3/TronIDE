'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const JSZip = require('jszip')
const { createStartupRecovery, snapshotArchive, reserveFreshDatabase } = require('../src/lib/workspace-storage/startup-recovery')
const { scanTree, STORAGE_MARKER_PATH } = require('../src/lib/workspace-storage/migration')
const { planRestore } = require('../src/assets/plugins/restorebackupzip/restore-app')

function scoped (root) {
  const resolve = name => {
    const target = path.resolve(root, String(name).replace(/^\/+/, ''))
    assert.ok(target === root || target.startsWith(root + path.sep))
    return target
  }
  return Object.fromEntries(['stat', 'readdir', 'readFile', 'writeFile', 'mkdir', 'rmdir', 'unlink'].map(method => [method, (name, ...args) => fs[method](resolve(name), ...args)]))
}
function fixture (t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qa221-startup-recovery-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const legacyRoot = path.join(root, 'legacy'); const freshRoot = path.join(root, 'fresh')
  fs.mkdirSync(path.join(legacyRoot, '.workspaces', '原项目', 'empty'), { recursive: true }); fs.mkdirSync(freshRoot)
  fs.writeFileSync(path.join(legacyRoot, '.workspaces', '原项目', 'A.txt'), '<img src=x onerror=alert(1)> snapshot')
  fs.writeFileSync(path.join(legacyRoot, '.workspaces', '原项目', 'odd\\name.bin'), Buffer.from([0, 128, 255]))
  const legacy = scoped(legacyRoot); const fresh = scoped(freshRoot)
  let opens = 0; let writes = 0; let saved; let lose
  const options = {
    storage: { getItem: () => 'existing-root' },
    lock: { acquired: true, lost: new Promise(resolve => { lose = resolve }) },
    openLegacy: async () => legacy,
    openFresh: async () => { opens++; return fresh },
    newStoreName: () => 'tronide-workspaces-v1-owned-fresh',
    states: { replaceForRecovery: async state => { writes++; saved = state; return state } }
  }
  return { legacyRoot, freshRoot, legacy, fresh, options, recovery: createStartupRecovery(options), lose, opens: () => opens, writes: () => writes, saved: () => saved }
}

test('QA221 #5 inspection is read-only and preserves source paths, binary bytes and empty directories', async t => {
  const f = fixture(t); const before = await scanTree(f.legacy, '/', { legacyNames: true })
  const snapshot = await f.recovery.inspect()
  assert.equal(snapshot.fingerprint, before.fingerprint)
  assert.deepEqual(Array.from(snapshot.entries.find(e => e.path.endsWith('odd\\name.bin')).content), [0, 128, 255])
  assert.ok(snapshot.entries.some(e => e.path.endsWith('/empty') && e.type === 'directory'))
  assert.equal(f.opens(), 0); assert.equal(f.writes(), 0)
  assert.equal((await scanTree(f.legacy, '/', { legacyNames: true })).fingerprint, before.fingerprint)
})

test('QA221 #5 absent legacy root does not instantiate a LocalStorage writer or invent sample files', async t => {
  const f = fixture(t)
  const recovery = createStartupRecovery({ ...f.options, storage: { getItem: () => null }, openLegacy: async () => { assert.fail('must not create a legacy root') } })
  assert.deepEqual((await recovery.inspect()).entries, [])
  assert.equal(f.writes(), 0); assert.equal(f.opens(), 0)
})

test('QA221 #5 readable snapshot export is a locally restorable ZIP with exact bytes and collision-safe root mapping', async t => {
  const f = fixture(t)
  fs.mkdirSync(path.join(f.legacyRoot, '.workspaces', 'legacy-root'))
  fs.writeFileSync(path.join(f.legacyRoot, 'loose.txt'), 'loose bytes')
  const snapshot = await f.recovery.inspect(); const bytes = await snapshotArchive(snapshot)
  const zip = await JSZip.loadAsync(bytes)
  assert.equal(await zip.file('.workspaces/原项目/A.txt').async('string'), '<img src=x onerror=alert(1)> snapshot')
  assert.deepEqual(Array.from(await zip.file('.workspaces/原项目/odd%5Cname.bin').async('uint8array')), [0, 128, 255])
  assert.ok(zip.files['.workspaces/原项目/empty/'].dir)
  assert.equal(await zip.file('.workspaces/legacy-root-1/loose.txt').async('string'), 'loose bytes')
  const plan = planRestore(Object.values(zip.files).map(entry => ({ filename: entry.name, directory: entry.dir })), 'tronide-recovery.zip')
  assert.deepEqual(plan.map(w => w.name).sort(), ['legacy-root', 'legacy-root-1', '原项目'])
  assert.equal(f.writes(), 0); assert.equal(f.opens(), 0)
})

test('QA221 #5 unstable or unreadable legacy data is not presented as a complete snapshot', async t => {
  const f = fixture(t); const read = f.legacy.readFile; let changed = false
  f.legacy.readFile = (name, ...args) => {
    if (!changed) { changed = true; fs.writeFileSync(path.join(f.legacyRoot, 'late.txt'), 'later') }
    read(name, ...args)
  }
  await assert.rejects(f.recovery.inspect(), /changed/)
  const recovery = createStartupRecovery({ ...f.options, storage: { getItem: () => { throw new Error('denied') } } })
  await assert.rejects(recovery.inspect(), /denied/)
  assert.equal(f.writes(), 0)
})

test('QA221 #5 fresh storage needs explicit confirmation and preserves all previous files', async t => {
  const f = fixture(t); const before = await scanTree(f.legacy, '/', { legacyNames: true })
  for (const confirmed of [undefined, false, 'true']) await assert.rejects(f.recovery.startFresh(confirmed), /confirm/)
  assert.equal(f.opens(), 0); assert.equal(f.writes(), 0)
  const result = await f.recovery.startFresh(true)
  assert.equal(result.targetStore, 'tronide-workspaces-v1-owned-fresh')
  assert.equal(f.writes(), 1); assert.equal(f.saved().phase, 'active')
  assert.deepEqual(fs.readdirSync(path.join(f.freshRoot, '.workspaces', 'recovered_empty')), [])
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.freshRoot, STORAGE_MARKER_PATH.slice(1)), 'utf8')).targetStore, result.targetStore)
  assert.equal((await scanTree(f.legacy, '/', { legacyNames: true })).fingerprint, before.fingerprint)
})

test('QA221 #5 loss of writer ownership, unexpected target content or failed marker verification cannot activate a fresh store', async t => {
  for (const fault of ['lost-before', 'lost-during', 'occupied', 'marker']) {
    const f = fixture(t)
    if (fault === 'lost-before') { f.lose(true); await Promise.resolve() }
    if (fault === 'lost-during') f.options.openFresh = async () => { f.lose(true); await Promise.resolve(); return f.fresh }
    if (fault === 'occupied') fs.writeFileSync(path.join(f.freshRoot, 'existing.txt'), 'do not overwrite')
    if (fault === 'marker') f.fresh.writeFile = (name, ...args) => args.at(-1)(new Error('marker write failed'))
    const recovery = fault === 'lost-before' ? f.recovery : createStartupRecovery(f.options)
    await assert.rejects(recovery.startFresh(true))
    assert.equal(f.writes(), 0, fault)
    if (fault === 'occupied') assert.equal(fs.readFileSync(path.join(f.freshRoot, 'existing.txt'), 'utf8'), 'do not overwrite')
  }
})

test('QA221 #5 new-store metadata failure is retryable and concurrent confirmation cannot create two targets', async t => {
  const f = fixture(t); let release
  f.options.openFresh = async () => { await new Promise(resolve => { release = resolve }); return f.fresh }
  const recovery = createStartupRecovery(f.options)
  const first = recovery.startFresh(true)
  await assert.rejects(recovery.startFresh(true), /progress/)
  release(); await first
  const g = fixture(t); let fail = true
  g.options.states.replaceForRecovery = async state => { if (fail) throw new Error('metadata commit aborted'); return state }
  const retry = createStartupRecovery(g.options)
  await assert.rejects(retry.startFresh(true), /metadata commit aborted/)
  // Production reserves a different empty database on retry, never reuses
  // or clears the retained staging database from the failed attempt.
  const next = path.join(g.freshRoot, 'next'); fs.mkdirSync(next)
  g.options.openFresh = async () => scoped(next)
  fail = false
  assert.equal((await createStartupRecovery(g.options).startFresh(true)).phase, 'active')
})

test('QA221 #5 empty snapshots export a supported empty workspace and preview limits never truncate archive bytes', async t => {
  const empty = await JSZip.loadAsync(await snapshotArchive({ entries: [] }))
  assert.ok(empty.files['.workspaces/legacy-root/'].dir)
  const f = fixture(t)
  for (const size of [4095, 4096, 4097]) fs.writeFileSync(path.join(f.legacyRoot, String(size) + '.bin'), Buffer.alloc(size, 255))
  const zip = await JSZip.loadAsync(await snapshotArchive(await f.recovery.inspect()))
  for (const size of [4095, 4096, 4097]) assert.deepEqual(await zip.file(`.workspaces/legacy-root/${size}.bin`).async('nodebuffer'), Buffer.alloc(size, 255))
})

test('QA221 #5 native database reservation refuses existing names and closes late connections without deleting stores', async () => {
  for (const mode of ['new', 'existing', 'blocked', 'error', 'upgrade-error']) {
    let created = 0; let closed = 0; let aborted = 0
    const request = { result: { createObjectStore: name => { assert.equal(name, 'owned'); if (mode === 'upgrade-error') throw new Error('upgrade failed'); created++ }, close: () => { closed++ } }, transaction: { abort: () => { aborted++ } }, error: new Error('native failure') }
    const indexedDB = { open: (name, version) => { assert.equal(name, 'owned'); assert.equal(version, 1); return request } }
    const pending = reserveFreshDatabase(indexedDB, 'owned')
    const result = mode === 'new' ? pending : assert.rejects(pending)
    if (mode === 'new' || mode === 'upgrade-error') request.onupgradeneeded()
    if (mode === 'blocked') request.onblocked()
    if (mode === 'error') request.onerror()
    request.onsuccess(); await result
    assert.equal(created, mode === 'new' ? 1 : 0)
    assert.equal(closed, 1); assert.equal(aborted, mode === 'upgrade-error' ? 1 : 0)
  }
  await assert.rejects(reserveFreshDatabase({ open: () => { throw new Error('denied') } }, 'owned'), /denied/)
})
