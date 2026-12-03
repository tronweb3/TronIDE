'use strict'

const { createLegacyFileSystem, createDetachedFileSystem } = require('./browserfs-factory')
const { scanTree, readStorageMetadata, STORAGE_MARKER_PATH } = require('./migration')

function createLegacyRecovery ({ browserFS, activeFs, migration, whenIdle, assertWritable, openLegacy, stateStore, indexedDB, prepareWorkspace, newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}` }) {
  const readLegacy = openLegacy || (async () => createDetachedFileSystem(browserFS, await createLegacyFileSystem(browserFS)))
  let busy = false
  async function archives () {
    const record = stateStore && await stateStore.recoveryFor?.(migration.targetStore)
    if (!record) return { reset: false, stores: [] }
    const helper = await import(/* webpackChunkName: "workspace-archived-recovery" */ './archived-recovery.js')
    return helper.listArchives(stateStore, migration.targetStore, record)
  }

  async function inspectArchive (targetStore) {
    if (!(await archives()).stores.some(store => store.targetStore === targetStore)) throw new Error('The previous workspace archive is unavailable.')
    const helper = await import(/* webpackChunkName: "workspace-archived-recovery" */ './archived-recovery.js')
    return helper.inspectArchive(browserFS, indexedDB, targetStore)
  }

  async function check () {
    // A failed marker write can still be visible in AsyncMirror. Never treat
    // that unacknowledged in-memory value as a completed recovery.
    await whenIdle()
    const metadata = await readStorageMetadata(activeFs, migration.targetStore)
    const legacy = await readLegacy()
    const source = await scanTree(legacy, '/', { legacyNames: true })
    const archive = await archives()
    return { changed: source.fingerprint !== (metadata.legacyRecoveryFingerprint || migration.sourceFingerprint), fingerprint: source.fingerprint, fileCount: source.fileCount, dismissed: metadata.legacyDismissedFingerprint === source.fingerprint, reset: archive.reset, archives: archive.stores }
  }

  async function dismiss (expectedFingerprint) {
    if (busy) throw new Error('Legacy recovery is already in progress.')
    busy = true
    try {
      assertWritable()
      const preview = await check()
      if (preview.fingerprint !== expectedFingerprint) throw new Error('Legacy files changed again. Review the recovery notice, then retry.')
      const metadata = await readStorageMetadata(activeFs, migration.targetStore)
      await new Promise((resolve, reject) => activeFs.writeFile(STORAGE_MARKER_PATH, JSON.stringify({ ...metadata, legacyDismissedFingerprint: expectedFingerprint }), 'utf8', error => error ? reject(error) : resolve()))
      await whenIdle()
      const acknowledged = await check()
      if (!acknowledged.dismissed || acknowledged.fingerprint !== expectedFingerprint) throw new Error('Legacy files changed again. Review the recovery notice, then retry.')
    } finally { busy = false }
  }

  async function recover (expectedFingerprint) {
    if (busy) throw new Error('Legacy recovery is already in progress.')
    busy = true
    try {
      const helper = await import(/* webpackChunkName: "workspace-legacy-recovery-copy" */ './legacy-recovery-copy.js')
      return await helper.recoverLegacyCopy({ activeFs, migration, whenIdle, assertWritable, readLegacy, newId, expectedFingerprint, prepareWorkspace })
    } catch (error) {
      if (!error.recoveredWorkspaces) error.recoveredWorkspaces = []
      throw error
    } finally { busy = false }
  }

  return Object.freeze({ check, recover, dismiss, archives, inspectArchive })
}

module.exports = { createLegacyRecovery }
