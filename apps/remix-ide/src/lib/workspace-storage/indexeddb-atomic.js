/* Copyright 2026 [TronIDE]. Licensed under the Apache License, Version 2.0. */

'use strict'

// BrowserFS's IndexedDB adapter acknowledges a request, not its transaction,
// and its generic writeFile truncates in a separately committed transaction.
// Keep the bundled format and filesystem API, but fix both boundaries on the
// workspace backend instance before migration or mirror hydration uses it.
function installAtomicIndexedDbWrites (fileSystem, browserFS) {
  const store = fileSystem.store
  if (!store || typeof store.beginTransaction !== 'function') return fileSystem
  const begin = store.beginTransaction.bind(store)
  store.beginTransaction = function (mode) {
    const wrapper = begin(mode)
    if (mode !== 'readwrite') return wrapper
    const transaction = wrapper.tx
    if (!transaction || typeof transaction.addEventListener !== 'function') throw new Error('Unsupported IndexedDB transaction.')
    let outcome = null
    let callback = null
    const deliver = () => {
      if (!outcome || !callback) return
      const done = callback
      callback = null
      done(outcome.error)
    }
    transaction.addEventListener('complete', () => { outcome = { error: null }; deliver() }, { once: true })
    transaction.addEventListener('abort', () => {
      // DOMException.code is a read-only number. Do not leak it into the
      // controller, which assigns its stable STORAGE_UNAVAILABLE error code.
      const error = new Error(transaction.error?.message || 'IndexedDB commit aborted.')
      if (transaction.error?.name) error.name = transaction.error.name
      outcome = { error }
      deliver()
    }, { once: true })
    wrapper.commit = (done) => { callback = done; deliver() }
    return wrapper
  }

  const Buffer = browserFS.BFSRequire('buffer').Buffer
  const path = browserFS.BFSRequire('path')
  const ApiError = browserFS.Errors.ApiError
  const writeFile = fileSystem.writeFile.bind(fileSystem)
  fileSystem.writeFile = function (name, data, encoding, flag, mode, callback) {
    // AsyncMirror snapshots use w. Retain the native append/r+ semantics;
    // their non-truncating paths still benefit from transaction acknowledgement.
    const flags = flag?.getFlagString()
    if (!/^w/.test(flags)) return writeFile(name, data, encoding, flag, mode, callback)
    let bytes
    let tx
    try {
      bytes = Buffer.from(data, typeof data === 'string' ? encoding || 'utf8' : undefined)
      tx = store.beginTransaction('readwrite')
    } catch (error) { callback(error); return }
    const fail = (error) => tx.abort(() => callback(error))
    fileSystem._findINode(tx, path.dirname(name), path.basename(name), (error, inodeKey) => {
      if (error) {
        if (error.code !== 'ENOENT') return fail(error)
        // New files receive their full content and inode in the same commit.
        return fileSystem.commitNewFile(tx, name, 0x8000, mode, bytes, (error) => callback(error))
      }
      fileSystem.getINode(tx, name, inodeKey, (error, inode) => {
        if (error) return fail(error)
        const stats = inode.toStats()
        if (stats.isDirectory()) return fail(ApiError.EISDIR(name))
        if (flags.includes('x')) return fail(ApiError.EEXIST(name))
        stats.size = bytes.length
        stats.mtime = stats.ctime = new Date()
        inode.update(stats)
        tx.put(inode.id, bytes, true, (error) => {
          if (error) return fail(error)
          tx.put(inodeKey, inode.toBuffer(), true, (error) => error ? fail(error) : tx.commit(callback))
        })
      })
    })
  }
  return fileSystem
}

module.exports = { installAtomicIndexedDbWrites }
