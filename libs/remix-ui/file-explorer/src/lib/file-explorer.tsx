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

import { I18nElement, I18nText } from '../../../i18n/react'
import { uiMessage } from '../../../i18n/runtime'
import { isUiError, uiError, uiErrorMessage } from '../../../i18n/messages'
import React, { useEffect, useLayoutEffect, useState, useRef, useReducer } from 'react'; // eslint-disable-line
// import { DragDropContext, Droppable, Draggable } from 'react-beautiful-dnd' // eslint-disable-line
import { TreeView, TreeViewItem } from '@remix-ui/tree-view'; // eslint-disable-line
import { ModalDialog } from '@remix-ui/modal-dialog'; // eslint-disable-line
import { Toaster } from '@remix-ui/toaster'; // eslint-disable-line
import { FileExplorerMenu } from './file-explorer-menu'; // eslint-disable-line
import { FileExplorerContextMenu } from './file-explorer-context-menu'; // eslint-disable-line
import { FileExplorerProps, File, MenuItems } from './types'
import { getRenamedPath } from './utils'
import {
  fileSystemReducer,
  fileSystemInitialState
} from './reducers/fileSystem'
import {
  fetchDirectory,
  init,
  resolveDirectory,
  addInputField,
  removeInputField
} from './actions/fileSystem'
import * as helper from '../../../../../apps/remix-ide/src/lib/helper'
import type { GistPayload } from './gist-preview'
import * as githubAuth from '../../../../../apps/remix-ide/src/lib/github-auth'
import { githubRequest } from '../../../../../apps/remix-ide/src/lib/github-bff'
import { customAction } from '@remixproject/plugin-api'

import './css/file-explorer.css'
const { githubGistResponseError, assertGithubRequestBody } = require('../../../../../apps/remix-ide/src/lib/github-overload')

// The exact-payload dialog is only needed when the user chooses to publish.
const loadGistPreview = () => import(/* webpackChunkName: "gist-publish-preview" */ './gist-preview')

