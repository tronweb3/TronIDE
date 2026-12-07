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

import { ResolveDirectory, Filelist } from './types' // eslint-disable-line
import * as fs from 'fs-extra'
import * as isbinaryfile from 'isbinaryfile'
import * as pathModule from 'path'
import { isStagingPath } from './staging-recovery'
/**
 * returns the absolute path of the given @arg path
 *
 * @param {String} path - relative path (Unix style which is the one used by Remix IDE)
 * @param {String} sharedFolder - absolute shared path. platform dependent representation.
 * @return {String} platform dependent absolute path (/home/user1/.../... for unix, c:\user\...\... for windows)
 */
function absolutePath (path: string, sharedFolder:string): string {
  if (path !== '/' && (pathModule.isAbsolute(path) || /^[a-z]:[\\/]/i.test(path) || /^\\\\/.test(path) || (process.platform === 'win32' && (/^[a-z]:/i.test(path) || path.includes('\\'))))) {
    throw new Error('Use a relative path inside the shared folder.')
  }
  path = normalizePath(path)
  if (isStagingPath(path)) throw new Error('Local save recovery files are reserved for the helper.')
  path = pathModule.resolve(sharedFolder, path)
  const sharedRoot = pathModule.resolve(process.cwd(), sharedFolder)
  if (!isSubDirectory(sharedRoot, path)) throw new Error('Cannot read/write to path outside shared folder.')
  assertNoSymlinkComponents(sharedRoot, path)
  return path
}

/**
 * Keep the lexical path check above from being bypassed by a symlink in an
 * existing parent directory. Missing leaf components are allowed (writes and
 * mkdir create them), but every component that already exists must be a real
 * directory/file inside the shared tree.
 */
function assertNoSymlinkComponents (sharedRoot: string, target: string): void {
  let rootStat
  try {
    rootStat = fs.lstatSync(sharedRoot)
  } catch (error) {
    throw new Error('Shared folder is not available.')
  }
  if (rootStat.isSymbolicLink()) throw new Error('Symbolic links are not allowed in the shared folder.')

  const relative = pathModule.relative(sharedRoot, target)
  let current = sharedRoot
  for (const component of relative ? relative.split(pathModule.sep) : []) {
    current = pathModule.join(current, component)
    try {
      if (fs.lstatSync(current).isSymbolicLink()) {
        throw new Error('Symbolic links are not allowed in the shared folder.')
      }
    } catch (error) {
      if (error && error.code === 'ENOENT') break
      throw error
    }
  }
}

/**
 * returns a true if child is sub-directory of parent.
 *
 * @param {String} parent - path to parent directory
 * @param {String} child - child path
 * @return {Boolean}
 */
function isSubDirectory (parent: string, child: string) {
  if (!parent) return false
  if (parent === child) return true
  const relative = pathModule.relative(parent, child)

  return !!relative && !pathModule.isAbsolute(relative) && relative.split(pathModule.sep)[0] !== '..'
}

/**
 * return the relative path of the given @arg path
 *
 * @param {String} path - absolute platform dependent path
 * @param {String} sharedFolder - absolute shared path. platform dependent representation
 * @return {String} relative path (Unix style which is the one used by Remix IDE)
 */
function relativePath (path: string, sharedFolder: string): string {
  const relative: string = pathModule.relative(sharedFolder, path)

  return normalizePath(relative)
}

function normalizePath (path: string): string {
  if (path === '/') path = './'
  if (process.platform === 'win32') {
    return path.replace(/\\/g, '/')
  }
  return path
}

function walkSync (dir: string, filelist: Filelist, sharedFolder: string): Filelist {
  const files: string[] = fs.readdirSync(dir)

  filelist = filelist || {}
  files.forEach(function (file) {
    if (isStagingPath(file)) return
    const subElement = pathModule.join(dir, file)
    let isSymbolicLink

    try {
      isSymbolicLink = !fs.lstatSync(subElement).isSymbolicLink()
    } catch (error) {
      isSymbolicLink = false
    }

    if (isSymbolicLink) {
      if (fs.statSync(subElement).isDirectory()) {
        filelist = walkSync(subElement, filelist, sharedFolder)
      } else {
        const relative = relativePath(subElement, sharedFolder)

        filelist[relative] = isbinaryfile.sync(subElement)
      }
    }
  })
  return filelist
}

function resolveDirectory (dir: string, sharedFolder: string): ResolveDirectory {
  const ret: ResolveDirectory = {}
  const files: string[] = fs.readdirSync(dir)

  files.forEach(function (file) {
    if (isStagingPath(file)) return
    const subElement = pathModule.join(dir, file)
    let isSymbolicLink

    try {
      isSymbolicLink = !fs.lstatSync(subElement).isSymbolicLink()
    } catch (error) {
      isSymbolicLink = false
    }
    if (isSymbolicLink) {
      const relative: string = relativePath(subElement, sharedFolder)

      ret[relative] = { isDirectory: fs.statSync(subElement).isDirectory() }
    }
  })
  return ret
}

/**
 * returns the absolute path of the given @arg url
 *
 * @param {String} url - Remix-IDE URL instance
 * @return {String} extracted domain name from url
 */
function getDomain (url: string) {
  // eslint-disable-next-line
  const domainMatch = url.match(/^(?:https?:\/\/)?(?:[^@\n]+@)?(?:www\.)?([^:\/\n?]+)/img)

  return domainMatch ? domainMatch[0] : null
}

export { absolutePath, relativePath, walkSync, resolveDirectory, getDomain }
