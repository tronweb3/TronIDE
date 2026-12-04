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

import * as _ from 'lodash'
import { extractNameFromKey } from '../utils'
interface Action {
    type: string;
    payload: Record<string, any>;
}

export const fileSystemInitialState = {
  files: {
    files: [],
    expandPath: [],
    blankPath: null,
    isRequesting: false,
    isSuccessful: false,
    error: null
  },
  provider: {
    provider: null,
    isRequesting: false,
    isSuccessful: false,
    error: null
  },
  notification: {
    title: null,
    message: null,
    actionOk: () => {},
    actionCancel: () => {},
    labelOk: null,
    labelCancel: null
  }
}

export const fileSystemReducer = (state = fileSystemInitialState, action: Action) => {
  switch (action.type) {
    case 'FETCH_DIRECTORY_REQUEST': {
      return {
        ...state,
        files: {
          ...state.files,
          isRequesting: true,
          isSuccessful: false,
          error: null
        }
      }
    }
    case 'FETCH_DIRECTORY_SUCCESS': {
      return {
        ...state,
        files: {
          ...state.files,
          files: { [action.payload.path]: mergeDirectoryEntries(state.files.files[action.payload.path], action.payload.files[action.payload.path]) },
          isRequesting: false,
          isSuccessful: true,
          error: null
        }
      }
    }
    case 'FETCH_DIRECTORY_ERROR': {
      return {
        ...state,
        files: {
          ...state.files,
          isRequesting: false,
          isSuccessful: false,
          error: action.payload
        }
      }
    }
    case 'RESOLVE_DIRECTORY_REQUEST': {
      return {
        ...state,
        files: {
          ...state.files,
          isRequesting: true,
          isSuccessful: false,
          error: null
        }
      }
    }
    case 'RESOLVE_DIRECTORY_SUCCESS': {
      return {
        ...state,
        files: {
          ...state.files,
          files: resolveDirectory(state.provider.provider, action.payload.path, state.files.files, action.payload.files),
          isRequesting: false,
          isSuccessful: true,
          error: null
        }
      }
    }
    case 'RESOLVE_DIRECTORY_ERROR': {
      return {
        ...state,
        files: {
          ...state.files,
          isRequesting: false,
          isSuccessful: false,
          error: action.payload
        }
      }
    }
    case 'FETCH_PROVIDER_REQUEST': {
      return {
        ...state,
        provider: {
          ...state.provider,
          isRequesting: true,
          isSuccessful: false,
          error: null
        }
      }
    }
    case 'FETCH_PROVIDER_SUCCESS': {
      return {
        ...state,
        provider: {
          ...state.provider,
          provider: action.payload,
          isRequesting: false,
          isSuccessful: true,
          error: null
        }
      }
    }
    case 'FETCH_PROVIDER_ERROR': {
      return {
        ...state,
        provider: {
          ...state.provider,
          isRequesting: false,
          isSuccessful: false,
          error: action.payload
        }
      }
    }
    case 'ADD_INPUT_FIELD': {
      return {
        ...state,
        files: {
          ...state.files,
          files: addInputField(state.provider.provider, action.payload.path, state.files.files, action.payload.files),
          blankPath: action.payload.path,
          isRequesting: false,
          isSuccessful: true,
          error: null
        }
      }
    }
    case 'REMOVE_INPUT_FIELD': {
      return {
        ...state,
        files: {
          ...state.files,
          files: removeInputField(state.provider.provider, state.files.blankPath, state.files.files),
          blankPath: null,
          isRequesting: false,
          isSuccessful: true,
          error: null
        }
      }
    }
    case 'FILE_ADDED': {
      return {
        ...state,
        files: {
          ...state.files,
          files: fileAdded(state.provider.provider, action.payload.path, state.files.files, action.payload.files),
          expandPath: [...new Set([...state.files.expandPath, action.payload.path])],
          isRequesting: false,
          isSuccessful: true,
          error: null
        }
      }
    }
    case 'FOLDER_ADDED': {
      return {
        ...state,
        files: {
          ...state.files,
          files: folderAdded(state.provider.provider, action.payload.path, state.files.files, action.payload.files),
          expandPath: [...new Set([...state.files.expandPath, action.payload.path])],
          isRequesting: false,
          isSuccessful: true,
          error: null
        }
      }
    }
    case 'FILE_REMOVED': {
      return {
        ...state,
        files: {
          ...state.files,
          files: fileRemoved(state.provider.provider, action.payload.path, action.payload.removePath, state.files.files),
          isRequesting: false,
          isSuccessful: true,
          error: null
        }
      }
    }
    case 'FILE_RENAMED': {
      return {
        ...state,
        files: {
          ...state.files,
          files: fileRenamed(state.provider.provider, action.payload.path, action.payload.removePath, state.files.files, action.payload.files),
          isRequesting: false,
          isSuccessful: true,
          error: null
        }
      }
    }
    case 'DISPLAY_NOTIFICATION': {
      return {
        ...state,
        notification: {
          title: action.payload.title,
          message: action.payload.message,
          actionOk: action.payload.actionOk || fileSystemInitialState.notification.actionOk,
          actionCancel: action.payload.actionCancel || fileSystemInitialState.notification.actionCancel,
          labelOk: action.payload.labelOk,
          labelCancel: action.payload.labelCancel
        }
      }
    }
    case 'HIDE_NOTIFICATION': {
      return {
        ...state,
        notification: fileSystemInitialState.notification
      }
    }
    default:
      throw new Error()
  }
}

