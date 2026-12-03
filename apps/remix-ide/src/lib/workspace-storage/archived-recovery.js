'use strict'

const { sanitizeState } = require('./migration-state')
const { validateStoreName, createDetachedFileSystem } = require('./browserfs-factory')
const { scanTree, STORAGE_MARKER_PATH } = require('./migration')

async function listArchives (states, current, first) {
  const stores = []; const visited = new Set([current])
  let record = first; let replacement = current
  while (record && record.replacement === replacement) {
    let previous = sanitizeState(record.previous)
    if (!previous && record.legacy?.readable) {
      try { previous = sanitizeState(JSON.parse(record.legacy.raw)) } catch (_) {}
    }
    if (!previous || visited.has(previous.targetStore)) break
    visited.add(previous.targetStore)
    stores.push({ targetStore: previous.targetStore, archivedAt: record.archivedAt })
    replacement = previous.targetStore
    record = await states.recoveryFor(replacement)
  }
  return { reset: first.replacement === current, stores }
}

// Do not call BrowserFS IndexedDB.Create here: it initializes the root and can
// create a missing database. An archive reader may only issue readonly gets.
function openArchive (indexedDB, name) {
  validateStoreName(name)
  return new Promise((resolve, reject) => {
    let request; let settled = false
    const fail = error => { if (!settled) { settled = true; reject(error || new Error('The previous workspace archive is unavailable.')) } }
    try { request = indexedDB.open(name) } catch (error) { fail(error); return }
    request.onupgradeneeded = () => { request.transaction.abort(); fail() }
    request.onerror = () => fail(request.error)
    request.onblocked = () => fail()
    request.onsuccess = () => {
      const database = request.result
      if (settled) { database.close(); return }
      if (!database.objectStoreNames.contains(name)) { database.close(); fail(); return }
      settled = true
      database.onversionchange = () => database.close()
      resolve(database)
    }
  })
}

async function inspectArchive (browserFS, indexedDB, name) {
  const database = await openArchive(indexedDB, name)
  try {
    const Buffer = browserFS.BFSRequire('buffer').Buffer
    const store = {
      name: () => name,
      beginTransaction (mode = 'readonly') {
        if (mode !== 'readonly') throw new Error('Workspace archives are read-only.')
        const transaction = database.transaction(name, 'readonly')
        return {
          get (key, callback) {
            const request = transaction.objectStore(name).get(key)
            request.onsuccess = () => callback(null, request.result === undefined ? undefined : Buffer.from(request.result))
            request.onerror = () => callback(request.error)
          }
        }
      }
    }
    const fs = createDetachedFileSystem(browserFS, new browserFS.FileSystem.IndexedDB(store))
    const snapshot = await scanTree(fs, '/', { includeContent: true })
    if ((await scanTree(fs, '/')).fingerprint !== snapshot.fingerprint) throw new Error('The previous snapshot changed while reading. Close older tabs and try again.')
    // The internal marker is not user content and must not enter a restore ZIP.
    return { ...snapshot, entries: snapshot.entries.filter(entry => entry.path !== STORAGE_MARKER_PATH.slice(1)) }
  } finally { database.close() }
}

module.exports = { listArchives, inspectArchive }
