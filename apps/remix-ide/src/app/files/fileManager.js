/*
 * Original work Copyright © 2018-2021 Remix Team
 * Licensed under the MIT License.
 *
 * Modifications Copyright © 2022 TronIDE
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

'use strict'

// import yo from 'yo-yo'
import { I18nText } from '../../../../../libs/remix-ui/i18n/react'
import async from 'async'
import notification from 'antd/lib/notification'
import { Plugin } from '@remixproject/engine'
import * as packageJson from '../../../../../package.json'
import { isCredentialPath } from '../../../../../libs/remix-code-reader/src/services/credential-path.js'
const EventEmitter = require('events')
const { posix: filePath } = require('path')
const { WorkspaceEditorSessions } = require('../../lib/workspace-editor-sessions')
const globalRegistry = require('../../global/registry')
// const toaster = require('../ui/tooltip')
const modalDialogCustom = require('../ui/modal-dialog-custom')
const helper = require('../../lib/helper.js')
const { hasUserPermission, requireUserPermission } = require('../ui/permission-security')
const { WorkspaceOperationJournal, markImportFailureResult } = require('../../lib/workspace-storage/workspace-operation-journal')
const { uiError } = require('../../../../../libs/remix-ui/i18n/messages')
const { uiMessage } = require('../../../../../libs/remix-ui/i18n/runtime')
const { isWorkspaceCreationRejected } = require('../../lib/workspace-creation-rejection')

// Project hand-off validation is only needed when a user explicitly exports,
// previews, or imports a complete project. Keep the larger manifest/metadata
// validator out of the cold-start FileManager entrypoint; the source-only
// workspace bundle remains eager for the existing browser bootstrap path.
let tronProjectBundleServicePromise
const loadTronProjectBundleService = () => {
  tronProjectBundleServicePromise ||= import(/* webpackChunkName: "tron-project-bundle" */ '../../../../../libs/remix-code-reader/src/services/tron-project-bundle.js')
    .catch(error => { tronProjectBundleServicePromise = null; throw error })
  return tronProjectBundleServicePromise
}
let tronProjectBundleLayerStoragePromise
const loadTronProjectBundleLayerStorage = () => {
  tronProjectBundleLayerStoragePromise ||= import(/* webpackChunkName: "tron-project-bundle-layer-storage" */ './project-bundle-layer-storage.js')
    .catch(error => { tronProjectBundleLayerStoragePromise = null; throw error })
  return tronProjectBundleLayerStoragePromise
}

/*
  attach to files event (removed renamed)
  trigger: currentFileChanged
*/

const profile = {
  name: 'fileManager',
  displayName: 'File manager',
  description: 'Service - read/write to any files or folders, require giving permissions',
  icon: 'assets/img/fileManager.webp',
  permission: true,
  version: packageJson.version,
  // The checked-save/rewrite-lock/sync trio brackets Git operations that
  // replace worktree files. getOpenedFiles lets the AI panel see which tabs
  // are open without a key ever leaving.
  methods: ['file', 'exists', 'open', 'writeFile', 'readFile', 'copyFile', 'copyDir', 'rename', 'mkdir', 'readdir', 'remove', 'getCurrentFile', 'getOpenedFiles', 'getFile', 'getFolder', 'setFile', 'switchFile', 'refresh', 'getProviderOf', 'getProviderByName', 'saveCurrentFileChecked', 'captureWorkspaceMutationContext', 'captureFileDisclosureContext', 'beginWorkspaceRewrite', 'endWorkspaceRewrite', 'syncEditor', 'reconcileOpenFilesAfterRewrite', 'getReviewMode', 'setReviewMode', 'exportWorkspaceBackup', 'exportWorkspaceBundle', 'previewWorkspaceBundle', 'importWorkspaceBundle', 'exportProjectBundle', 'previewProjectBundle', 'importProjectBundle', 'listProjectBundleLayers', 'readProjectBundleLayer', 'recoverProjectBundleLayer'],
  events: ['currentFileChanged', 'fileAdded', 'fileClosed', 'fileRemoved', 'fileRenamed', 'fileSaved', 'filesAllClosed', 'noFileSelected', 'reviewModeChanged'],
  kind: 'file-system'
}
const errorMsg = {
  ENOENT: 'No such file or directory',
  EISDIR: 'Path is a directory',
  ENOTDIR: 'Path is not on a directory',
  EEXIST: 'File already exists',
  EPERM: 'Permission denied'
}
const createError = (err) => {
  return new Error(`${errorMsg[err.code]} ${err.message || ''}`)
}

let fileDisclosureSequence = 0

class FileManager extends Plugin {
  constructor (editor, appManager) {
    super(profile)
    this.mode = 'browser'
    this.openedFiles = {} // list all opened files
    this.events = new EventEmitter()
    this.workspaceEditorSessions = new WorkspaceEditorSessions()
    this._preserveWorkspaceTabs = false
    const rememberTabs = () => {
      if (!this._preserveWorkspaceTabs) this.workspaceEditorSessions.remember(this.currentWorkspace(), this.openedFiles, this.currentFile())
    }
    this.events.on('currentFileChanged', rememberTabs)
    this.events.on('fileClosed', rememberTabs)
    this.events.on('fileRenamed', rememberTabs)
    this.editor = editor
    this._workspaceRewriteLock = null
    this._workspaceRewriteToken = 0
    this._workspaceMutationOwner = null
    this._workspaceMutationSource = null
    this._workspaceMutationSequence = 0
    this._workspaceOperationJournal = undefined
    this._reviewMode = false
    this._components = {}
    this._components.registry = globalRegistry
    this.appManager = appManager
    // Invalidate callbacks from reads that started before a workspace or
    // provider switch. BrowserFS callbacks are asynchronous, so a read that
    // resumes after closeAllFiles must never repopulate the editor session.
    this._fileReadEpoch = 0
    this.init()
  }

  _withUserPermission (method, message, action) {
    if (!this.currentRequest) return action()
    return requireUserPermission(this, method, message).then(action)
  }

  get _reviewMode () {
    const provider = this._deps?.workspaceExplorer
    return this.mode === 'browser' && typeof provider?.isReviewModeEnabled === 'function'
      ? provider.isReviewModeEnabled()
      : this._reviewModeFallback === true
  }

  set _reviewMode (enabled) {
    const provider = this._deps?.workspaceExplorer
    if (this.mode === 'browser' && typeof provider?.setReviewMode === 'function') provider.setReviewMode(enabled === true)
    else {
      if (this._reviewModeFallback !== (enabled === true)) this._reviewStateEpoch = (this._reviewStateEpoch || 0) + 1
      this._reviewModeFallback = enabled === true
      if (this.mode === 'localhost') this._deps?.localhostExplorer?.setWorkspaceReviewMode?.(enabled === true)
    }
  }

  getOpenedFiles () {
    return this._withUserPermission('getOpenedFiles', 'inspect opened files', () => this.openedFiles)
  }

  setMode (mode) {
    if (mode !== this.mode) this._fileReadEpoch++
    this.mode = mode
    this._publishReviewModeState()
  }

  _captureFileReadContext (path, provider) {
    const readContext = {
      epoch: this._fileReadEpoch,
      provider,
      mutationContext: undefined
    }
    if (provider && typeof provider.captureMutationContext === 'function') {
      try { readContext.mutationContext = provider.captureMutationContext() } catch (error) {}
    }
    return readContext
  }

  _isFileReadContextCurrent (path, readContext) {
    if (!readContext || readContext.epoch !== this._fileReadEpoch) return false
    if (this.fileProviderOf(path) !== readContext.provider) return false
    if (readContext.mutationContext && typeof readContext.provider.captureMutationContext === 'function') {
      let currentContext
      try { currentContext = readContext.provider.captureMutationContext() } catch (error) { return false }
      return currentContext && currentContext.workspace === readContext.mutationContext.workspace &&
        currentContext.generation === readContext.mutationContext.generation
    }
    return true
  }

  _assertNoWorkspaceRewrite (action) {
    if (this._workspaceTransitionLock) throw new Error('A workspace change is in progress. Try again when it finishes.')
    if (this._workspaceRewriteLock) throw new Error(`Cannot ${action} while Git is switching or updating the workspace.`)
    if (this._reviewMode) {
      const error = uiError(`Cannot ${action} while Review mode is enabled. Copy the workspace or turn Review mode off first.`)
      error.code = 'REVIEW_MODE'
      throw error
    }
  }

  getReviewMode () {
    return this._withUserPermission('getReviewMode', 'read workspace Review mode', () => this._getReviewModeState())
  }

  // Native write guards need a synchronous snapshot even while an unrelated
  // engine request owns currentRequest. This helper is not an exposed API.
  _getReviewModeState () {
    const context = this._deps?.workspaceExplorer?.captureMutationContext?.()
    return { enabled: this._reviewMode === true, scope: 'workspace', mode: 'review', provider: this.mode, writes: this._reviewMode ? 'blocked' : 'allowed', workspace: context?.workspace || null, generation: context?.generation ?? this._reviewStateEpoch ?? 0 }
  }

  setReviewMode (enabled, transitionId) {
    // Correlation only, never permission: bind to the engine-authenticated caller.
    const reviewTransitionId = this.currentRequest?.from === 'aiPanel' && typeof transitionId === 'string' ? transitionId.slice(0, 80) : null
    return this._withUserPermission('setReviewMode', `${enabled ? 'enable' : 'disable'} Review mode`, () => {
      if (this._workspaceRewriteLock || this._workspaceMutationOwner != null) throw new Error('Wait for the workspace operation before changing Review mode.')
      if (enabled !== true && this._reviewMode) {
        const file = this.currentFile()
        const snapshot = { reviewTransitionId, file, session: this.editor.current(), context: this._captureFileReadContext(file || '', this.fileProviderOf(file || '')) }
        return import(/* webpackChunkName: "workspace-editor-transition" */ '../../lib/workspace-editor-transition').then(
          ({ leaveReviewMode }) => leaveReviewMode(this, snapshot),
          () => { throw new Error('Could not load the save handler. Retry leaving Review mode.') })
      }
      this._setReviewMode(enabled === true, reviewTransitionId)
      return this._publishReviewModeState(reviewTransitionId)
    })
  }

  _setReviewMode (enabled, id) {
    // The provider synchronously publishes its own change before the public
    // method returns. Only that setter stack may inherit the correlation.
    this._reviewTransitionId = id
    try { this._reviewMode = enabled } finally { this._reviewTransitionId = null }
  }

