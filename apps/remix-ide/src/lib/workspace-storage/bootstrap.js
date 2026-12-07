/*
 * Copyright 2026 [TronIDE]
 * Licensed under the Apache License, Version 2.0.
 */

'use strict'

const {
  createLegacyFileSystem,
  createDetachedFileSystem,
  installRootFileSystem
} = require('./browserfs-factory')
const { DurableMirrorController } = require('./durable-mirror')
const { openOrMigrateWorkspaceStorage, ACTIVE_STORE_MISSING } = require('./migration')
const { createMigrationMetadataStore, METADATA_UNAVAILABLE } = require('./migration-metadata')
const { acquireWorkspaceWriteLock } = require('./workspace-lock')
const { createWorkspaceMirror } = require('./lazy-workspaces')

const MODE_INDEXED_DB = 'indexeddb-mirror'
const MODE_LEGACY = 'legacy-localstorage'

function indexedDbWorkspacesEnabled (envValue) {
  return String(envValue === undefined ? 'true' : envValue).toLowerCase() !== 'false'
}

function progressMessage (progress = {}) {
  switch (progress.phase) {
    case 'scanning': return 'Preparing local workspace storage…'
    case 'copying': return Number.isSafeInteger(progress.completed) && Number.isSafeInteger(progress.total)
      ? `Migrating workspace files (${progress.completed}/${progress.total})…`
      : 'Migrating workspace files…'
    case 'verifying': return 'Verifying migrated workspace…'
    case 'active': return 'Opening TRON IDE…'
    default: return 'Preparing TRON IDE…'
  }
}

function createStorageService ({ mode, controller = null, lock, migration = null, fallbackError = null, navigatorObject = null, renamedPaths = [], legacyRecovery = null, workspaceLoader = null, legacySnapshot = false }) {
  const unsavedChecks = new Set()
  return Object.freeze({
    mode,
    legacySnapshot,
    migration,
    renamedPaths,
    legacyRecovery,
    fallbackError,
    lockKind: lock && lock.kind,
    preparePath: (path, options) => workspaceLoader ? workspaceLoader.preparePath(path, options) : Promise.resolve(),
    prepareWorkspace: (name) => workspaceLoader ? workspaceLoader.prepareWorkspace(name) : Promise.resolve(),
    assertWorkspaceReady: (name) => { if (workspaceLoader) workspaceLoader.assertPathReady('/.workspaces/' + name) },
    checkpoint: () => controller ? controller.checkpoint() : 0,
    whenDurable: (sequence) => controller ? controller.whenDurable(sequence) : Promise.resolve(0),
    whenIdle: () => controller ? controller.whenIdle() : Promise.resolve(0),
    assertWritable: () => controller ? controller.assertWritable() : true,
    retry: () => controller ? controller.retry() : Promise.resolve(0),
    getStatus: () => controller ? controller.getStatus() : Object.freeze({ state: 'legacy', sequence: 0, durableSequence: 0, pending: 0, error: fallbackError }),
    subscribe: (listener) => controller ? controller.subscribe(listener) : () => {},
    registerUnsavedChanges: (check) => {
      if (typeof check !== 'function') throw new TypeError('An unsaved-changes check must be a function.')
      unsavedChecks.add(check)
      return () => unsavedChecks.delete(check)
    },
    shouldWarnBeforeUnload: () => {
      if (controller && controller.getStatus().state !== 'idle') return true
      for (const check of unsavedChecks) {
        try { if (check()) return true } catch (_) { return true }
      }
      return false
    },
    isPersistentStorage: async () => {
      const storage = navigatorObject && navigatorObject.storage
      if (!storage || typeof storage.persisted !== 'function') return false
      return storage.persisted()
    },
    requestPersistentStorage: async () => {
      const storage = navigatorObject && navigatorObject.storage
      if (!storage || typeof storage.persist !== 'function') return false
      return storage.persist()
    },
    release: () => lock && lock.release()
  })
}

async function installLegacyStorage ({ browserFS, targetWindow, lock, error, navigatorObject }) {
  const fileSystem = await createLegacyFileSystem(browserFS)
  installRootFileSystem(browserFS, fileSystem, targetWindow)
  const service = createStorageService({ mode: MODE_LEGACY, lock, fallbackError: error, navigatorObject })
  targetWindow.tronideWorkspaceStorage = service
  return service
}

