'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { createMigrationMetadataStore, METADATA_DATABASE, METADATA_STORE, METADATA_RECORD, METADATA_UNAVAILABLE } = require('../src/lib/workspace-storage/migration-metadata')
const { MIGRATION_STATE_KEY } = require('../src/lib/workspace-storage/migration-state')
const tick = () => new Promise(resolve => setImmediate(resolve))
const state = target => ({ version: 1, phase: 'active', targetStore: target, sourceFingerprint: 'a'.repeat(64), fileCount: 1, directoryCount: 2, totalBytes: 3, errorCode: '', updatedAt: 123 })

// Deliberately separate request success from native transaction completion.
// This controlled lifecycle fixture is not evidence of a browser commit;
// the deployed browser tests must exercise actual IndexedDB as well.
function fixture () {
  let held
  const whenHeld = new Promise(resolve => { held = resolve })
  const f = { saved: undefined, legacy: null, writes: [], closes: 0, opens: 0, pending: [], transactions: [], archives: new Map(), hold: false, openFailure: false, blocked: false, readFailure: false }
  const storage = { getItem: key => { assert.equal(key, MIGRATION_STATE_KEY); return f.legacy }, setItem: (key, value) => { assert.equal(key, MIGRATION_STATE_KEY); f.writes.push(value); f.legacy = value } }
  const database = {
    objectStoreNames: { contains: name => name === METADATA_STORE },
    close: () => { f.closes++ },
    transaction (name, mode) {
      assert.equal(name, METADATA_STORE)
      let ended = false; let requests = 0
      const staged = new Map(f.archives)
      if (f.saved !== undefined) staged.set(METADATA_RECORD, structuredClone(f.saved))
      const transaction = {
        error: null,
        abort () { if (!ended) { ended = true; setImmediate(() => transaction.onabort()) } },
        objectStore: () => ({ get: key => request('get', key), put: (value, key) => request('put', key, value), add: (value, key) => request('add', key, value) })
      }
      f.transactions.push({ mode, transaction })
      const request = (operation, key, value) => {
        requests++
        const r = { result: undefined, error: null }
        setImmediate(() => {
          if (ended) return
          if ((operation === 'get' && f.readFailure) || (operation === 'add' && staged.has(key))) {
            r.error = new Error('native request failure'); if (r.onerror) r.onerror(); transaction.abort(); return
          }
          if (operation !== 'get') staged.set(key, structuredClone(value))
          r.result = operation === 'get' ? staged.get(key) : key
          if (r.onsuccess) r.onsuccess()
          requests--
          if (requests) return
          const end = commit => {
            if (ended) return
            if (!commit) { transaction.abort(); return }
            ended = true
            if (mode === 'readwrite') {
              f.saved = staged.get(METADATA_RECORD)
              f.archives = new Map([...staged].filter(([key]) => key !== METADATA_RECORD))
            }
            transaction.oncomplete()
          }
          if (f.hold) { f.pending.push(end); held() } else setImmediate(() => end(true))
        })
        return r
      }
      return transaction
    }
  }
  const indexedDB = {
    open (name, version) {
      assert.equal(name, METADATA_DATABASE); assert.equal(version, 1); f.opens++
      const request = { result: database, error: null }
      setImmediate(() => {
        if (f.openFailure) { request.error = new Error('native open failure'); request.onerror() } else if (f.blocked) { request.onblocked(); f.lateOpen = () => request.onsuccess() } else request.onsuccess()
      })
      return request
    }
  }
  return Object.assign(f, { storage, indexedDB, database, whenHeld, create: () => createMigrationMetadataStore({ indexedDB, storage, now: () => 123 }) })
}

test('metadata waits for native commit, not successful put, before mirroring LocalStorage', async () => {
  const f = fixture(); f.hold = true
  let settled = false
  const pending = f.create().save(state('target-new')).then(value => { settled = true; return value })
  await tick(); await tick()
  assert.equal(f.pending.length, 1)
  assert.equal(settled, false); assert.equal(f.saved, undefined); assert.deepEqual(f.writes, [])
  f.pending.shift()(true)
  assert.deepEqual(await pending, state('target-new'))
  assert.deepEqual(f.saved, state('target-new')); assert.deepEqual(JSON.parse(f.legacy), f.saved)
  assert.equal(f.closes, 1)
})