export const FileExplorer = (props: FileExplorerProps) => {
  const {
    name,
    registry,
    plugin,
    focusRoot,
    contextMenuItems,
    displayInput,
    newFileName,
    externalUploads,
    removedContextMenuItems
  } = props
  const [state, setState] = useState({
    focusElement: [
      {
        key: '',
        type: 'folder'
      }
    ],
    files: [],
    fileManager: null,
    ctrlKey: false,
    newFileName: '',
    actions: [
      {
        id: 'newFile',
        name: 'New File',
        type: ['folder', 'gist'],
        path: [],
        extension: [],
        pattern: [],
        multiselect: false,
        label: ''
      },
      {
        id: 'newFolder',
        name: 'New Folder',
        type: ['folder', 'gist'],
        path: [],
        extension: [],
        pattern: [],
        multiselect: false,
        label: ''
      },
      {
        id: 'rename',
        name: 'Rename',
        type: ['file', 'folder'],
        path: [],
        extension: [],
        pattern: [],
        multiselect: false,
        label: ''
      },
      {
        id: 'delete',
        name: 'Delete',
        type: ['file', 'folder', 'gist'],
        path: [],
        extension: [],
        pattern: [],
        multiselect: false,
        label: ''
      },
      {
        id: 'run',
        name: 'Run',
        type: [],
        path: [],
        // extension: ['.js'],
        extension: ['.notSupported'],
        pattern: [],
        multiselect: false,
        label: ''
      },
      {
        id: 'formatCode',
        name: 'Format code',
        type: [],
        path: [],
        extension: ['.sol', '.js', '.ts', '.json'],
        pattern: [],
        multiselect: false,
        label: ''
      },
      {
        id: 'pushChangesToGist',
        name: 'Push changes to gist',
        type: ['gist'],
        path: [],
        extension: [],
        pattern: [],
        multiselect: false,
        label: ''
      },
      {
        id: 'publishFolderToGist',
        name: 'Publish folder to gist',
        type: ['folder'],
        path: [],
        extension: [],
        pattern: [],
        multiselect: false,
        label: ''
      },
      {
        id: 'publishFileToGist',
        name: 'Publish file to gist',
        type: ['file'],
        path: [],
        extension: [],
        pattern: [],
        multiselect: false,
        label: ''
      },
      {
        id: 'copy',
        name: 'Copy',
        type: ['folder', 'file'],
        path: [],
        extension: [],
        pattern: [],
        multiselect: false,
        label: ''
      },
      {
        id: 'deleteAll',
        name: 'Delete All',
        type: ['folder', 'file'],
        path: [],
        extension: [],
        pattern: [],
        multiselect: true,
        label: ''
      }
    ],
    focusContext: {
      element: null,
      x: null,
      y: null,
      type: ''
    },
    focusEdit: {
      element: null,
      type: '',
      isNew: false,
      lastEdit: ''
    },
    expandPath: [name],
    focusModal: {
      hide: true,
      title: '',
      message: '',
      okLabel: '',
      okFn: () => {},
      cancelLabel: '',
      cancelFn: () => {},
      handleHide: null
    },
    modals: [],
    toasterMsg: '' as string | ReturnType<typeof uiMessage>,
    mouseOverElement: null,
    showContextMenu: false,
    reservedKeywords: [name, 'gist-'],
    copyElement: []
  })
  const [canPaste, setCanPaste] = useState(false)
  const [fileSystem, dispatch] = useReducer(
    fileSystemReducer,
    fileSystemInitialState
  )
  const editRef = useRef(null)
  const contextMenuTriggerRef = useRef<HTMLElement | null>(null)
  // In-flight guard for the Format action: prettier's chunk is ~1.6 MB and the
  // format itself is synchronous, so a slow fetch or large file can take a
  // while. Without this a second click would queue another format (M2) — we
  // ignore re-clicks while one is running and reset in finally (v2.3.0 spirit).
  const formatInFlight = useRef(false)

  useLayoutEffect(() => {
    // Clipboard paths are relative to this explorer. Keeping them after a
    // workspace/provider switch would copy a same-named file from the new
    // workspace instead of the source the user selected.
    setCanPaste(false)
    setState(prevState => ({ ...prevState, copyElement: [], showContextMenu: false }))
  }, [name, props.filesProvider])

  useEffect(() => {
    return init(props.filesProvider, props.plugin, props.registry)(dispatch)
  }, [props.filesProvider, props.plugin, props.registry])

  useEffect(() => {
    const provider = fileSystem.provider.provider

    if (provider) {
      fetchDirectory(provider, props.name)(dispatch)
    }
  }, [fileSystem.provider.provider, props.name])

  useEffect(() => {
    if (fileSystem.notification.message) {
      modal(
        fileSystem.notification.title,
        fileSystem.notification.message,
        fileSystem.notification.labelOk,
        fileSystem.notification.actionOk,
        fileSystem.notification.labelCancel,
        fileSystem.notification.actionCancel
      )
    }
  }, [fileSystem.notification.message])

  useEffect(() => {
    if (fileSystem.files.expandPath.length > 0) {
      setState(prevState => {
        return {
          ...prevState,
          expandPath: [
            ...new Set([
              ...prevState.expandPath,
              ...fileSystem.files.expandPath
            ])
          ]
        }
      })
    }
  }, [fileSystem.files.expandPath])

  useLayoutEffect(() => {
    const editElement = editRef.current
    if (!state.focusEdit.element || !editElement) return

    if (state.focusEdit.isNew && state.newFileName && !editElement.innerText) {
      const label = editElement.querySelector('.remixui_label')
      if (label) label.textContent = state.newFileName
      editElement.focus()
      const selection = window.getSelection()
      const range = document.createRange()
      range.selectNodeContents(editElement)
      if (selection) {
        selection.removeAllRanges()
        selection.addRange(range)
      }
    } else {
      editElement.focus()
    }
  }, [state.focusEdit.element, state.focusEdit.isNew, state.newFileName])

  useEffect(() => {
    (async () => {
      const fileManager = registry.get('filemanager').api

      setState(prevState => {
        return { ...prevState, fileManager, expandPath: [name], focusElement: [{ key: '', type: 'folder' }] }
      })
    })()
  }, [name])

  useEffect(() => {
    if (focusRoot) {
      setState(prevState => {
        return { ...prevState, focusElement: [{ key: '', type: 'folder' }] }
      })
      plugin.resetFocus(false)
    }
  }, [focusRoot])

  useEffect(() => {
    if (contextMenuItems) {
      addMenuItems(contextMenuItems)
    }
  }, [contextMenuItems])

  useEffect(() => {
    if (removedContextMenuItems) {
      removeMenuItems(removedContextMenuItems)
    }
  }, [removedContextMenuItems])

  useEffect(() => {
    if (displayInput) {
      handleNewFileInput(undefined, newFileName)
      plugin.resetNewFile()
    }
  }, [displayInput])

  useEffect(() => {
    if (externalUploads) {
      uploadFile(externalUploads)
      plugin.resetUploadFile()
    }
  }, [externalUploads])

  useEffect(() => {
    if (state.modals.length > 0) {
      setState(prevState => {
        const focusModal = {
          hide: false,
          title: prevState.modals[0].title,
          message: prevState.modals[0].message,
          okLabel: prevState.modals[0].okLabel,
          okFn: prevState.modals[0].okFn,
          cancelLabel: prevState.modals[0].cancelLabel,
          cancelFn: prevState.modals[0].cancelFn,
          handleHide: prevState.modals[0].handleHide
        }

        prevState.modals.shift()
        return {
          ...prevState,
          focusModal,
          modals: prevState.modals
        }
      })
    }
  }, [state.modals])

  useEffect(() => {
    const keyPressHandler = (e: KeyboardEvent) => {
      if (e.shiftKey) {
        setState(prevState => {
          return { ...prevState, ctrlKey: true }
        })
      }
    }

    const keyUpHandler = (e: KeyboardEvent) => {
      if (!e.shiftKey) {
        setState(prevState => {
          return { ...prevState, ctrlKey: false }
        })
      }
    }

    // Clear the multi-select modifier whenever the window loses focus: a Shift
    // keyup delivered to the editor iframe / another app / an OS shortcut is
    // never seen here, which would otherwise leave ctrlKey stuck true and turn
    // every plain click into a multi-select (files/folders unselectable).
    const resetCtrlKey = () => setState(prevState => (prevState.ctrlKey ? { ...prevState, ctrlKey: false } : prevState))
    document.addEventListener('keydown', keyPressHandler)
    document.addEventListener('keyup', keyUpHandler)
    window.addEventListener('blur', resetCtrlKey)
    return () => {
      document.removeEventListener('keydown', keyPressHandler)
      document.removeEventListener('keyup', keyUpHandler)
      window.removeEventListener('blur', resetCtrlKey)
    }
  }, [])

  useEffect(() => {
    if (canPaste) {
      addMenuItems([
        {
          id: 'paste',
          name: 'Paste',
          type: ['folder', 'file'],
          path: [],
          extension: [],
          pattern: [],
          multiselect: false,
          label: ''
        }
      ])
    } else {
      removeMenuItems([
        {
          id: 'paste',
          name: 'Paste',
          type: ['folder', 'file'],
          path: [],
          extension: [],
          pattern: [],
          multiselect: false,
          label: ''
        }
      ])
    }
  }, [canPaste])

  const addMenuItems = (items: MenuItems) => {
    setState(prevState => {
      // filter duplicate items
      const actions = items.filter(
        ({ name }) =>
          prevState.actions.findIndex(action => action.name === name) === -1
      )

      return { ...prevState, actions: [...prevState.actions, ...actions] }
    })
  }

  const removeMenuItems = (items: MenuItems) => {
    setState(prevState => {
      const actions = prevState.actions.filter(
        ({ id, name }) =>
          items.findIndex(item => id === item.id && name === item.name) === -1
      )
      return { ...prevState, actions }
    })
  }

  const extractNameFromKey = (key: string): string => {
    const keyPath = key.split('/')

    return keyPath[keyPath.length - 1]
  }

  const extractParentFromKey = (key: string): string => {
    if (!key) return
    const keyPath = key.split('/')
    keyPath.pop()

    return keyPath.join('/')
  }

  const hasReservedKeyword = (content: string): boolean => {
    if (
      state.reservedKeywords.findIndex(value => content.startsWith(value)) !==
      -1
    ) { return true } else return false
  }

  const getFocusedFolder = () => {
    if (state.focusElement[0]) {
      if (state.focusElement[0].type === 'folder' && state.focusElement[0].key) { return state.focusElement[0].key } else if (
        state.focusElement[0].type === 'gist' &&
        state.focusElement[0].key
      ) { return state.focusElement[0].key } else if (
        state.focusElement[0].type === 'file' &&
        state.focusElement[0].key
      ) {
        return extractParentFromKey(state.focusElement[0].key)
          ? extractParentFromKey(state.focusElement[0].key)
          : name
      } else return name
    }
  }

  const createNewFile = async (newFilePath: string) => {
    const fileManager = state.fileManager
    const filesProvider = fileSystem.provider.provider
    const mutationContext = typeof filesProvider.captureMutationContext === 'function'
      ? filesProvider.captureMutationContext()
      : undefined

    try {
      const newName = await helper.createNonClashingNameAsync(
        newFilePath,
        fileManager
      )
      const createFile = await fileManager.writeFile(newName, '', mutationContext)

      if (!createFile) {
        return toast('Failed to create file ' + newName)
      } else {
        const path =
          newName.indexOf(props.name + '/') === 0
            ? newName.replace(props.name + '/', '')
            : newName

        await fileManager.open(path)
        if (newName !== newFilePath) {
          toast(uiMessage('{requested} already exists. Created {created} instead.', {
            requested: extractNameFromKey(newFilePath), created: extractNameFromKey(newName)
          }))
        }
        setState(prevState => {
          return {
            ...prevState,
            focusElement: [{ key: newName, type: 'file' }]
          }
        })
      }
    } catch (error) {
      return modal(
        'File Creation Failed',
        typeof error === 'string' ? error : error.message,
        'Close',
        async () => {}
      )
    }
  }

  const createNewFolder = async (newFolderPath: string) => {
    const fileManager = state.fileManager
    const filesProvider = fileSystem.provider.provider
    const mutationContext = typeof filesProvider.captureMutationContext === 'function'
      ? filesProvider.captureMutationContext()
      : undefined
    const dirName = newFolderPath + '/'

    try {
      const exists = await fileManager.exists(dirName)

      if (exists) {
        return modal(
          'Folder Creation Failed',
          `A file or folder ${extractNameFromKey(
            newFolderPath
          )} already exists at this location. Please choose a different name.`,
          'Close',
          () => {}
        )
      }
      await fileManager.mkdir(dirName, mutationContext)
      setState(prevState => {
        return {
          ...prevState,
          focusElement: [{ key: newFolderPath, type: 'folder' }]
        }
      })
    } catch (e) {
      return modal(
        'Folder Creation Failed',
        typeof e === 'string' ? e : e.message,
        'Close',
        async () => {}
      )
    }
  }

  const deletePath = async (path: string | string[]) => {
    const filesProvider = fileSystem.provider.provider
    // Bind the delete approval before the modal opens. FileManager must not
    // capture whichever branch happens to be active only after OK is clicked.
    const mutationContext = typeof filesProvider.captureMutationContext === 'function'
      ? filesProvider.captureMutationContext()
      : undefined
    if (!Array.isArray(path)) path = [path]
    for (const p of path) {
      if (filesProvider.isReadOnly(p)) {
        return toast(
          'cannot delete file. ' + name + ' is a read only explorer'
        )
      }
    }
    // Deleting a selected folder already removes its selected descendants.
    // Confirm and execute one plan, without retrying those now-missing paths.
    const selectedPaths = [...new Set(path)]
    path = selectedPaths.filter(p => !selectedPaths.some(parent =>
      parent !== p && p.startsWith(parent.replace(/\/+$/, '') + '/')
    ))
    modal(
      `Delete ${path.length > 1 ? 'items' : 'item'}`,
      deleteMessage(path),
      'OK',
      async () => {
        const fileManager = state.fileManager
        for (const p of path) {
          let isDir = false
          try {
            isDir = await fileManager.isDirectory(p)
            if (await fileManager.remove(p, mutationContext) === false) {
              throw new Error('Removal was not completed.')
            }
          } catch {
            toast(`Failed to remove ${isDir ? 'folder' : 'file'} ${p}.`)
          }
        }
      },
      'Cancel',
      () => {}
    )
  }

  const renamePath = async (oldPath: string, newPath: string) => {
    const filesProvider = fileSystem.provider.provider
    const mutationContext = typeof filesProvider.captureMutationContext === 'function'
      ? filesProvider.captureMutationContext()
      : undefined
    try {
      const fileManager = state.fileManager
      const exists = await fileManager.exists(newPath)

      if (exists) {
        modal(
          'Rename File Failed',
          `A file or folder ${extractNameFromKey(
            newPath
          )} already exists at this location. Please choose a different name.`,
          'Close',
          () => {}
        )
      } else {
        await fileManager.rename(oldPath, newPath, mutationContext)
      }
    } catch (error) {
      modal(
        'Rename File Failed',
        'Unexpected error while renaming: ' + typeof error === 'string'
          ? error
          : error.message,
        'Close',
        async () => {}
      )
    }
  }

  const uploadFile = async target => {
    const filesProvider = fileSystem.provider.provider
    // Bind the whole selection before file reads or overwrite approvals yield.
    const mutationContext = typeof filesProvider.captureMutationContext === 'function'
      ? filesProvider.captureMutationContext()
      : undefined
    const parentFolder = getFocusedFolder()
    const files = Array.from(target.files as FileList)
    // Allow selecting the same file again after a failed read or a cancelled overwrite.
    target.value = ''
    const expandPath = [...new Set([...state.expandPath, parentFolder])]
    setState(prevState => ({ ...prevState, expandPath }))

    // Wait for each write before checking the next name. Two selected files may
    // have the same basename even when neither existed before this batch.
    for (const file of files) {
      const name = `${parentFolder}/${file.name}`
      try {
        if (helper.checkSpecialChars(file.name)) throw new Error('Special characters are not allowed')
        // Browser uploads are a confirmed file replacement, just like bundle
        // imports. Bind both saved bytes and any open Ace buffer before the
        // confirmation/FileReader awaits, including the absent-file case.
        const guardedPath = typeof filesProvider.setIfUnchanged === 'function'
          ? filesProvider.removePrefix(name).slice(filesProvider.removePrefix('/').length).replace(/^\/+/, '')
          : null
        const expected = guardedPath !== null ? state.fileManager._workspaceBundleFileState(guardedPath) : null
        if (expected ? expected.exists : await filesProvider.exists(name)) {
          const overwrite = await new Promise<boolean>(resolve => modal(
            'Confirm overwrite',
            `The file ${name} already exists! Would you like to overwrite it?`,
            'OK', () => resolve(true), 'Cancel', () => resolve(false)
          ))
          if (!overwrite) continue
        }
        const buffer = await new Promise<ArrayBuffer>((resolve, reject) => {
          const reader = new FileReader()
          const failed = () => reject(uiError('Could not read {file}. Select the file again and retry.', { file: name }))
          reader.onerror = failed
          reader.onabort = failed
          reader.onload = () => resolve(reader.result as ArrayBuffer)
          try { reader.readAsArrayBuffer(file) } catch { failed() }
        })
        let content: string
        try {
          content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(new Uint8Array(buffer))
        } catch {
          // The string-backed workspace represents non-UTF-8 files as data URLs.
          const bytes = new Uint8Array(buffer)
          let binary = ''
          for (let i = 0; i < bytes.length; i += 0x8000) {
            binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000) as unknown as number[])
          }
          content = 'data:application/octet-stream;base64,' + btoa(binary)
        }
        if (expected) {
          const current = state.fileManager._workspaceBundleFileState(guardedPath)
          // Autosaving the exact buffer that was approved is not a new edit.
          if (expected.buffer !== null && current.buffer === expected.buffer && current.saved === expected.buffer) expected.saved = current.saved
          if (JSON.stringify(current) !== JSON.stringify(expected)) {
            throw uiError('The file changed. Select the file again and retry.')
          }
          // Reuse the provider CAS and synchronous editor update. Updating Ace
          // only after IndexedDB settles would erase input made during flush.
          await state.fileManager._applyWorkspaceBundleFile(guardedPath, content, expected, mutationContext)
          continue
        }
        if (!await filesProvider.set(name, content, undefined, mutationContext)) throw new Error('Failed to create file ' + name)
        const config = registry.get('config').api
        const editor = registry.get('editor').api
        const currentFile = config.get('currentFile')
        // Upload paths include the workspace root, while editor paths are
        // relative. Compare their provider paths or autosave restores the old
        // buffer over the newly uploaded file a few seconds later.
        if (currentFile && state.fileManager.fileProviderOf(currentFile) === filesProvider &&
          filesProvider.removePrefix(currentFile) === filesProvider.removePrefix(name) &&
          editor.current() === currentFile && editor.currentContent() !== content) editor.setText(content, currentFile)
      } catch (error) {
        // A failed durable flush retains the accepted mirror write for Retry.
        // Read/permission/CAS failures must not claim that a draft was accepted.
        const retainedDraft = error?.fileWritten === true &&
          (window as any).tronideWorkspaceStorage?.getStatus?.().state === 'failed'
        modal(
          'File Upload Failed',
          <>
            <I18nText message={'Failed to upload file {file}: {error}'} values={{ file: name, error: uiErrorMessage(error) }} />
            {retainedDraft && <p className="mt-2 mb-0" data-id="uploadRetainedDraftGuidance">
              <I18nText message={'New content is kept in this tab but is not saved yet. Close this message and choose Retry local save. Do not refresh or close the tab until saving succeeds.'} />
            </p>}
          </>,
          'Close', () => {}
        )
      }
    }
  }

  const copyFile = async (src: string, dest: string) => {
    const fileManager = state.fileManager

    try {
      await fileManager.copyFile(src, dest)
    } catch (error) {
      console.log(
        'Oops! An error ocurred while performing copyFile operation.' + error
      )
      modal(
        'Copy File Failed',
        `Failed to copy file ${src}: ${typeof error === 'string' ? error : error.message}`,
        'Close',
        () => {}
      )
    }
  }

  const copyFolder = async (src: string, dest: string) => {
    const fileManager = state.fileManager

    try {
      await fileManager.copyDir(src, dest)
    } catch (error) {
      console.log(
        'Oops! An error ocurred while performing copyDir operation.' + error
      )
      modal(
        'Copy Folder Failed',
        <I18nText message={'Failed to copy folder {path}: {error}'} values={{ path: src, error: uiMessage((typeof error === 'string' ? error : error.message).replace(/^Error: /, '')) }} />,
        'Close',
        () => {}
      )
    }
  }

  const publishToGist = (path?: string, type?: string) => toGist(path, type)

  const pushChangesToGist = (path?: string, type?: string) => toGist(path, type)

  const publishFolderToGist = (path?: string, type?: string) => toGist(path, type)

  const publishFileToGist = (path?: string, type?: string) => toGist(path, type)

  const toGist = async (path?: string, type?: string) => {
    const filesProvider = fileSystem.provider.provider
    const proccedResult = function (error, data) {
      if (error) {
        // HTTP failures already carry the shared mapper's authored guidance.
        // Do not guess a GitHub permission failure from a local preview error.
        const detail = (typeof error === 'string' ? error : error.message) || ''
        const message = !isUiError(error) && (
          error instanceof TypeError || /Failed to fetch|NetworkError|network/i.test(detail)
        )
          ? 'A network error occurred while contacting github.com. Please check your connection and try again.'
          : <I18nText message={'Failed to manage gist: {error}'} values={{ error: uiErrorMessage(error) }} />
        modal('Publish to gist Failed', message, 'Close', () => {})
      } else {
        if (data.html_url) {
          modal(
            'Gist is ready',
            `The gist is at ${data.html_url}. Would you like to open it in a new window?`,
            'OK',
            () => {
              window.open(data.html_url, '_blank', 'noopener,noreferrer')
            },
            'Cancel',
            () => {}
          )
        } else {
          const error = JSON.stringify(data.errors, null, '\t') || ''
          const message =
            data.message === 'Not Found'
              ? data.message +
                '. Please make sure the API token has right to create a gist.'
              : data.message
          modal(
            'Publish to gist Failed',
            message + ' ' + data.documentation_url + ' ' + error,
            'Close',
            () => {}
          )
        }
      }
    }

    const readGistResponse = async (response) => {
      if (!response.ok) {
        const body = await response.json().catch(() => ({}))
        throw githubGistResponseError(response.status, body, response.headers)
      }
      return response.json()
    }
    const getOriginalFiles = async (id) => {
      const data = await readGistResponse(await githubRequest(`/gists/${id}`))
      return data.files || []
    }

    // If 'id' is not defined, it is not a gist update but a creation so we have to take the files from the browser explorer.
    const folder = path || '/'
    const id = type === 'gist' ? extractNameFromKey(path).split('-')[1] : null

    // Publishing is authenticated by the opaque BFF session. GitHub's token is
    // never available to this component or included in the previewed payload.
    if (!githubAuth.isConnected()) {
      modal(
        'Connect GitHub',
        'Publishing a gist needs a GitHub connection that can create gists. Use "Connect GitHub" on the Home page (or the header button) to sign in, then publish again.',
        'Close',
        () => {}
      )
      return
    }

    toast('Preparing exact gist preview ...')
    try {
      // Preview the buffers the user is looking at, not an older autosave.
      // Taking a read-only snapshot also keeps publication available in Review mode.
      const fileManager = state.fileManager
      const readContext = fileManager._captureFileReadContext(folder, filesProvider)
      const { gistDescription, gistPayloadConfirmation, packageFiles } = await loadGistPreview()
      if (!fileManager._isFileReadContextCurrent(folder, readContext)) throw uiError('The workspace changed. Prepare the gist preview again.')
      const editor = registry.get('editor').api
      const buffers = new Map<string, string>()
      for (const openPath of Object.keys(fileManager.openedFiles || {})) {
        if (fileManager.fileProviderOf(openPath) !== filesProvider) continue
        const content = editor.get(openPath)
        if (typeof content === 'string') buffers.set(openPath.replace(/^\/+/, ''), content)
      }
      const snapshotContent = (filePath: string, saved: string) => buffers.get(filePath.replace(/^\/+/, '')) ?? saved
      const excluded: string[] = []
      const packaged = await new Promise<Record<string, { content: string }>>((resolve, reject) => {
        packageFiles(filesProvider, folder, (error, files) => {
          if (error) reject(error)
          else resolve(files)
        }, excluded, snapshotContent)
      })
      if (!fileManager._isFileReadContextCurrent(folder, readContext)) throw uiError('The workspace changed. Prepare the gist preview again.')
      if (!Object.keys(packaged).length) throw new Error('No publishable text files remain. Metadata, credentials and binary files are excluded.')
      const description = gistDescription()

      let files: GistPayload['files'] = packaged
      if (id) {
        const originalFileList = await getOriginalFiles(id)
        const updatedFileList = Object.keys(packaged)
        files = Object.keys(originalFileList)
          .filter(fileName => updatedFileList.indexOf(fileName) === -1)
          .reduce((acc, deleteFileName) => ({ ...acc, [deleteFileName]: null }), {})
        updatedFileList.forEach(file => {
          const items = file.split('/')
          files[items[items.length - 1]] = packaged[file]
        })
      }

      const payload: GistPayload = { description, public: true, files }
      const requestBody = JSON.stringify(payload)
      assertGithubRequestBody(requestBody)
      const target = id
        ? `public gist ${id}`
        : type === 'file'
          ? `${path} as a public gist`
          : type === 'folder'
            ? `${path} as a public gist`
            : `all files in the ${name} workspace as a public gist`

      if (!fileManager._isFileReadContextCurrent(folder, readContext)) throw uiError('The workspace changed. Prepare the gist preview again.')
      toast('')
      modal(
        id ? 'Update public gist' : 'Create a public gist',
        gistPayloadConfirmation(payload, requestBody, target, id ? 'update' : 'create', excluded),
        id ? 'Update public gist' : 'Create public gist',
        async () => {
          try {
            toast(id ? `Saving gist (${id}) ...` : 'Creating a new gist ...')
            const response = await githubRequest(id ? `/gists/${id}` : '/gists', {
              method: id ? 'PATCH' : 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: requestBody
            })
            const result = await readGistResponse(response)
            proccedResult(null, result)
          } catch (error) {
            toast('')
            proccedResult(error, {})
          }
        },
        'Cancel',
        () => {}
      )
    } catch (error) {
      toast('')
      console.log(error)
      proccedResult(error, {})
    }
  }

  const runScript = async (path: string) => {
    const filesProvider = fileSystem.provider.provider

    filesProvider.get(path, (error, content: string) => {
      if (error) {
        console.log(error)
        return toast(
          `Failed to run script ${path}: ${typeof error === 'string' ? error : error.message}`
        )
      }
      plugin.call('scriptRunner', 'execute', content)
    })
  }

  const formatCode = async (path: string) => {
    // Ignore re-clicks while a format is already running so we don't queue a
    // second (unbounded) lazy-import + format on the same or another file.
    if (formatInFlight.current) {
      return toast(uiMessage('Formatting in progress, please wait…'))
    }
    formatInFlight.current = true
    // Surface that work started — the prettier chunk fetch + format can take a
    // moment, so we never leave the action silently hanging.
    toast(uiMessage('Formatting {file}…', { file: extractNameFromKey(path) }))
    try {
      // fileManager.readFile returns the LIVE editor content when the file is
      // open — reading the provider directly would format the stale on-disk
      // copy and wipe any unsaved edits on write-back (DEF-R2-1)
      // Bind the complete read/format/write sequence to the active workspace;
      // a checkout or workspace switch while Prettier is loading must not
      // write the old file into the newly selected workspace.
      const provider = state.fileManager.fileProviderOf(path)
      const mutationContext = typeof provider?.captureFormatContext === 'function'
        ? await provider.captureFormatContext()
        : typeof state.fileManager?.captureWorkspaceMutationContext === 'function'
          ? await state.fileManager.captureWorkspaceMutationContext(path)
          : undefined
      const content: string = await plugin.call('fileManager', 'readFile', path)
      const savedContent = await new Promise<string>((resolve, reject) => provider.get(path, (error, value) => error ? reject(error) : resolve(value)))
      const { formatSource } = await import('./code-formatter')
      const formatted = await formatSource(path, content)
      if (formatted === content) return toast(uiMessage('{file} is already formatted.', { file: extractNameFromKey(path) }))
      // The internal writer retains the writeFile permission gate and workspace
      // authorization, and atomically checks saved bytes plus the Ace buffer.
      await state.fileManager._writeFileIfUnchanged(path, formatted, content, mutationContext, savedContent)
      toast(uiMessage('Formatted {file}.', { file: extractNameFromKey(path) }))
    } catch (e) {
      if (e?.code === 'FORMAT_PROVIDER_UNSUPPORTED') {
        return toast(uiMessage('Safe formatting requires the TronIDE v2.3.3 remixd. Update and reconnect remixd, or copy the file into a browser workspace to format it. No files were changed.'))
      }
      if (e?.code === 'AI_FILE_CHANGED') {
        return toast(uiMessage('Formatting cancelled because {file} changed. Your edits were kept. Run Format code again.', { file: extractNameFromKey(path) }))
      }
      // syntax errors abort the format and leave the file untouched
      const message = (e && e.message) ? e.message.split('\n')[0] : String(e)
      toast(uiMessage('Could not format {file}: {error}', { file: extractNameFromKey(path), error: message }))
    } finally {
      // Always release the guard so the action stays usable after success,
      // syntax error, or a slow/failed chunk fetch.
      formatInFlight.current = false
    }
  }

  const emitContextMenuEvent = (cmd: customAction) => {
    plugin.call(cmd.id, cmd.name, cmd)
  }

  const handleHideModal = () => {
    setState(prevState => {
      return { ...prevState, focusModal: { ...state.focusModal, hide: true } }
    })
  }

  const modal = (
    title: string,
    message: string | JSX.Element,
    okLabel: string,
    okFn: () => void,
    cancelLabel?: string,
    cancelFn?: () => void
  ) => {
    setState(prevState => {
      return {
        ...prevState,
        modals: [
          ...prevState.modals,
          {
            message,
            title,
            okLabel,
            okFn,
            cancelLabel,
            cancelFn,
            handleHide: handleHideModal
          }
        ]
      }
    })
  }

  const toast = (message: string | ReturnType<typeof uiMessage>) => {
    setState(prevState => {
      return { ...prevState, toasterMsg: message }
    })
  }

  const handleClickFile = (path: string, type: string, multiSelect = false) => {
    path =
      path.indexOf(props.name + '/') === 0
        ? path.replace(props.name + '/', '')
        : path
    if (!multiSelect) {
      state.fileManager.open(path)
      setState(prevState => {
        return { ...prevState, focusElement: [{ key: path, type }] }
      })
    } else {
      if (state.focusElement.findIndex(item => item.key === path) !== -1) {
        setState(prevState => {
          return {
            ...prevState,
            focusElement: prevState.focusElement.filter(
              item => item.key !== path
            )
          }
        })
      } else {
        setState(prevState => {
          const nonRootFocus = prevState.focusElement.filter(el => {
            return !(el.key === '' && el.type === 'folder')
          })

          nonRootFocus.push({ key: path, type })
          return { ...prevState, focusElement: nonRootFocus }
        })
      }
    }
  }

  const handleClickFolder = async (path: string, type: string, multiSelect = false) => {
    if (multiSelect) {
      if (state.focusElement.findIndex(item => item.key === path) !== -1) {
        setState(prevState => {
          return {
            ...prevState,
            focusElement: [
              ...prevState.focusElement.filter(item => item.key !== path)
            ]
          }
        })
      } else {
        setState(prevState => {
          const nonRootFocus = prevState.focusElement.filter(el => {
            return !(el.key === '' && el.type === 'folder')
          })

          nonRootFocus.push({ key: path, type })
          return { ...prevState, focusElement: nonRootFocus }
        })
      }
    } else {
      let expandPath = []

      if (!state.expandPath.includes(path)) {
        expandPath = [...new Set([...state.expandPath, path])]
        resolveDirectory(fileSystem.provider.provider, path)(dispatch)
      } else {
        expandPath = [
          ...new Set(
            state.expandPath.filter(
              key => key && typeof key === 'string' && !key.startsWith(path)
            )
          )
        ]
      }

      setState(prevState => {
        return {
          ...prevState,
          focusElement: [{ key: path, type }],
          expandPath
        }
      })
    }
  }

  const handleContextMenuFile = (
    pageX: number,
    pageY: number,
    path: string,
    content: string,
    type: string
  ) => {
    if (!content) return
    setState(prevState => {
      return {
        ...prevState,
        focusContext: { element: path, x: pageX, y: pageY, type },
        focusEdit: { ...prevState.focusEdit, lastEdit: content },
        showContextMenu: prevState.focusEdit.element !== path
      }
    })
  }

  const handleContextMenuFolder = (
    pageX: number,
    pageY: number,
    path: string,
    content: string,
    type: string
  ) => {
    if (!content) return
    setState(prevState => {
      return {
        ...prevState,
        focusContext: { element: path, x: pageX, y: pageY, type },
        focusEdit: { ...prevState.focusEdit, lastEdit: content },
        showContextMenu: prevState.focusEdit.element !== path
      }
    })
  }

  const hideContextMenu = (restoreFocus = false) => {
    const trigger = contextMenuTriggerRef.current
    setState(prevState => {
      return {
        ...prevState,
        focusContext: { element: null, x: 0, y: 0, type: '' },
        showContextMenu: false
      }
    })
    if (restoreFocus && trigger && trigger.isConnected) {
      window.requestAnimationFrame(() => trigger.focus({ preventScroll: true }))
    }
  }

  const editModeOn = (path: string, type: string, isNew: boolean = false, suggestedName: string = '') => {
    if (fileSystem.provider.provider.isReadOnly(path)) return
    setState(prevState => {
      return {
        ...prevState,
        newFileName: suggestedName,
        focusEdit: { ...prevState.focusEdit, element: path, isNew, type }
      }
    })
  }

  const editModeOff = async (content: string) => {
    if (typeof content === 'string') content = content.trim()
    const parentFolder = extractParentFromKey(state.focusEdit.element)

    if (!content || content.trim() === '') {
      if (state.focusEdit.isNew) {
        removeInputField(parentFolder)(dispatch)
        setState(prevState => {
          return {
            ...prevState,
            newFileName: '',
            focusEdit: { element: null, isNew: false, type: '', lastEdit: '' }
          }
        })
      } else {
        editRef.current.textContent = state.focusEdit.lastEdit
        setState(prevState => {
          return {
            ...prevState,
            newFileName: '',
            focusEdit: { element: null, isNew: false, type: '', lastEdit: '' }
          }
        })
      }
    } else {
      if (state.focusEdit.lastEdit === content) {
        editRef.current.textContent = content
        return setState(prevState => {
          return {
            ...prevState,
            newFileName: '',
            focusEdit: { element: null, isNew: false, type: '', lastEdit: '' }
          }
        })
      }
      if (helper.checkSpecialChars(content)) {
        modal(
          'Validation Error',
          'Special characters are not allowed',
          'OK',
          () => {}
        )
      } else {
        if (state.focusEdit.isNew) {
          if (hasReservedKeyword(content)) {
            removeInputField(parentFolder)(dispatch)
            modal(
              'Reserved Keyword',
              `File name contains remix reserved keywords. '${content}'`,
              'Close',
              () => {}
            )
          } else {
            state.focusEdit.type === 'file'
              ? createNewFile(joinPath(parentFolder, content))
              : createNewFolder(joinPath(parentFolder, content))
            removeInputField(parentFolder)(dispatch)
          }
        } else {
          if (hasReservedKeyword(content)) {
            editRef.current.textContent = state.focusEdit.lastEdit
            modal(
              'Reserved Keyword',
              `File name contains remix reserved keywords. '${content}'`,
              'Close',
              () => {}
            )
          } else {
            const oldPath: string = state.focusEdit.element
            const newPath = getRenamedPath(oldPath, content)

            editRef.current.textContent = extractNameFromKey(oldPath)
            renamePath(oldPath, newPath)
          }
        }
        setState(prevState => {
          return {
            ...prevState,
            newFileName: '',
            focusEdit: { element: null, isNew: false, type: '', lastEdit: '' }
          }
        })
      }
    }
  }

  const handleNewFileInput = async (parentFolder?: string, suggestedName: string = '') => {
    if (!parentFolder) parentFolder = getFocusedFolder()
    const expandPath = [...new Set([...state.expandPath, parentFolder])]

    await addInputField(
      fileSystem.provider.provider,
      'file',
      parentFolder
    )(dispatch)
    setState(prevState => {
      return { ...prevState, expandPath }
    })
    editModeOn(parentFolder + '/blank', 'file', true, suggestedName)
  }

  const handleNewFolderInput = async (parentFolder?: string) => {
    if (!parentFolder) parentFolder = getFocusedFolder()
    const expandPath = [...new Set([...state.expandPath, parentFolder])]

    await addInputField(
      fileSystem.provider.provider,
      'folder',
      parentFolder
    )(dispatch)
    setState(prevState => {
      return { ...prevState, expandPath }
    })
    editModeOn(parentFolder + '/blank', 'folder', true)
  }

  const handleEditInput = event => {
    if (event.key === 'Escape' || event.which === 27) {
      event.preventDefault()
      event.stopPropagation()
      editModeOff('')
    } else if (event.key === 'Enter' || event.which === 13) {
      event.preventDefault()
      editModeOff(editRef.current.innerText)
    }
  }

  const handleMouseOver = (path: string) => {
    setState(prevState => {
      return { ...prevState, mouseOverElement: path }
    })
  }

  const handleMouseOut = () => {
    setState(prevState => {
      return { ...prevState, mouseOverElement: null }
    })
  }

  const handleCopyClick = (path: string, type: string) => {
    setState(prevState => {
      return { ...prevState, copyElement: [{ key: path, type }] }
    })
    setCanPaste(true)
    toast(`Copied to clipboard ${path}`)
  }

  const handlePasteClick = (dest: string, destType: string) => {
    dest =
      destType === 'file' ? extractParentFromKey(dest) || props.name : dest
    state.copyElement.map(({ key, type }) => {
      type === 'file' ? copyFile(key, dest) : copyFolder(key, dest)
    })
  }

  const deleteMessage = (path: string[]) => {
    return (
      <div>
        <div><I18nText message={'Are you sure you want to delete'} />{' '}
          {path.length > 1 ? <I18nText message={'these items'} /> : <I18nText message={'this item'} />}?
        </div>
        {path.map((item, i) => (
          <li key={i}>{item}</li>
        ))}
      </div>
    )
  }

  const label = (file: File) => {
    const isEditing = state.focusEdit.element === file.path
    return (
      <I18nElement as={'div'} i18nAttrs={['aria-label']}
        key={`${file.path}:${isEditing ? 'editing' : 'display'}`}
        className="remixui_items d-inline-block w-100"
        ref={isEditing ? editRef : null}
        suppressContentEditableWarning={true}
        contentEditable={isEditing}
        role={isEditing ? 'textbox' : undefined}
        aria-label={isEditing ? (file.isDirectory ? 'Folder name' : 'File name') : undefined}
        aria-multiline={isEditing ? false : undefined}
        onKeyDown={handleEditInput}
        onBlur={e => {
          e.stopPropagation()
          editModeOff(editRef.current.innerText)
        }}
      >
        <span
          title={file.path}
          className={
            'remixui_label ' + (file.isDirectory ? 'folder' : 'remixui_leaf')
          }
          data-path={file.path}
        >
          {file.name}
        </span>
      </I18nElement>
    )
  }

  const contextMenuPosition = (event: React.MouseEvent<HTMLElement>) => {
    // A real pointer event supplies viewport coordinates. Keyboard-triggered
    // context menus and WebDriver's synthetic contextmenu event commonly
    // report (0, 0); anchor those to the tree row instead of placing the menu
    // underneath the fixed TronIDE header/logo.
    if (event.clientX !== 0 || event.clientY !== 0) {
      return { x: event.clientX, y: event.clientY }
    }
    const boundary = event.currentTarget.getBoundingClientRect()
    return {
      x: boundary.left + Math.min(16, boundary.width),
      y: boundary.bottom
    }
  }

  const renderFiles = (file: File) => {
    if (
      !file ||
      !file.path ||
      typeof file === 'string' ||
      typeof file === 'number' ||
      typeof file === 'boolean'
    ) { return }
    const labelClass =
      state.focusEdit.element === file.path
        ? 'bg-light'
        : state.focusElement.findIndex(item => item.key === file.path) !== -1
          ? 'bg-secondary'
          : state.mouseOverElement === file.path
            ? 'bg-light border'
            : state.focusContext.element === file.path &&
          state.focusEdit.element !== file.path
              ? 'bg-light border'
              : ''
    const icon = helper.getPathIcon(file.path)
    const spreadProps = {
      onClick: e => e.stopPropagation()
    }

    if (file.isDirectory) {
      return (
        <TreeViewItem
          id={`treeViewItem${file.path}`}
          iconX="pr-3 fa fa-folder"
          iconY="pr-3 fa fa-folder-open"
          key={file.path}
          label={label(file)}
          onClick={e => {
            e.stopPropagation()
            if (state.focusEdit.element !== file.path) { handleClickFolder(file.path, file.type, e.shiftKey || e.ctrlKey || e.metaKey) }
          }}
          onContextMenu={e => {
            e.preventDefault()
            e.stopPropagation()
            contextMenuTriggerRef.current = e.currentTarget as HTMLElement
            contextMenuTriggerRef.current.tabIndex = -1
            contextMenuTriggerRef.current.focus({ preventScroll: true })
            const position = contextMenuPosition(e)
            handleContextMenuFolder(
              position.x,
              position.y,
              file.path,
              e.target.textContent,
              file.type
            )
          }}
          labelClass={labelClass}
          controlBehaviour={state.ctrlKey}
          expand={state.expandPath.includes(file.path)}
          onMouseOver={e => {
            e.stopPropagation()
            handleMouseOver(file.path)
          }}
          onMouseOut={e => {
            e.stopPropagation()
            if (state.mouseOverElement === file.path) handleMouseOut()
          }}
        >
          {file.child ? (
            <TreeView
              id={`treeView${file.path}`}
              key={`treeView${file.path}`}
              {...spreadProps}
            >
              {Object.keys(file.child).map((key) => {
                return renderFiles(file.child[key])
              })}
            </TreeView>
          ) : (
            <TreeView
              id={`treeView${file.path}`}
              key={`treeView${file.path}`}
              {...spreadProps}
            />
          )}
        </TreeViewItem>
      )
    } else {
      return (
        <TreeViewItem
          id={`treeViewItem${file.path}`}
          key={`treeView${file.path}`}
          label={label(file)}
          onClick={e => {
            e.stopPropagation()
            if (state.focusEdit.element !== file.path) { handleClickFile(file.path, file.type, e.shiftKey || e.ctrlKey || e.metaKey) }
          }}
          onContextMenu={e => {
            e.preventDefault()
            e.stopPropagation()
            contextMenuTriggerRef.current = e.currentTarget as HTMLElement
            contextMenuTriggerRef.current.tabIndex = -1
            contextMenuTriggerRef.current.focus({ preventScroll: true })
            const position = contextMenuPosition(e)
            handleContextMenuFile(
              position.x,
              position.y,
              file.path,
              e.target.textContent,
              file.type
            )
          }}
          icon={icon}
          labelClass={labelClass}
          onMouseOver={e => {
            e.stopPropagation()
            handleMouseOver(file.path)
          }}
          onMouseOut={e => {
            e.stopPropagation()
            if (state.mouseOverElement === file.path) handleMouseOut()
          }}
        />
      )
    }
  }

  return (
    <div>
      <TreeView id="treeView">
        <TreeViewItem
          id="treeViewItem"
          controlBehaviour={true}
          label={
            <div
              onClick={e => {
                e.stopPropagation()
                if (
                  e &&
                  (e.target as any).getAttribute('data-id') ===
                    'fileExplorerUploadFileuploadFile'
                ) { return } // we don't want to let propagate the input of type file
                if (
                  e &&
                  (e.target as any).getAttribute('data-id') ===
                    'fileExplorerFileUpload'
                ) { return } // we don't want to let propagate the input of type file
                let expandPath = []

                if (!state.expandPath.includes(props.name)) {
                  expandPath = [props.name, ...new Set([...state.expandPath])]
                } else {
                  expandPath = [
                    ...new Set(
                      state.expandPath.filter(
                        key =>
                          key &&
                          typeof key === 'string' &&
                          !key.startsWith(props.name)
                      )
                    )
                  ]
                }
                setState(prevState => {
                  return { ...prevState, expandPath }
                })
                plugin.resetFocus(true)
              }}
            >
              <FileExplorerMenu
                title={''}
                menuItems={props.menuItems}
                createNewFile={handleNewFileInput}
                createNewFolder={handleNewFolderInput}
                publishToGist={publishToGist}
                uploadFile={uploadFile}
                fileManager={state.fileManager}
              />
            </div>
          }
          expand={true}
        >
          <div className="pb-2">
            <TreeView id="treeViewMenu">
              {fileSystem.files.files[props.name] &&
                Object.keys(fileSystem.files.files[props.name]).map(
                  (key) => {
                    return renderFiles(fileSystem.files.files[props.name][key])
                  }
                )}
            </TreeView>
          </div>
        </TreeViewItem>
      </TreeView>
      {props.name && (
        <ModalDialog
          id={props.name}
          title={state.focusModal.title}
          message={state.focusModal.message}
          hide={state.focusModal.hide}
          okLabel={state.focusModal.okLabel}
          okFn={state.focusModal.okFn}
          cancelLabel={state.focusModal.cancelLabel}
          cancelFn={state.focusModal.cancelFn}
          handleHide={handleHideModal}
        />
      )}
      <Toaster message={state.toasterMsg} onClose={() => toast('')} />
      {state.showContextMenu && (
        <FileExplorerContextMenu
          actions={
            state.focusElement.length > 1
              ? state.actions.filter(item => item.multiselect)
              : state.actions.filter(item => !item.multiselect)
          }
          hideContextMenu={hideContextMenu}
          createNewFile={handleNewFileInput}
          createNewFolder={handleNewFolderInput}
          deletePath={deletePath}
          renamePath={editModeOn}
          runScript={runScript}
          formatCode={formatCode}
          copy={handleCopyClick}
          paste={handlePasteClick}
          emit={emitContextMenuEvent}
          pageX={state.focusContext.x}
          pageY={state.focusContext.y}
          path={state.focusContext.element}
          type={state.focusContext.type}
          focus={state.focusElement}
          onMouseOver={e => {
            e.stopPropagation()
            handleMouseOver(state.focusContext.element)
          }}
          pushChangesToGist={pushChangesToGist}
          publishFolderToGist={publishFolderToGist}
          publishFileToGist={publishFileToGist}
        />
      )}
    </div>
  )
}

export default FileExplorer

function joinPath (...paths) {
  paths = paths
    .filter(value => value !== '')
    .map(path => path.replace(/^\/|\/$/g, '')) // remove first and last slash)
  if (paths.length === 1) return paths[0]
  return paths.join('/')
}
