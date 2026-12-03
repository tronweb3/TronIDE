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

// Register before anything else so injected wallet extensions (MetaMask, …)
// that throw their own uncaught errors don't surface in the runtime-error
// overlay and get filed as IDE bugs. See suppress-extension-errors.js.
const { installExtensionErrorSuppressor } = require('./lib/suppress-extension-errors')
const { bootstrapWorkspaceStorage } = require('./lib/workspace-storage/bootstrap')
const { isTopLevelWindow } = require('./lib/frame-guard')
let initialStatus

function setInitialStatus (message, isError = false) {
  if (!initialStatus) initialStatus = require('./lib/workspace-storage/startup-status').createStartupStatus(document, require('../../../libs/remix-ui/i18n'))
  initialStatus.set(message, isError)
}

function showStorageStartupError (error) {
  const splash = document.getElementById('tronide-initial-splash')
  const detail = error && error.code === 'TRONIDE_WORKSPACE_ALREADY_OPEN'
    ? 'TRON IDE is already open in another tab. Close that tab, then retry.'
    : 'TRON IDE could not open its local workspace safely. Your previous browser data was not deleted.'
  setInitialStatus(detail, true)
  if (!splash || splash.querySelector('[data-id="workspaceStorageRetry"]')) return
  const actions = document.createElement('div')
  actions.className = 'tronide-splash-actions'
  const retry = document.createElement('button')
  retry.type = 'button'
  retry.dataset.id = 'workspaceStorageRetry'
  retry.textContent = require('../../../libs/remix-ui/i18n').t('Retry')
  retry.addEventListener('click', () => window.location.reload())
  actions.appendChild(retry)
  splash.appendChild(actions)
  initialStatus.render()
  if (error && error.loadWorkspaceRecovery) {
    import(/* webpackChunkName: "workspace-startup-recovery-ui" */ './lib/workspace-storage/startup-recovery-ui.js').then(module => {
      const openSnapshot = error.openWorkspaceLegacySnapshot && (async () => {
        const service = await error.openWorkspaceLegacySnapshot(true)
        activateWorkbench(service)
        module.installSnapshotNotice(document)
      })
      module.showStartupRecovery(document, require('../../../libs/remix-ui/i18n'), error.loadWorkspaceRecovery, () => window.location.reload(), undefined, openSnapshot)
    }).catch(() => { /* Keep Retry available if the recovery chunk cannot load. */ })
  }
}

function installUnloadProtection (storageService) {
  if (!storageService) return
  window.addEventListener('beforeunload', (event) => {
    if (!storageService.shouldWarnBeforeUnload()) return
    event.preventDefault()
    event.returnValue = ''
  })
}

