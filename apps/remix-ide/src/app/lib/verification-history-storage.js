/* Copyright © 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'

function storage () {
  if (typeof window === 'undefined' || !window.localStorage) throw new Error('Local verification history is unavailable.')
  return window.localStorage
}

function invalidHistory () {
  const error = new Error('Local verification history contains invalid data.')
  error.code = 'VERIFICATION_HISTORY_INVALID_DATA'
  return error
}

function readHistoryArray (key, { recover = false } = {}) {
  const target = storage()
  const backupKey = key + '.corrupt-backup'
  const raw = target.getItem(key)
  // A partial Clear can leave only its backup. Keep the recovery UI available
  // after reload instead of treating those retained bytes as empty history.
  if (raw === null && target.getItem(backupKey) === null) return []
  let parsed
  try { parsed = JSON.parse(raw) } catch (error) {}
  if (Array.isArray(parsed)) return parsed
  if (!recover) throw invalidHistory()
  // Only an explicit save attempts recovery. Reads must report corruption,
  // not silently turn it into a successful empty history response.
  const previous = target.getItem(backupKey)
  if (previous !== null && previous !== raw) throw invalidHistory()
  if (previous === null) target.setItem(backupKey, raw)
  if (target.getItem(backupKey) !== raw) throw invalidHistory()
  // The caller writes its new record only after retaining the original bytes.
  // A failed new write leaves the corrupt value untouched and can be retried.
  return []
}

function clearHistoryArray (key) {
  const target = storage()
  // Keep the recovery copy if removing the primary record fails. If removing
  // the backup fails afterward, the caller reports failure and can retry.
  target.removeItem(key)
  target.removeItem(key + '.corrupt-backup')
}

module.exports = { readHistoryArray, clearHistoryArray }
