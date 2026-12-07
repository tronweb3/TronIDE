/*
 * Browser-side storage for portable VM snapshot manifests.
 *
 * This stores state/reproduction data only. It deliberately has no wallet-key
 * support and keeps a small bounded history so a large contract cannot exhaust
 * localStorage silently.
 */

const STORAGE_KEY = 'tronide.vm.snapshots.v1'
const MAX_SNAPSHOTS = 5
export const VM_SNAPSHOT_INVALID_DATA = 'Saved VM snapshots contain invalid data. Use Repair saved snapshot list or save a new snapshot to back up the invalid data and recover.'

function storage () {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null
  } catch (error) {
    return null
  }
}

function read ({ recover = false } = {}) {
  const target = storage()
  let raw
  try {
    if (!target) throw new Error('Storage unavailable')
    raw = target.getItem(STORAGE_KEY)
  } catch (error) {
    throw new Error('Saved VM snapshots could not be read. Check browser storage and refresh.')
  }
  if (raw === null) return []
  let parsed
  try { parsed = JSON.parse(raw) } catch (error) {}
  if (Array.isArray(parsed)) return parsed
  if (!recover) throw new Error(VM_SNAPSHOT_INVALID_DATA)
  // Preserve exact bytes before any replacement. Reuse an identical backup,
  // but never overwrite a previous, different corrupt history.
  let index = 0
  let backupKey = STORAGE_KEY + '.corrupt-backup'
  let previous = target.getItem(backupKey)
  while (previous !== null && previous !== raw) {
    backupKey = STORAGE_KEY + '.corrupt-backup.' + (++index)
    previous = target.getItem(backupKey)
  }
  if (previous === null) target.setItem(backupKey, raw)
  if (target.getItem(backupKey) !== raw) throw new Error('Snapshot backup could not be saved')
  return []
}

function write (snapshots) {
  const target = storage()
  if (!target) return false
  try {
    target.setItem(STORAGE_KEY, JSON.stringify(snapshots.slice(0, MAX_SNAPSHOTS)))
    return true
  } catch (error) {
    return false
  }
}

export function listPersistedVMSnapshots () {
  return read()
}

export function persistVMSnapshot (snapshot) {
  let snapshots
  // Recover format errors only after retaining the original bytes. An access
  // failure is still unknown history and must never be overwritten.
  try { snapshots = read({ recover: true }).filter((item) => item && item.id !== snapshot.id) } catch (error) {
    return { persisted: false, evicted: [] }
  }
  snapshots.unshift(snapshot)
  const persisted = write(snapshots)
  return { persisted, evicted: persisted ? snapshots.slice(MAX_SNAPSHOTS) : [] }
}

export function repairPersistedVMSnapshots () {
  try {
    read()
    return true // A stale repair button must not clear a now-valid history.
  } catch (error) {
    if (error.message !== VM_SNAPSHOT_INVALID_DATA) return false
  }
  try { return write(read({ recover: true })) } catch (error) { return false }
}

export function savePersistedVMSnapshot (snapshot) {
  return persistVMSnapshot(snapshot).persisted
}

export function getPersistedVMSnapshot (id) {
  return read().find((snapshot) => snapshot && snapshot.id === id) || null
}

export function deletePersistedVMSnapshot (id) {
  const snapshots = read()
  const remaining = snapshots.filter((snapshot) => snapshot && snapshot.id !== id)
  if (remaining.length === snapshots.length) return false
  return write(remaining)
}

export function clearPersistedVMSnapshots () {
  const target = storage()
  if (!target) return false
  try {
    target.removeItem(STORAGE_KEY)
    return true
  } catch (error) {
    return false
  }
}

export const VM_SNAPSHOT_STORAGE_KEY = STORAGE_KEY