function installRuntimeStorageStatus (storageService) {
  if (!storageService || document.getElementById('tronide-workspace-storage-status')) return
  // Locale is already initialized behind the top-level frame guard.
  const { t, subscribe } = require('../../../libs/remix-ui/i18n')
  const container = document.createElement('div')
  container.id = 'tronide-workspace-storage-status'
  container.className = 'tronide-storage-status'
  container.hidden = true
  container.setAttribute('role', 'status')
  container.setAttribute('aria-live', 'polite')

  const message = document.createElement('span')
  message.dataset.id = 'workspaceStorageStatusMessage'
  const retry = document.createElement('button')
  retry.type = 'button'
  retry.dataset.id = 'workspaceStorageStatusRetry'
  retry.hidden = true
  const protect = document.createElement('button')
  protect.type = 'button'
  protect.dataset.id = 'workspaceStoragePersist'
  protect.hidden = true
  container.append(message, retry, protect)
  document.body.appendChild(container)

  let hideTimer
  let observedSaving = false
  let currentMessage = ''
  const renderLanguage = () => {
    message.textContent = t(currentMessage)
    retry.textContent = t('Retry local save')
    protect.textContent = t('Protect local workspaces')
  }
  // Translation alone must not restart expiry, reveal a hidden notice, change
  // recovery-button state, or issue a storage retry/permission request.
  subscribe(renderLanguage)
  renderLanguage()
  const show = (text, state, { retryable = false, protectable = false, hideAfter = 0 } = {}) => {
    window.clearTimeout(hideTimer)
    currentMessage = text
    renderLanguage()
    container.dataset.state = state
    container.hidden = false
    retry.hidden = !retryable
    protect.hidden = !protectable
    if (hideAfter) hideTimer = window.setTimeout(() => { container.hidden = true }, hideAfter)
  }

  const failureMessage = error => require('./lib/git-error-messages').isStorageQuotaError(error)
    ? 'Browser storage is full. Keep this tab open, free disk space, then retry local save. Unsaved drafts remain in this tab.'
    : 'Local save failed. Editing is paused to protect your files.'

  retry.addEventListener('click', async () => {
    retry.disabled = true
    show('Retrying local save…', 'saving')
    try {
      await storageService.retry()
    } catch (error) {
      show(failureMessage(error), 'failed', { retryable: true })
    } finally {
      retry.disabled = false
    }
  })

  const showProtectionResult = (granted) => {
    // Permission changes do not acknowledge file writes. A save may have
    // started or failed while the browser was deciding; keep its notice and
    // recovery action instead of letting this late result hide them.
    if (storageService.getStatus().state !== 'idle') return
    show(granted
      ? 'Browser storage protection enabled.'
      : 'Storage protection was not granted. Export important workspaces regularly.', granted ? 'saved' : 'warning', { hideAfter: 6000 })
  }

  protect.addEventListener('click', async () => {
    protect.disabled = true
    try {
      showProtectionResult(await storageService.requestPersistentStorage())
    } catch (error) {
      showProtectionResult(false)
    } finally {
      protect.disabled = false
    }
  })

  if (storageService.legacySnapshot) {
    show('Editing the previous LocalStorage snapshot. Newer IndexedDB changes may be missing. Back up your work before closing this tab.', 'snapshot')
    return
  }
  if (storageService.mode === 'legacy-localstorage' && storageService.fallbackError) {
    show('Using legacy browser storage because the workspace upgrade failed. Your existing files were left unchanged.', 'warning')
    return
  }

  storageService.subscribe((status) => {
    if (status.state === 'saving') {
      observedSaving = true
      show('Saving locally…', 'saving')
    } else if (status.state === 'failed') {
      show(failureMessage(status.error), 'failed', { retryable: true })
    } else if (observedSaving) {
      observedSaving = false
      show('Saved locally.', 'saved', { hideAfter: 1800 })
    }
  })

  // Persistent storage must be requested from a user gesture. Offer a small,
  // time-limited action rather than triggering a browser permission flow while
  // the workbench is loading.
  Promise.resolve(storageService.isPersistentStorage()).then((persistent) => {
    if (!persistent && storageService.getStatus().state === 'idle') {
      show('Workspaces are saved in this browser.', 'info', { protectable: true, hideAfter: 12000 })
    }
  }).catch(() => {})
}

async function startWorkbench () {
  const { uiMessage, t, subscribe } = require('../../../libs/remix-ui/i18n')
  require('../../../libs/remix-code-reader/src/services/usageAnalytics').startUsageAnalytics({ t, subscribe })
  try {
    const storageService = await bootstrapWorkspaceStorage({
      browserFS: BrowserFS,
      targetWindow: window,
      navigatorObject: window.navigator,
      storage: window.localStorage,
      cryptoObject: window.crypto,
      envValue: process.env.TRONIDE_INDEXEDDB_WORKSPACES,
      onProgress: ({ message, phase, completed, total }) => {
        if (phase === 'copying' && Number.isSafeInteger(completed) && Number.isSafeInteger(total)) {
          setInitialStatus(uiMessage('Migrating workspace files ({completed}/{total})…', { completed, total }))
        } else if (message) setInitialStatus(message)
      }
    })
    activateWorkbench(storageService)
  } catch (error) {
    console.error('Workspace storage startup failed:', error)
    showStorageStartupError(error)
  }
}

function activateWorkbench (storageService) {
  installUnloadProtection(storageService)
  installRuntimeStorageStatus(storageService)
  require('./lib/workspace-storage/startup-notices-loader').showStartupNotices(document, require('../../../libs/remix-ui/i18n'), storageService, () => window.location.reload())
  require('./index')
}

// The HTML guard prevents framed content from becoming visible. Keep this
// independent runtime gate as defense in depth so wallet, storage, AI and
// deployment services are never initialized if a host bypasses that markup.
if (isTopLevelWindow(window)) {
  // Read the saved language before storage initialization can fail. This
  // lightweight module must not start the workbench or bypass the frame guard.
  const { t } = require('../../../libs/remix-ui/i18n')
  const splash = document.getElementById('tronide-initial-splash')
  if (splash) splash.setAttribute('aria-label', t('Loading TRON IDE'))
  setInitialStatus('Loading TRON IDE…')
  installExtensionErrorSuppressor(window)
  window.onload = startWorkbench
}
