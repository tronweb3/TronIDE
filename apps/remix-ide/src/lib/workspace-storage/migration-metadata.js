'use strict'

const { MIGRATION_STATE_KEY, sanitizeState } = require('./migration-state')
const METADATA_DATABASE = 'tronide-workspace-metadata-v1'
const METADATA_STORE = 'state'
const METADATA_RECORD = 'workspace'
const METADATA_UNAVAILABLE = 'TRONIDE_WORKSPACE_METADATA_UNAVAILABLE'
// Deliberately invalid as an old migration state: cached builds must not
// silently migrate a legacy-only workspace while leaving this proof behind.
const LEGACY_ONLY = '{"version":1,"backend":"legacy-localstorage"}'

function metadataError (message, cause) {
  const error = new Error(message)
  error.code = METADATA_UNAVAILABLE
  if (cause) error.cause = cause
  return error
}

function requireState (value) {
  const state = sanitizeState(value)
  if (!state) throw metadataError('Workspace migration metadata is invalid. Previous browser data was not deleted.')
  return state
}

function createMigrationMetadataStore ({ indexedDB, storage, now = Date.now }) {
  function open () {
    return new Promise((resolve, reject) => {
      if (!indexedDB || typeof indexedDB.open !== 'function') return reject(Object.assign(metadataError('Workspace migration metadata storage is unavailable.'), { beforeOpen: true }))
      let request; let settled = false
      const fail = (cause, beforeOpen = false) => {
        if (settled) return
        settled = true
        reject(Object.assign(metadataError('Workspace migration metadata could not be opened safely.', cause), { beforeOpen }))
      }
      try { request = indexedDB.open(METADATA_DATABASE, 1) } catch (error) { fail(error, true); return }
      request.onupgradeneeded = () => {
        try {
          if (!request.result.objectStoreNames.contains(METADATA_STORE)) request.result.createObjectStore(METADATA_STORE)
        } catch (error) {
          try { request.transaction.abort() } catch (_) {}
          fail(error)
        }
      }
      request.onerror = () => fail(request.error)
      request.onblocked = () => fail(new Error('Close older browser tabs, then retry workspace recovery.'))
      request.onsuccess = () => {
        const database = request.result
        if (settled) { database.close(); return }
        settled = true
        database.onversionchange = () => database.close()
        resolve(database)
      }
    })
  }

  async function transact (mode, value, archive, key = METADATA_RECORD) {
    const database = await open()
    return new Promise((resolve, reject) => {
      let transaction; let result; let failure; let settled = false
      const finish = error => {
        if (settled) return
        settled = true
        database.close()
        if (error) reject(metadataError('Workspace migration metadata could not be saved or read safely.', error))
        else resolve(result)
      }
      try {
        transaction = database.transaction(METADATA_STORE, mode)
        transaction.onabort = () => finish(transaction.error || failure || new Error('Metadata transaction aborted.'))
        transaction.onerror = () => { failure = transaction.error || failure }
        transaction.oncomplete = () => finish(failure)
        const store = transaction.objectStore(METADATA_STORE)
        if (archive) { archive(store, transaction, error => { failure = error }, value); return }
        const request = mode === 'readonly' ? store.get(key) : store.put(value, METADATA_RECORD)
        request.onerror = () => { failure = request.error }
        // A request success only exposes its result. The transaction's native
        // complete event, not this callback, acknowledges persistence.
        request.onsuccess = () => { result = request.result }
      } catch (error) {
        if (transaction) { try { transaction.abort() } catch (_) {} }
        finish(error)
      }
    })
  }

  function readableLegacyPointer () {
    try { return sanitizeState(JSON.parse(storage.getItem(MIGRATION_STATE_KEY))) } catch (_) { return null }
  }

  async function recordLegacyOnly (knownEmptyNative = false) {
    try {
      const helper = await import(/* webpackChunkName: "workspace-legacy-fallback" */ './legacy-fallback.js')
      return helper.recordLegacyOnly(storage, MIGRATION_STATE_KEY, LEGACY_ONLY, knownEmptyNative)
    } catch (error) { throw metadataError('Legacy workspace storage could not be established safely.', error) }
  }

  function revokeLegacyOnly (raw) {
    if (raw !== LEGACY_ONLY) return
    try { storage.removeItem(MIGRATION_STATE_KEY) } catch (error) {
      throw metadataError('Legacy fallback proof could not be revoked safely.', error)
    }
  }

  async function load ({ allowLegacyFallback = false, forMigration = false } = {}) {
    let saved
    try { saved = await transact('readonly') } catch (error) {
      if (!allowLegacyFallback || !error.beforeOpen) throw error
      try { return { ...await recordLegacyOnly(), error } } catch (failure) {
        // Only a missing native API/synchronous open failure plus the specific
        // ambiguous legacy root can offer an explicitly confirmed snapshot.
        // A known or corrupt pointer is never eligible.
        if (failure.cause?.code === 'TRONIDE_LEGACY_SNAPSHOT_UNIDENTIFIED' && storage.getItem(MIGRATION_STATE_KEY) === null && storage.getItem('/') !== null) failure.legacySnapshotAvailable = true
        throw failure
      }
    }
    if (saved !== undefined) {
      const state = requireState(saved)
      let raw
      try { raw = storage.getItem(MIGRATION_STATE_KEY) } catch (_) { /* Native metadata remains authoritative. */ }
      revokeLegacyOnly(raw)
      const previous = saved.legacyPointer === undefined ? null : requireState(saved.legacyPointer)
      const legacy = readableLegacyPointer()
      // An old cached build can change the LS pointer after this record was
      // committed. Only the exact pre-write pointer is known to be stale;
      // timestamps cannot safely decide which different target owns new work.
      if (legacy && legacy.phase === 'active' && legacy.targetStore !== state.targetStore &&
        JSON.stringify(legacy) !== JSON.stringify(previous)) {
        throw metadataError('Conflicting workspace pointers were found. Previous browser data was not deleted.')
      }
      return state
    }
    let raw
    try {
      if (!storage || typeof storage.getItem !== 'function') throw new Error('Previous pointer storage is unavailable.')
      raw = storage.getItem(MIGRATION_STATE_KEY)
    } catch (error) {
      throw metadataError('The previous workspace pointer could not be read safely.', error)
    }
    if (raw === null || raw === undefined) return null
    if (raw === LEGACY_ONLY) {
      if (forMigration) revokeLegacyOnly(raw)
      return null
    }
    let previous
    try { previous = requireState(JSON.parse(raw)) } catch (error) {
      throw metadataError('The previous workspace pointer is invalid. Previous browser data was not deleted.', error)
    }
    // Upgrade the old pointer without changing its target or phase. Failure
    // must not be interpreted as permission to use a stale legacy snapshot.
    await transact('readwrite', previous)
    return previous
  }

  async function save (value, archive) {
    const state = requireState({ ...value, version: 1, updatedAt: now() })
    const legacy = readableLegacyPointer()
    const record = legacy && legacy.targetStore !== state.targetStore ? { ...state, legacyPointer: legacy } : state
    await transact('readwrite', record, archive)
    // The discoverable IndexedDB record is now authoritative. LocalStorage is
    // only a compatibility mirror and may be full, denied, or unavailable.
    try { if (storage) storage.setItem(MIGRATION_STATE_KEY, JSON.stringify(state)) } catch (_) {}
    return state
  }

  async function replaceForRecovery (value) {
    const helper = await import(/* webpackChunkName: "workspace-startup-recovery" */ './metadata-recovery.js')
    return helper.replaceForRecovery(value, { storage, key: MIGRATION_STATE_KEY, now, save, revokeLegacyOnly, metadataError })
  }

  const recoveryFor = targetStore => transact('readonly', undefined, undefined, `recovery:${targetStore}`)
  return Object.freeze({ load, save, replaceForRecovery, recordLegacyOnly, recoveryFor })
}

module.exports = { METADATA_DATABASE, METADATA_STORE, METADATA_RECORD, METADATA_UNAVAILABLE, createMigrationMetadataStore }
