/*
 * Original work Copyright © 2018-2021 Remix Team
 * Licensed under the Apache License, Version 2.0.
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

import { PluginClient } from '@remixproject/plugin'
import { SharedFolderArgs, TrackDownStreamUpdate, Filelist, ResolveDirectory, FileContent } from '../types' // eslint-disable-line
import * as WS from 'ws' // eslint-disable-line
import * as utils from '../utils'
import * as chokidar from 'chokidar'
import * as fs from 'fs-extra'
import { randomBytes, createHash } from 'crypto'
import * as isbinaryfile from 'isbinaryfile'
import { atomicWriteFile } from '../atomic-write'
import { recoverInterruptedStages, isStagingPath } from '../staging-recovery'

// Serialize daemon writes across connections. The compare and synchronous
// write below run in one queued turn; no ordinary set can overtake the check.
const fileWrites = new Map<string, Promise<any>>()
let writesStopping = false
export async function stopFileWrites (): Promise<void> {
  writesStopping = true
  await Promise.all(Array.from(fileWrites.values(), pending => pending.catch(() => {})))
}
function queueFileWrite<T> (path: string, operation: () => T | Promise<T>): Promise<T> {
  if (writesStopping) return Promise.reject(new Error('The local helper is stopping; the file was not saved.'))
  const previous = fileWrites.get(path) || Promise.resolve()
  const next = previous.catch(() => {}).then(operation)
  fileWrites.set(path, next)
  const clear = () => { if (fileWrites.get(path) === next) fileWrites.delete(path) }
  next.then(clear, clear)
  return next
}

export class RemixdClient extends PluginClient {
  methods: Array<string>
  trackDownStreamUpdate: TrackDownStreamUpdate = {}
  websocket: WS
  currentSharedFolder: string
  private mutationToken = randomBytes(16).toString('hex')

  constructor (private readOnly = false) {
    super()
    this.methods = ['folderIsReadOnly', 'getSharedFolderIdentity', 'getMutationContext', 'setIfUnchanged', 'resolveDirectory', 'get', 'exists', 'isFile', 'set', 'rename', 'remove', 'isDirectory', 'list', 'createDir', 'canDeactivate']
  }

  setWebSocket (websocket: WS): void {
    this.websocket = websocket
  }

  sharedFolder (currentSharedFolder: string): void {
    // Validate and canonicalize the root once so list/watch operations cannot
    // bypass the path and symlink boundary enforced by absolutePath.
    this.currentSharedFolder = utils.absolutePath('./', currentSharedFolder)
    const recovery = recoverInterruptedStages(this.currentSharedFolder)
    if (recovery.retained) console.warn(`[WARN] ${recovery.retained} interrupted save record(s) retained for manual recovery. Inspect the private .env.tronide-write-* files in the shared folder before removing them. No content was replayed.`)
    this.mutationToken = randomBytes(16).toString('hex')
    if (this.isLoaded) this.emit('rootFolderChanged')
  }

  list (): Filelist {
    try {
      return utils.walkSync(this.currentSharedFolder, {}, this.currentSharedFolder)
    } catch (e) {
      throw new Error(e)
    }
  }

  resolveDirectory (args: SharedFolderArgs): ResolveDirectory {
    try {
      const path = utils.absolutePath(args.path, this.currentSharedFolder)
      const result = utils.resolveDirectory(path, this.currentSharedFolder)

      return result
    } catch (e) {
      throw new Error(e)
    }
  }

  folderIsReadOnly (): boolean {
    return this.readOnly
  }

  getSharedFolderIdentity (): string {
    const root = fs.realpathSync(this.currentSharedFolder)
    const stat = fs.statSync(root)
    // Stable across helper restarts, but not a replacement directory at the
    // same path. Do not expose the user's absolute path to the web UI.
    return createHash('sha256').update(JSON.stringify([root, stat.dev, stat.ino])).digest('hex')
  }

  async get (args: SharedFolderArgs): Promise<FileContent> {
    const path = utils.absolutePath(args.path, this.currentSharedFolder)
    if (!fs.existsSync(path)) throw new Error('File not found ' + path)
    if (!isRealPath(path)) throw new Error('Symbolic links are not allowed in the shared folder.')
    const isBinary = await new Promise<boolean>((resolve, reject) => {
      isbinaryfile(path, (error: Error, binary: boolean) => error ? reject(error) : resolve(binary))
    })
    if (isBinary) return { content: '<binary content not displayed>', readonly: true }
    return { content: await fs.readFile(path, 'utf8'), readonly: false }
  }

  exists (args: SharedFolderArgs): boolean {
    try {
      const path = utils.absolutePath(args.path, this.currentSharedFolder)

      return fs.existsSync(path)
    } catch (error) {
      throw new Error(error)
    }
  }

  async set (args: SharedFolderArgs): Promise<boolean> {
    if (this.readOnly) throw new Error('Cannot write file: read-only mode selected')
    const path = utils.absolutePath(args.path, this.currentSharedFolder)
    const root = this.currentSharedFolder
    const token = this.mutationToken
    const assertTarget = () => {
      if (token !== this.mutationToken || root !== this.currentSharedFolder || utils.absolutePath(args.path, root) !== path) throw new Error('The shared folder changed before the write.')
      if (args.expectedRoot && args.expectedRoot !== this.getSharedFolderIdentity()) throw new Error('The shared folder changed before the write.')
    }
    return queueFileWrite(path, async () => {
      assertTarget()
      const exists = fs.existsSync(path)

      if (exists && !isRealPath(path)) throw new Error('Symbolic links are not allowed in the shared folder.')
      if (args.content === 'undefined') throw new Error('trying to write "undefined" ! stopping.')
      if (!exists && args.path.indexOf('/') !== -1) {
        // Create and validate the parent before writing the new leaf. The old
        // implementation only checked the leaf when it already existed, which
        // allowed writes through a symlinked parent directory.
        await this.createDir({ path: args.path.substr(0, args.path.lastIndexOf('/')) })
      }
      assertTarget()
      atomicWriteFile(path, args.content, assertTarget, root)
      this.trackDownStreamUpdate[path] = path
      if (!exists) this.emit('fileAdded', args.path)
      else this.emit('fileChanged', args.path)
      return true
    })
  }

  getMutationContext (): string {
    return this.mutationToken
  }

  async setIfUnchanged (args: { path: string, content: string, expectedContent: string, mutationToken: string, expectedRoot?: string }): Promise<boolean> {
    if (this.readOnly) throw new Error('Cannot write file: read-only mode selected')
    if (!args || typeof args.content !== 'string' || typeof args.expectedContent !== 'string') throw new Error('Invalid format content')
    const path = utils.absolutePath(args.path, this.currentSharedFolder)
    return queueFileWrite(path, () => {
      if (args.mutationToken !== this.mutationToken || (args.expectedRoot && args.expectedRoot !== this.getSharedFolderIdentity())) return false
      // Revalidate the path after queued work, then compare the real saved
      // bytes, never a browser cache. Existing files only; no silent creation.
      if (utils.absolutePath(args.path, this.currentSharedFolder) !== path || !fs.existsSync(path)) return false
      if (!isRealPath(path) || !fs.statSync(path).isFile()) throw new Error('Symbolic links are not allowed in the shared folder.')
      if (fs.readFileSync(path, 'utf8') !== args.expectedContent) return false
      const saved = atomicWriteFile(path, args.content, () => {
        if (args.mutationToken !== this.mutationToken || (args.expectedRoot && args.expectedRoot !== this.getSharedFolderIdentity())) return false
        return utils.absolutePath(args.path, this.currentSharedFolder) === path && fs.existsSync(path) && fs.readFileSync(path, 'utf8') === args.expectedContent
      }, this.currentSharedFolder)
      if (!saved) return false
      this.trackDownStreamUpdate[path] = path
      if (this.isLoaded) this.emit('fileChanged', args.path)
      return true
    })
  }

  async createDir (args: SharedFolderArgs): Promise<boolean> {
    if (this.readOnly) throw new Error('Cannot create folder: read-only mode selected')
    const paths = args.path.split('/').filter(value => value)
    if (paths.length && paths[0] === '') paths.shift()
    let currentCheck = ''
    for (const value of paths) {
      currentCheck = currentCheck ? currentCheck + '/' + value : value
      const path = utils.absolutePath(currentCheck, this.currentSharedFolder)
      if (!fs.existsSync(path)) {
        await fs.mkdirp(path)
        this.emit('folderAdded', currentCheck)
      } else if (!isRealPath(path)) {
        throw new Error('Symbolic links are not allowed in the shared folder.')
      }
    }
    return true
  }

  rename (args: SharedFolderArgs): Promise<boolean> {
    try {
      return new Promise((resolve, reject) => {
        if (this.readOnly) return reject(new Error('Cannot rename file: read-only mode selected'))
        const oldpath = utils.absolutePath(args.oldPath, this.currentSharedFolder)

        if (!fs.existsSync(oldpath)) {
          return reject(new Error('File not found ' + oldpath))
        }
        const newpath = utils.absolutePath(args.newPath, this.currentSharedFolder)

        if (!isRealPath(oldpath)) return reject(new Error('Symbolic links are not allowed in the shared folder.'))
        fs.move(oldpath, newpath, (error: Error) => {
          if (error) {
            console.log(error)
            return reject(error.message)
          }
          this.emit('fileRenamed', args.oldPath, args.newPath)
          resolve(true)
        })
      })
    } catch (error) {
      throw new Error(error)
    }
  }

  remove (args: SharedFolderArgs): Promise<boolean> {
    try {
      return new Promise((resolve, reject) => {
        if (this.readOnly) return reject(new Error('Cannot remove file: read-only mode selected'))
        const path = utils.absolutePath(args.path, this.currentSharedFolder)

        if (!fs.existsSync(path)) return reject(new Error('File not found ' + path))
        if (!isRealPath(path)) return reject(new Error('Symbolic links are not allowed in the shared folder.'))
        // Saving the content of the item{folder} before removing it
        const ls = []
        try {
          const resolveList = (path) => {
            if (!this._isFile(path)) {
              const list = utils.resolveDirectory(path, this.currentSharedFolder)
              Object.keys(list).forEach(itemPath => {
                if (list[itemPath].isDirectory) {
                  resolveList(`${this.currentSharedFolder}/${itemPath}`)
                }
                ls.push(itemPath)
              })
            }
          }
          resolveList(path)
          ls.push(args.path)
        } catch (e) {
          throw new Error(e)
        }
        return fs.remove(path, (error: Error) => {
          if (error) {
            console.log(error)
            return reject(new Error('Failed to remove file/directory: ' + error))
          }
          for (const file in ls) {
            this.emit('fileRemoved', ls[file])
          }

          resolve(true)
        })
      })
    } catch (error) {
      throw new Error(error)
    }
  }

  _isFile (path: string): boolean {
    try {
      return fs.statSync(path).isFile()
    } catch (error) {
      throw new Error(error)
    }
  }

  isDirectory (args: SharedFolderArgs): boolean {
    try {
      const path = utils.absolutePath(args.path, this.currentSharedFolder)
      return fs.statSync(path).isDirectory()
    } catch (error) {
      throw new Error(error)
    }
  }

  isFile (args: SharedFolderArgs): boolean {
    try {
      const path = utils.absolutePath(args.path, this.currentSharedFolder)
      return fs.statSync(path).isFile()
    } catch (error) {
      throw new Error(error)
    }
  }

  setupNotifications (path: string): void {
    const absPath = utils.absolutePath('./', path)

    if (!isRealPath(absPath)) return
    const watcher = chokidar.watch(path, { depth: 0, ignorePermissionErrors: true, ignored: isStagingPath })
    console.log('setup notifications for ' + path)
    /* we can't listen on created file / folder
    watcher.on('add', (f, stat) => {
      isbinaryfile(f, (error, isBinary) => {
        if (error) console.log(error)
        console.log('add', f)
        this.emit('created', { path: utils.relativePath(f, this.currentSharedFolder), isReadOnly: isBinary, isFolder: false })
      })
    })
    watcher.on('addDir', (f, stat) => {
      this.emit('created', { path: utils.relativePath(f, this.currentSharedFolder), isReadOnly: false, isFolder: true })
    })
    */
    watcher.on('change', (f: string) => {
      if (this.trackDownStreamUpdate[f]) {
        delete this.trackDownStreamUpdate[f]
        return
      }
      this.emit('changed', utils.relativePath(f, this.currentSharedFolder))
    })
    watcher.on('unlink', (f: string) => {
      this.emit('removed', utils.relativePath(f, this.currentSharedFolder), false)
    })
    watcher.on('unlinkDir', (f: string) => {
      this.emit('removed', utils.relativePath(f, this.currentSharedFolder), true)
    })
  }
}

function isRealPath (path: string): boolean {
  const realPath = fs.realpathSync(path)
  const isRealPath = path === realPath
  const mes = '[WARN] Symbolic link modification not allowed : ' + path + ' | ' + realPath

  if (!isRealPath) {
    console.log('\x1b[33m%s\x1b[0m', mes)
    // throw new Error(mes)
  }
  return isRealPath
}
