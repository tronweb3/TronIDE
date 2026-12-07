'use strict'

// Only explicit fresh-workspace recovery needs archive construction. Keep the
// archive and pointer replacement in the SAME native transaction, even though
// the UI loads this code on demand before starting that transaction.
function replaceForRecovery (value, { storage, key, now, save, revokeLegacyOnly, metadataError }) {
  let legacy
  try { legacy = { readable: true, raw: storage.getItem(key) } } catch (error) {
    throw metadataError('The previous workspace pointer could not be read safely.', error)
  }
  // An unreadable predecessor must not leave a legacy-only witness valid after
  // native activation. Malformed but readable pointers are still archived.
  revokeLegacyOnly(legacy.raw)
  return save(value, (store, transaction, fail, replacement) => {
    const previous = store.get('workspace')
    previous.onerror = () => fail(previous.error)
    previous.onsuccess = () => {
      try {
        if (previous.result && previous.result.targetStore === replacement.targetStore) throw new Error('Fresh recovery must not reuse the previous workspace store.')
        const record = store.add({ previous: previous.result, legacy, replacement: replacement.targetStore, archivedAt: now() }, `recovery:${replacement.targetStore}`)
        record.onerror = () => fail(record.error)
        const next = store.put(replacement, 'workspace')
        next.onerror = () => fail(next.error)
      } catch (error) { fail(error); transaction.abort() }
    }
  })
}

module.exports = { replaceForRecovery }
