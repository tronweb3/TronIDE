'use strict'

// This runs only when native storage is unavailable or explicitly disabled.
// A missing LS mirror alone does not prove that no native workspace exists.
function recordLegacyOnly (storage, key, witness, knownEmptyNative) {
  const raw = storage.getItem(key)
  if (raw !== witness && (raw !== null || (!knownEmptyNative && storage.getItem('/') !== null))) {
    const error = new Error('Previous workspace storage cannot be identified safely.')
    error.code = 'TRONIDE_LEGACY_SNAPSHOT_UNIDENTIFIED'
    throw error
  }
  if (raw !== witness) storage.setItem(key, witness)
  return { phase: 'legacy' }
}

module.exports = { recordLegacyOnly }
