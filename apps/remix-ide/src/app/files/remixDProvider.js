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
const FileProvider = require('./fileProvider')
const { uiError, isUiError } = require('../../../../../libs/remix-ui/i18n/messages')

module.exports = class RemixDProvider extends FileProvider {
  constructor (appManager) {
    super('localhost')
    this._appManager = appManager
    this.error = { EEXIST: 'File already exists' }
    this._isReady = false
    this._connectionEpoch = 0
    this._readOnlyFiles = {}
    this._readOnlyMode = false
    this._reviewMode = false
    this.filesContent = {}
    this.files = {}
    this._eventsRegistered = false
    this._formatEpoch = 0
    this._sourceEpoch = 0
    this._compilationSources = new Map()
  }

  _registerEvent () {
    if (this._eventsRegistered) return
    this._eventsRegistered = true
    var remixdEvents = ['connecting', 'connected', 'errored', 'closed']
    remixdEvents.forEach((value) => {
      this._appManager.on('remixd', value, (event) => {
        this._formatEpoch++
        this._resetCompilationSources()
        this.event.emit(value, event)
      })
    })

    this._appManager.on('remixd', 'folderAdded', (path) => {
      this.event.emit('folderAdded', path)
    })

    this._appManager.on('remixd', 'fileAdded', (path) => {
      this.event.emit('fileAdded', path)
    })

    this._appManager.on('remixd', 'fileChanged', (path) => {
      this.event.emit('fileChanged', path)
    })

    this._appManager.on('remixd', 'fileRemoved', (path) => {
      this.event.emit('fileRemoved', path)
    })

    this._appManager.on('remixd', 'fileRenamed', (oldPath, newPath) => {
      this.event.emit('fileRenamed', oldPath, newPath)
    })

    this._appManager.on('remixd', 'rootFolderChanged', () => {
      this._formatEpoch++
      this._resetCompilationSources()
      this.event.emit('rootFolderChanged')
    })
  }

  isConnected () {
    return this._isReady
  }

  invalidateConnection () {
    this._rememberLocalSessions?.()
    this._connectionEpoch++
    this._formatEpoch++
    this._resetCompilationSources()
    this._isReady = false
  }

  close (cb) {
    this.invalidateConnection()
    cb()
    this.event.emit('disconnected')
  }

  preInit () {
    this.event.emit('loading')
  }

  init (cb) {
    if (this._isReady) return cb && cb()
    const epoch = this._connectionEpoch
    this._appManager.call('remixd', 'folderIsReadOnly', {})
      .then(async (result) => {
        if (epoch !== this._connectionEpoch) throw new Error('Local connection changed during initialization.')
        await this.beforeReady?.()
        if (epoch !== this._connectionEpoch) throw new Error('Local connection changed during initialization.')
        this._isReady = true
        this._readOnlyMode = result
        this._registerEvent()
        this.event.emit('connected')
        cb && cb()
      }).catch((error) => {
        cb && cb(error)
      })
  }

  exists (path) {
    if (!this._isReady) throw new Error('provider not ready')
    const unprefixedpath = this.removePrefix(path)

    return this._appManager.call('remixd', 'exists', { path: unprefixedpath })
      .then((result) => {
        return result
      })
      .catch((error) => {
        throw new Error(error)
      })
  }

  getNormalizedName (path) {
    return path
  }

  _resetCompilationSources () {
    this._sourceEpoch++
    this._compilationSources.clear()
  }

  captureCompilationSourceContext () {
    if (!this._isReady) throw new Error('provider not ready')
    return this._sourceEpoch
  }

  recordCompilationSource (source, path, epoch) {
    if (!this._isReady || epoch !== this._sourceEpoch) throw new Error('Local source connection changed during compilation.')
    if (typeof source !== 'string' || typeof path !== 'string' || !/^localhost\/(node_modules|installed_contracts)\//.test(path) || path.includes('\\') || path.split('/').includes('..')) throw new Error('Invalid compiled dependency path.')
    this._compilationSources.set(source, path)
  }

  getPathFromUrl (path) {
    return this._isReady ? (this._compilationSources.get(path) || path) : path
  }

  get (path, cb) {
    if (!this._isReady) return cb && cb('provider not ready')
    var unprefixedpath = this.removePrefix(path)
    const epoch = this._connectionEpoch
    this._appManager.call('remixd', 'get', { path: unprefixedpath })
      .then((file) => {
        if (!this._isReady || epoch !== this._connectionEpoch) throw new Error('Local connection changed during file read.')
        this.filesContent[path] = file.content
        if (file.readonly) { this._readOnlyFiles[path] = 1 }
        cb(null, file.content)
      }).catch((error) => {
        // A cached dependency is not evidence that its disk bytes are current.
        // Keep the existing editor intact, but fail this read explicitly.
        return cb(error)
      })
  }

  // Formatting needs a daemon-side compare-and-write, not two independent
  // get/set RPCs. Keep this capability separate from generic workspace APIs.
  async captureFormatContext () {
    if (!this._isReady) throw new Error('provider not ready')
    const epoch = this._formatEpoch
    let token
    try { token = await this._appManager.call('remixd', 'getMutationContext') } catch (_) { /* legacy daemon */ }
    if (typeof token !== 'string' || !token) {
      const error = new Error('This remixd version does not support safe formatting.')
      error.code = 'FORMAT_PROVIDER_UNSUPPORTED'
      throw error
    }
    if (!this._isReady || epoch !== this._formatEpoch) throw this._formatChangedError()
    return { type: 'local-format', token, epoch }
  }

  _formatChangedError () {
    const error = new Error('The local file or connection changed during formatting.')
    error.code = 'AI_FILE_CHANGED'
    return error
  }

  async setFormattedIfUnchanged (path, content, expected, cb, context) {
    try {
      if (!this._isReady || context?.epoch !== this._formatEpoch || !context?.token) throw this._formatChangedError()
      if (this.isReadOnly(path)) throw new Error('Cannot write file: read-only mode selected')
      if (!expected?.exists || typeof expected.content !== 'string') throw this._formatChangedError()
      const written = await this._appManager.call('remixd', 'setIfUnchanged', {
        path: this.removePrefix(path), content, expectedContent: expected.content, mutationToken: context.token
      })
      if (written !== true) throw this._formatChangedError()
      if (!this._isReady || context.epoch !== this._formatEpoch) {
        const error = this._formatChangedError()
        error.fileWritten = true
        throw error
      }
      this.filesContent[path] = content
      this._localSaveAcknowledged(path, content, context.epoch)
      cb(null)
    } catch (error) { cb(error) }
  }

  _localSaveAcknowledged (path, content, epoch) {
    if (!this._hasLocalSaveObserver) return
    // UI bookkeeping must not add a new await or turn an acknowledged write
    // into a failed save. The observer rechecks epoch/cache/editor identity.
    import(/* webpackChunkName: "local-save-feedback" */ './local-save-error.js').then(({ localSaveAcknowledged }) => localSaveAcknowledged(this, path, content, epoch)).catch(() => {})
  }

  async set (path, content, cb) {
    try { this._assertReviewWritable() } catch (error) { if (cb) return cb(error); throw error }
    if (!this._isReady) return cb && cb('provider not ready')
    const unprefixedpath = this.removePrefix(path)
    const epoch = this._formatEpoch

    const write = this._reconnectSave?.(path, content) || this._appManager.call('remixd', 'set', { path: unprefixedpath, content: content, expectedRoot: this._sharedFolderIdentity })
    return write.then(async (result) => {
      if (result === false || !this._isReady || epoch !== this._formatEpoch) throw new Error('The local save was not acknowledged for the current connection.')
      if (result !== false && this._isReady && epoch === this._formatEpoch) this.filesContent[path] = content
      this._localSaveAcknowledged(path, content, epoch)
      if (cb) return cb(null, result)
    }).catch(async (cause) => {
      let error
      try {
        const { localSaveError } = await import(/* webpackChunkName: "local-save-feedback" */ './local-save-error.js')
        error = localSaveError(cause, this, epoch)
      } catch (_) { error = isUiError(cause) ? cause : Object.defineProperty(Object.assign(uiError('This file has unsaved changes. Save or copy your edits before closing it.'), { code: 'LOCAL_SAVE_FAILED' }), 'cause', { value: cause }) }
      if (cb) return cb(error)
      throw error
    })
  }

  async createDir (path, cb) {
    try { this._assertReviewWritable() } catch (error) { if (cb) return cb(error); throw error }
    if (!this._isReady) return cb && cb('provider not ready')
    const unprefixedpath = this.removePrefix(path)

    return this._appManager.call('remixd', 'createDir', { path: unprefixedpath })
  }

  setWorkspaceReviewMode (enabled) {
    if (this._reviewMode !== (enabled === true)) this._formatEpoch++
    this._reviewMode = enabled === true
  }

  _assertReviewWritable () {
    if (this._reviewMode) throw Object.assign(new Error('Local file changes are blocked in Review mode.'), { code: 'REVIEW_MODE' })
  }

  // Source permissions remain distinct from the temporary workspace Review
  // lock, so leaving Review can save a writable pre-existing editor draft.
  isSourceReadOnly (path) {
    return this._readOnlyMode || this._readOnlyFiles[path] === 1
  }

  isReadOnly (path) {
    return this._reviewMode || this.isSourceReadOnly(path)
  }

  remove (path) {
    return new Promise((resolve, reject) => {
      this._assertReviewWritable()
      if (!this._isReady) return reject(new Error('provider not ready'))
      const cacheKey = path
      const unprefixedpath = this.removePrefix(path)
      this._appManager.call('remixd', 'remove', { path: unprefixedpath })
        .then(result => {
          delete this.filesContent[cacheKey]
          delete this._readOnlyFiles[cacheKey]
          resolve(true)
          this.init()
        }).catch(error => {
          if (error) console.log(error)
          resolve(false)
        })
    })
  }

  rename (oldPath, newPath, isFolder) {
    try { this._assertReviewWritable() } catch (error) { return Promise.reject(error) }
    const oldCacheKey = oldPath
    const newCacheKey = newPath
    const unprefixedoldPath = this.removePrefix(oldPath)
    const unprefixednewPath = this.removePrefix(newPath)
    if (!this._isReady) return new Promise((resolve, reject) => reject(new Error('provider not ready')))
    return this._appManager.call('remixd', 'rename', { oldPath: unprefixedoldPath, newPath: unprefixednewPath })
      .then(result => {
        this.filesContent[newCacheKey] = this.filesContent[oldCacheKey]
        this._readOnlyFiles[newCacheKey] = this._readOnlyFiles[oldCacheKey]
        delete this.filesContent[oldCacheKey]
        delete this._readOnlyFiles[oldCacheKey]
        this.init(() => {
          this.event.emit('fileRenamed', unprefixedoldPath, unprefixednewPath, isFolder)
        })
        return result
      }).catch(error => {
        console.log(error)
        if (this.error[error.code]) error = this.error[error.code]
        this.event.emit('fileRenamedError', this.error[error.code])
      })
  }

  isExternalFolder (path) {
    return false
  }

  removePrefix (path) {
    path = path.indexOf(this.type) === 0 ? path.replace(this.type, '') : path
    if (path[0] === '/') return path.substring(1)
    if (path === '') return '/'
    return path
  }

  resolveDirectory (path, callback) {
    var self = this
    if (path[0] === '/') path = path.substring(1)
    if (!path) return callback(null, { [self.type]: { } })
    const unprefixedpath = this.removePrefix(path)

    if (!this._isReady) return callback && callback('provider not ready')
    this._appManager.call('remixd', 'resolveDirectory', { path: unprefixedpath }).then((result) => {
      callback(null, result)
    }).catch(callback)
  }

  async isDirectory (path) {
    const unprefixedpath = this.removePrefix(path)
    if (!this._isReady) throw new Error('provider not ready')
    return await this._appManager.call('remixd', 'isDirectory', { path: unprefixedpath })
  }

  async isFile (path) {
    const unprefixedpath = this.removePrefix(path)
    if (!this._isReady) throw new Error('provider not ready')
    return await this._appManager.call('remixd', 'isFile', { path: unprefixedpath })
  }
}