async function bootstrapWorkspaceStorage ({
  browserFS,
  targetWindow,
  navigatorObject,
  storage,
  cryptoObject,
  envValue,
  onProgress = () => {},
  timers,
  stateStore
}) {
  if (!browserFS || !targetWindow) throw new Error('Workspace storage bootstrap requires BrowserFS and a window.')
  browserFS.install(targetWindow)
  const lock = await acquireWorkspaceWriteLock({ navigatorObject, storage, cryptoObject, timers })
  let indexedDB
  try { indexedDB = targetWindow.indexedDB } catch (_) { /* A denied getter is also unavailable storage. */ }
  const states = stateStore || createMigrationMetadataStore({ indexedDB, storage })
  try {
    const previous = await states.load({ allowLegacyFallback: true })

    if (previous && previous.phase === 'legacy') {
      return installLegacyStorage({ browserFS, targetWindow, lock, error: previous.error, navigatorObject })
    }

    if (!indexedDbWorkspacesEnabled(envValue)) {
      // Once a browser has activated IndexedDB, returning to an old LocalStorage
      // snapshot would hide newer user work. The operational kill switch is safe
      // only for browsers that have not crossed the activation boundary.
      if (previous && previous.phase === 'active') {
        const error = new Error('IndexedDB workspace storage is already active for this browser and cannot be downgraded safely.')
        error.code = 'TRONIDE_STORAGE_DOWNGRADE_BLOCKED'
        throw error
      }
      if (!previous && states.recordLegacyOnly) await states.recordLegacyOnly(true)
      return installLegacyStorage({ browserFS, targetWindow, lock, navigatorObject })
    }

    let migration
    try {
      migration = await openOrMigrateWorkspaceStorage({
        browserFS,
        storage,
        targetWindow,
        cryptoObject,
        stateStore: states,
        onProgress: (progress) => {
          onProgress({ ...progress, message: progressMessage(progress) })
        }
      })
    } catch (error) {
      if ((previous && previous.phase === 'active') || error.workspaceStorageActivated || error.code === ACTIVE_STORE_MISSING || error.code === METADATA_UNAVAILABLE) throw error
      onProgress({ phase: 'failed', recoverable: true, message: 'Workspace upgrade failed; continuing with the unchanged legacy storage.' })
      return installLegacyStorage({ browserFS, targetWindow, lock, error, navigatorObject })
    }

    const mirror = await createWorkspaceMirror(browserFS, migration.fileSystem)
    const controller = new DurableMirrorController(migration.fileSystem).install(mirror)
    const workspaceLoader = mirror.workspaceLoader
    workspaceLoader.setDurabilityBarrier(() => controller.whenIdle())
    const activeFs = createDetachedFileSystem(browserFS, mirror)
    if (activeFs.existsSync('/.workspaces')) {
      const available = activeFs.readdirSync('/.workspaces').filter(name => activeFs.statSync('/.workspaces/' + name).isDirectory())
      const saved = require('../last-workspace').get(targetWindow)
      const selected = saved && available.includes(saved) ? saved : available[0]
      // Plugins still receive a fully usable current workspace, not a partial
      // filesystem. Inactive workspaces retain only their catalog nodes.
      if (selected) await workspaceLoader.prepareWorkspace(selected)
    }
    installRootFileSystem(browserFS, mirror, targetWindow)
    const legacyRecovery = require('./legacy-recovery').createLegacyRecovery({
      browserFS,
      activeFs,
      migration: migration.state,
      stateStore: states,
      indexedDB,
      prepareWorkspace: name => workspaceLoader.prepareWorkspace(name),
      whenIdle: () => controller.whenIdle(),
      assertWritable: () => controller.assertWritable()
    })
    const service = createStorageService({ mode: MODE_INDEXED_DB, controller, lock, migration: migration.state, renamedPaths: migration.renamedPaths, navigatorObject, legacyRecovery, workspaceLoader })
    targetWindow.tronideWorkspaceStorage = service
    return service
  } catch (error) {
    // The acquired writer lock is retained on the error page. Recovery may
    // inspect the old snapshot, explicitly choose it with a stale-data warning,
    // or create a separate target; recovery retains the existing writer lock.
    let recovery
    error.loadWorkspaceRecovery = () => {
      if (!recovery) recovery = import(/* webpackChunkName: "workspace-startup-recovery" */ './startup-recovery.js').then(module => module.createStartupRecovery({ browserFS, indexedDB, storage, states, lock, cryptoObject, targetWindow, navigatorObject, createStorageService, legacyError: error })).catch(failure => { recovery = null; throw failure })
      return recovery
    }
    if (error.legacySnapshotAvailable) error.openWorkspaceLegacySnapshot = async confirmed => (await error.loadWorkspaceRecovery()).openLegacySnapshot(confirmed)
    throw error
  }
}

module.exports = {
  MODE_INDEXED_DB,
  MODE_LEGACY,
  indexedDbWorkspacesEnabled,
  progressMessage,
  createStorageService,
  bootstrapWorkspaceStorage
}