test('abort after successful put never acknowledges a new pointer or changes the LS mirror', async () => {
  const f = fixture(); f.hold = true; f.saved = state('target-old'); f.legacy = JSON.stringify(f.saved)
  const pending = f.create().save(state('target-new'))
  const rejection = assert.rejects(pending, error => error.code === METADATA_UNAVAILABLE)
  await tick(); await tick(); assert.equal(f.pending.length, 1)
  f.pending.shift()(false); await rejection
  assert.deepEqual(f.saved, state('target-old')); assert.deepEqual(JSON.parse(f.legacy), state('target-old'))
  assert.deepEqual(f.writes, []); assert.equal(f.closes, 1)
})

test('quota-denied LS mirror does not prevent save or later authoritative reload', async () => {
  const f = fixture(); f.legacy = JSON.stringify(state('stale-target'))
  f.storage.setItem = () => { throw new DOMException('synthetic LS quota', 'QuotaExceededError') }
  assert.deepEqual(await f.create().save(state('current-target')), state('current-target'))
  assert.deepEqual(await f.create().load(), state('current-target'))
  assert.equal(JSON.parse(f.legacy).targetStore, 'stale-target')
})

test('valid legacy pointer is durably adopted with exact target, phase and timestamp', async () => {
  const f = fixture(); f.legacy = JSON.stringify(state('prior-active-target'))
  assert.deepEqual(await f.create().load(), state('prior-active-target'))
  assert.deepEqual(f.saved, state('prior-active-target'))
  assert.deepEqual(f.writes, [])
  assert.deepEqual(f.transactions.map(item => item.mode), ['readonly', 'readwrite'])
})

test('missing metadata differs from read/open failure and from a corrupt native record', async () => {
  const f = fixture()
  assert.equal(await f.create().load(), null)
  for (const failure of ['openFailure', 'readFailure', 'corrupt']) {
    const g = fixture(); g.legacy = JSON.stringify(state('stale-target'))
    if (failure === 'corrupt') g.saved = { phase: 'active', targetStore: 'unknown' }
    else g[failure] = true
    await assert.rejects(g.create().load(), error => error.code === METADATA_UNAVAILABLE)
    assert.deepEqual(g.writes, [])
    assert.equal(g.transactions.some(item => item.mode === 'readwrite'), false)
  }
})

test('a failed read transaction cannot return its successful request result', async () => {
  const f = fixture(); f.hold = true; f.saved = state('current-target')
  const pending = f.create().load(); const rejection = assert.rejects(pending, error => error.code === METADATA_UNAVAILABLE)
  await tick(); await tick(); assert.equal(f.pending.length, 1)
  f.pending.shift()(false); await rejection
  assert.deepEqual(f.saved, state('current-target'))
})

test('invalid or unreadable legacy pointers never become absence and never write metadata', async () => {
  for (const raw of ['', '{bad', 'null', JSON.stringify({ phase: 'active' })]) {
    const f = fixture(); f.legacy = raw
    await assert.rejects(f.create().load(), error => error.code === METADATA_UNAVAILABLE)
    assert.equal(f.saved, undefined)
  }
  const f = fixture(); f.storage.getItem = () => { throw new Error('access denied') }
  await assert.rejects(f.create().load(), /could not be read safely/)
  await assert.rejects(createMigrationMetadataStore({ indexedDB: f.indexedDB }).load(), /could not be read safely/)
  assert.equal(f.saved, undefined)
})

test('invalid saves fail before any native open or advisory write', async () => {
  const f = fixture()
  await assert.rejects(f.create().save({ phase: 'active', targetStore: '../escape' }), /invalid/)
  assert.equal(f.opens, 0); assert.deepEqual(f.writes, [])
})

test('blocked open rejects and closes a later connection; versionchange also closes connections', async () => {
  const f = fixture(); f.blocked = true
  await assert.rejects(f.create().load(), error => error.code === METADATA_UNAVAILABLE)
  f.lateOpen(); assert.equal(f.closes, 1); assert.deepEqual(f.transactions, [])
  const g = fixture(); await g.create().load()
  g.database.onversionchange(); assert.equal(g.closes, 2)
})