  _publishReviewModeState (reviewTransitionId = this._reviewTransitionId || null) {
    const current = this.editor?.current?.()
    const readOnly = this._reviewMode || Boolean(this._workspaceRewriteLock || this._workspaceTransitionLock || this.editor?.storagePaused) || (current ? Boolean(this.editor?.readOnlySessions?.[current]) : true)
    if (typeof this.editor?.setWorkspaceReviewMode === 'function') this.editor.setWorkspaceReviewMode(this._reviewMode)
    if (typeof this.editor?.editor?.setReadOnly === 'function') this.editor.editor.setReadOnly(readOnly)
    const state = this._getReviewModeState()
    this.emit?.('reviewModeChanged', state)
    // Mirror state without file contents or credentials. Generation lets an
    // AI panel invalidate approvals even after an on/off round trip.
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      // Identify the native lease's caller, never its authorization token. AI
      // can distinguish its approved navigation from a concurrent user change.
      try { window.dispatchEvent(new CustomEvent('tronideReviewModeChanged', { detail: { ...state, reviewTransitionId, workspaceMutationSource: this._workspaceMutationSource || null } })) } catch (error) {}
    }
    return state
  }

  _workspaceBundleName () {
    const workspace = this._deps.workspaceExplorer && typeof this._deps.workspaceExplorer.getWorkspace === 'function'
      ? this._deps.workspaceExplorer.getWorkspace()
      : ''
    return typeof workspace === 'string' ? workspace : (workspace && workspace.name) || ''
  }

  _getWorkspaceOperationJournal () {
    if (this._workspaceOperationJournal !== undefined) return this._workspaceOperationJournal
    let storage = null
    try { storage = globalThis.localStorage } catch (error) { storage = null }
    try { this._workspaceOperationJournal = new WorkspaceOperationJournal({ storage }) } catch (error) { this._workspaceOperationJournal = null }
    return this._workspaceOperationJournal
  }

  getWorkspaceRecoveryState ({ workspace, generation } = {}) {
    const journal = this._getWorkspaceOperationJournal()
    return journal ? journal.recover({ workspace, generation }) : []
  }

  // Native Home control only; intentionally not exposed as a plugin method.
  // Acknowledgement changes recovery metadata, never workspace files.
  _acknowledgeWorkspaceRecovery ({ id, revision, workspace } = {}) {
    if (this._workspaceMutationOwner != null || this._workspaceRewriteLock || this._workspaceTransitionLock) {
      throw uiError('A workspace operation is in progress. Wait before acknowledging recovery details.')
    }
    if (this.mode !== 'browser' || workspace !== this._workspaceBundleName() || !Number.isSafeInteger(revision) ||
      !this._getWorkspaceOperationJournal()?.clear(id, { revision, workspace })) {
      throw uiError('The recovery record or workspace changed. Close and reopen the recovery review.')
    }
    return true
  }

  _projectBundleLayerRoot (bundleHash) {
    const hash = String(bundleHash || '').trim().toLowerCase()
    if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error('Invalid project layer id.')
    return `.tronide/project-bundle/${hash}`
  }

  async _readProjectBundleLayerFiles (bundleHash) {
    return (await loadTronProjectBundleLayerStorage()).readFiles(this, bundleHash)
  }

  async listProjectBundleLayers () {
    return this._withUserPermission('listProjectBundleLayers', 'inspect persisted project hand-off layers', () => loadTronProjectBundleLayerStorage().then(storage => storage.list(this)))
  }

  async _readProjectBundleLayer (input = {}) {
    const bundleHash = typeof input === 'string' ? input : (input?.id || input?.bundleHash)
    this._projectBundleLayerRoot(bundleHash)
    return (await loadTronProjectBundleLayerStorage()).read(this, input)
  }

  async readProjectBundleLayer (input = {}) {
    return this._withUserPermission('readProjectBundleLayer', 'read a persisted project hand-off layer', () => this._readProjectBundleLayer(input))
  }

  async recoverProjectBundleLayer (input = {}) {
    return this._withUserPermission('recoverProjectBundleLayer', 'recover a persisted project hand-off layer', () => this._readProjectBundleLayer(input))
  }

  // Read only source/configuration files for a portable hand-off. Generated
  // directories, VCS internals, binary data URLs and credential-shaped files
  // are reported rather than silently copied into the bundle.
  async _collectWorkspaceBundleFiles (dir, result, depth, withContent) {
    const { collectWorkspaceSource } = await import(/* webpackChunkName: "workspace-source-export" */ './workspace-source-export.js')
    return collectWorkspaceSource.call(this, dir, result, depth, withContent)
  }

  async _exportWorkspaceBundleSource () {
    const { exportWorkspaceSource } = await import(/* webpackChunkName: "workspace-source-export" */ './workspace-source-export.js').catch(() => { throw uiError('Could not load the backup handler. Retry the backup.') })
    return exportWorkspaceSource.call(this)
  }

  async exportWorkspaceBundle () {
    return this._withUserPermission('exportWorkspaceBundle', 'export the active workspace as a portable hand-off', () => this._exportWorkspaceBundleSource())
  }

  exportWorkspaceBackup () {
    const context = this._captureFileReadContext('/', this._deps?.workspaceExplorer)
    return this._withUserPermission('exportWorkspaceBackup', 'export the active workspace as a ZIP backup', () =>
      import(/* webpackChunkName: "workspace-backup" */ '../../lib/workspace-backup').then(
        ({ createWorkspaceBackup }) => createWorkspaceBackup(this, context),
        () => { throw new Error('Could not load the backup handler. Retry the backup.') }))
  }

  // Generated compiler outputs are opt-in. They are copied as an independent
  // base64 artifact layer, never executed or installed by export/preview.
  async _collectProjectArtifacts (dir, result, depth) {
    const { collectProjectArtifacts } = await import(/* webpackChunkName: "project-artifacts" */ './project-artifacts.js')
    return collectProjectArtifacts.call(this, dir, result, depth)
  }

  // Dependency and remapping collection is deliberately parser-only.  It
  // reads package manifests/remappings files, never evaluates tronbox.js or
  // installs a package, and reports unsupported declarations instead of
  // silently making a hand-off look reproducible.
  async _collectProjectMetadata () {
    const { collectProjectMetadata } = await import(/* webpackChunkName: "project-artifacts" */ './project-artifacts.js')
    return collectProjectMetadata.call(this)
  }

  async exportProjectBundle (options = {}) {
    return this._withUserPermission('exportProjectBundle', 'export a complete project hand-off', async () => {
      const storage = await loadTronProjectBundleLayerStorage()
      return storage.exportBundle(this, options, await loadTronProjectBundleService())
    })
  }

  async previewProjectBundle (bundle, options = {}) {
    return this._withUserPermission('previewProjectBundle', 'preview a complete project hand-off', async () => {
      const storage = await loadTronProjectBundleLayerStorage()
      return storage.previewBundle(this, bundle, options, await loadTronProjectBundleService())
    })
  }

  _projectImportWorkspaceName (requested, sourceName) {
    // Default names reserve room for '-import' and the generated unique suffix.
    // Unicode display names remain valid; reject path syntax and control bytes.
    const base = String(requested || '').trim() || `${String(sourceName || 'workspace').trim().slice(0, 60).replace(/[\uD800-\uDBFF]$/, '')}-import`
    // eslint-disable-next-line no-control-regex -- Workspace names must not contain control bytes.
    if (!base || base.length > 80 || /[\x00-\x1f\x7f/\\:*?"<>|]/.test(base) || base === '.' || base === '..') throw new Error('Use a safe project workspace name with no path separators.')
    return base
  }

  async _createProjectImportWorkspace (name, mutationToken) {
    // Let the FilePanel own workspace creation and UI synchronization. The
    // call is data-only and seeds no example files; the project import writes
    // only after the new workspace is selected.
    if (typeof this.call === 'function') {
      await this.call('filePanel', 'createWorkspace', name, false, mutationToken)
      return name
    }
    const provider = this._deps?.workspaceExplorer
    if (!provider || typeof provider.setWorkspace !== 'function') throw new Error('The workspace creator is not ready.')
    await provider.prepareWorkspace?.(name)
    this.assertWorkspaceMutationToken(mutationToken)
    provider.setWorkspace(name)
    return name
  }

  async _writeProjectImportFile (provider, path, content, mutationContext) {
    return new Promise((resolve, reject) => {
      let settled = false
      const finish = (error) => {
        if (settled) return
        settled = true
        error ? reject(error) : resolve(true)
      }
      try {
        const result = provider.set(path, content, finish, mutationContext)
        if (result === false) return finish(new Error(`Could not persist imported file ${path}.`))
        if (result?.catch) result.catch(finish)
      } catch (error) { finish(error) }
    })
  }

  async importProjectBundle (bundle, options = {}) {
    return this._withUserPermission('importProjectBundle', 'import a complete project hand-off', async () => {
      const { prepareTronProjectBundleImport, createTronProjectBundleLayerFiles, validateTronProjectBundleLayerFiles, normalizeTronProjectBundleRestoreOptions } = await loadTronProjectBundleService()
      this._assertNoWorkspaceRewrite('import the project')
      const original = this._normalizeWorkspaceBundleInput(bundle, { project: true })
      const validation = prepareTronProjectBundleImport(original)
      if (!validation.ok) return validation
      const parsed = validation.bundle
      const preview = this._projectBundlePreviews?.get(options.previewId)
      this._projectBundlePreviews?.delete(options.previewId)
      if (!preview || preview.expiresAt < Date.now() || preview.caller !== (this.currentRequest?.from || null) || preview.contentHash !== original.manifest.bundleHash || JSON.stringify(preview.context) !== JSON.stringify(this._getReviewModeState())) {
        throw new Error('The project import preview is missing, expired, or belongs to a different workspace. Preview and confirm the bundle again.')
      }
      if (options.destination && !['new-workspace', 'active'].includes(options.destination)) throw new Error('Choose new-workspace or active as the project import destination.')
      const restoreOptions = normalizeTronProjectBundleRestoreOptions(options)
      const layerPlan = createTronProjectBundleLayerFiles(parsed, options)
      const layerValidation = layerPlan.files && Object.keys(layerPlan.files).length
        ? validateTronProjectBundleLayerFiles(parsed, layerPlan.files)
        : { ok: true, errors: [] }
      if (!layerValidation.ok) return { ...layerValidation, code: 'LAYER_INVALID', message: 'The selected project layers failed integrity validation; no files were written.' }
      const allowedLayerPaths = new Set(preview.layerPaths || [])
      for (const path of layerPlan.paths) if (!allowedLayerPaths.has(path)) throw new Error('The selected project layers were not covered by the import preview. Preview and confirm the bundle again.')

      const sourceItems = Object.entries(parsed.source.files).map(([path, content]) => ({ path, content, kind: 'source' }))
      const layerItems = Object.entries(layerPlan.files).map(([path, content]) => ({ path, content, kind: 'layer' }))
      const conflict = options.conflict || 'fail'
      if (!['fail', 'replace', 'skip'].includes(conflict)) throw new Error('Conflict policy must be fail, replace, or skip.')
      const existing = this._deps?.workspaceExplorer?.getWorkspace?.()
      const createdAt = Date.now()
      let destination = existing || null
      let sourceStates = null
      let layerStates = null
      let sourcePreview = null
      let token = null
      const journal = this._getWorkspaceOperationJournal()
      let journalEntry = null
      let succeeded = false
      const finishDestination = async () => {
        if (options.destination === 'active') return
        try {
          const recovery = await (await import(/* webpackChunkName: "project-import-workspace" */ '../../lib/project-import-workspace')).finish(this, token, existing, succeeded)
          for (const message of recovery?.messages || []) modalDialogCustom.alert(uiMessage('Workspace recovery review'), message)
        } catch (error) { console.error('Project destination recovery could not finish.', error) }
      }
      const allItems = [...sourceItems, ...layerItems]
      const reserveJournal = (items, generation) => journal?.begin({ operation: 'import project bundle', operationCode: 'project-import', workspace: destination, generation, paths: items.map(item => item.path), summary: { fileCount: items.length, sourceFileCount: sourceItems.length, layerFileCount: layerItems.length, bundleHash: parsed.manifest.bundleHash, restoreLayers: restoreOptions, previousWorkspace: existing } })
      if (options.destination === 'active') {
        sourcePreview = this._workspaceBundlePreviews?.get(preview.sourcePreviewId)
        if (!sourcePreview || sourcePreview.expiresAt < Date.now() || sourcePreview.contentHash !== parsed.source.manifest.contentHash) throw new Error('The source import preview is missing or expired. Preview and confirm the project again.')
        sourceStates = sourcePreview.states
        layerStates = preview.layerStates || new Map()
      } else {
        const name = this._projectImportWorkspaceName(options.workspaceName, parsed.manifest.workspaceName)
        if (typeof globalThis.crypto?.randomUUID !== 'function' && !options.workspaceName) throw new Error('Secure project workspace naming is unavailable in this browser.')
        destination = name
        if (!options.workspaceName) destination = `${name}-${globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`
        token = this.beginWorkspaceMutation('import a project bundle')
        try {
          // Check the raw destination, not the current workspace's relative
          // provider. An existing destination has no import side effects to
          // recover, and must never receive a reserved partial-import record.
          const browser = this._deps?.browserExplorer
          const root = this._deps?.workspaceExplorer?.workspacesPath
          if (browser?.exists && root && await browser.exists(`browser/${root}/${destination}`)) {
            throw uiError('A workspace with this name already exists.')
          }
          this.assertWorkspaceMutationToken(token)
          // Reserve recovery before creating/selecting a new destination. A
          // quota failure must not leave a series of empty import workspaces.
          if (allItems.length) journalEntry = reserveJournal(allItems, null)
          // createWorkspace is the exposed FilePanel API and performs its own
          // existence check before creating anything. Calling workspaceExists
          // here fails because that helper is intentionally not exposed over RPC.
          await this._createProjectImportWorkspace(destination, token)
          const provider = this._deps?.workspaceExplorer
          if (!provider || provider.getWorkspace?.() !== destination) throw new Error('The new project workspace was not selected; no project files were written.')
        } catch (error) {
          try {
            if (journalEntry) {
              // A name may collide after the preflight. Only the native
              // creator's before-write proof permits dropping this reservation;
              // unknown/timeout failures still retain possible recovery evidence.
              if (isWorkspaceCreationRejected(error, destination)) journal.clear(journalEntry.id, journalEntry)
              else journal.fail(journalEntry.id, error, { count: 0 })
            }
          } catch (journalError) {}
          await finishDestination()
          this.endWorkspaceMutation(token)
          throw error
        }
      }
      this._workspaceBundlePreviews?.delete(preview.sourcePreviewId)
      if (!token) token = this.beginWorkspaceMutation('import a project bundle')
      const mutationContext = this._captureWorkspaceMutationContext('/')
      try {
        if (!sourceStates || !layerStates) {
          sourceStates = new Map(sourceItems.map(item => [item.path, this._workspaceBundleFileState(item.path)]))
          layerStates = new Map(layerItems.map(item => [item.path, this._workspaceBundleFileState(item.path)]))
        }
        const allStates = new Map([...sourceStates, ...layerStates])
        const conflicts = allItems.filter(item => allStates.get(item.path)?.exists).map(item => item.path)
        if (conflict === 'fail' && conflicts.length) {
          return { ok: false, errors: [`Import has ${conflicts.length} conflicting file(s); choose replace or skip explicitly.`], conflicts, additions: allItems.filter(item => !conflicts.includes(item.path)).map(item => item.path), replacements: conflicts, selected: [] }
        }
        const layerConflicts = layerItems.filter(item => allStates.get(item.path)?.exists)
        const skipLayer = conflict === 'skip' && layerConflicts.length > 0
        // Layer files form one integrity unit.  Skip the complete set when
        // any member already exists; never leave a new manifest beside an old
        // metadata or artifact member.
        const selectedItems = allItems.filter(item => {
          if (item.kind === 'layer' && skipLayer) return false
          return conflict !== 'skip' || !allStates.get(item.path)?.exists
        })
        if (!selectedItems.length) {
          return { ok: true, written: [], skipped: allItems.map(item => item.path), artifacts: Object.keys(parsed.artifacts || {}).length, components: Object.entries(parsed.components || {}).filter(([, value]) => value != null).map(([key]) => key), persistedLayers: { ...restoreOptions, skipped: skipLayer, paths: [] }, message: 'Nothing to import.' }
        }
        const selectedStates = new Map(selectedItems.map(item => [item.path, allStates.get(item.path)]))
        if (!journalEntry) journalEntry = reserveJournal(selectedItems, mutationContext?.generation)
        const applied = await this._applyProjectBundleItems(selectedItems, { mutationContext, token, journalEntry, expectedStates: selectedStates })
        if (applied.ok) {
          try {
            if (journalEntry && journal.complete(journalEntry.id, { count: applied.written.length }) === false) throw new Error('The project import journal checkpoint could not be persisted.')
          } catch (error) {
            const rolledBack = await this._rollbackProjectBundleItems({ items: selectedItems, states: applied.states, mutationContext, token, journalEntry, createdDirs: applied.createdDirs, written: applied.written, error })
            try { if (journalEntry) journal.fail(journalEntry.id, error, { count: rolledBack.written.length, rollbackErrors: rolledBack.rollbackErrors }) } catch (journalError) {}
            return markImportFailureResult({ ok: false, code: rolledBack.code, storageFull: rolledBack.storageFull, workspace: destination, written: rolledBack.written, affected: rolledBack.affected, rolledBack: rolledBack.rolledBack, rollbackErrors: rolledBack.rollbackErrors, error: error.message || String(error), message: rolledBack.rollbackErrors.length ? 'Project import journal failed and some paths could not be safely rolled back; inspect the recovery journal.' : 'Project import journal failed; all accepted source and layer changes were rolled back.' }, uiMessage(rolledBack.rollbackErrors.length ? 'Project import journal failed and some paths could not be safely rolled back; inspect the recovery journal.' : 'Project import journal failed; all accepted source and layer changes were rolled back.'))
          }
          succeeded = true
          const persisted = skipLayer ? [] : layerItems.filter(item => applied.written.includes(item.path)).map(item => item.path)
          return {
            ok: true,
            workspace: destination,
            previousWorkspace: existing || null,
            written: applied.written,
            skipped: allItems.filter(item => !applied.written.includes(item.path)).map(item => item.path),
            artifacts: Object.keys(parsed.artifacts || {}).length,
            components: Object.entries(parsed.components || {}).filter(([, value]) => value != null).map(([key]) => key),
            persistedLayers: { ...restoreOptions, skipped: skipLayer, paths: persisted },
            message: persisted.length ? `Imported ${applied.written.filter(path => !persisted.includes(path)).length} source file(s) and persisted ${persisted.length} safe project layer file(s). No scripts, installs, snapshots, or transactions were executed.` : `Imported ${applied.written.length} source file(s). Generated artifacts and optional components remain data-only until explicitly restored.`,
            createdAt
          }
        }
        try { if (journalEntry) journal.fail(journalEntry.id, applied.cause || new Error(applied.error), { count: applied.written.length, rollbackErrors: applied.rollbackErrors }) } catch (journalError) {}
        return markImportFailureResult({
          ok: false,
          code: applied.code,
          storageFull: applied.storageFull,
          workspace: destination,
          written: applied.written,
          affected: applied.affected,
          rolledBack: applied.rolledBack,
          rollbackErrors: applied.rollbackErrors,
          error: applied.error,
          message: applied.rollbackErrors?.length ? 'Project import stopped and some paths could not be safely rolled back; inspect the recovery journal before retrying.' : 'Project import failed; all accepted source and layer changes were rolled back.'
        }, uiMessage(applied.rollbackErrors?.length ? 'Project import stopped and some paths could not be safely rolled back; inspect the recovery journal before retrying.' : 'Project import failed; all accepted source and layer changes were rolled back.'))
      } catch (error) {
        try { if (journalEntry) journal.fail(journalEntry.id, error, { count: 0 }) } catch (journalError) {}
        throw error
      } finally {
        await finishDestination()
        this.endWorkspaceMutation(token)
      }
    })
  }

  _normalizeWorkspaceBundleInput (bundle, { project = false } = {}) {
    if (typeof bundle === 'string') {
      const max = project ? 64 * 1024 * 1024 : 16 * 1024 * 1024
      if (bundle.length > max) throw new Error(`${project ? 'Project' : 'Workspace'} bundle JSON is too large.`)
      try { return JSON.parse(bundle) } catch (error) { throw new Error('Workspace bundle is not valid JSON.') }
    }
    return bundle
  }

  _workspaceBundleFileState (path) {
    path = this.limitPluginScope(path)
    const provider = this.fileProviderOf(path)
    if (this.mode !== 'browser' || provider !== this._deps.workspaceExplorer || typeof provider?.setIfUnchanged !== 'function') throw uiError('Safe bundle imports require a browser workspace.')
    const fs = window.remixFileSystem
    const diskPath = provider.removePrefix(path)
    const exists = fs.existsSync(diskPath)
    if (exists && !fs.statSync(diskPath).isFile()) throw uiError('Import target is not a file: {path}', { path })
    const saved = exists ? String(fs.readFileSync(diskPath, 'utf8')) : null
    const content = this.openedFiles?.[path] ? this.editor.get?.(path) : undefined
    return { exists, saved, buffer: typeof content === 'string' ? content : null }
  }

  async _applyWorkspaceBundleFile (path, content, expected, mutationContext, restoredBuffer = content, assertActive = () => {}) {
    await requireUserPermission(this, 'writeFile', `modify ${path}`)
    // Native AI Stop can arrive while permission is resolving. Keep this
    // internal guard in the same stack as the compare-and-set mirror write.
    assertActive()
    this._assertNoWorkspaceRewrite('import files')
    const state = this._workspaceBundleFileState(path)
    if (JSON.stringify(state) !== JSON.stringify(expected)) throw uiError('Import target changed after preview: {path}. Start the import again.', { path })
    const provider = this.fileProviderOf(path)
    let changed = false
    let callbackCalled = false
    try {
      let resolveCallback
      let rejectCallback
      const callbackResult = new Promise((resolve, reject) => { resolveCallback = resolve; rejectCallback = reject })
      callbackResult.catch(() => {})
      const accepted = provider.setIfUnchanged(path, content, { exists: expected.exists, content: expected.saved }, error => {
        callbackCalled = true
        if (error) rejectCallback(error)
        else resolveCallback(true)
      }, mutationContext)
      changed = accepted !== false
      if (accepted === false && !callbackCalled) throw new Error(`Could not persist imported file ${path}.`)
      // The mirror write is synchronous; do not overwrite edits made while
      // IndexedDB is flushing. An unsaved pre-import buffer is restored as
      // an unsaved buffer, not silently saved over its prior disk baseline.
      if (changed && expected.buffer !== null) {
        if (this.editor.get?.(path) !== expected.buffer) throw new Error(`The editor changed while importing ${path}; the later edit was preserved.`)
        this.editor.setText(restoredBuffer, path)
      }
      if (accepted?.catch) await accepted
      if (callbackCalled) await callbackResult
    } catch (error) { error.fileWritten = changed; throw error }
    const persisted = this._workspaceBundleFileState(path)
    if (!persisted.exists || persisted.saved !== content || (expected.buffer !== null && persisted.buffer !== restoredBuffer)) {
      const error = uiError('Imported file {path} failed the durable read-back check.', { path })
      error.fileWritten = changed
      throw error
    }
    this.emit('fileSaved', path)
    return true
  }

  _loadWorkspaceBundleValidation () {
    return import(/* webpackChunkName: "workspace-bundle-validation" */ '../../../../../libs/remix-code-reader/src/services/tron-workspace-bundle.js').catch(() => {
      throw uiError('Workspace hand-off tools could not be loaded. Check your connection and try again.')
    })
  }

  async previewWorkspaceBundle (bundle, options = {}) {
    return this._withUserPermission('previewWorkspaceBundle', 'preview a workspace hand-off', async () => {
      const parsed = this._normalizeWorkspaceBundleInput(bundle)
      const context = this._getReviewModeState()
      const caller = this.currentRequest?.from || null
      const { previewWorkspaceBundleImport } = await this._loadWorkspaceBundleValidation()
      if (JSON.stringify(this._getReviewModeState()) !== JSON.stringify(context) || (this.currentRequest?.from || null) !== caller) throw uiError('The workspace changed while preparing the import preview.')
      // Validate incoming paths before touching the destination. Preview is
      // not an export: unrelated files and deep folders must not impose the
      // export limits on this bounded set of incoming files.
      const preview = previewWorkspaceBundleImport([], parsed, options)
      if (!preview.ok) return preview
      const states = new Map(preview.files.map(item => [item.targetPath, this._workspaceBundleFileState(item.targetPath)]))
      if (JSON.stringify(this._getReviewModeState()) !== JSON.stringify(context)) throw uiError('The workspace changed while preparing the import preview.')
      preview.files = preview.files.map(item => ({ ...item, conflict: states.get(item.targetPath).exists }))
      preview.additions = preview.files.filter(item => !item.conflict).map(item => item.targetPath)
      preview.replacements = preview.files.filter(item => item.conflict).map(item => item.targetPath)
      preview.conflicts = [...preview.replacements]
      preview.summary = { fileCount: preview.files.length, additions: preview.additions.length, replacements: preview.replacements.length }
      const id = globalThis.crypto.randomUUID()
      this._workspaceBundlePreviews = this._workspaceBundlePreviews || new Map()
      while (this._workspaceBundlePreviews.size >= 8) this._workspaceBundlePreviews.delete(this._workspaceBundlePreviews.keys().next().value)
      this._workspaceBundlePreviews.set(id, { context, states, contentHash: parsed.manifest.contentHash, targetPrefix: options.targetPrefix || '', caller, expiresAt: Date.now() + 120000 })
      return { ...preview, previewId: id, expiresInSeconds: 120 }
    })
  }

  async importWorkspaceBundle (bundle, options = {}) {
    return this._withUserPermission('importWorkspaceBundle', 'import a workspace hand-off', async () => {
      const { selectWorkspaceBundleFiles } = await this._loadWorkspaceBundleValidation()
      this._assertNoWorkspaceRewrite('import the workspace')
      const parsed = this._normalizeWorkspaceBundleInput(bundle)
      const preview = this._workspaceBundlePreviews?.get(options.previewId)
      this._workspaceBundlePreviews?.delete(options.previewId)
      if (!preview || preview.expiresAt < Date.now() || preview.caller !== (this.currentRequest?.from || null) || preview.contentHash !== parsed?.manifest?.contentHash || preview.targetPrefix !== (options.targetPrefix || '') || JSON.stringify(preview.context) !== JSON.stringify(this._getReviewModeState())) {
        throw new Error('The import preview is missing, expired, or belongs to a different workspace. Preview and confirm the bundle again.')
      }
      const selected = selectWorkspaceBundleFiles(parsed, [...preview.states].filter(([, state]) => state.exists).map(([path]) => path), { targetPrefix: options.targetPrefix, conflict: options.conflict || 'fail' })
      if (!selected.ok) return selected
      if (!selected.selected.length) return { ...selected, ok: true, written: [], message: 'Nothing to import.' }
      // Validate every selected baseline before any directory/file mutation.
      for (const item of selected.selected) {
        if (JSON.stringify(this._workspaceBundleFileState(item.targetPath)) !== JSON.stringify(preview.states.get(item.targetPath))) throw uiError('Import target changed after preview: {path}. No files were imported.', { path: item.targetPath })
        // A missing child can still be blocked by an existing parent file.
        // Check after confirmation, in the actual destination workspace;
        // project previews may instead target a fresh workspace later.
        const provider = this.fileProviderOf(item.targetPath)
        let parent = filePath.dirname(item.targetPath)
        while (parent !== '.' && parent !== '/') {
          const diskPath = provider.removePrefix(parent)
          if (window.remixFileSystem.existsSync(diskPath) && !window.remixFileSystem.statSync(diskPath).isDirectory()) {
            throw uiError('Cannot import because "{path}" is a file, not a folder. Rename it or choose another workspace. No files were changed.', { path: parent })
          }
          parent = filePath.dirname(parent)
        }
      }
      const token = this.beginWorkspaceMutation('import a workspace bundle')
      const mutationContext = this._captureWorkspaceMutationContext('/')
      const journal = this._getWorkspaceOperationJournal()
      let journalEntry = null
      try {
        journalEntry = journal?.begin({ operation: 'import workspace bundle', operationCode: 'workspace-import', workspace: mutationContext?.workspace, generation: mutationContext?.generation, paths: selected.selected.map((item) => item.targetPath), summary: { fileCount: selected.selected.length, contentHash: parsed.manifest.contentHash } })
      } catch (error) {
        this.endWorkspaceMutation(token)
        throw error
      }
      const createdDirs = []
      const written = []
      const contentByPath = new Map(selected.selected.map(item => [item.targetPath, item.content]))
      try {
        const dirs = new Set()
        for (const item of selected.selected) {
          const parts = item.targetPath.split('/')
          parts.pop()
          for (let i = 1; i <= parts.length; i++) dirs.add(parts.slice(0, i).join('/'))
        }
        for (const dir of [...dirs].sort((a, b) => a.split('/').length - b.split('/').length)) {
          if (!await this._exists(dir)) {
            this.assertWorkspaceMutationToken(token)
            createdDirs.push(dir)
            await this._mkdir(dir, mutationContext)
          }
        }
        if (journalEntry) journal.record(journalEntry.id, 'staging', { count: createdDirs.length })
        for (const item of selected.selected) {
          this.assertWorkspaceMutationToken(token)
          if (journalEntry) journal.record(journalEntry.id, 'writing', { path: item.targetPath, count: written.length + 1 })
          try { await this._applyWorkspaceBundleFile(item.targetPath, item.content, preview.states.get(item.targetPath), mutationContext) } catch (error) {
            if (error.fileWritten) written.push(item.targetPath)
            throw error
          }
          written.push(item.targetPath)
        }
        if (journalEntry) journal.complete(journalEntry.id, { count: written.length })
        return { ...selected, ok: true, written, createdDirs, message: `Imported ${written.length} file(s) into the active workspace.` }
      } catch (error) {
        const rollbackErrors = []
        const rolledBack = []
        for (const path of written.slice().reverse()) {
          try {
            this.assertWorkspaceMutationToken(token)
            const before = preview.states.get(path)
            const expected = { exists: true, saved: contentByPath.get(path), buffer: before.buffer === null ? null : contentByPath.get(path) }
            if (before.exists) await this._applyWorkspaceBundleFile(path, before.saved, expected, mutationContext, before.buffer)
            else {
              // The comparison and the single-file removal happen in one JS
              // stack. Never recursively remove a path a user changed later.
              if (JSON.stringify(this._workspaceBundleFileState(path)) !== JSON.stringify(expected)) throw new Error('A later edit was preserved during rollback.')
              if (await this.fileProviderOf(path).remove(path, mutationContext) === false) throw new Error('Rollback removal was not persisted.')
            }
            rolledBack.push(path)
          } catch (rollbackError) { rollbackErrors.push(path) }
        }
        for (const dir of createdDirs.slice().reverse()) {
          try {
            this.assertWorkspaceMutationToken(token)
            const provider = this.fileProviderOf(dir)
            const fs = window.remixFileSystem
            const diskPath = provider.removePrefix(dir)
            if (!fs.existsSync(diskPath)) continue
            if (!fs.statSync(diskPath).isDirectory() || fs.readdirSync(diskPath).length) throw new Error('Preserved a nonempty directory during rollback.')
            if (await provider.remove(dir, mutationContext) === false) throw new Error('Directory rollback was not persisted.')
          } catch (rollbackError) { rollbackErrors.push(dir) }
        }
        const remaining = written.filter(path => !rolledBack.includes(path))
        let journalError
        let storageFull = error?.code === 'WORKSPACE_JOURNAL_QUOTA'
        try { if (journalEntry) journal.fail(journalEntry.id, error, { count: written.length, rollbackErrors }) } catch (failure) { journalError = failure.message || String(failure); storageFull ||= failure?.code === 'WORKSPACE_JOURNAL_QUOTA' }
        return markImportFailureResult({ ...selected, ok: false, code: rollbackErrors.length ? 'IMPORT_PARTIAL' : 'IMPORT_ROLLED_BACK', storageFull, written: remaining, affected: written, rolledBack, rollbackErrors, error: error.message || String(error), ...(journalError ? { journalError } : {}), message: rollbackErrors.length ? `Workspace import stopped. ${rollbackErrors.length} path(s) could not be safely rolled back; later edits were preserved. Inspect the recovery details before retrying.` : 'Workspace import failed; all accepted file changes were rolled back.' }, uiMessage(rollbackErrors.length ? 'Workspace import stopped. {count} path(s) could not be safely rolled back; later edits were preserved. Inspect the recovery details before retrying.' : 'Workspace import failed; all accepted file changes were rolled back.', { count: rollbackErrors.length }))
      } finally { this.endWorkspaceMutation(token) }
    })
  }

  assertWorkspaceMutationAllowed (action = 'change workspaces') {
    this._assertNoWorkspaceRewrite(action)
    return true
  }

  beginWorkspaceMutation (action = 'change workspaces', source = null) {
    if (action !== 'switch workspaces') this._assertNoWorkspaceRewrite(action)
    else if (this._workspaceRewriteLock) throw new Error('Cannot switch workspaces during a Git workspace update.')
    if (this._workspaceMutationOwner !== null) throw new Error('Another workspace change is already in progress.')
    const token = ++this._workspaceMutationSequence
    this._workspaceMutationOwner = token
    this._workspaceMutationAction = action
    this._workspaceMutationSource = source
    return token
  }

  // Native copy controller only: it writes a fresh, separately scoped browser
  // workspace, never the reviewed source. This lease cannot authorize normal
  // FileManager/provider writes to the source and is not a plugin API.
  beginReviewedWorkspaceCopy () {
    if (this.mode !== 'browser' || !this._reviewMode) throw new Error('Select a browser workspace in Review mode before copying.')
    if (this._workspaceRewriteLock || this._workspaceMutationOwner != null) throw new Error('Another workspace operation is in progress.')
    const token = ++this._workspaceMutationSequence
    this._workspaceMutationOwner = token
    this._workspaceMutationAction = 'copy reviewed workspace'
    this._workspaceMutationSource = null
    return token
  }

  assertReviewedWorkspaceCopy (token, expected) {
    const current = this._deps.workspaceExplorer.captureMutationContext()
    if (this._workspaceMutationOwner !== token || this._workspaceMutationAction !== 'copy reviewed workspace' || this._workspaceRewriteLock || !this._reviewMode || this.mode !== 'browser' || current.workspace !== expected.workspace || current.generation !== expected.generation) {
      throw new Error('The review workspace changed; the copy was stopped without modifying the source.')
    }
  }

  async _applyProjectBundleItems (items, { mutationContext, token, journalEntry, expectedStates } = {}) {
    const storage = await loadTronProjectBundleLayerStorage()
    this.assertWorkspaceMutationToken(token)
    return storage.applyItems(this, items, { mutationContext, token, journalEntry, expectedStates })
  }

  async _rollbackProjectBundleItems ({ items, states, mutationContext, token, journalEntry, createdDirs = [], written = [], error } = {}) {
    return (await loadTronProjectBundleLayerStorage()).rollback(this, { items, states, mutationContext, token, journalEntry, createdDirs, written, error })
  }

  assertWorkspaceMutationToken (token) {
    if (this._workspaceMutationAction !== 'switch workspaces') this._assertNoWorkspaceRewrite('change workspaces')
    else if (this._workspaceRewriteLock) throw new Error('Cannot switch workspaces during a Git workspace update.')
    if (this._workspaceMutationOwner !== token) throw new Error('The workspace change is no longer active.')
    return true
  }

  endWorkspaceMutation (token) {
    if (this._workspaceMutationOwner !== token) return false
    this._workspaceMutationOwner = null
    this._workspaceMutationAction = null
    this._workspaceMutationSource = null
    return true
  }

  _assertWorkspaceWriteProvider (provider, context) {
    if (context?.workspace === undefined) return
    const current = provider === this._deps.workspaceExplorer && provider.captureMutationContext()
    if (!current || current.workspace !== context.workspace || current.generation !== context.generation) {
      throw new Error('The workspace changed after the operation started.')
    }
  }

  _captureWorkspaceMutationContext (path) {
    try {
      const provider = this.fileProviderOf(path || '/')
      return provider && typeof provider.captureMutationContext === 'function'
        ? provider.captureMutationContext()
        : undefined
    } catch (error) { return undefined }
  }

  captureWorkspaceMutationContext (path = '/') {
    return this._withUserPermission('captureWorkspaceMutationContext', `bind ${path} to the active workspace`, () => {
      path = this.limitPluginScope(path)
      const context = this._captureWorkspaceMutationContext(path)
      if (!context) throw new Error('The active workspace could not be bound to this file operation.')
      return context
    })
  }

  // Equality metadata only, not a capability or permission to write a file.
  captureFileDisclosureContext (path) {
    return this._withUserPermission('captureFileDisclosureContext', `bind ${path} to a file review`, () => {
      path = this.limitPluginScope(path)
      const provider = this.fileProviderOf(path)
      const scope = provider.captureMutationContext?.()
      this._fileDisclosureSession ||= ++fileDisclosureSequence
      this._fileDisclosureIds ||= new WeakMap()
      if (!this._fileDisclosureIds.has(provider)) this._fileDisclosureIds.set(provider, this._fileDisclosureIdsSequence = (this._fileDisclosureIdsSequence || 0) + 1)
      return JSON.stringify([this._fileDisclosureSession, path, this._fileReadEpoch, this._fileDisclosureIds.get(provider), provider._connectionEpoch, scope, this.currentFile()])
    })
  }

  limitPluginScope (path) {
    if (typeof path !== 'string') throw new TypeError('File paths must be strings')
    // `browser` is the BrowserFS provider namespace, not a plugin-visible
    // directory. Only the complete `browser/` prefix may be translated to a
    // workspace-relative path; otherwise `browser` exposes the root (and
    // `browserfoo` could be routed to the provider by prefix matching).
    const isBrowserNamespace = path === 'browser' || path === '/browser' ||
      (path.startsWith('browser') && !path.startsWith('browser/')) ||
      (path.startsWith('/browser') && !path.startsWith('/browser/'))
    if (this.currentRequest && isBrowserNamespace) {
      throw new Error('Browser provider root paths are not available to plugins.')
    }
    return path.replace(/^\/browser\//, '').replace(/^browser\//, '') // forbids plugin to access the root filesystem
  }

  /**
   * Emit error if path doesn't exist
   * @param {string} path path of the file/directory
   * @param {string} message message to display if path doesn't exist.
   */
  async _handleExists (path, message) {
    const exists = await this._exists(path)

    if (!exists) {
      throw createError({ code: 'ENOENT', message })
    }
  }

  /**
   * Emit error if path is not a file
   * @param {string} path path of the file/directory
   * @param {string} message message to display if path is not a file.
   */
  async _handleIsFile (path, message) {
    const isFile = await this.isFile(path)

    if (!isFile) {
      throw createError({ code: 'EISDIR', message })
    }
  }

  /**
   * Emit error if path is not a directory
   * @param {string} path path of the file/directory
   * @param {string} message message to display if path is not a directory.
   */
  async _handleIsDir (path, message) {
    const isDir = await this.isDirectory(path)

    if (!isDir) {
      throw createError({ code: 'ENOTDIR', message })
    }
  }

  /** The current opened file */
  file () {
    return this._withUserPermission('file', 'get the current file', () => this._currentFileOrThrow())
  }

  getCurrentFile () {
    return this._withUserPermission('getCurrentFile', 'get the current file', () => this._currentFileOrThrow())
  }

  _currentFileOrThrow () {
    const file = this.currentFile()
    if (!file) throw createError({ code: 'ENOENT', message: 'No file selected' })
    return file
  }

  /**
   * Verify if the path exists (directory or file)
   * @param {string} path path of the directory or file
   * @returns {boolean} true if the path exists
   */
  exists (path) {
    try {
      path = this.limitPluginScope(path)
      return this._withUserPermission('exists', `check whether ${path} exists`, () => this._exists(path))
    } catch (e) {
      throw new Error(e)
    }
  }

  _exists (path) {
    const provider = this.fileProviderOf(path)
    return provider.exists(path)
  }

  /*
  * refresh the file explorer
  */
  refresh (changedPaths = []) {
    return this._withUserPermission('refresh', 'refresh the file explorer', () => this._refresh(changedPaths))
  }

  _refresh (changedPaths = []) {
    const provider = this.fileProviderOf('/')
    // emit folderAdded so that File Explorer reloads the file tree
    provider.event.emit('folderAdded', '/')
    // A root-only refresh merges the existing nested tree and can leave an
    // expanded folder stale after raw Git restores/removes a file. Treat each
    // affected filepath as a folder-change hint: the explorer refresh handler
    // intentionally reloads its parent directory.
    // The root event above already refreshes root-level files.
    const hintedParents = new Set(['/'])
    for (const filepath of Array.isArray(changedPaths) ? changedPaths : []) {
      if (!filepath) continue
      const hint = String(filepath).replace(/^\/+|\/+$/g, '')
      const separator = hint.lastIndexOf('/')
      const parent = separator < 0 ? '/' : hint.slice(0, separator)
      // folderAdded derives the directory to reload from the hint's parent.
      // One representative child per parent is enough; emitting every tracked
      // file during checkout can otherwise enqueue thousands of identical tree
      // reloads for a large repository.
      if (!hintedParents.has(parent)) {
        hintedParents.add(parent)
        provider.event.emit('folderAdded', hint)
      }
    }
  }

  /**
   * Verify if the path provided is a file
   * @param {string} path path of the directory or file
   * @returns {boolean} true if path is a file.
   */
  isFile (path) {
    const provider = this.fileProviderOf(path)
    const result = provider.isFile(path)

    return result
  }

  /**
   * Verify if the path provided is a directory
   * @param {string} path path of the directory
   * @returns {boolean} true if path is a directory.
   */
  async isDirectory (path) {
    const provider = this.fileProviderOf(path)
    const result = await provider.isDirectory(path)

    return result
  }

  /**
   * Open the content of the file in the context (eg: Editor)
   * @param {string} path path of the file
   * @returns {void}
   */
  async open (path, options) {
    try {
      path = this.limitPluginScope(path)
      await requireUserPermission(this, 'open', `open ${path}`)
      return this._open(path, options)
    } catch (e) {
      throw new Error(e)
    }
  }

  async switchFile (path) {
    try {
      path = this.limitPluginScope(path)
      await requireUserPermission(this, 'switchFile', `open ${path}`)
      return this._open(path)
    } catch (e) {
      throw new Error(e)
    }
  }

  async _open (path, options) {
    const provider = this.fileProviderOf(path)
    // Removing a plugin tab can reselect the editor that is already visible.
    // After a daemon disconnect keep that unsaved buffer accessible; do not
    // issue a fresh disk read (or claim another, unopened local file exists).
    if (provider?.type === 'localhost' && !provider.isConnected() && this.currentFile() === path && this.editor.current() === path) return true
    await this._handleExists(path, `Cannot open file ${path}`)
    await this._handleIsFile(path, `Cannot open file ${path}`)
    return this.openFile(path, undefined, options)
  }

  /**
   * Set the content of a specific file
   * @param {string} path path of the file
   * @param {string} data content to write on the file
   * @returns {void}
   */
  async writeFile (path, data, mutationContext) {
    let writeContext = mutationContext
    this._assertNoWorkspaceRewrite('write files')
    try {
      path = this.limitPluginScope(path)
      if (writeContext === undefined) writeContext = this._captureWorkspaceMutationContext(path)
      await requireUserPermission(this, 'writeFile', `modify ${path}`)
      return this._writeFile(path, data, writeContext)
    } catch (e) {
      throw new Error(e)
    }
  }

  // Internal Search/formatter API, deliberately not exposed as a plugin method.
  // A read followed by writeFile is not atomic: permission/storage awaits can
  // admit another edit. Compare the saved bytes at the provider's synchronous
  // CAS boundary, and also protect the active, possibly unsaved Ace buffer.
  async _writeFileIfUnchanged (path, content, expectedContent, mutationContext, expectedSavedContent = expectedContent) {
    this._assertNoWorkspaceRewrite('write files')
    path = this.limitPluginScope(path)
    const provider = this.fileProviderOf(path)
    const context = mutationContext === undefined ? this._captureWorkspaceMutationContext(path) : mutationContext
    const localFormat = provider?.type === 'localhost' && context?.type === 'local-format'
    const writeIfUnchanged = localFormat ? provider.setFormattedIfUnchanged : provider?.setIfUnchanged
    await requireUserPermission(this, 'writeFile', `modify ${path}`)
    this._assertNoWorkspaceRewrite('write files')
    if (!provider || provider !== this.fileProviderOf(path) || typeof writeIfUnchanged !== 'function') {
      const error = new Error('Safe replacement is unavailable for this file provider.')
      error.code = 'REPLACE_PROVIDER_UNSUPPORTED'
      throw error
    }
    let savedContent = expectedContent
    if (expectedSavedContent !== expectedContent) {
      // Formatting may start from an unsaved buffer. Accept either its saved
      // baseline or an autosave of that exact buffer, never a third version.
      // The final provider CAS still checks these bytes after all awaits.
      savedContent = await new Promise((resolve, reject) => provider.get(path, (error, value) => error ? reject(error) : resolve(value)))
    }
    const editorContent = () => this.currentFile() === path
      ? this.editor.currentContent()
      : (typeof this.editor.get === 'function' ? this.editor.get(path) : undefined)
    const buffer = editorContent()
    this._assertNoWorkspaceRewrite('write files')
    if (provider !== this.fileProviderOf(path) || typeof expectedContent !== 'string' || typeof savedContent !== 'string' ||
      (savedContent !== expectedContent && savedContent !== expectedSavedContent) ||
      (typeof buffer === 'string' && buffer !== expectedContent)) {
      const error = new Error('The file changed after the replacement was previewed.')
      error.code = 'AI_FILE_CHANGED'
      throw error
    }
    let written = false
    try {
      await new Promise((resolve, reject) => {
        const accepted = writeIfUnchanged.call(provider, path, content, { exists: true, content: savedContent }, (error) => {
          if (error) { written = written || error.fileWritten === true; reject(error) } else {
            if (localFormat) {
              written = true
              if (this.fileProviderOf(path) === provider && editorContent() === expectedContent) this.editor.setText(content, path)
              else if (this.fileProviderOf(path) !== provider || (typeof editorContent() === 'string' && editorContent() !== content)) {
                const changed = new Error('The file changed while formatting was being saved. Your editor changes were kept.')
                changed.code = 'AI_FILE_CHANGED'
                reject(changed)
                return
              }
            }
            resolve(true)
          }
        }, context)
        if (!localFormat) written = accepted !== false
        // Workspace authorization wraps the provider's durability Promise.
        // Observe that wrapper too, even though the callback settles this API.
        if (accepted && typeof accepted.catch === 'function') accepted.catch(reject)
        // The mirror is already changed here. Update Ace in the same stack,
        // not after the durability callback, which could erase a later edit.
        if (!localFormat && written && this.fileProviderOf(path) === provider && editorContent() === expectedContent) this.editor.setText(content, path)
      })
    } catch (error) {
      // A durability failure may follow an accepted in-memory write. Search
      // must still journal that file rather than claiming nothing changed.
      const failure = error instanceof Error ? error : new Error(String(error))
      failure.fileWritten = written
      throw failure
    }
    this.emit('fileSaved', path)
    return true
  }

  async setFile (path, data, mutationContext) {
    let writeContext = mutationContext
    this._assertNoWorkspaceRewrite('write files')
    try {
      path = this.limitPluginScope(path)
      if (writeContext === undefined) writeContext = this._captureWorkspaceMutationContext(path)
      await requireUserPermission(this, 'setFile', `modify ${path}`)
      return this._writeFile(path, data, writeContext)
    } catch (e) {
      throw new Error(e)
    }
  }

  async _writeFile (path, data, mutationContext) {
    const writeContext = mutationContext === undefined ? this._captureWorkspaceMutationContext(path) : mutationContext
    if (await this._exists(path)) {
      await this._handleIsFile(path, `Cannot write file ${path}`)
      return await this.setFileContent(path, data, writeContext)
    }
    const ret = await this.setFileContent(path, data, writeContext)
    this.emit('fileAdded', path)
    return ret
  }

  /**
   * Return the content of a specific file
   * @param {string} path path of the file
   * @returns {string} content of the file
   */
  async readFile (path) {
    try {
      path = this.limitPluginScope(path)
      await requireUserPermission(this, 'readFile', `read ${path}`)
      return this._readFile(path)
    } catch (e) {
      throw new Error(e)
    }
  }

  async getFile (path) {
    try {
      path = this.limitPluginScope(path)
      await requireUserPermission(this, 'getFile', `read ${path}`)
      return this._readFile(path)
    } catch (e) {
      throw new Error(e)
    }
  }

  async _readFile (path) {
    await this._handleExists(path, `Cannot read file ${path}`)
    await this._handleIsFile(path, `Cannot read file ${path}`)
    return this.getFileContent(path)
  }

  /**
   * Upsert a file with the content of the source file
   * @param {string} src path of the source file
   * @param {string} dest path of the destrination file
   * @returns {void}
   */
  async copyFile (src, dest, customName, mutationContext) {
    let writeContext = mutationContext
    this._assertNoWorkspaceRewrite('copy files')
    try {
      src = this.limitPluginScope(src)
      dest = this.limitPluginScope(dest)
      if (writeContext === undefined) writeContext = this._captureWorkspaceMutationContext(dest)
      await requireUserPermission(this, 'copyFile', `copy ${src} into ${dest}`)
      await this._saveActiveCopySource(src, false)
      return this._copyFile(src, dest, customName, writeContext)
    } catch (e) {
      throw new Error(e)
    }
  }

  async _copyFile (src, dest, customName, mutationContext) {
    await this._handleExists(src, `Cannot copy from ${src}. Path does not exist.`)
    await this._handleIsFile(src, `Cannot copy from ${src}. Path is not a file.`)
    await this._handleExists(dest, `Cannot paste content into ${dest}. Path does not exist.`)
    await this._handleIsDir(dest, `Cannot paste content into ${dest}. Path is not directory.`)
    const content = await this._readFile(src)
    let copiedFilePath = dest + (customName ? '/' + customName : '/' + `Copy_${helper.extractNameFromKey(src)}`)
    copiedFilePath = await helper.createNonClashingNameAsync(copiedFilePath, this._permissionlessFileLookup())

    await this._writeFile(copiedFilePath, content, mutationContext)
  }

  /**
   * Upsert a directory with the content of the source directory
   * @param {string} src path of the source dir
   * @param {string} dest path of the destination dir
   * @returns {void}
   */
  async copyDir (src, dest, mutationContext) {
    let writeContext = mutationContext
    this._assertNoWorkspaceRewrite('copy folders')
    try {
      src = this.limitPluginScope(src)
      dest = this.limitPluginScope(dest)
      if (writeContext === undefined) writeContext = this._captureWorkspaceMutationContext(dest)
      await requireUserPermission(this, 'copyDir', `copy directory ${src} into ${dest}`)
      await this._saveActiveCopySource(src, true)
      return this._copyDir(src, dest, writeContext)
    } catch (e) {
      throw new Error(e)
    }
  }

  async _saveActiveCopySource (src, isDirectory) {
    const currentFile = this._deps.config.get('currentFile')
    if (!currentFile || !this.editor.current()) return

    const normalize = (value) => String(value).replace(/^\/+/, '').replace(/\/+$/, '')
    const sourcePath = normalize(src)
    const currentPath = normalize(currentFile)
    const containsCurrentFile = isDirectory
      ? currentPath === sourcePath || currentPath.startsWith(sourcePath + '/')
      : currentPath === sourcePath

    // Copy reads provider bytes, not the live editor buffer. Flush the active
    // source through the durable save barrier first so an immediate copy can
    // never reproduce an older or empty on-disk version.
    if (containsCurrentFile) {
      const content = this.editor.get(currentFile)
      await this._saveCurrentFileChecked()
      return { path: currentFile, content }
    }
  }

  async _copyDir (src, dest, mutationContext) {
    this._assertCopyDestination(src, dest)
    await this._handleExists(src, `Cannot copy from ${src}. Path does not exist.`)
    await this._handleIsDir(src, `Cannot copy from ${src}. Path is not a directory.`)
    await this._handleExists(dest, `Cannot paste content into ${dest}. Path does not exist.`)
    await this._handleIsDir(dest, `Cannot paste content into ${dest}. Path is not directory.`)
    return this._inDepthCopy(src, dest, 0, mutationContext)
  }

  async inDepthCopy (src, dest, count = 0, mutationContext) {
    this._assertCopyDestination(src, dest)
    return this._inDepthCopy(src, dest, count, mutationContext)
  }

  _assertCopyDestination (src, dest) {
    const normalize = value => filePath.normalize('/' + this.limitPluginScope(value)).replace(/\/$/, '')
    const source = normalize(src)
    const target = normalize(dest)
    if (target === source || target.startsWith(source + '/')) {
      throw new Error('Cannot copy a folder into itself or one of its subfolders.')
    }
  }

  async _inDepthCopy (src, dest, count = 0, mutationContext) {
    const content = await this._readdir(src)
    let copiedFolderPath = count === 0 ? dest + '/' + `Copy_${helper.extractNameFromKey(src)}` : dest + '/' + helper.extractNameFromKey(src)
    copiedFolderPath = await helper.createNonClashingDirNameAsync(copiedFolderPath, this._permissionlessFileLookup())

    await this._mkdir(copiedFolderPath, mutationContext)

    for (const [key, value] of Object.entries(content)) {
      if (!value.isDirectory) {
        await this._copyFile(key, copiedFolderPath, helper.extractNameFromKey(key), mutationContext)
      } else {
        await this._inDepthCopy(key, copiedFolderPath, count + 1, mutationContext)
      }
    }
  }

  _permissionlessFileLookup () {
    return { exists: (path) => this._exists(this.limitPluginScope(path)) }
  }

  /**
   * Change the path of a file/directory
   * @param {string} oldPath current path of the file/directory
   * @param {string} newPath new path of the file/directory
   * @returns {void}
   */
  async rename (oldPath, newPath, suppliedMutationContext) {
    let mutationContext = suppliedMutationContext
    this._assertNoWorkspaceRewrite('rename files')
    try {
      oldPath = this.limitPluginScope(oldPath)
      newPath = this.limitPluginScope(newPath)
      if (mutationContext === undefined) mutationContext = this._captureWorkspaceMutationContext(oldPath)
      await requireUserPermission(this, 'rename', `rename ${oldPath} to ${newPath}`)
      await this._handleExists(oldPath, `Cannot rename ${oldPath}`)
      const isFile = await this.isFile(oldPath)
      const newPathExists = await this._exists(newPath)
      const provider = this.fileProviderOf(oldPath)

      if (newPathExists) {
        modalDialogCustom.alert(isFile ? 'File already exists.' : 'Folder already exists.')
        return
      }
      // Rename replaces the old Ace session with saved provider bytes. The
      // user may keep typing while that save awaits its durability ACK, so
      // cancel a stale rename instead of discarding the newer buffer.
      const saved = await this._saveActiveCopySource(oldPath, !isFile)
      if (saved && this.editor.get(saved.path) !== saved.content) {
        throw new Error('The file changed while saving. Retry the rename.')
      }
      return provider.rename(oldPath, newPath, !isFile, mutationContext)
    } catch (e) {
      throw new Error(e)
    }
  }

  /**
   * Create a directory
   * @param {string} path path of the new directory
   * @returns {void}
   */
  async mkdir (path, mutationContext) {
    let writeContext = mutationContext
    this._assertNoWorkspaceRewrite('create folders')
    try {
      path = this.limitPluginScope(path)
      if (writeContext === undefined) writeContext = this._captureWorkspaceMutationContext(path)
      await requireUserPermission(this, 'mkdir', `create directory ${path}`)
      return this._mkdir(path, writeContext)
    } catch (e) {
      throw new Error(e)
    }
  }

  async _mkdir (path, mutationContext) {
    const exists = await this._exists(path)
    const provider = this.fileProviderOf(path)
    this._assertWorkspaceWriteProvider(provider, mutationContext)
    if (exists) {
      throw createError({ code: 'EEXIST', message: `Cannot create directory ${path}` })
    }
    return provider.createDir(path, undefined, mutationContext)
  }

  /**
   * Get the list of files in the directory
   * @param {string} path path of the directory
   * @returns {string[]} list of the file/directory name in this directory
   */
  async readdir (path) {
    try {
      path = this.limitPluginScope(path)
      await requireUserPermission(this, 'readdir', `list directory ${path}`)
      return this._readdir(path)
    } catch (e) {
      throw new Error(e)
    }
  }

  async getFolder (path) {
    try {
      path = this.limitPluginScope(path)
      await requireUserPermission(this, 'getFolder', `list directory ${path}`)
      return this._readdir(path)
    } catch (e) {
      throw new Error(e)
    }
  }

  async _readdir (path) {
    await this._handleExists(path)
    await this._handleIsDir(path)

    return new Promise((resolve, reject) => {
      const provider = this.fileProviderOf(path)
      provider.resolveDirectory(path, (error, filesProvider) => {
        if (error) reject(error)
        else resolve(filesProvider)
      })
    })
  }

  /**
   * Removes a file or directory recursively
   * @param {string} path path of the directory/file to remove
   * @returns {void}
   */
  async remove (path, suppliedMutationContext) {
    let mutationContext = suppliedMutationContext
    this._assertNoWorkspaceRewrite('remove files')
    try {
      path = this.limitPluginScope(path)
      if (mutationContext === undefined) mutationContext = this._captureWorkspaceMutationContext(path)
      await requireUserPermission(this, 'remove', `remove ${path}`)
      await this._handleExists(path, `Cannot remove file or directory ${path}`)
      const provider = this.fileProviderOf(path)
      return await provider.remove(path, mutationContext)
    } catch (e) {
      throw new Error(e)
    }
  }

  init () {
    this._deps = {
      config: this._components.registry.get('config').api,
      browserExplorer: this._components.registry.get('fileproviders/browser').api,
      localhostExplorer: this._components.registry.get('fileproviders/localhost').api,
      workspaceExplorer: this._components.registry.get('fileproviders/workspace').api,
      filesProviders: this._components.registry.get('fileproviders').api
    }
    this._deps.browserExplorer.event.on('fileChanged', (path) => { this.fileChangedEvent(path) })
    this._deps.browserExplorer.event.on('fileRenamed', (oldName, newName, isFolder) => { this.fileRenamedEvent(oldName, newName, isFolder) })
    this._deps.localhostExplorer.event.on('fileRenamed', (oldName, newName, isFolder) => { this.fileRenamedEvent(oldName, newName, isFolder) })
    this._deps.browserExplorer.event.on('fileRemoved', (path) => { this.fileRemovedEvent(path) })
    this._deps.browserExplorer.event.on('fileAdded', (path) => { this.fileAddedEvent(path) })
    this._deps.localhostExplorer.event.on('fileRemoved', (path) => { this.fileRemovedEvent(path) })
    this._deps.localhostExplorer.event.on('errored', (event) => { this.removeTabsOf(this._deps.localhostExplorer) })
    this._deps.localhostExplorer.event.on('closed', (event) => { this.removeTabsOf(this._deps.localhostExplorer) })
    this._deps.workspaceExplorer.event.on('fileChanged', (path) => { this.fileChangedEvent(path) })
    this._deps.workspaceExplorer.event.on('fileRenamed', (oldName, newName, isFolder) => { this.fileRenamedEvent(oldName, newName, isFolder) })
    this._deps.workspaceExplorer.event.on('fileRemoved', (path) => { this.fileRemovedEvent(path) })
    this._deps.workspaceExplorer.event.on('fileAdded', (path) => { this.fileAddedEvent(path) })
    this._deps.workspaceExplorer.event.on('reviewModeChanged', () => { this._publishReviewModeState() })
  }

  fileAddedEvent (path) {
    this.emit('fileAdded', path)
  }

  fileChangedEvent (path) {
    // Background writes (compiler ABI/metadata, dependencies) are not a file
    // selection. Do not make consumers abandon the active Solidity source.
    if (path === this.currentFile()) this.emit('currentFileChanged', path)
  }

  fileRenamedEvent (oldName, newName, isFolder) {
    if (!isFolder) {
      const wasCurrent = this._deps.config.get('currentFile') === oldName
      // Renaming another tree item is not an editor selection. Clearing the
      // active path would skip its save and reopen stale bytes on the next tab
      // switch, discarding unrelated in-progress typing.
      if (wasCurrent) this._deps.config.set('currentFile', '')
      this.editor.discard(oldName)
      if (this.openedFiles[oldName]) {
        delete this.openedFiles[oldName]
        this.openedFiles[newName] = newName
      }
      if (wasCurrent) this.openFile(newName)
    } else {
      for (var k in this.openedFiles) {
        if (k.indexOf(oldName + '/') === 0) {
          var newAbsolutePath = k.replace(oldName, newName)
          this.openedFiles[newAbsolutePath] = newAbsolutePath
          delete this.openedFiles[k]
          if (this._deps.config.get('currentFile') === k) {
            this._deps.config.set('currentFile', '')
          }
        }
      }
    }
    // TODO: Only keep `this.emit` (issue#2210)
    this.emit('fileRenamed', oldName, newName, isFolder)
    this.events.emit('fileRenamed', oldName, newName, isFolder)
  }

  currentFileProvider () {
    var path = this.currentPath()
    if (path) {
      return this.fileProviderOf(path)
    }
    return null
  }

  currentFile () {
    return this._deps.config.get('currentFile')
  }

  closeAllFiles ({ rememberWorkspaceTabs = false } = {}) {
    this._fileReadEpoch++
    this._preserveWorkspaceTabs = rememberWorkspaceTabs
    try {
      // TODO: Only keep `this.emit` (issue#2210)
      this.emit('filesAllClosed')
      this.events.emit('filesAllClosed')
      for (const file in this.openedFiles) this.closeFile(file)
    } finally {
      this._preserveWorkspaceTabs = false
    }
  }

  async restoreWorkspaceTabs () {
    const workspace = this.currentWorkspace()
    if (!workspace) return
    const epoch = this._fileReadEpoch
    this._preserveWorkspaceTabs = true
    try {
      await this.workspaceEditorSessions.restore(workspace, this,
        () => epoch === this._fileReadEpoch && workspace === this.currentWorkspace())
    } finally {
      this._preserveWorkspaceTabs = false
    }
  }

  closeFile (name) {
    delete this.openedFiles[name]
    if (!Object.keys(this.openedFiles).length) {
      this._deps.config.set('currentFile', '')
      // TODO: Only keep `this.emit` (issue#2210)
      this.emit('noFileSelected')
      this.events.emit('noFileSelected')
    }
    // TODO: Only keep `this.emit` (issue#2210)
    this.emit('fileClosed', name)
    this.events.emit('fileClosed', name)
  }

  currentPath () {
    var currentFile = this._deps.config.get('currentFile')
    return this.extractPathOf(currentFile)
  }

  extractPathOf (file) {
    var reg = /(.*)(\/).*/
    var path = reg.exec(file)
    return path ? path[1] : '/'
  }

  getFileContent (path) {
    const provider = this.fileProviderOf(path)

    if (!provider) throw createError({ code: 'ENOENT', message: `${path} not available` })
    const readContext = this._captureFileReadContext(path, provider)
    // TODO: change provider to Promise
    return new Promise((resolve, reject) => {
      if (this.currentFile() === path) {
        if (!this._isFileReadContextCurrent(path, readContext)) {
          return reject(new Error(`File read for ${path} was invalidated by a workspace change.`))
        }
        return resolve(this.editor.currentContent())
      }
      provider.get(path, (err, content) => {
        if (err) return reject(err)
        if (!this._isFileReadContextCurrent(path, readContext)) {
          return reject(new Error(`File read for ${path} was invalidated by a workspace change.`))
        }
        resolve(content)
      })
    })
  }

  async setFileContent (path, content, mutationContext) {
    this._assertNoWorkspaceRewrite('write files')
    const writeContext = mutationContext === undefined ? this._captureWorkspaceMutationContext(path) : mutationContext
    if (this.currentRequest) {
      // Derived build outputs (contracts/artifacts/*) are rewritten on EVERY
      // compile the user just clicked — two "is modifying" toasts per compile
      // is pure noise. Exempt the PATH class rather than one hardcoded writer
      // name (was `from !== 'compilerMetadata'`): renaming that plugin or
      // adding a second artifact writer must not resurrect the noise, and a
      // plugin writing outside artifacts/ still notifies.
      const isDerivedArtifactWrite = /(^|\/)artifacts\//.test(path)
      if (!isDerivedArtifactWrite) {
        // inform the user about modification after permission is granted and even if permission was saved before
        // toaster(yo`
        //   <div>
        //     <i class="fas fa-exclamation-triangle text-danger mr-1"></i>
        //     <span>
        //       ${this.currentRequest.from}
        //       <span class="font-weight-bold text-warning">
        //         is modifying
        //       </span>
        //       ${path}
        //     </span>
        //   </div>
        // `, '', { time: 3000 })

        notification.warning(
          {
            // A batch restore may ask for the next file permission while the
            // preceding writes are still announced. Keep one notice per
            // writer so a stack cannot cover that permission dialog.
            key: `workspace-write-${this.currentRequest.from}`,
            message: (
              <div
                style={{
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis'
                }}
              >
                {this.currentRequest.from}
                <span className="font-weight-bold text-warning" style={{ margin: '0 4px' }}><I18nText message={'is modifying'} /></span>
                {path}
              </div>
            ),
            description: '',
            placement: 'bottom',
            style: {
              width: 'fit-content',
              maxWidth: '80vw'
            }
          }
        )
      }
    }
    return await this._setFileInternal(path, content, writeContext)
  }

  _setFileInternal (path, content, mutationContext) {
    const writeContext = mutationContext === undefined ? this._captureWorkspaceMutationContext(path) : mutationContext
    const provider = this.fileProviderOf(path)
    if (!provider) throw createError({ code: 'ENOENT', message: `${path} not available` })
    this._assertWorkspaceWriteProvider(provider, writeContext)
    const readContext = this._captureFileReadContext(path, provider)
    const editorContent = this.currentFile() === path ? this.editor.currentContent() : undefined
    // TODO : Add permission
    // TODO : Change Provider to Promise
    return new Promise((resolve, reject) => {
      provider.set(path, content, (error) => {
        if (error) return reject(error)
        // Durability can finish after the user has typed or changed workspace.
        // A saved write is not permission to replace that newer editor state.
        if (typeof editorContent === 'string' && this._isFileReadContextCurrent(path, readContext) && this.editor.currentContent() === editorContent) {
          this._syncEditor(path).catch(error => console.error(error))
        }
        this.emit('fileSaved', path)
        resolve(true)
      }, writeContext)
    })
  }

  _saveAsCopy (path, content) {
    const fileProvider = this.fileProviderOf(path)
    const mutationContext = this._captureWorkspaceMutationContext(path)
    if (fileProvider) {
      helper.createNonClashingNameWithPrefix(path, fileProvider, '', (error, copyName) => {
        if (error) {
          copyName = path + '.' + this.currentRequest.from
        }
        this._setFileInternal(copyName, content, mutationContext)
        this.openFile(copyName)
      })
    }
  }

  removeTabsOf (provider) {
    for (var tab in this.openedFiles) {
      if (this.fileProviderOf(tab).type === provider.type) {
        this.fileRemovedEvent(tab)
      }
    }
  }

  fileRemovedEvent (path) {
    const wasCurrent = path === this._deps.config.get('currentFile')
    if (wasCurrent) {
      this._deps.config.set('currentFile', '')
    }
    this.editor.discard(path)
    delete this.openedFiles[path]
    // TODO: Only keep `this.emit` (issue#2210)
    this.emit('fileRemoved', path)
    this.events.emit('fileRemoved', path)
    if (wasCurrent) this.openFile()
  }

  unselectCurrentFile ({ reason } = {}) {
    this.saveCurrentFile()
    this._deps.config.set('currentFile', '')
    // TODO: Only keep `this.emit` (issue#2210)
    this.emit('noFileSelected', { reason })
    this.events.emit('noFileSelected', { reason })
  }

  openFile (file, rewriteToken, options) {
    // A Git checkout is about to replace files on disk. Keep the active editor
    // session stable until its clean snapshot has been synced to the target
    // branch; otherwise a newly opened old-branch tab can be written back over
    // the checkout.
    if (this._workspaceTransitionLock || (this._workspaceRewriteLock && file && this._workspaceRewriteLock.token !== rewriteToken)) return Promise.resolve(false)
    const _openFile = (file) => {
      return new Promise((resolve) => {
        this.saveCurrentFile()
        const provider = this.fileProviderOf(file)
        if (!provider) {
          console.error(`no provider for ${file}`)
          return resolve(false)
        }
        file = provider.getPathFromUrl(file) || file // in case an external URL is given as input, we resolve it to the right internal path
        const reviewBuffer = this._reviewEditorBuffer(file)
        const readContext = this._captureFileReadContext(file, provider)
        this._deps.config.set('currentFile', file)
        this.openedFiles[file] = file
        provider.get(file, (error, content) => {
          if (!this._isFileReadContextCurrent(file, readContext) || this._deps.config.get('currentFile') !== file) return resolve(false)
          if (error) {
            console.log(error)
            return resolve(false)
          } else {
            if (typeof reviewBuffer === 'string') content = reviewBuffer
            if (provider.isReadOnly(file)) {
              this.editor.openReadOnly(file, content, options)
            } else {
              this.editor.open(file, content, options)
            }
            // TODO: Only keep `this.emit` (issue#2210)
            this.emit('currentFileChanged', file)
            this.events.emit('currentFileChanged', file)
            return resolve(true)
          }
        })
      })
    }
    if (file) return _openFile(file)
    else {
      this.emit('noFileSelected')
      this.events.emit('noFileSelected')
      return Promise.resolve(false)
    }
  }

  openFileContent (file, content) {
    if (this._workspaceRewriteLock || this._workspaceTransitionLock) return false
    this.saveCurrentFile()
    const provider = this.fileProviderOf(file)
    if (!provider) {
      console.error(`no provider for ${file}`)
      return false
    }
    file = provider.getPathFromUrl(file) || file // in case an external URL is given as input, we resolve it to the right internal path
    const reviewBuffer = this._reviewEditorBuffer(file)
    if (typeof reviewBuffer === 'string') content = reviewBuffer
    this._deps.config.set('currentFile', file)
    this.openedFiles[file] = file
    if (provider.isReadOnly(file)) {
      this.editor.openReadOnly(file, content)
    } else {
      this.editor.open(file, content)
    }
    // TODO: Only keep `this.emit` (issue#2210)
    this.emit('currentFileChanged', file)
    this.events.emit('currentFileChanged', file)
    return true
  }

  _reviewEditorBuffer (file) {
    if (this._reviewMode && this.openedFiles[file]) return this.editor.get?.(file)
  }

  /**
  * Async API method getProviderOf
  * @param {string} file
  *
  */

  async getProviderOf (file) {
    if (!await hasUserPermission(this, 'getProviderOf', 'inspect a file provider')) return
    return file ? this.fileProviderOf(file) : this.currentFileProvider()
  }

  /**
  * Async API method getProviderByName
  * @param {string} name
  *
  */

  async getProviderByName (name) {
    if (!await hasUserPermission(this, 'getProviderByName', 'inspect a named file provider')) return
    return this.getProvider(name)
  }

  getProvider (name) {
    return this._deps.filesProviders[name]
  }

  fileProviderOf (file) {
    if (typeof file !== 'string') throw new TypeError('File paths must be strings')
    if (file === 'localhost' || file.startsWith('localhost/') || this.mode === 'localhost') {
      return this._deps.filesProviders.localhost
    }
    if (file === 'browser' || file.startsWith('browser/')) {
      return this._deps.filesProviders.browser
    }
    return this._deps.filesProviders.workspace
  }

  // returns the list of directories inside path
  async dirList (path) {
    const entries = await this.readdir(path)
    return Object.keys(entries).filter(name => entries[name].isDirectory)
  }

  isRemixDActive () {
    return this.appManager.isActive('remixd')
  }

  saveCurrentFile (file = this._deps.config.get('currentFile')) {
    // A debounce scheduled before checkout may fire while raw Git is replacing
    // the worktree. Let the checked save inside the rewrite own persistence;
    // otherwise the stale source-branch Ace buffer can be written back after
    // checkout and silently undo the switch.
    if (this._workspaceRewriteLock || this._workspaceTransitionLock || this._reviewMode) return false
    var currentFile = file
    if (currentFile && (this.editor.current() === currentFile || this.editor.sessions?.[currentFile])) {
      var input = this.editor.get(currentFile)
      if ((input !== null) && (input !== undefined)) {
        var provider = this.fileProviderOf(currentFile)
        if (provider) {
          provider.set(currentFile, input, (error, result) => {
            if (error || result === false) {
              console.error(`Could not persist ${currentFile}:`, error)
              if (provider.type === 'localhost') {
                import(/* webpackChunkName: "local-save-feedback" */ './local-save-feedback').then(({ showLocalSaveFailure }) => showLocalSaveFailure(this, currentFile, provider, error)).catch(() => {
                  if (!this._localSaveFeedbackUnavailable) modalDialogCustom.alert(uiMessage('File kept open'), uiMessage('This file has unsaved changes. Save or copy your edits before closing it.'))
                  this._localSaveFeedbackUnavailable = true
                })
              }
              return
            }
            this._localSaveFeedbackUnavailable = false
            if (this.editor.get(currentFile) === input) this.editor.unsavedSessions?.delete(currentFile)
            this.emit('fileSaved', currentFile)
          })
        } else {
          console.log('cannot save ' + currentFile + '. Does not belong to any explorer')
        }
      }
    }
  }

  saveCurrentFileChecked (rewriteToken) {
    return this._withUserPermission('saveCurrentFileChecked', 'save the current file before a workspace rewrite', () => this._saveCurrentFileChecked(rewriteToken))
  }

  async prepareWorkspaceChange (options) {
    const { prepareWorkspaceChange } = await import(/* webpackChunkName: "workspace-editor-transition" */ '../../lib/workspace-editor-transition')
    return prepareWorkspaceChange(this, options)
  }

  _saveCurrentFileChecked (rewriteToken) {
    if (this._workspaceTransitionLock) return Promise.reject(new Error('A workspace change is in progress. Try again when it finishes.'))
    if (this._workspaceRewriteLock && this._workspaceRewriteLock.token !== rewriteToken) {
      return Promise.reject(new Error('A Git workspace rewrite is already in progress. Save cancelled.'))
    }
    const currentFile = this._deps.config.get('currentFile')
    // Home/plugin tabs intentionally have no selection while Ace may retain
    // an inactive buffer. Never save that buffer into a different workspace.
    if (!currentFile) return Promise.resolve(true)
    if (this.editor.current() !== currentFile) {
      return Promise.reject(new Error('The active editor session is changing. Save cancelled.'))
    }

    const input = this.editor.get(currentFile)
    if (input === null || input === undefined) return Promise.resolve(true)

    const provider = this.fileProviderOf(currentFile)
    if (!provider) return Promise.reject(new Error(`Cannot save ${currentFile}. It does not belong to any explorer.`))

    const context = this._captureFileReadContext(currentFile, provider)
    const rewrite = this._workspaceRewriteLock
    if (this._reviewMode) {
      return import(/* webpackChunkName: "workspace-editor-transition" */ '../../lib/workspace-editor-transition').then(
        ({ verifySavedReviewSnapshot }) => verifySavedReviewSnapshot(this, currentFile, input, provider, context),
        () => { throw uiError('Could not load the save handler. Retry saving the file.') })
    }
    return import(/* webpackChunkName: "workspace-editor-transition" */ '../../lib/workspace-editor-transition').then(({ saveCheckedSnapshot }) => {
      // A first save may wait for its lazy handler. Keep the original target
      // and refuse changed state rather than saving a newer session by mistake.
      if (this._reviewMode || this._workspaceTransitionLock || this._workspaceRewriteLock !== rewrite ||
        !this._isFileReadContextCurrent(currentFile, context) || this.currentFile() !== currentFile ||
        this.editor.current() !== currentFile || this.editor.get(currentFile) !== input) {
        throw new Error('The active editor session is changing. Save cancelled.')
      }
      return saveCheckedSnapshot(this, currentFile, input, provider, rewriteToken).then(result => {
        if (this.editor.get(currentFile) === input) this.editor.unsavedSessions?.delete(currentFile)
        return result
      })
    }, () => { throw new Error('Could not load the save handler. Retry saving the file.') })
  }

  beginWorkspaceRewrite (options = {}) {
    return this._withUserPermission('beginWorkspaceRewrite', 'lock the active workspace for a Git rewrite', () => this._beginWorkspaceRewrite(options))
  }

  _beginWorkspaceRewrite (options = {}) {
    if (this._reviewMode) throw new Error('Cannot update Git files while Review mode is enabled.')
    if (this._workspaceRewriteLock) throw new Error('Another workspace rewrite is already in progress.')
    if (this._workspaceMutationOwner !== null) throw new Error('A workspace change is already in progress. Retry the Git operation when it finishes.')
    const token = ++this._workspaceRewriteToken
    const notificationKey = `git-workspace-rewrite-${token}`
    const warningAfterMs = Math.max(Number(options.warningAfterMs) || 65000, 10000)
    const warningTimer = window.setTimeout(() => {
      if (!this._workspaceRewriteLock || this._workspaceRewriteLock.token !== token) return
      notification.error({
        key: notificationKey,
        message: 'Git workspace update is taking too long',
        description: 'The editor remains protected because the underlying Git operation cannot be cancelled safely. Reload TronIDE to recover if it does not finish.',
        duration: 0
      })
    }, warningAfterMs)
    // Install the provider-level guard in this same synchronous stack. It
    // covers direct file-explorer uploads and async FileManager calls that
    // passed their entry check before the checkout lock was acquired.
    let providerGuarded
    try { providerGuarded = this._deps.workspaceExplorer.beginGitWorkspaceRewrite(token) } catch (error) {
      window.clearTimeout(warningTimer)
      throw error
    }
    if (providerGuarded !== true) {
      window.clearTimeout(warningTimer)
      throw new Error('Could not protect workspace writes for the Git operation.')
    }
    try {
      this._workspaceRewriteLock = { token, notificationKey, warningTimer }
      if (this.editor.editor && typeof this.editor.editor.setReadOnly === 'function') this.editor.editor.setReadOnly(true)
      return token
    } catch (error) {
      this._workspaceRewriteLock = null
      this._deps.workspaceExplorer.endGitWorkspaceRewrite(token)
      window.clearTimeout(warningTimer)
      try {
        const current = this.editor.current()
        const readOnly = this._reviewMode || (current ? Boolean(this.editor.readOnlySessions[current]) : true)
        if (this.editor.editor && typeof this.editor.editor.setReadOnly === 'function') this.editor.editor.setReadOnly(readOnly)
      } catch (restoreError) {}
      throw error
    }
  }

  endWorkspaceRewrite (token) {
    return this._withUserPermission('endWorkspaceRewrite', 'unlock the active workspace after a Git rewrite', () => this._endWorkspaceRewrite(token))
  }

  _endWorkspaceRewrite (token) {
    if (!this._workspaceRewriteLock || this._workspaceRewriteLock.token !== token) return false
    // Do not make provider writes available until reconciliation has completed
    // and the owner token is validated at both layers.
    if (this._deps.workspaceExplorer.endGitWorkspaceRewrite(token) !== true) return false
    const { warningTimer, notificationKey } = this._workspaceRewriteLock
    window.clearTimeout(warningTimer)
    // Some bundled Ant Design versions expose destroy(key), while older ones
    // expose close(key). Notification cleanup must never strand the editor in
    // its rewrite lock if one of those optional APIs is absent.
    try {
      if (typeof notification.destroy === 'function') notification.destroy(notificationKey)
      else if (typeof notification.close === 'function') notification.close(notificationKey)
    } catch (error) {}
    this._workspaceRewriteLock = null
    const current = this.editor.current()
    const readOnly = this._reviewMode || (current ? Boolean(this.editor.readOnlySessions[current]) : true)
    if (this.editor.editor && typeof this.editor.editor.setReadOnly === 'function') this.editor.editor.setReadOnly(readOnly)
    return true
  }

  syncEditor (path) {
    return this._withUserPermission('syncEditor', `reload ${path} in the editor`, () => this._syncEditor(path))
  }

  _syncEditor (path) {
    const currentFile = this._deps.config.get('currentFile')
    if (path !== currentFile) return Promise.resolve(false)

    const provider = this.fileProviderOf(currentFile)
    if (!provider) {
      const error = new Error('Cannot sync ' + currentFile + '. It does not belong to any explorer.')
      console.log(error.message)
      return Promise.resolve(false)
    }
    const readContext = this._captureFileReadContext(currentFile, provider)
    const editorContent = this.editor.currentContent()

    return new Promise((resolve, reject) => {
      provider.get(currentFile, async (error, content) => {
        try {
          if (!this._isFileReadContextCurrent(currentFile, readContext)) return resolve(false)
          if (this._deps.config.get('currentFile') !== currentFile || this.editor.current() !== currentFile) return resolve(false)
          if (this.editor.currentContent() !== editorContent) return resolve(false)
          if (error) {
            console.log(error)
            // During a rewrite this session was known saved and read-only.
            // Close an unreadable stale tab so autosave cannot corrupt the
            // target branch after the lock is released.
            if (this._workspaceRewriteLock) this.fileRemovedEvent(currentFile)
            return resolve(false)
          }
          if (content === null || content === undefined) {
            // Raw git checkout does not emit provider fileRemoved events. Close
            // the tab explicitly or its old buffer will recreate the file.
            this.fileRemovedEvent(currentFile)
            return resolve({ removed: true })
          }
          this.editor.setText(content)
          resolve({ synced: true })
        } catch (syncError) {
          reject(syncError)
        }
      })
    })
  }

  async reconcileOpenFilesAfterRewrite (rewriteToken) {
    return this._withUserPermission('reconcileOpenFilesAfterRewrite', 'reconcile open files after a Git rewrite', () => this._reconcileOpenFilesAfterRewrite(rewriteToken))
  }

  async _reconcileOpenFilesAfterRewrite (rewriteToken) {
    if (this._workspaceRewriteLock && this._workspaceRewriteLock.token !== rewriteToken) {
      throw new Error('Only the active Git rewrite can reconcile editor sessions.')
    }
    // Raw Git operations bypass provider events. Remove every workspace tab
    // whose target-branch file disappeared (including background tabs), then
    // update the still-current session from the checked-out bytes.
    const remaining = []
    for (const openedPath of Object.keys(this.openedFiles)) {
      const provider = this.fileProviderOf(openedPath)
      if (provider !== this._deps.workspaceExplorer) {
        remaining.push(openedPath)
        continue
      }
      let exists = false
      try { exists = await provider.exists(openedPath) } catch (e) { exists = false }
      if (!exists) this.fileRemovedEvent(openedPath)
      else remaining.push(openedPath)
    }
    let currentFile = this._deps.config.get('currentFile')
    if (!currentFile) {
      // Removing the active tab makes TabProxy select a remaining tab, but its
      // normal open call is intentionally blocked by the rewrite lock. Open a
      // known-existing fallback with the owner token so the visible active tab,
      // config, and Ace session cannot diverge when the lock is released.
      const fallback = remaining.find((openedPath) => this.openedFiles[openedPath])
      if (!fallback) return { synced: false }
      const opened = await this.openFile(fallback, rewriteToken)
      if (!opened) throw new Error('Could not open a verified editor tab after the Git workspace update.')
      return { synced: true, fallback }
    }
    try {
      const result = await this._syncEditor(currentFile)
      if (result === false) throw new Error('The active editor changed while Git was reconciling it.')
      return result
    } catch (error) {
      // Never release the lock with an unsynchronised source-branch buffer. If
      // updating Ace fails, discard that session and open another verified tab.
      this.fileRemovedEvent(currentFile)
      currentFile = this._deps.config.get('currentFile')
      if (currentFile) {
        const result = await this._syncEditor(currentFile)
        if (result === false) throw new Error('Could not reconcile the replacement editor tab after the Git workspace update.')
        return result
      }
      const fallback = remaining.find((openedPath) => this.openedFiles[openedPath])
      if (!fallback) return { synced: false, discarded: true }
      const opened = await this.openFile(fallback, rewriteToken)
      if (!opened) throw new Error('Could not open a fallback editor tab after the Git workspace update.')
      return { synced: true, fallback, discarded: true }
    }
  }

  setBatchFiles (filesSet, fileProvider, override, callback, suppliedMutationContext) {
    const self = this
    if (!fileProvider) fileProvider = 'browser'
    if (override === undefined) override = false
    const targetProvider = self._deps.filesProviders[fileProvider]
    const mutationContext = suppliedMutationContext === undefined && targetProvider && typeof targetProvider.captureMutationContext === 'function'
      ? targetProvider.captureMutationContext()
      : suppliedMutationContext

    return import(/* webpackChunkName: "batch-import" */ './batch-import').then(({ setBatchFiles }) =>
      setBatchFiles(self, filesSet, fileProvider, override, mutationContext)
    ).then(result => { if (callback) callback(null, result); return result }, error => {
      if (callback) callback(error)
      else throw error
    })
  }

  currentWorkspace () {
    if (this.mode !== 'localhost') {
      const file = this.currentFile() || ''
      const provider = this.fileProviderOf(file)

      return provider.workspace
    }
  }
}

module.exports = FileManager
