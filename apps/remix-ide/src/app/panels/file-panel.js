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

import { workspaceExportNotes } from '../../lib/workspace-export-notes'
import { isSafeWorkspaceRelativePath } from '../../../../../libs/remix-code-reader/src/services/workspace-bundle-path.js'
import { ViewPlugin } from '@remixproject/engine-web'

import * as packageJson from '../../../../../package.json'
import React from 'react' // eslint-disable-line
import ReactDOM from 'react-dom'
import { Workspace } from '@remix-ui/workspace' // eslint-disable-line
import { bufferToHex, keccakFromString } from 'ethereumjs-util'
import { checkSpecialChars, checkSlash } from '../../lib/helper'
const { RemixdHandle } = require('../files/remixd-handle.js')
const { GitHandle } = require('../files/git-handle.js')
const { SlitherHandle } = require('../files/slither-handle.js')
const globalRegistry = require('../../global/registry')
const { workspaceAlreadyExists, workspaceCreationRejected } = require('../../lib/workspace-creation-rejection')
const { workspace: remixLibWorkspace } = require('@remix-project/remix-lib')
const getTronTemplate = (id) => {
  try {
    return remixLibWorkspace.tronTemplates.getTronTemplate(id)
  } catch (e) {
    return null
  }
}
const getTronTemplateFiles = (template) => {
  try {
    return remixLibWorkspace.tronTemplates.getTronTemplateFiles(template)
  } catch (e) {
    return [{ path: template.path, content: template.content }]
  }
}
const GistHandler = require('../../lib/gist-handler')
const normalizeGistId = require('../../lib/normalize-gist-id')
const QueryParams = require('../../lib/query-params')
const { normalizeUrlImport } = require('../../lib/url-param-security')
const { DEEP_LINK_LIMITS, decodeUrlBase64 } = require('../../lib/url-base64')
const { STORAGE_MARKER_PATH } = require('../../lib/workspace-storage/migration')
const lastWorkspace = require('../../lib/last-workspace')
const modalDialogCustom = require('../ui/modal-dialog-custom')
const { requireUserPermission } = require('../ui/permission-security')
/*
  Overview of APIs:
   * fileManager: @args fileProviders (browser, shared-folder, swarm, github, etc ...) & config & editor
      - listen on browser & localhost file provider (`fileRenamed` & `fileRemoved`)
      - update the tabs, switchFile
      - trigger `currentFileChanged`
      - set the current file in the config
   * fileProvider: currently browser, swarm, localhost, github, gist
      - link to backend
      - provide properties `type`, `readonly`
      - provide API `resolveDirectory`, `remove`, `exists`, `rename`, `get`, `set`
      - trigger `fileExternallyChanged`, `fileRemoved`, `fileRenamed`, `fileRenamedError`, `fileAdded`
   * file-explorer: treeview @args fileProvider
      - listen on events triggered by fileProvider
      - call fileProvider API
*/

