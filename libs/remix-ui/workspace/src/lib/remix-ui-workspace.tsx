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

import { I18nText, I18nElement } from '../../../i18n/react'
import React, { useState, useEffect, useRef } from 'react' // eslint-disable-line
import { FileExplorer } from '@remix-ui/file-explorer' // eslint-disable-line
import './remix-ui-workspace.css'
import { ModalDialog } from '@remix-ui/modal-dialog' // eslint-disable-line
import { Toaster } from '@remix-ui/toaster'// eslint-disable-line
import { MenuItems } from 'libs/remix-ui/file-explorer/src/lib/types'
import Tooltip from 'antd/lib/tooltip'
import { workspace as remixLibWorkspace } from '@remix-project/remix-lib'

const { t, uiMessage } = require('../../../i18n')
const { normalizeNewWorkspaceName } = require('../../../../../apps/remix-ide/src/lib/workspace-name')

function WorkspaceNameInput ({ id, dataId, initialName, inputRef }) {
  const [error, setError] = useState('')
  return <>
    <input id={id} type="text" data-id={dataId} defaultValue={initialName} ref={inputRef}
      className={`form-control${error ? ' is-invalid' : ''}`} aria-invalid={Boolean(error)} aria-describedby={`${id}-error`}
      onInvalid={event => setError(event.currentTarget.validationMessage)}
      onChange={event => { event.currentTarget.setCustomValidity(''); setError('') }} />
    <div id={`${id}-error`} className="invalid-feedback" role="alert">{error}</div>
  </>
}

const TRON_TEMPLATES = (remixLibWorkspace && remixLibWorkspace.tronTemplates && remixLibWorkspace.tronTemplates.TRON_TEMPLATES) || []
declare global {
  interface Window {
    gtag: (
      command: 'event' | 'config',
      name: string,
      params?: Record<string, any>
    ) => void;
  }
}

/* eslint-disable-next-line */
export interface WorkspaceProps {
  setWorkspace: (workspace: { name: string, isLocalhost: boolean }, setEvent: boolean, syncComponent?: boolean, mutationToken?: number) => void,
  createWorkspace: (name: string, templateId?: string | boolean, mutationToken?: number) => void,
  renameWorkspace: (oldName: string, newName: string, mutationToken?: number) => void
  workspaceRenamed: (workspace: { name: string; previousName?: string }) => void,
  workspaceCreated: (workspace: { name: string }) => void,
  workspaceDeleted: (workspace: { name: string }) => void,
  workspace: any // workspace provider,
  browser: any // browser provider
  localhost: any // localhost provider
  fileManager : any
  registry: any // registry
  plugin: any // plugin call and resetFocus
  request: any // api request,
  workspaces: any,
  registeredMenuItems: MenuItems // menu items
  removedMenuItems: MenuItems
  initialWorkspace: string
  showError?: (title: string, message: string) => void
}