// Each reload is an authoritative listing of this directory: absent children
// were removed, not merely omitted from a patch. Keep live input placeholders
// and loaded descendants of surviving directories until their listings arrive.
const mergeDirectoryEntries = (previous = {}, incoming = {}) => Object.fromEntries(
  Object.entries({
    ...Object.fromEntries(Object.entries(previous).filter(([key, node]: [string, any]) => key.endsWith('/blank') && node.name === '')),
    ...incoming
  }).map(([key, node]: [string, any]) => [key,
    node.isDirectory && node.name !== '' && previous[key]?.isDirectory
      ? { ...previous[key], ...node, child: { ...previous[key].child, ...node.child } }
      : node
  ])
)

const resolveDirectory = (provider, path: string, files, content, merge = mergeDirectoryEntries) => {
  const root = provider.workspace || provider.type
  if (path === root) return { ...files, [root]: merge(files[root], content[root]) }
  const parts = path.split('/').filter(Boolean)
  const hasRootPrefix = parts[0] === root
  if (hasRootPrefix) parts.shift()
  const visit = (entries, index) => {
    const key = parts[index]
    const previous = entries?.[key]
    const nodePath = [...(hasRootPrefix ? [root] : []), ...parts.slice(0, index + 1)].join('/')
    const isGist = key.indexOf('gist-') === 0
    return {
      ...entries,
      [key]: {
        ...previous,
        isDirectory: true,
        path: nodePath,
        name: isGist ? key.split('-')[1] : key,
        type: isGist ? 'gist' : 'folder',
        child: index === parts.length - 1
          ? merge(previous?.child, content[key])
          : visit(previous?.child, index + 1)
      }
    }
  }
  return { ...files, [root]: visit(files[root], 0) }
}

const removePath = (root, path: string, pathName, files) => {
  const pathArr: string[] = path.split('/').filter(value => value)

  if (pathArr[0] !== root) pathArr.unshift(root)
  const _path = pathArr.map((key, index) => index > 1 ? ['child', key] : key).reduce((acc: string[], cur) => {
    return Array.isArray(cur) ? [...acc, ...cur] : [...acc, cur]
  }, [])
  const prevFiles = _.get(files, _path)
  if (prevFiles) {
    const child = { ...(prevFiles.child || {}) }
    delete child[pathName]
    return setAtPath(files, _path as string[], {
      isDirectory: true,
      path,
      name: extractNameFromKey(path).indexOf('gist-') === 0 ? extractNameFromKey(path).split('-')[1] : extractNameFromKey(path),
      type: extractNameFromKey(path).indexOf('gist-') === 0 ? 'gist' : 'folder',
      child
    })
  }

  return files
}

const setAtPath = (value, path: string[], nextValue) => {
  if (path.length === 0) return nextValue
  const [key, ...rest] = path
  const container = Array.isArray(value) ? value.slice() : { ...(value || {}) }
  container[key] = setAtPath(value && value[key], rest, nextValue)
  return container
}

const addInputField = (provider, path: string, files, content) => {
  // An input is an overlay, not a fresh directory snapshot.
  return resolveDirectory(provider, path, files, content, (previous = {}, incoming = {}) => ({ ...previous, ...incoming }))
}

const removeInputField = (provider, path: string, files) => {
  const root = provider.workspace || provider.type || ''

  if (path === root) {
    const rootFiles = { ...(files[root] || {}) }
    delete rootFiles[path + '/' + 'blank']
    return { ...files, [root]: rootFiles }
  }
  return removePath(root, path, path + '/' + 'blank', files)
}

const fileAdded = (provider, path: string, files, content) => {
  return resolveDirectory(provider, path, files, content)
}

const folderAdded = (provider, path: string, files, content) => {
  return resolveDirectory(provider, path, files, content)
}

const fileRemoved = (provider, path: string, removedPath: string, files) => {
  const root = provider.workspace || provider.type || ''

  if (path === root) {
    const rootFiles = { ...(files[root] || {}) }
    delete rootFiles[removedPath]
    return { ...files, [root]: rootFiles }
  }
  return removePath(root, path, extractNameFromKey(removedPath), files)
}

const fileRenamed = (provider, path: string, removePath: string, files, content) => {
  const root = provider.workspace || provider.type || ''

  if (path === root) {
    const allFiles = { [root]: { ...content[root], ...files[root] } }

    delete allFiles[root][extractNameFromKey(removePath) || removePath]
    return allFiles
  }
  const pathArr: string[] = path.split('/').filter(value => value)

  if (pathArr[0] !== root) pathArr.unshift(root)
  const _path = pathArr.map((key, index) => index > 1 ? ['child', key] : key).reduce((acc: string[], cur) => {
    return Array.isArray(cur) ? [...acc, ...cur] : [...acc, cur]
  }, [])
  const prevFiles = _.get(files, _path)

  if (!prevFiles) return files
  const child = { ...(prevFiles.child || {}) }
  delete child[extractNameFromKey(removePath)]
  return setAtPath(files, _path as string[], {
    isDirectory: true,
    path,
    name: extractNameFromKey(path).indexOf('gist-') === 0 ? extractNameFromKey(path).split('-')[1] : extractNameFromKey(path),
    type: extractNameFromKey(path).indexOf('gist-') === 0 ? 'gist' : 'folder',
    child: { ...content[pathArr[pathArr.length - 1]], ...child }
  })
}
