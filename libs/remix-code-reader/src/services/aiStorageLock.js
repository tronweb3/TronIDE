/* Copyright 2026 [TronIDE]. Licensed under the Apache License, Version 2.0. */

// Local AI read/modify/write operations must share a lock across tabs, not
// merely the Promise queue of one store instance. No task data or credentials
// enter the coordinator. Do not nest this lock or hold it over network calls.
const inMemoryQueues = new WeakMap()
const COORDINATION_DB = 'tronide-ai-storage-coordination'

const withIndexedDBLock = (name, operation) => new Promise((resolve, reject) => {
  const request = globalThis.indexedDB.open(COORDINATION_DB, 1)
  let blocked = false
  request.onupgradeneeded = () => request.result.createObjectStore('locks')
  request.onerror = () => reject(request.error)
  request.onblocked = () => {
    blocked = true
    reject(new Error('AI history storage coordination is blocked by another browser context.'))
  }
  request.onsuccess = () => {
    const db = request.result
    if (blocked) { db.close(); return }
    db.onversionchange = () => db.close()
    // A readwrite transaction excludes other transactions on this store,
    // including those from other tabs. Keep a request pending while the local
    // async storage operation runs; otherwise IndexedDB can auto-commit it.
    let transaction
    try { transaction = db.transaction('locks', 'readwrite') } catch (error) { db.close(); reject(error); return }
    let started = false
    let finished = false
    let result
    let failure
    transaction.oncomplete = () => { db.close(); if (failure) reject(failure); else resolve(result) }
    transaction.onabort = () => { db.close(); reject(transaction.error || new Error('AI history storage coordination was interrupted.')) }
    const keepAlive = () => {
      const read = transaction.objectStore('locks').get(name)
      read.onsuccess = () => {
        if (!started) {
          started = true
          Promise.resolve().then(operation).then(value => { result = value; finished = true }, error => { failure = error; finished = true })
        }
        if (!finished) keepAlive()
      }
    }
    keepAlive()
  }
})

export const withAIStorageLock = (driver, name, operation) => {
  const locks = globalThis.navigator?.locks
  if (typeof locks?.request === 'function') return locks.request(`tronide.ai.storage.${name}`, { mode: 'exclusive' }, operation)
  if (globalThis.indexedDB) return withIndexedDBLock(name, operation)
  // A browser without either primitive must report unavailable persistence,
  // not silently fall back to an instance-only queue and lose another tab.
  if (typeof window !== 'undefined' && window === globalThis) return Promise.reject(new Error('Cross-tab AI history storage coordination is unavailable in this browser.'))
  // Non-browser, in-memory drivers (including a DOM shim hosted in Node)
  // share the driver object. A DOM shim is not the browser global realm.
  let queues = inMemoryQueues.get(driver)
  if (!queues) { queues = new Map(); inMemoryQueues.set(driver, queues) }
  const pending = (queues.get(name) || Promise.resolve()).then(operation, operation)
  queues.set(name, pending)
  const release = () => { if (queues.get(name) === pending) queues.delete(name) }
  pending.then(release, release)
  return pending
}