test('a conflicting active pointer from an older build must not silently reopen an older native target', async () => {
  const f = fixture()
  f.saved = state('previous-metadata-target')
  f.legacy = JSON.stringify({ ...state('newer-old-build-target'), updatedAt: 124 })
  await assert.rejects(f.create().load(), error => error.code === METADATA_UNAVAILABLE)
  assert.deepEqual(f.saved, state('previous-metadata-target'))
  assert.deepEqual(f.writes, [])
})

test('only the exact pre-save LS pointer is known stale; changed old-build pointers fail closed even with older clocks', async () => {
  const f = fixture(); f.legacy = JSON.stringify(state('old-target'))
  f.storage.setItem = () => { throw new DOMException('quota', 'QuotaExceededError') }
  await f.create().save(state('new-target'))
  assert.deepEqual(f.saved.legacyPointer, state('old-target'))
  assert.equal((await f.create().load()).targetStore, 'new-target')
  for (const updatedAt of [122, 123, 124]) {
    f.legacy = JSON.stringify({ ...state('different-old-build-target'), updatedAt })
    await assert.rejects(f.create().load(), /Conflicting workspace pointers/)
  }
  f.legacy = JSON.stringify({ ...state('old-target'), updatedAt: 124 })
  await assert.rejects(f.create().load(), /Conflicting workspace pointers/)
})

test('startup recovery atomically archives the exact old record and LS pointer before activating a fresh store', { timeout: 2000 }, async () => {
  const f = fixture(); f.saved = { ...state('old-target'), extra: 'retain original record' }; f.legacy = '{malformed old pointer'
  f.hold = true
  const pending = f.create().replaceForRecovery(state('new-target'))
  await f.whenHeld
  assert.equal(f.pending.length, 1)
  assert.equal(f.saved.targetStore, 'old-target'); assert.equal(f.archives.size, 0); assert.deepEqual(f.writes, [])
  f.pending.shift()(true)
  assert.equal((await pending).targetStore, 'new-target')
  const archived = f.archives.get('recovery:new-target')
  assert.ok(archived, 'the original pointer must remain discoverable')
  assert.equal(archived.previous.extra, 'retain original record')
  assert.equal(archived.previous.targetStore, 'old-target'); assert.equal(archived.legacy.raw, '{malformed old pointer')
  assert.equal(archived.replacement, 'new-target'); assert.equal(JSON.parse(f.legacy).targetStore, 'new-target')
})

test('recovery abort after successful archive and pointer puts commits neither, and quota cannot orphan the new pointer', { timeout: 2000 }, async () => {
  const f = fixture(); f.saved = state('old-target'); f.legacy = JSON.stringify(f.saved); f.hold = true
  const pending = f.create().replaceForRecovery(state('new-target'))
  const rejection = assert.rejects(pending, error => error.code === METADATA_UNAVAILABLE)
  await f.whenHeld
  assert.equal(f.pending.length, 1); f.pending.shift()(false); await rejection
  assert.equal(f.saved.targetStore, 'old-target'); assert.equal(f.archives.size, 0); assert.deepEqual(f.writes, [])
  f.hold = false
  f.storage.setItem = () => { throw new DOMException('full', 'QuotaExceededError') }
  await f.create().replaceForRecovery(state('new-target'))
  assert.equal((await f.create().load()).targetStore, 'new-target')
  assert.equal(JSON.parse(f.legacy).targetStore, 'old-target'); assert.equal(f.archives.size, 1)
})

test('recovery cannot overwrite an existing archive or replace a store with itself', async () => {
  for (const collision of ['archive', 'same-target']) {
    const f = fixture(); f.saved = state('old-target')
    if (collision === 'archive') f.archives.set('recovery:new-target', { retain: true })
    await assert.rejects(f.create().replaceForRecovery(state(collision === 'archive' ? 'new-target' : 'old-target')), error => error.code === METADATA_UNAVAILABLE)
    assert.equal(f.saved.targetStore, 'old-target'); assert.deepEqual(f.writes, [])
    if (collision === 'archive') assert.deepEqual(f.archives.get('recovery:new-target'), { retain: true })
  }
})