var canUpload = window.File || window.FileReader || window.FileList || window.Blob
export const Workspace = (props: WorkspaceProps) => {
  const LOCALHOST = ' - connect to localhost - '
  const NO_WORKSPACE = ' - none - '
  // Event listeners below are installed once. Keep the desired workspace in a
  // ref so a later remixd disconnect does not read the initial render's stale
  // NO_WORKSPACE value and clear a browser workspace the user just selected.
  const currentWorkspaceRef = useRef(NO_WORKSPACE)
  const workspaceSelectionEpoch = useRef(0)
  const dialogRequestEpoch = useRef(0)
  const browserWorkspaceRef = useRef(props.workspace.getWorkspace())
  const workspacesRef = useRef(props.workspaces)
  workspacesRef.current = props.workspaces

  /* extends the parent 'plugin' with some function needed by the file explorer */
  props.plugin.resetFocus = (reset) => {
    setState(prevState => {
      return { ...prevState, reset }
    })
  }

  props.plugin.resetNewFile = () => {
    setState(prevState => {
      return { ...prevState, displayNewFile: false, newFileName: '' }
    })
  }

  props.plugin.resetUploadFile = () => {}

  /* implement an external API, consumed by the parent */
  props.request.createWorkspace = () => {
    return createWorkspace()
  }

  props.request.setWorkspace = (workspaceName, mutationToken) => {
    return setWorkspace(workspaceName, mutationToken)
  }

  props.request.createNewFile = async (suggestedName = '') => {
    if (!state.workspaces.length) await createNewWorkspace('default_workspace')
    setState(prevState => {
      return {
        ...prevState,
        displayNewFile: true,
        newFileName: typeof suggestedName === 'string' ? suggestedName : ''
      }
    })
  }

  props.request.uploadFile = async (target) => {
    if (!state.workspaces.length) await createNewWorkspace('default_workspace')

    setState(prevState => {
      return { ...prevState, uploadFileEvent: target }
    })
  }

  props.request.getCurrentWorkspace = () => {
    return { name: currentWorkspaceRef.current, isLocalhost: currentWorkspaceRef.current === LOCALHOST, absolutePath: `${props.workspace.workspacesPath}/${currentWorkspaceRef.current}` }
  }

  useEffect(() => {
    let cancelled = false
    const getWorkspaces = async () => {
      if (props.workspaces && Array.isArray(props.workspaces)) {
        setState(prevState => ({ ...prevState, workspaces: props.workspaces }))
        if (props.workspaces.length > 0 && state.currentWorkspace === NO_WORKSPACE) {
          const source = props.workspace.getWorkspace()
          const currentWorkspace = source || props.workspaces[0]
          const epoch = workspaceSelectionEpoch.current
          await props.workspace.prepareWorkspace?.(currentWorkspace)
          if (cancelled || epoch !== workspaceSelectionEpoch.current || currentWorkspaceRef.current !== NO_WORKSPACE || props.workspace.getWorkspace() !== source) return
          props.workspace.setWorkspace(currentWorkspace)
          currentWorkspaceRef.current = currentWorkspace
          setState(prevState => {
            return { ...prevState, workspaces: props.workspaces, currentWorkspace }
          })
        }
      }
    }

    getWorkspaces().catch(error => {
      if (!cancelled) (props.showError || modalMessage)('Switch workspace', error.message)
    })

    return () => {
      cancelled = true
    }
  }, [props.workspaces])

  useEffect(() => {
    const disconnected = () => {
      remixdExplorer.hide()
      if (currentWorkspaceRef.current !== LOCALHOST) return
      const available = workspacesRef.current || []
      const previous = browserWorkspaceRef.current
      const target = available.includes(previous) ? previous : (available[0] || NO_WORKSPACE)
      // Disconnect can happen while another plugin hides this panel. Keep the
      // recovery warning visible outside the file explorer's local modal.
      setWorkspace(target).catch(error => (props.showError || modalMessage)('Switch workspace', error.message))
    }
    // The connection event updates the explorer only. The selector or Remixd
    // handle owns the single workspace transition and its mutation lease.
    const connected = () => remixdExplorer.show()
    const loading = () => remixdExplorer.loading()
    const create = (name) => {
      if (currentWorkspaceRef.current !== LOCALHOST) createNewWorkspace(name)
    }
    props.localhost.event.on('disconnected', disconnected)
    props.localhost.event.on('connected', connected)
    props.localhost.event.on('loading', loading)
    props.workspace.event.on('createWorkspace', create)

    if (props.initialWorkspace) {
      props.workspace.setWorkspace(props.initialWorkspace)
      currentWorkspaceRef.current = props.initialWorkspace
      setState(prevState => {
        return { ...prevState, currentWorkspace: props.initialWorkspace }
      })
    }
    return () => {
      dialogRequestEpoch.current++
      props.localhost.event.off('disconnected', disconnected)
      props.localhost.event.off('connected', connected)
      props.localhost.event.off('loading', loading)
      props.workspace.event.off('createWorkspace', create)
    }
  }, [])

  const createNewWorkspace = async (workspaceName) => {
    let mutationToken
    setState(prevState => ({ ...prevState, workspaceMutationInProgress: true }))
    try {
      mutationToken = props.fileManager.beginWorkspaceMutation('create workspaces')
      // Await persistence while the provider still belongs to the source.
      if (props.fileManager.currentFile()) await props.fileManager.prepareWorkspaceChange()
      await props.fileManager.closeAllFiles({ rememberWorkspaceTabs: true })
      await props.createWorkspace(workspaceName, true, mutationToken)
      await setWorkspace(workspaceName, mutationToken)
      toast(uiMessage('New default workspace has been created.'))
    } catch (e) {
      modalMessage('Create Default Workspace', e.message)
      console.error(e)
    } finally {
      if (mutationToken !== undefined) props.fileManager.endWorkspaceMutation(mutationToken)
      setState(prevState => ({ ...prevState, workspaceMutationInProgress: false }))
    }
  }

  const [state, setState] = useState({
    workspaces: [],
    reset: false,
    currentWorkspace: NO_WORKSPACE,
    hideRemixdExplorer: true,
    displayNewFile: false,
    newFileName: '',
    externalUploads: null,
    uploadFileEvent: null,
    modal: {
      hide: true,
      title: '',
      message: null,
      okLabel: '',
      okFn: () => {},
      cancelLabel: '',
      cancelFn: () => {},
      handleHide: null
    },
    loadingLocalhost: false,
    workspaceMutationInProgress: false,
    workspaceTemplateLoading: false,
    toasterMsg: ''
  })

  const toast = (message: string) => {
    setState(prevState => {
      return { ...prevState, toasterMsg: message }
    })
  }

  /* workspace creation, renaming and deletion */

  const renameCurrentWorkspace = () => {
    modal('Rename Current Workspace', renameModalMessage(), 'OK', onFinishRenameWorkspace, 'Cancel', () => {})
  }

  const createWorkspace = async () => {
    const request = ++dialogRequestEpoch.current
    setState(prevState => ({ ...prevState, workspaceTemplateLoading: true }))
    // Keep the dialog usable with English fallback if this optional chunk is unavailable.
    await import(/* webpackChunkName: "workspace-template-locales" */ './template-locales.cjs').catch(() => {})
    // A newer dialog (or unmount) owns the UI while the language chunk loads.
    if (request !== dialogRequestEpoch.current) return
    modal('Create Workspace', createModalMessage(), 'OK', onFinishCreateWorkspace, 'Cancel', () => {})
  }

  const deleteCurrentWorkspace = () => {
    modal('Delete workspace?', <I18nText message={uiMessage('Delete "{name}"? This cannot be undone.', { name: state.currentWorkspace })} />, 'Delete', onFinishDeleteWorkspace, 'Cancel', () => {})
  }

  const modalMessage = (title: string, body: string) => {
    setTimeout(() => { // wait for any previous modal a chance to close
      modal(title, <I18nText message={body} />, 'OK', () => {}, '', null)
    }, 200)
  }

  const workspaceRenameInput = useRef()
  const workspaceCreateInput = useRef()
  const workspaceCreateTemplateInput = useRef()

  const validateWorkspaceName = () => {
    const input = document.querySelector<HTMLInputElement>('#workspaceCreateName, #workspaceRenameName')
    if (!input) return true
    try {
      const name = normalizeNewWorkspaceName(input.value)
      // Validate before ModalDialog closes so both name and template stay put.
      // Match the existing form restrictions plus the file-provider path rules.
      // Control characters are invalid path input, so they are intentionally matched.
      // eslint-disable-next-line no-control-regex
      if (/[.*+?^${}()|[\]\\/:"<>'\u0000-\u001f]/.test(name)) {
        throw new Error('Remove special characters from the workspace name. Use letters, numbers, spaces, - or _.')
      }
      if (state.workspaces.includes(name) && (input.id === 'workspaceCreateName' || name !== state.currentWorkspace)) {
        throw new Error('A workspace with this name already exists.')
      }
      input.setCustomValidity('')
      return true
    } catch (error) {
      input.setCustomValidity(t(error.message))
      input.reportValidity()
      return false
    }
  }

  const onFinishRenameWorkspace = async () => {
    if (workspaceRenameInput.current === undefined) return
    // @ts-ignore: Object is possibly 'null'.
    const workspaceName = normalizeNewWorkspaceName(workspaceRenameInput.current.value)
    let mutationToken
    setState(prevState => ({ ...prevState, workspaceMutationInProgress: true }))
    try {
      mutationToken = props.fileManager.beginWorkspaceMutation('rename workspaces')
      await props.renameWorkspace(state.currentWorkspace, workspaceName, mutationToken)
      props.fileManager.workspaceEditorSessions.rename(state.currentWorkspace, workspaceName)
      await setWorkspace(workspaceName, mutationToken, true)
      props.workspaceRenamed({ name: workspaceName, previousName: state.currentWorkspace })
    } catch (e) {
      modalMessage('Rename Workspace', e.message)
      console.error(e)
    } finally {
      if (mutationToken !== undefined) props.fileManager.endWorkspaceMutation(mutationToken)
      setState(prevState => ({ ...prevState, workspaceMutationInProgress: false }))
    }
  }

  const onFinishCreateWorkspace = async () => {
    if (workspaceCreateInput.current === undefined) return
    // @ts-ignore: Object is possibly 'null'.
    const workspaceName = normalizeNewWorkspaceName(workspaceCreateInput.current.value)
    // @ts-ignore: Object is possibly 'null'.
    const templateId = workspaceCreateTemplateInput.current ? workspaceCreateTemplateInput.current.value : ''
    let mutationToken
    setState(prevState => ({ ...prevState, workspaceMutationInProgress: true }))
    try {
      mutationToken = props.fileManager.beginWorkspaceMutation('create workspaces')
      // Await persistence while the provider still belongs to the source.
      if (props.fileManager.currentFile()) await props.fileManager.prepareWorkspaceChange()
      await props.fileManager.closeAllFiles({ rememberWorkspaceTabs: true })
      // Keep the empty-project choice explicit. The historical empty value
      // means "use the default sample contracts" in FilePanel, so map the UI
      // sentinel to false instead of passing an empty string and accidentally
      // seeding the sample workspace.
      const seed = templateId === 'empty' ? false : (templateId || undefined)
      await props.createWorkspace(workspaceName, seed, mutationToken)
      await setWorkspace(workspaceName, mutationToken)
      const picked = templateId ? TRON_TEMPLATES.find((template) => template.id === templateId) : null
      if (picked) await props.fileManager.openFile(picked.path)
    } catch (e) {
      modalMessage('Create Workspace', e.message)
      console.error(e)
    } finally {
      if (mutationToken !== undefined) props.fileManager.endWorkspaceMutation(mutationToken)
      setState(prevState => ({ ...prevState, workspaceMutationInProgress: false }))
    }
  }

  const onFinishDeleteWorkspace = async () => {
    let mutationToken
    setState(prevState => ({ ...prevState, workspaceMutationInProgress: true }))
    try {
      mutationToken = props.fileManager.beginWorkspaceMutation('delete workspaces')
      // Await persistence while the provider still belongs to the source.
      if (props.fileManager.currentFile()) await props.fileManager.prepareWorkspaceChange()
      await props.fileManager.closeAllFiles({ rememberWorkspaceTabs: true })
      const workspacesPath = props.workspace.workspacesPath
      await props.browser.remove(workspacesPath + '/' + state.currentWorkspace)
      const name = state.currentWorkspace
      props.fileManager.workspaceEditorSessions.forget(name)
      await setWorkspace(NO_WORKSPACE, mutationToken)
      props.workspaceDeleted({ name })
    } catch (e) {
      modalMessage('Delete Workspace', e.message)
      console.error(e)
    } finally {
      if (mutationToken !== undefined) props.fileManager.endWorkspaceMutation(mutationToken)
      setState(prevState => ({ ...prevState, workspaceMutationInProgress: false }))
    }
  }
  /** ** ****/

  const resetFocus = (reset) => {
    setState(prevState => {
      return { ...prevState, reset }
    })
  }

  const setWorkspace = async (name, activeMutationToken?, sourceAlreadyRenamed = false) => {
    let mutationToken = activeMutationToken
    const ownsMutation = mutationToken === undefined
    const previous = currentWorkspaceRef.current
    if (ownsMutation) setState(prevState => ({ ...prevState, workspaceMutationInProgress: true }))
    try {
      if (ownsMutation) mutationToken = props.fileManager.beginWorkspaceMutation('switch workspaces')
      else props.fileManager.assertWorkspaceMutationToken(mutationToken)
      workspaceSelectionEpoch.current++
      if (previous !== LOCALHOST && props.fileManager._getReviewModeState?.().enabled) {
        // Cold destination hydration also joins pending storage. Bound that
        // earlier wait without saving, closing or clearing any source draft.
        const { waitForReviewStorage } = await import(/* webpackChunkName: "workspace-editor-transition" */ '../../../../../apps/remix-ide/src/lib/workspace-editor-transition')
        await waitForReviewStorage(props.workspace)
        props.fileManager.assertWorkspaceMutationToken(mutationToken)
      }
      // A failed target read must leave the source editor and binding intact.
      // Keep the lease through hydration and recheck it before closing files.
      if (name !== LOCALHOST && name !== NO_WORKSPACE) await props.workspace.prepareWorkspace?.(name)
      props.fileManager.assertWorkspaceMutationToken(mutationToken)
      // Publish the user's destination before deactivating remixd. Its
      // `disconnected` event fires during this call and must not mistake the
      // transition for an unexpected localhost disconnect.
      currentWorkspaceRef.current = name
      // Await persistence while the provider still belongs to the source.
      const file = props.fileManager.currentFile()
      if (!sourceAlreadyRenamed && (file || props.fileManager._getReviewModeState?.().enabled)) {
        if (previous === LOCALHOST && !props.localhost.isConnected()) {
          // Do not discard an unsaved local buffer after a lost connection.
          if (props.fileManager.editor.get(file) !== props.localhost.filesContent[file]) {
            throw new Error(t('RemixD disconnected. Reconnect or copy your unsaved edits before switching workspaces.'))
          }
        } else await props.fileManager.prepareWorkspaceChange()
      }
      await props.fileManager.closeAllFiles({ rememberWorkspaceTabs: true })
      if (name === LOCALHOST) {
        browserWorkspaceRef.current = props.workspace.getWorkspace()
        // Keep the browser provider bound to its last real workspace. Clearing
        // it here lets background readers create an unintended default/null root.
      } else if (name === NO_WORKSPACE) {
        props.workspace.clearWorkspace()
      } else {
        await props.workspace.setWorkspace(name)
      }
      await props.setWorkspace({ name, isLocalhost: name === LOCALHOST }, true, false, mutationToken)
      await props.fileManager.restoreWorkspaceTabs()
      setState(prevState => {
        return { ...prevState, currentWorkspace: name }
      })
      await props.plugin.getWorkspaces()
    } catch (error) {
      currentWorkspaceRef.current = previous
      throw error
    } finally {
      if (ownsMutation && mutationToken !== undefined) props.fileManager.endWorkspaceMutation(mutationToken)
      if (ownsMutation) setState(prevState => ({ ...prevState, workspaceMutationInProgress: false }))
    }
  }

  const remixdExplorer = {
    hide: () => {
      // Hiding the localhost tree is a view update only. The disconnect handler
      // chooses a fallback when localhost was active; clearing the workspace
      // here as well raced that fallback and emitted a duplicate create event.
      setState(prevState => {
        return { ...prevState, hideRemixdExplorer: true, loadingLocalhost: false }
      })
    },
    show: () => {
      setState(prevState => {
        return { ...prevState, hideRemixdExplorer: false, loadingLocalhost: false }
      })
    },
    loading: () => {
      setState(prevState => {
        return { ...prevState, loadingLocalhost: true }
      })
    }
  }

  const handleHideModal = () => {
    dialogRequestEpoch.current++
    setState(prevState => {
      return { ...prevState, workspaceTemplateLoading: false, modal: { ...prevState.modal, hide: true, message: null } }
    })
  }

  const modal = async (title: string, message: string | JSX.Element, okLabel: string, okFn: () => void, cancelLabel: string, cancelFn: () => void) => {
    dialogRequestEpoch.current++
    await setState(prevState => {
      return {
        ...prevState,
        workspaceTemplateLoading: false,
        modal: {
          ...prevState.modal,
          hide: false,
          message,
          title,
          okLabel,
          okFn,
          cancelLabel,
          cancelFn,
          handleHide: handleHideModal
        }
      }
    })
  }

  const createModalMessage = () => {
    return (
      <>
        <span>{ state.modal.message }</span>
        <label className="form-check-label" htmlFor="workspaceCreateName"><I18nText message={'Workspace name'} /></label>
        <WorkspaceNameInput id="workspaceCreateName" dataId="modalDialogCustomPromptTextCreate" initialName={`workspace_${Date.now()}`} inputRef={workspaceCreateInput} />
        <label className="form-check-label mt-2" htmlFor="wsTemplateSelect"><I18nText message={'Template'} /></label>
        <select id="wsTemplateSelect" data-id="modalDialogCustomSelectTemplate" defaultValue="" ref={workspaceCreateTemplateInput} className="form-control custom-select">
          <option value=""><I18nText message={'Default (sample contracts)'} /></option>
          <option value="empty"><I18nText message={'Empty workspace (no files)'} /></option>
          { TRON_TEMPLATES.map((template) => (
            <I18nElement as="option" i18nAttrs={['title']} key={template.id} value={template.id} title={template.description}>{template.name}</I18nElement>
          )) }
        </select>
      </>
    )
  }

  const renameModalMessage = () => {
    return (
      <>
        <span>{ state.modal.message }</span>
        <label className="form-check-label" htmlFor="workspaceRenameName"><I18nText message={'Workspace name'} /></label>
        <WorkspaceNameInput id="workspaceRenameName" dataId="modalDialogCustomPromptTextRename" initialName={state.currentWorkspace} inputRef={workspaceRenameInput} />
      </>
    )
  }

  return (
    <div className='remixui_container'>
      <ModalDialog
        id='workspacesModalDialog'
        beforeConfirm={validateWorkspaceName}
        title={ state.modal.title }
        message={ state.modal.message }
        hide={ state.modal.hide }
        okLabel={ state.modal.okLabel }
        okFn={ state.modal.okFn }
        cancelLabel={ state.modal.cancelLabel }
        cancelFn={ state.modal.cancelFn }
        handleHide={ handleHideModal }>
        { (typeof state.modal.message !== 'string') && state.modal.message }
      </ModalDialog>
      <Toaster message={state.toasterMsg} onClose={() => toast('')} />
      <div className='remixui_fileexplorer' onClick={() => resetFocus(true)}>
        <div>
          <header>
            <div className="mb-2">
              <label className="form-check-label" htmlFor="workspacesSelect"><I18nText message={'Workspaces'} /></label>
              <span className="remixui_menu">
                <I18nElement as={Tooltip} i18nAttrs={['title']} title="Create workspace from a template">
                  <I18nElement as={'button'} i18nAttrs={['title', 'aria-label']}
                    type="button"
                    id='workspaceCreate'
                    data-id='workspaceCreate'
                    title='Create workspace from a template'
                    aria-label='Create workspace from a template'
                    disabled={state.workspaceTemplateLoading}
                    aria-busy={state.workspaceTemplateLoading}
                    onClick={(e) => {
                      e.stopPropagation()
                      createWorkspace()
                      window?.gtag('event', 'click', { event_category: 'workspace_user_action', event_label: 'workspace_create' })
                    }}
                    className={`${state.workspaceTemplateLoading ? 'fas fa-spinner fa-spin' : 'far fa-plus-square'} remixui_menuicon`}
                  >
                  </I18nElement>
                </I18nElement>
                <I18nElement as={Tooltip} i18nAttrs={['title']} title="Rename workspace">
                  <I18nElement as={'button'} i18nAttrs={['title', 'aria-label']}
                    type="button"
                    hidden={state.currentWorkspace === LOCALHOST || state.currentWorkspace === NO_WORKSPACE}
                    id='workspaceRename'
                    data-id='workspaceRename'
                    title='Rename workspace'
                    aria-label='Rename workspace'
                    onClick={(e) => {
                      e.stopPropagation()
                      renameCurrentWorkspace()
                      window?.gtag('event', 'click', { event_category: 'workspace_user_action', event_label: 'workspace_rename' })
                    }}
                    className='far fa-edit remixui_menuicon'
                  >
                  </I18nElement>
                </I18nElement>
                <I18nElement as={Tooltip} i18nAttrs={['title']} title="Delete workspace">
                  <I18nElement as={'button'} i18nAttrs={['title', 'aria-label']}
                    type="button"
                    hidden={state.currentWorkspace === LOCALHOST || state.currentWorkspace === NO_WORKSPACE}
                    id='workspaceDelete'
                    data-id='workspaceDelete'
                    title='Delete workspace'
                    aria-label='Delete workspace'
                    onClick={(e) => {
                      e.stopPropagation()
                      deleteCurrentWorkspace()
                      window?.gtag('event', 'click', { event_category: 'workspace_user_action', event_label: 'workspace_delete' })
                    }}
                    className='fas fa-trash remixui_menuicon'
                  >
                  </I18nElement>
                </I18nElement>
              </span>
              <select id="workspacesSelect" value={state.currentWorkspace} data-id="workspacesSelect" onChange={(e) => setWorkspace(e.target.value).catch(error => modalMessage('Switch Workspace', error.message))} disabled={state.workspaceMutationInProgress} aria-busy={state.workspaceMutationInProgress} className="form-control custom-select">
                {
                  state.workspaces
                    .map((folder, index) => {
                      return <option key={index} value={folder}>{folder}</option>
                    })
                }
                <option value={LOCALHOST}>{state.currentWorkspace === LOCALHOST ? <I18nText message={'localhost'} /> : LOCALHOST}</option>
                { state.workspaces.length <= 0 && <option value={NO_WORKSPACE}>{NO_WORKSPACE}</option> }
              </select>
            </div>
          </header>
        </div>
        <div className='remixui_fileExplorerTree'>
          <div>
            <div className='pl-2 remixui_treeview' data-id='filePanelFileExplorerTree'>
              { state.hideRemixdExplorer && state.currentWorkspace && state.currentWorkspace !== NO_WORKSPACE && state.currentWorkspace !== LOCALHOST &&
                  <FileExplorer
                    name={state.currentWorkspace}
                    registry={props.registry}
                    filesProvider={props.workspace}
                    menuItems={['createNewFile', 'createNewFolder', 'publishToGist', canUpload ? 'uploadFile' : '']}
                    plugin={props.plugin}
                    focusRoot={state.reset}
                    contextMenuItems={props.registeredMenuItems}
                    removedContextMenuItems={props.removedMenuItems}
                    displayInput={state.displayNewFile}
                    newFileName={state.newFileName}
                    externalUploads={state.uploadFileEvent}
                  />
              }
            </div>
            {
              state.loadingLocalhost ? <div className="text-center py-5"><i className="fas fa-spinner fa-pulse fa-2x"></i></div>
                : <div className='pl-2 filesystemexplorer remixui_treeview'>
                  { !state.hideRemixdExplorer &&
                      <FileExplorer
                        name='localhost'
                        registry={props.registry}
                        filesProvider={props.localhost}
                        menuItems={['createNewFile', 'createNewFolder']}
                        plugin={props.plugin}
                        focusRoot={state.reset}
                        contextMenuItems={props.registeredMenuItems}
                        removedContextMenuItems={props.removedMenuItems}
                      />
                  }
                </div>
            }
          </div>
        </div>
      </div>
    </div>
  )
}

export default Workspace