const profile = {
  name: 'filePanel',
  displayName: 'File explorers',
  methods: ['createNewFile', 'uploadFile', 'getCurrentWorkspace', 'getWorkspaces', 'createWorkspace', 'openCreateWorkspaceDialog', 'setWorkspace', 'registerContextMenuItem', 'getWorkspaceTemplates', 'aiSearchWorkspace', 'copyReviewWorkspace'],
  events: ['setWorkspace', 'renameWorkspace', 'deleteWorkspace', 'createWorkspace'],
  icon: 'assets/img/fileManager.webp',
  description: ' - ',
  permission: true,
  kind: 'fileexplorer',
  location: 'sidePanel',
  documentation: 'https://developers.tron.network/docs/tron-ide',
  version: packageJson.version
}
module.exports = class Filepanel extends ViewPlugin {
  constructor (appManager) {
    super(profile)
    this._components = {}
    this._components.registry = globalRegistry
    this._deps = {
      fileProviders: this._components.registry.get('fileproviders').api,
      fileManager: this._components.registry.get('filemanager').api
    }

    this.el = document.createElement('div')
    this.el.setAttribute('id', 'fileExplorerView')

    this.remixdHandle = new RemixdHandle(this._deps.fileProviders.localhost, appManager, () => this._deps.fileManager._getReviewModeState())
    this._deps.fileProviders.localhost.beforeReady = () => import(/* webpackChunkName: "remixd-reconnect" */ '../../lib/remixd-reconnect-guard').then(({ prepareLocalReconnect }) => prepareLocalReconnect(this._deps.fileManager, this._deps.fileProviders.localhost))
    this.gitHandle = new GitHandle()
    this.slitherHandle = new SlitherHandle()
    this.registeredMenuItems = []
    this.removedMenuItems = []
    this.request = {}
    this.workspaces = []
    this.initialWorkspace = null
    this.appManager = appManager
    this._workspaceInitPromise = null
    this._deepLinkQueue = Promise.resolve()
    this._hashChangeListenerInstalled = false
    this._pendingDeepLinkError = null
    this._deepLinkKey = params => params.gist ? JSON.stringify(['gist', params.gist]) : params.code || params.url ? JSON.stringify([params.code || '', params.url || '', params.remaps || '']) : ''
    this._deepLinkNavigation = { key: '' }
    this._onDeepLinkHashChange = (event) => {
      const queryParams = new QueryParams()
      const params = queryParams.get(event && event.newURL)
      const key = this._deepLinkKey(params)
      // Compiler/theme edits are state updates, not another import attempt.
      // Native event snapshots also retain fast A -> B -> A navigation order.
      const previous = event && event.oldURL ? this._deepLinkKey(queryParams.get(event.oldURL)) : this._deepLinkNavigation.key
      if (key === previous) return
      const navigation = this._deepLinkNavigation = { key }
      if (!key) return
      // Every outcome owns one attempt. A later explicit navigation may retry,
      // but neither a successful-ID cache nor a failure can veto that command.
      this._deepLinkQueue = this._deepLinkQueue
        .then(() => this._workspaceInitPromise)
        .then(() => this.importDeepLink(params, queryParams, navigation))
        .then(() => this.getWorkspaces())
        .catch((error) => {
          console.error(error)
          modalDialogCustom.alert(error.dialogTitle || 'Unable to import source', error && error.message ? error.message : 'The source link could not be decoded.')
        })
    }
  }

  _consumeDeepLink (params, queryParams, navigation, keys) {
    // Equality of raw parameters alone cannot distinguish A -> B -> A. The
    // navigation token prevents the first A from consuming the second A.
    if (this._deepLinkNavigation === navigation && queryParams.remove(keys, params)) {
      navigation.key = this._deepLinkKey(queryParams.get())
    }
  }

  _withUserPermission (method, message, action) {
    if (!this.currentRequest) return action()
    return requireUserPermission(this, method, message).then(action)
  }

  render () {
    if (!this._workspaceInitPromise) {
      this._workspaceInitPromise = this.initWorkspace()
        .then(() => this.getWorkspaces())
        .then(async () => {
          // Deep links choose their own file. Normal reloads restore only this
          // tab's navigation, and never replace a file already opened by the user.
          if (!this.initialWorkspace && !Object.keys(this._deps.fileManager.openedFiles).length) {
            await this._deps.fileManager.restoreWorkspaceTabs()
          }
          const error = this._pendingDeepLinkError
          this._pendingDeepLinkError = null
          if (error) {
            modalDialogCustom.alert(
              error.dialogTitle || 'Unable to import source',
              error.message || 'The source link could not be decoded.'
            )
          }
        })
        .catch(console.error)
    }
    if (!this._hashChangeListenerInstalled) {
      window.addEventListener('hashchange', this._onDeepLinkHashChange)
      this._hashChangeListenerInstalled = true
    }
    return this.el
  }

  renderComponent () {
    ReactDOM.render(
      <Workspace
        createWorkspace={this.createWorkspace.bind(this)}
        renameWorkspace={this.renameWorkspace.bind(this)}
        setWorkspace={this.setWorkspace.bind(this)}
        workspaceRenamed={this.workspaceRenamed.bind(this)}
        workspaceDeleted={this.workspaceDeleted.bind(this)}
        workspaceCreated={this.workspaceCreated.bind(this)}
        workspace={this._deps.fileProviders.workspace}
        browser={this._deps.fileProviders.browser}
        localhost={this._deps.fileProviders.localhost}
        fileManager={this._deps.fileManager}
        registry={this._components.registry}
        plugin={this}
        request={this.request}
        workspaces={this.workspaces}
        registeredMenuItems={this.registeredMenuItems}
        removedMenuItems={this.removedMenuItems}
        initialWorkspace={this.initialWorkspace}
        showError={modalDialogCustom.alert}
      />
      , this.el)
  }

  /**
   * @param item { id: string, name: string, type?: string[], path?: string[], extension?: string[], pattern?: string[] }
   * @param callback (...args) => void
   */
  registerContextMenuItem (item) {
    const caller = this.currentRequest && this.currentRequest.from
    return this._withUserPermission('registerContextMenuItem', 'register a workspace context-menu action', () => {
      // The action is later dispatched to item.id. Never let an external
      // connector route the click to another plugin or create an undeletable
      // sticky action under a victim's identity.
      const boundItem = caller ? { ...item, id: caller, sticky: false } : item
      return this._registerContextMenuItem(boundItem)
    })
  }

  _registerContextMenuItem (item) {
    if (!item) throw new Error('Invalid register context menu argument')
    if (!item.name || !item.id) throw new Error('Item name and id is mandatory')
    if (!item.type && !item.path && !item.extension && !item.pattern) throw new Error('Invalid file matching criteria provided')
    for (const field of ['type', 'path', 'extension', 'pattern']) {
      if (item[field] !== undefined && (!Array.isArray(item[field]) || item[field].some(value => typeof value !== 'string'))) {
        throw new Error(`Invalid ${field} matching criteria provided`)
      }
    }
    for (const pattern of item.pattern || []) {
      try {
        // Compile at registration time so malformed plugin input cannot crash
        // the FileExplorer render path when the context menu is opened.
        RegExp(pattern)
      } catch (error) {
        throw new Error(`Invalid pattern matching criteria provided: ${pattern}`)
      }
    }
    if (this.registeredMenuItems.filter((o) => {
      return o.id === item.id && o.name === item.name
    }).length) throw new Error(`Action ${item.name} already exists on ${item.id}`)
    this.registeredMenuItems = [...this.registeredMenuItems, item]
    this.removedMenuItems = this.removedMenuItems.filter(menuItem => item.id !== menuItem.id)
    this.renderComponent()
  }

  removePluginActions (plugin) {
    this.registeredMenuItems = this.registeredMenuItems.filter((item) => {
      if (item.id !== plugin.name || item.sticky === true) return true
      else {
        this.removedMenuItems.push(item)
        return false
      }
    })
    this.renderComponent()
  }

  async getCurrentWorkspace () {
    await requireUserPermission(this, 'getCurrentWorkspace', 'read the current workspace name')
    return await this.request.getCurrentWorkspace()
  }

  // AI assistant: content search across the current workspace, reusing the
  // Search panel's pure engine + shared collector. Read-only. options:
  // { query, useRegex, matchCase, matchWholeWord, includePattern, excludePattern }.
  // Defaults are AI-friendly: include '*' (every searchable text file, not just
  // the panel's '*.sol, *.js') and the standard dot-dir exclude.
  async aiSearchWorkspace (options = {}) {
    await requireUserPermission(this, 'aiSearchWorkspace', 'search workspace file contents')
    const { aiSearchWorkspace } = await import(/* webpackChunkName: "ai-search-privacy" */ '../search/ai-workspace-search')
    return aiSearchWorkspace(this._deps.fileManager, options)
  }

  // The TRON starter templates a new workspace can be seeded from (id/name/
  // description). Exposed so the AI assistant can offer them for create_workspace.
  getWorkspaceTemplates () {
    return this._withUserPermission('getWorkspaceTemplates', 'read available workspace templates', () => {
      try {
        const list = remixLibWorkspace && remixLibWorkspace.tronTemplates && remixLibWorkspace.tronTemplates.TRON_TEMPLATES
        return (list || []).map((t) => ({ id: t.id, name: t.name, description: t.description }))
      } catch (e) {
        return []
      }
    })
  }

  async getWorkspaces () {
    await requireUserPermission(this, 'getWorkspaces', 'list workspace names')
    const result = new Promise((resolve, reject) => {
      const workspacesPath = this._deps.fileProviders.workspace.workspacesPath
      this._deps.fileProviders.browser.resolveDirectory('/' + workspacesPath, (error, items) => {
        // On a fresh install the header can ask for the list before the first
        // workspace exists. The normal create event refreshes it after seeding.
        if (error?.code === 'ENOENT' && this._creatingInitialWorkspace) return resolve([])
        if (error) {
          console.error(error)
          return reject(error)
        }
        resolve(Object.keys(items)
          .filter((item) => items[item].isDirectory)
          .map((folder) => folder.replace(workspacesPath + '/', '')))
      })
    })
    try {
      this.workspaces = await result
    } catch (e) {
      modalDialogCustom.alert('Workspaces have not been created on your system. Please use "Migrate old filesystem to workspace" on the home page to transfer your files or start by creating a new workspace in the File Explorers.')
      console.log(e)
    }
    this.renderComponent()
    return this.workspaces
  }

  async initWorkspace () {
    this.renderComponent()
    const queryParams = new QueryParams()
    const params = queryParams.get()
    const navigation = this._deepLinkNavigation = { key: this._deepLinkKey(params) }
    if (params.gist) {
      try {
        if (await this.importDeepLink(params, queryParams, navigation)) return
      } catch (error) {
        this._pendingDeepLinkError = error
        // Consume only the rejected command; an independent code/URL import
        // can still take its original startup path.
        this._consumeDeepLink(params, queryParams, navigation, ['gist'])
        delete params.gist
      }
    }

    if (params.code || params.url) {
      try {
        if (await this.importDeepLink(params, queryParams, navigation)) return
      } catch (e) {
        console.error(e)
        this._pendingDeepLinkError = e
      }
      // A rejected deep link must not leave a first-time user with no
      // workspace. Consume the invalid import command, then fall through to
      // the normal default-workspace bootstrap. Otherwise getWorkspaces()
      // raises its generic "no workspaces" alert over the actionable import
      // error, so the source-size/security guidance is never visible.
      this._consumeDeepLink(params, queryParams, navigation, ['code', 'url', 'remaps'])
    }

    const self = this
    this.appManager.on('manager', 'pluginDeactivated', self.removePluginActions.bind(this))
    // insert example contracts if there are no files to show
    return new Promise((resolve, reject) => {
      this._deps.fileProviders.browser.resolveDirectory('/', async (error, filesList) => {
        if (error) return reject(error)
        // The IndexedDB backend keeps one verified root marker. It is storage
        // metadata, not user content; a fresh browser must still receive the
        // default workspace instead of being mistaken for a legacy root that
        // needs manual migration.
        const userRootEntries = Object.keys(filesList).filter((entry) => `/${entry.replace(/^\/+/, '')}` !== STORAGE_MARKER_PATH)
        if (userRootEntries.length === 0) {
          this._creatingInitialWorkspace = true
          try {
            await this.createWorkspace('default_workspace')
            resolve('default_workspace')
          } catch (error) {
            reject(error)
          } finally {
            this._creatingInitialWorkspace = false
          }
        } else {
          this._deps.fileProviders.browser.resolveDirectory('.workspaces', async (error, filesList) => {
            if (error) return reject(error)
            if (Object.keys(filesList).length > 0) {
              const available = Object.keys(filesList).map((path) => {
                const parts = path.split('/').filter(val => val)
                return parts[parts.length - 1]
              })
              // prefer the workspace the user last worked in (persisted by
              // workspaceFileProvider.setWorkspace) over the arbitrary first
              // directory entry — a restart used to land on the
              // alphabetically-first workspace (typically default_workspace).
              // lastWorkspace prefers THIS tab's own marker (sessionStorage)
              // over the cross-tab localStorage fallback, so a reload cannot
              // adopt whatever workspace another tab touched last.
              const saved = lastWorkspace.get()
              const workspaceName = (saved && available.includes(saved)) ? saved : available[0]

              try {
                await this._deps.fileProviders.workspace.prepareWorkspace(workspaceName)
                this._deps.fileProviders.workspace.setWorkspace(workspaceName)
                return resolve(workspaceName)
              } catch (error) { return reject(error) }
            }
            return reject(new Error('Can\'t find available workspace.'))
          })
        }
      })
    })
  }

  async importDeepLink (params, queryParams = new QueryParams(), navigation = this._deepLinkNavigation) {
    if (params.gist) {
      const gistId = normalizeGistId(params.gist)
      if (!gistId) {
        const error = new Error('Please provide a valid Gist ID or URL.')
        error.dialogTitle = 'Gist load error'
        throw error
      }
      const provider = this._deps.fileProviders.workspace
      await this.processCreateWorkspace('gist-sample')
      if (this.request && typeof this.request.setWorkspace === 'function') {
        await this.request.setWorkspace('gist-sample')
      } else {
        await provider.prepareWorkspace('gist-sample')
        provider.setWorkspace('gist-sample')
      }
      this.initialWorkspace = 'gist-sample'
      const handler = new GistHandler()
      handler.loadFromGist({ gist: gistId }, this._deps.fileManager)
      await handler.pendingLoad
      return true
    }
    const safeImportUrl = params.url ? normalizeUrlImport(params.url) : null
    if (params.url && !safeImportUrl) {
      const error = new Error('For your security, URL deep links can only import source files from GitHub or GitHub Gist over HTTPS.')
      error.dialogTitle = 'URL import blocked'
      throw error
    }
    // Validate and decode before creating/switching workspaces. A malformed or
    // oversized deep link must not strand the user in an empty workspace.
    const decodedCode = params.code ? decodeUrlBase64(params.code, DEEP_LINK_LIMITS.code) : null
    const decodedRemappings = params.remaps ? decodeUrlBase64(params.remaps, DEEP_LINK_LIMITS.remaps) : null
    await this.processCreateWorkspace('code-sample')
    const workspaceProvider = this._deps.fileProviders.workspace
    if (this.request && typeof this.request.setWorkspace === 'function') {
      await this.request.setWorkspace('code-sample')
    } else {
      await workspaceProvider.prepareWorkspace('code-sample')
      workspaceProvider.setWorkspace('code-sample')
    }
    const mutationContext = workspaceProvider.captureMutationContext()
    const writeDeepLinkFile = (path, content) => new Promise((resolve, reject) => {
      workspaceProvider.set(path, content, (error) => error ? reject(error) : resolve(true), mutationContext)
    })
    let path = ''
    if (params.code) {
      const hash = bufferToHex(keccakFromString(params.code))
      path = 'contract-' + hash.replace('0x', '').substring(0, 10) + '.sol'
      await writeDeepLinkFile(path, decodedCode)
    }
    if (decodedRemappings !== null) await writeDeepLinkFile('remappings.txt', decodedRemappings)
    if (safeImportUrl) {
      const data = await this.call('contentImport', 'resolve', safeImportUrl)
      path = data.cleanUrl
      await writeDeepLinkFile(path, data.content)
    }
    this.initialWorkspace = 'code-sample'
    await this._deps.fileManager.openFile(path)
    require('../../lib/last-workspace').setForTab('code-sample')
    // Consume only the import command. Compiler/deployment flags describe the
    // imported source and deliberately stay in the address bar.
    this._consumeDeepLink(params, queryParams, navigation, ['code', 'url', 'remaps'])
    return true
  }

  async createNewFile (suggestedName) {
    await requireUserPermission(this, 'createNewFile', 'create a workspace file')
    return await this.request.createNewFile(suggestedName)
  }

  async uploadFile (event) {
    await requireUserPermission(this, 'uploadFile', 'upload a workspace file')
    return await this.request.uploadFile(event)
  }

  _workspaceMutation (action, suppliedToken, cloneTransitionId) {
    // A navigation lease must never authorize create/rename/delete while the
    // source workspace is in Review, including engine calls with a token.
    if (action !== 'switch workspaces') this._deps.fileManager.assertWorkspaceMutationAllowed(action)
    if (suppliedToken !== undefined) {
      this._deps.fileManager.assertWorkspaceMutationToken(suppliedToken)
      return { token: suppliedToken, owned: false }
    }
    const from = this.currentRequest?.from || null
    const source = from === 'gitPanel' && typeof cloneTransitionId === 'string' ? { from, cloneTransitionId: cloneTransitionId.slice(0, 80) } : from
    return { token: this._deps.fileManager.beginWorkspaceMutation(action, source), owned: true }
  }

  async processCreateWorkspace (name, mutationToken) {
    const mutation = this._workspaceMutation('create workspaces', mutationToken)
    try {
      if (this._deps.fileManager._workspaceMutationAction === 'import a project bundle') {
        return await (await import(/* webpackChunkName: "project-import-workspace" */ '../../lib/project-import-workspace')).allocate(this, name, mutation.token)
      }
      const workspaceProvider = this._deps.fileProviders.workspace
      const browserProvider = this._deps.fileProviders.browser
      const workspacePath = 'browser/' + workspaceProvider.workspacesPath + '/' + name
      const workspaceRootPath = 'browser/' + workspaceProvider.workspacesPath
      const workspaceRootPathExists = await browserProvider.exists(workspaceRootPath)
      const workspacePathExists = await browserProvider.exists(workspacePath)

      // Recheck after the async existence reads and immediately before the raw
      // browser-provider mutations. The surrounding workspace lease also keeps
      // Git checkout from starting until the whole create/switch flow completes.
      this._deps.fileManager.assertWorkspaceMutationToken(mutation.token)
      if (!workspaceRootPathExists) await browserProvider.createDir(workspaceRootPath)
      if (!workspacePathExists) await browserProvider.createDir(workspacePath)
    } finally {
      if (mutation.owned) this._deps.fileManager.endWorkspaceMutation(mutation.token)
    }
  }

  async workspaceExists (name) {
    const workspaceProvider = this._deps.fileProviders.workspace
    const browserProvider = this._deps.fileProviders.browser
    const workspacePath = 'browser/' + workspaceProvider.workspacesPath + '/' + name
    return browserProvider.exists(workspacePath)
  }

  async createWorkspace (workspaceName, setDefaultsOrTemplateId = true, suppliedMutationToken, cloneTransitionId) {
    await requireUserPermission(this, 'createWorkspace', 'create and select a workspace')
    const mutation = this._workspaceMutation('create workspaces', suppliedMutationToken, cloneTransitionId)
    try {
      // Validate without renaming API callers' nonblank paths; UI trims new names.
      try {
        require('../../lib/workspace-name').normalizeNewWorkspaceName(workspaceName)
        if (checkSpecialChars(workspaceName) || checkSlash(workspaceName)) throw new Error('special characters are not allowed')
      } catch (error) {
        // These synchronous name validators run before every directory write.
        // Do not brand later provider, selection or template failures as no-op.
        throw workspaceCreationRejected(workspaceName, error.message)
      }
      if (await this.workspaceExists(workspaceName)) throw workspaceAlreadyExists(workspaceName)
      const template = typeof setDefaultsOrTemplateId === 'string' ? getTronTemplate(setDefaultsOrTemplateId) : null
      let examples
      if (!template && (setDefaultsOrTemplateId === true || typeof setDefaultsOrTemplateId === 'string')) {
        try {
          examples = (await import(/* webpackChunkName: "workspace-default-examples" */ '../editor/examples.js'))?.default
        } catch (error) {
          // A first-time user can work without examples regardless of whether
          // the examples chunk failed to load or threw during evaluation.
          // Explicit creates still fail before directory creation, so they can
          // be retried unchanged.
          if (!this._creatingInitialWorkspace || workspaceName !== 'default_workspace' || setDefaultsOrTemplateId !== true) throw error
        }
      }
      const workspaceProvider = this._deps.fileProviders.workspace
      await this.processCreateWorkspace(workspaceName, mutation.token)
      this._deps.fileManager.workspaceEditorSessions.forget(workspaceName)
      // The React switch saves/closes old editors BEFORE moving the provider.
      // Switching the provider here would save the old buffer into the new repo.
      await this.request.setWorkspace(workspaceName, mutation.token) // tells the react component to switch to that workspace
      // second arg keeps its historical boolean meaning (seed the default
      // sample contracts); a string selects one of the TRON templates instead
      if (template) {
        // seeding only — the caller opens the file after the UI has switched
        // workspaces, or the switch would close the tab again
        for (const file of getTronTemplateFiles(template)) {
          await workspaceProvider.set(file.path, file.content)
        }
      } else if (examples) {
        // unknown template id falls back to the default seed rather than an empty workspace
        for (const file in examples) {
          try {
            await workspaceProvider.set(examples[file].name, examples[file].content)
          } catch (error) {
            console.error(error)
          }
        }
      }
    } finally {
      if (mutation.owned) this._deps.fileManager.endWorkspaceMutation(mutation.token)
    }
  }

  async openCreateWorkspaceDialog () {
    await requireUserPermission(this, 'openCreateWorkspaceDialog', 'open the workspace creation dialog')
    if (!this.request || typeof this.request.createWorkspace !== 'function') {
      throw new Error('The workspace creator is not ready. Try again.')
    }
    return this.request.createWorkspace()
  }

  async copyReviewWorkspace (label = 'review') {
    await requireUserPermission(this, 'copyReviewWorkspace', 'copy source files to a new editable workspace without changing the reviewed workspace')
    if (typeof label !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9 _.-]{0,39}$/.test(label.trim())) throw new Error('Use 1-40 letters, numbers, spaces, dots, underscores or hyphens for the copy name.')
    if (typeof globalThis.crypto?.randomUUID !== 'function') throw new Error('Secure workspace copy naming is unavailable in this browser.')
    if ((typeof window === 'undefined' || typeof window.confirm !== 'function')) throw new Error('The workspace copy confirmation is unavailable.')
    const request = this.currentRequest
    const fileManager = this._deps.fileManager
    const workspaceProvider = this._deps.fileProviders.workspace
    const browserProvider = this._deps.fileProviders.browser
    const context = workspaceProvider.captureMutationContext()
    const token = fileManager.beginReviewedWorkspaceCopy()
    const name = `${label.trim()}-copy-${globalThis.crypto.randomUUID().replace(/-/g, '')}`
    let created = false
    const assertCurrent = () => {
      if (this.currentRequest !== request) throw new Error('The copy request expired; the source workspace was not changed.')
      fileManager.assertReviewedWorkspaceCopy(token, context)
    }
    const checkedWrite = async (result) => {
      if (await result === false) throw new Error('The copied workspace could not be durably saved.')
      assertCurrent()
    }
    let bundle
    try {
      bundle = await fileManager.exportWorkspaceBundle()
      assertCurrent()
      const paths = Object.keys(bundle.files || {}).sort()
      if (!paths.length) throw new Error('There are no exportable source files to copy.')
      const unsafePath = paths.find(path => !isSafeWorkspaceRelativePath(path))
      if (unsafePath) throw new Error(`The source bundle contains an unsafe path: ${unsafePath}`)
      const skipped = bundle.warnings?.length || 0
      if (!window.confirm(`Copy ${paths.length} source file(s) from ${context.workspace} to ${name}?\nThe original stays in Review mode. ${skipped} excluded/generated/binary file(s) will not be copied. No scripts or transactions will run.\n${workspaceExportNotes(bundle)}\n\n${paths.slice(0, 40).join('\n')}${paths.length > 40 ? '\n…' : ''}`)) return { ok: false, code: 'USER_CANCELLED', message: 'Workspace copy cancelled; no files were written.' }
      assertCurrent()
      const root = `browser/${workspaceProvider.workspacesPath}/${name}`
      if (await browserProvider.exists(root)) throw new Error('The copy destination already exists; no files were overwritten.')
      assertCurrent()
      const creation = browserProvider.createDir(root)
      created = creation !== false
      await checkedWrite(creation)
      const dirs = new Set()
      for (const path of paths) {
        const parts = path.split('/')
        for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join('/'))
      }
      for (const dir of [...dirs].sort((a, b) => a.split('/').length - b.split('/').length)) {
        assertCurrent()
        await checkedWrite(browserProvider.createDir(`${root}/${dir}`))
      }
      for (const path of paths) {
        assertCurrent()
        await checkedWrite(browserProvider.set(`${root}/${path}`, bundle.files[path]))
      }
      assertCurrent()
    } catch (error) {
      return { ok: false, code: 'REVIEW_COPY_FAILED', partialWorkspace: created ? name : null, message: `${error.message || 'Workspace copy failed.'}${created ? ` An incomplete copy remains at ${name}; it was not opened.` : ''} The original workspace is unchanged.` }
    } finally {
      fileManager.endWorkspaceMutation(token)
    }
    // Use the existing navigation flow only after every file is durable and
    // the copy lease has ended. Provider-scoped Review keeps the source locked.
    try {
      if (this.currentRequest !== request) throw new Error('The copy request expired before navigation.')
      await this.request.setWorkspace(name)
      return { ok: true, workspace: name, sourceWorkspace: context.workspace, copiedFiles: Object.keys(bundle.files).length, skippedFiles: bundle.warnings?.length || 0, message: `Opened editable copy ${name}. The original remains in Review mode; no scripts or transactions were run.` }
    } catch (error) {
      return { ok: false, code: 'REVIEW_COPY_NAVIGATION_FAILED', workspace: name, saved: true, message: `The copy was saved as ${name}, but could not be opened. Select it from the workspace list. ${error.message || ''}` }
    }
  }

  async renameWorkspace (oldName, workspaceName, suppliedMutationToken) {
    const mutation = this._workspaceMutation('rename workspaces', suppliedMutationToken)
    let releaseEditor
    try {
      // Validate without renaming API callers' nonblank paths; UI trims new names.
      require('../../lib/workspace-name').normalizeNewWorkspaceName(workspaceName)
      if (checkSpecialChars(workspaceName) || checkSlash(workspaceName)) throw new Error('special characters are not allowed')
      if (await this.workspaceExists(workspaceName)) throw new Error('workspace already exists')
      await this._deps.fileProviders.workspace.prepareWorkspace?.(oldName)
      this._deps.fileManager.assertWorkspaceMutationToken(mutation.token)
      const fileManager = this._deps.fileManager
      if (this._deps.fileProviders.workspace.getWorkspace() === oldName && fileManager.currentFile()) {
        // Switching after the rename cannot save through the old provider:
        // that would recreate the source directory with stale workspace state.
        releaseEditor = await fileManager.prepareWorkspaceChange({ lock: true })
      }
      const browserProvider = this._deps.fileProviders.browser
      const workspacesPath = this._deps.fileProviders.workspace.workspacesPath
      await browserProvider.rename('browser/' + workspacesPath + '/' + oldName, 'browser/' + workspacesPath + '/' + workspaceName, true)
    } finally {
      releaseEditor?.()
      if (mutation.owned) this._deps.fileManager.endWorkspaceMutation(mutation.token)
    }
  }

  /** these are called by the react component, action is already finished whent it's called */
  async setWorkspace (workspace, setEvent = true, syncComponent = false, suppliedMutationToken, cloneTransitionId) {
    await requireUserPermission(this, 'setWorkspace', 'change the current workspace')
    const mutation = this._workspaceMutation('switch workspaces', suppliedMutationToken, cloneTransitionId)
    try {
      if (typeof workspace === 'string') workspace = { name: workspace, isLocalhost: false }
      if (syncComponent && this.request.setWorkspace) return await this.request.setWorkspace(workspace.name, mutation.token)
      if (workspace.isLocalhost) {
        // remixd's provider can finish its handshake while the plugin manager
        // is still inside toggleActive(). Its init callback calls back into
        // this method before the manager has added remixd to actives. Asking
        // the manager to activate remixd again from that callback recursively
        // toggles the same plugin and leaves it deactivated. A call originating
        // from remixd is already part of that activation; let it publish the
        // localhost workspace without re-entering the manager.
        const caller = this.currentRequest && this.currentRequest.from
        // The daemon emits `connected` before the workspace component's
        // listener publishes localhost. In that callback the provider is
        // already live; trying to activate remixd again (and awaiting the
        // handle's own initialisation promise) deadlocks the workspace lease.
        // Let the existing connection proceed and only activate when this is
        // a genuinely disconnected workspace request.
        if (caller !== 'remixd' && !this._deps.fileProviders.localhost.isConnected()) {
          this.remixdHandle.requestWorkspaceActivation()
          try {
            await this.call('manager', 'activatePlugin', 'remixd')
            await this.remixdHandle.whenReady()
          } finally {
            this.remixdHandle.clearWorkspaceActivationRequest()
          }
        }
      } else if (this._deps.fileProviders.localhost.isConnected() && await this.call('manager', 'isActive', 'remixd')) {
      // Wait for the disconnect event to settle before publishing the browser
      // workspace. The Workspace component has already recorded the user's
      // destination, so the event only hides the localhost tree.
        await this.call('manager', 'deactivatePlugin', 'remixd')
      }
      if (setEvent) {
        this._deps.fileManager.setMode(workspace.isLocalhost ? 'localhost' : 'browser')
        this.emit('setWorkspace', workspace)
      }
      this._deps.fileManager.events.emit('workspaceChanged')
    } finally {
      if (mutation.owned) this._deps.fileManager.endWorkspaceMutation(mutation.token)
    }
  }

  workspaceRenamed (workspace) {
    this.emit('renameWorkspace', workspace)
  }

  workspaceDeleted (workspace) {
    this.emit('deleteWorkspace', workspace)
  }

  workspaceCreated (workspace) {
    this.emit('createWorkspace', workspace)
  }
  /** end section */
}