const legacyOnly = JSON.stringify({ version: 1, backend: 'legacy-localstorage' })
test('QA263 legacy-only witness is not adopted as native migration state; migration revokes it before any write', async () => {
  const f = fixture(); f.legacy = legacyOnly
  f.storage.removeItem = key => { assert.equal(key, MIGRATION_STATE_KEY); f.legacy = null }
  assert.equal(await f.create().load(), null)
  assert.equal(f.legacy, legacyOnly); assert.equal(f.saved, undefined)
  assert.equal(await f.create().load({ forMigration: true }), null)
  assert.equal(f.legacy, null); assert.equal(f.saved, undefined)
  assert.ok(f.transactions.every(item => item.mode === 'readonly'))
})

test('QA263 failed witness revocation cannot authorize migration or fresh recovery', async () => {
  for (const recovery of [false, true]) {
    const f = fixture(); f.legacy = legacyOnly
    f.storage.removeItem = () => { throw new DOMException('denied', 'SecurityError') }
    await assert.rejects(recovery ? f.create().replaceForRecovery(state('fresh-target')) : f.create().load({ forMigration: true }), error => error.code === METADATA_UNAVAILABLE)
    assert.equal(f.legacy, legacyOnly); assert.equal(f.saved, undefined)
    assert.ok(f.transactions.every(item => item.mode === 'readonly'))
  }
})

test('QA263 native state remains authoritative and revokes any obsolete legacy-only witness', async () => {
  for (const phase of ['copying', 'active']) {
    const f = fixture(); f.legacy = legacyOnly; f.saved = { ...state('native-target'), phase }
    f.storage.removeItem = () => { f.legacy = null }
    assert.deepEqual(await f.create().load({ allowLegacyFallback: true }), f.saved)
    assert.equal(f.legacy, null)
  }
})

test('QA263 asynchronous native open failure and blocked open never use fresh legacy fallback', async () => {
  for (const kind of ['openFailure', 'blocked', 'readFailure']) {
    const f = fixture(); f[kind] = true
    await assert.rejects(f.create().load({ allowLegacyFallback: true }), error => error.code === METADATA_UNAVAILABLE)
    assert.equal(f.legacy, null); assert.equal(f.saved, undefined); assert.deepEqual(f.writes, [])
  }
})

test('QA263 on-demand recovery keeps canonical native state and stale-pointer provenance', async () => {
  const f = fixture(); f.saved = state('old-native'); f.legacy = JSON.stringify(state('old-legacy'))
  f.storage.setItem = () => { throw new DOMException('quota', 'QuotaExceededError') }
  const input = { ...state('recovered'), version: 99, updatedAt: -1 }
  const result = await f.create().replaceForRecovery(input)
  assert.equal(result.version, 1); assert.equal(result.updatedAt, 123)
  assert.equal(f.saved.version, 1); assert.equal(f.saved.updatedAt, 123)
  assert.deepEqual(f.saved.legacyPointer, state('old-legacy'))
  assert.deepEqual(await f.create().load(), result)
  assert.equal(f.archives.get('recovery:recovered').legacy.raw, f.legacy)
})

test('QA263 explicit disabled-mode proof remains invalid to the prior normal metadata reader', async () => {
  const f = fixture()
  assert.equal(await f.create().load(), null)
  assert.deepEqual(await f.create().recordLegacyOnly(true), { phase: 'legacy' })
  assert.equal(f.legacy, legacyOnly)
  assert.equal(require('../src/lib/workspace-storage/migration-state').sanitizeState(JSON.parse(f.legacy)), null)
  assert.equal(f.saved, undefined)
})

test('QA263 fresh recovery refuses unreadable LS proof without native writes or losing the prior pointer', async () => {
  const f = fixture(); f.saved = state('existing-native'); f.legacy = legacyOnly
  f.storage.getItem = () => { throw new DOMException('denied', 'SecurityError') }
  await assert.rejects(f.create().replaceForRecovery(state('fresh-target')), error => error.code === METADATA_UNAVAILABLE)
  assert.equal(f.saved.targetStore, 'existing-native'); assert.equal(f.legacy, legacyOnly)
  assert.deepEqual(f.transactions, []); assert.deepEqual(f.writes, [])
  // Ordinary native reload still works when LS reads are denied.
  assert.deepEqual(await f.create().load(), state('existing-native'))
})
