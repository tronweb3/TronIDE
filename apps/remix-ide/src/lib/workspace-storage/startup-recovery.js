'use strict'

const { createLegacyFileSystem, createIndexedDbFileSystem, createDetachedFileSystem, installRootFileSystem } = require('./browserfs-factory')
const { scanTree, portableLegacyTree, fingerprintManifest, randomStoreName, writeStorageMarker } = require('./migration')
const { MIGRATION_STATE_KEY } = require('./migration-state')
const { uiError } = require('../../../../../libs/remix-ui/i18n/messages')

function call (fs, method, ...args) {
  return new Promise((resolve, reject) => fs[method](...args, (error, value) => error ? reject(error) : resolve(value)))
}

// Reserve an actually new database, not just a random-looking name. Never
// delete or upgrade an existing store to make a recovery attempt succeed.
function reserveFreshDatabase (indexedDB, name) {
  return new Promise((resolve, reject) => {
    let request; let created = false; let settled = false
    const fail = error => { if (!settled) { settled = true; reject(error || new Error('Fresh workspace storage could not be created.')) } }
    try { request = indexedDB.open(name, 1) } catch (error) { fail(error); return }
    request.onupgradeneeded = () => {
      try {
        request.result.createObjectStore(name)
        created = true
      } catch (error) {
        try { request.transaction.abort() } catch (_) {}
        fail(error)
      }
    }
    request.onerror = () => fail(request.error)
    request.onblocked = () => fail(new Error('Fresh workspace storage is blocked by another tab.'))
    request.onsuccess = () => {
      request.result.close()
      if (settled) return
      if (!created) { fail(new Error('The recovery database already exists. No existing data was changed.')); return }
      settled = true
      resolve()
    }
  })
}

function createStartupRecovery ({ browserFS, indexedDB, storage, states, lock, cryptoObject, targetWindow, navigatorObject, createStorageService, legacyError, openLegacy, openFresh, newStoreName = () => randomStoreName(cryptoObject) }) {
  let busy = false; let lost = !lock || !lock.acquired; let opened = false
  if (lock && lock.lost) lock.lost.then(value => { if (value) lost = true }, () => { lost = true })
  const assertOwner = () => { if (lost) throw new Error('Workspace writer ownership was lost. Reload before creating fresh storage.') }
  const readLegacy = openLegacy || (async () => createDetachedFileSystem(browserFS, await createLegacyFileSystem(browserFS)))
  const createFresh = openFresh || (async name => {
    await reserveFreshDatabase(indexedDB, name)
    return createDetachedFileSystem(browserFS, await createIndexedDbFileSystem(browserFS, name))
  })

  async function inspect () {
    // Constructing BrowserFS LocalStorage with no root would create one.
    // A read-only recovery page must not make that otherwise invisible write.
    if (storage.getItem('/') === null) return { entries: [], fingerprint: fingerprintManifest([]), fileCount: 0, directoryCount: 0, totalBytes: 0 }
    const legacy = await readLegacy()
    const snapshot = await scanTree(legacy, '/', { legacyNames: true, includeContent: true })
    if ((await scanTree(legacy, '/', { legacyNames: true })).fingerprint !== snapshot.fingerprint) {
      throw new Error('The previous snapshot changed while reading. Close older tabs and try again.')
    }
    return snapshot
  }

  async function startFresh (confirmed) {
    if (confirmed !== true) throw new Error('Explicit confirmation is required to create fresh workspace storage.')
    if (busy) throw new Error('Fresh workspace recovery is already in progress.')
    assertOwner()
    if (!states || typeof states.replaceForRecovery !== 'function') throw new Error('Workspace recovery metadata is unavailable.')
    busy = true
    try {
      const targetStore = newStoreName()
      const fs = await createFresh(targetStore)
      assertOwner()
      if ((await scanTree(fs, '/')).entries.length) throw new Error('The recovery database is not empty. No existing data was changed.')
      await call(fs, 'mkdir', '/.workspaces')
      await call(fs, 'mkdir', '/.workspaces/recovered_empty')
      await writeStorageMarker(fs, targetStore)
      assertOwner()
      // Archive the prior pointer and activate the verified, isolated target
      // in one native transaction. The old stores and LS snapshot stay intact.
      return await states.replaceForRecovery({ version: 1, phase: 'active', targetStore, sourceFingerprint: fingerprintManifest([]), fileCount: 0, directoryCount: 2, totalBytes: 0, errorCode: '' })
    } finally { busy = false }
  }
  async function openLegacySnapshot (confirmed) {
    if (confirmed !== true) throw new Error('Explicit confirmation is required to edit the previous snapshot.')
    if (!legacyError?.legacySnapshotAvailable || !targetWindow || typeof createStorageService !== 'function') throw new Error('The previous snapshot cannot be opened safely.')
    if (busy || opened) throw new Error('Snapshot recovery is already in progress.')
    const assertSafe = expectedRoot => {
      const root = storage.getItem('/')
      if (lost || storage.getItem(MIGRATION_STATE_KEY) !== null || root === null || (expectedRoot !== undefined && root !== expectedRoot)) throw uiError('The previous snapshot or workspace ownership changed; retry recovery safely.')
      return root
    }
    const root = assertSafe(); busy = true
    try {
      const fileSystem = await createLegacyFileSystem(browserFS)
      assertSafe(root)
      installRootFileSystem(browserFS, fileSystem, targetWindow)
      const service = createStorageService({ mode: 'legacy-localstorage', lock, fallbackError: legacyError, navigatorObject, legacySnapshot: true })
      targetWindow.tronideWorkspaceStorage = service
      opened = true
      return service
    } finally { busy = false }
  }
  return Object.freeze({ inspect, startFresh, openLegacySnapshot })
}

async function snapshotArchive (snapshot) {
  const { default: JSZip } = await import(/* webpackChunkName: "workspace-recovery-zip" */ 'jszip')
  const zip = new JSZip()
  const source = portableLegacyTree(snapshot)
  const workspaces = new Set(source.entries.filter(entry => entry.type === 'directory' && /^\.workspaces\/[^/]+$/.test(entry.path)).map(entry => entry.path.split('/')[1]))
  let root = 'legacy-root'; let suffix = 0
  while (workspaces.has(root)) root = `legacy-root-${++suffix}`
  for (const entry of source.entries) {
    if (entry.path === '.workspaces' && entry.type === 'directory') continue
    const parts = entry.path.split('/')
    const inWorkspace = parts[0] === '.workspaces' && workspaces.has(parts[1])
    const destination = inWorkspace ? entry.path : `.workspaces/${root}/${entry.path}`
    if (entry.type === 'directory') zip.folder(destination)
    else zip.file(destination, entry.content)
  }
  if (!Object.keys(zip.files).length) zip.folder(`.workspaces/${root}`)
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })
}

module.exports = { createStartupRecovery, snapshotArchive, reserveFreshDatabase }
