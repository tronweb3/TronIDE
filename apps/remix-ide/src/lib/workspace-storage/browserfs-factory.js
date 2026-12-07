/*
 * Copyright 2026 [TronIDE]
 * Licensed under the Apache License, Version 2.0.
 */

'use strict'

const DEFAULT_INDEXED_DB_STORE = 'tronide-workspaces-v1'

function validateBrowserFS (browserFS) {
  if (!browserFS || typeof browserFS.getFileSystem !== 'function' || typeof browserFS.initialize !== 'function') {
    throw new Error('BrowserFS is unavailable or incomplete.')
  }
  return browserFS
}

function validateStoreName (storeName) {
  if (typeof storeName !== 'string' || !/^[A-Za-z0-9._-]{1,120}$/.test(storeName)) {
    throw new Error('IndexedDB workspace store name is invalid.')
  }
  return storeName
}

function getFileSystem (browserFS, config) {
  validateBrowserFS(browserFS)
  return new Promise((resolve, reject) => {
    browserFS.getFileSystem(config, (error, fileSystem) => {
      if (error) return reject(error)
      if (!fileSystem) return reject(new Error('BrowserFS did not return a file system.'))
      resolve(fileSystem)
    })
  })
}

function createLegacyFileSystem (browserFS) {
  return getFileSystem(browserFS, { fs: 'LocalStorage' })
}

async function createIndexedDbFileSystem (browserFS, storeName = DEFAULT_INDEXED_DB_STORE) {
  // This adapter is only needed by the IndexedDB backend, not legacy storage.
  // Await it before opening the store so neither migration nor a writer can
  // run with the unsafe native implementation if the chunk fails to load.
  const { installAtomicIndexedDbWrites } = await import(/* webpackChunkName: "workspace-indexeddb" */ './indexeddb-atomic.js')
  const fileSystem = await getFileSystem(browserFS, {
    fs: 'IndexedDB',
    options: { storeName: validateStoreName(storeName) }
  })
  installAtomicIndexedDbWrites(fileSystem, browserFS)
  // The BrowserFS bundle shipped by TronIDE constructs IndexedDBFileSystem
  // without invoking its asynchronous `init` helper. A brand-new object store
  // therefore has no `/` inode and its first mkdir fails with ENOENT. The
  // inherited helper is idempotent, so run it for both new and existing stores
  // before migration or AsyncMirror hydration begins.
  if (typeof fileSystem.makeRootDirectory === 'function') {
    await new Promise((resolve, reject) => {
      fileSystem.makeRootDirectory((error) => error ? reject(error) : resolve())
    })
  }
  return fileSystem
}

function createInMemoryFileSystem (browserFS) {
  return getFileSystem(browserFS, { fs: 'InMemory' })
}

async function createAsyncMirror (browserFS, asyncFileSystem) {
  validateBrowserFS(browserFS)
  if (!asyncFileSystem) throw new Error('AsyncMirror requires an IndexedDB file system.')
  if (!browserFS.FileSystem || !browserFS.FileSystem.AsyncMirror || typeof browserFS.FileSystem.AsyncMirror.Create !== 'function') {
    throw new Error('This BrowserFS build does not provide AsyncMirror.')
  }

  const syncFileSystem = await createInMemoryFileSystem(browserFS)
  return new Promise((resolve, reject) => {
    browserFS.FileSystem.AsyncMirror.Create({
      sync: syncFileSystem,
      async: asyncFileSystem
    }, (error, mirror) => {
      if (error) return reject(error)
      if (!mirror) return reject(new Error('BrowserFS did not create an AsyncMirror.'))
      resolve(mirror)
    })
  })
}

function installRootFileSystem (browserFS, rootFileSystem, targetWindow) {
  validateBrowserFS(browserFS)
  if (!rootFileSystem) throw new Error('A BrowserFS root file system is required.')
  browserFS.initialize(rootFileSystem)
  const fs = browserFS.BFSRequire('fs')
  if (!fs) throw new Error('BrowserFS did not expose its Node-compatible fs API.')
  if (rootFileSystem.workspaceLoader) rootFileSystem.workspaceLoader.installFacade(fs)
  if (targetWindow) targetWindow.remixFileSystem = fs
  return fs
}

// A recovery reader must never replace the global, writable AsyncMirror.
function createDetachedFileSystem (browserFS, rootFileSystem) {
  validateBrowserFS(browserFS)
  const FS = browserFS.BFSRequire('fs').FS
  if (typeof FS !== 'function') throw new Error('BrowserFS cannot open an independent recovery reader.')
  const fs = new FS()
  fs.initialize(rootFileSystem)
  if (rootFileSystem.workspaceLoader) rootFileSystem.workspaceLoader.installFacade(fs)
  return fs
}

module.exports = {
  DEFAULT_INDEXED_DB_STORE,
  validateStoreName,
  getFileSystem,
  createLegacyFileSystem,
  createIndexedDbFileSystem,
  createInMemoryFileSystem,
  createAsyncMirror,
  createDetachedFileSystem,
  installRootFileSystem
}
