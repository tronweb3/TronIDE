'use strict'

const { snapshotArchive } = require('./startup-recovery')
const { isUiError, uiErrorMessage } = require('../../../../../libs/remix-ui/i18n/messages')
const PREVIEW_BYTES = 4096

function previewBytes (content) {
  const bytes = new Uint8Array(content)
  const preview = bytes.subarray(0, PREVIEW_BYTES)
  return { size: bytes.length, shown: preview.length, text: new TextDecoder().decode(preview), hex: Array.from(preview, byte => byte.toString(16).padStart(2, '0')).join(' ') }
}

function downloadZip (document, bytes, filename = 'tronide-previous-snapshot.zip') {
  const window = document.defaultView
  const url = window.URL.createObjectURL(new window.Blob([bytes], { type: 'application/zip' }))
  const link = document.createElement('a')
  link.href = url; link.download = filename
  document.body.appendChild(link)
  try { link.click() } finally {
    link.remove()
    window.setTimeout(() => window.URL.revokeObjectURL(url), 30000)
  }
}

function showStartupRecovery (document, i18n, loadRecovery, reload, download = bytes => downloadZip(document, bytes), openSnapshot = null) {
  const splash = document.getElementById('tronide-initial-splash')
  if (!splash || typeof loadRecovery !== 'function' || document.getElementById('tronide-startup-recovery')) return
  i18n.registerMessages(require('./startup-recovery-locales.cjs'))
  const panel = document.createElement('section')
  panel.id = 'tronide-startup-recovery'
  const explanation = document.createElement('p')
  const unavailable = document.createElement('p'); unavailable.dataset.id = 'workspaceRecoveryUnavailable'
  const canCreateStorage = () => {
    try { return typeof document.defaultView?.indexedDB?.open === 'function' } catch (error) { return false }
  }
  const actions = document.createElement('div'); actions.className = 'tronide-splash-actions'
  const labels = new Map()
  const button = (id, label, parent = actions) => {
    const node = document.createElement('button'); node.type = 'button'; node.dataset.id = id
    labels.set(node, label); parent.appendChild(node); return node
  }
  const inspect = button('workspaceRecoveryInspect', 'View previous snapshot (read-only)')
  const exportZip = button('workspaceRecoveryExport', 'Download previous snapshot ZIP')
  const fresh = button('workspaceRecoveryFresh', 'Create empty storage')
  const legacy = openSnapshot && button('workspaceRecoveryLegacy', 'Use previous LocalStorage snapshot')
  const status = document.createElement('p'); status.dataset.id = 'workspaceRecoveryStatus'; status.setAttribute('role', 'status')
  const files = document.createElement('select'); files.dataset.id = 'workspaceRecoveryFiles'; files.size = 6; files.hidden = true
  const previewInfo = document.createElement('p')
  const text = document.createElement('pre'); text.dataset.id = 'workspaceRecoveryText'
  const hex = document.createElement('pre'); hex.dataset.id = 'workspaceRecoveryHex'
  const confirmation = document.createElement('div'); confirmation.hidden = true
  const warning = document.createElement('p'); confirmation.appendChild(warning)
  const confirmActions = document.createElement('div'); confirmActions.className = 'tronide-splash-actions'; confirmation.appendChild(confirmActions)
  const cancel = button('workspaceRecoveryCancel', 'Cancel', confirmActions)
  const confirm = button('workspaceRecoveryConfirm', 'Confirm new empty storage', confirmActions)
  const legacyConfirmation = document.createElement('div'); legacyConfirmation.hidden = true
  const legacyWarning = document.createElement('p'); legacyWarning.dataset.id = 'workspaceRecoveryLegacyWarning'; legacyConfirmation.appendChild(legacyWarning)
  const legacyActions = document.createElement('div'); legacyActions.className = 'tronide-splash-actions'; legacyConfirmation.appendChild(legacyActions)
  const legacyCancel = button('workspaceRecoveryLegacyCancel', 'Cancel', legacyActions)
  const legacyConfirm = button('workspaceRecoveryLegacyConfirm', 'Edit previous snapshot', legacyActions)
  const reloadButton = button('workspaceRecoveryReload', 'Reload'); reloadButton.hidden = true
  panel.append(explanation, unavailable, actions, status, files, previewInfo, text, hex, confirmation, legacyConfirmation)
  splash.appendChild(panel)
  let snapshot; let busy = false; let ready = false; let preview
  let message = ''; let values = {}; let unsubscribe = () => {}
  const render = () => {
    if (!panel.isConnected) { unsubscribe(); return }
    explanation.textContent = i18n.t('The previous LocalStorage snapshot may not contain your latest IndexedDB edits. Viewing and downloading it will not change stored data. ZIP files can contain private source files; keep them secure.')
    warning.textContent = i18n.t('Create a separate empty database? Existing databases and the previous snapshot will be kept, but will not be opened automatically. Close older TRON IDE tabs first. Download the readable snapshot before continuing if needed.')
    legacyWarning.textContent = i18n.t('The previous snapshot may not contain your latest IndexedDB changes. Editing it will not update newer IndexedDB data. Back up important work and close older TRON IDE tabs before continuing.')
    labels.forEach((label, node) => { node.textContent = i18n.t(label); node.disabled = busy || (ready && node !== reloadButton) })
    unavailable.textContent = i18n.t('IndexedDB is unavailable. Restore browser storage access or use a previous snapshot.')
    unavailable.hidden = canCreateStorage()
    if (!unavailable.hidden) { fresh.disabled = true; confirm.disabled = true; confirmation.hidden = true }
    status.textContent = i18n.t(message, values)
    files.setAttribute('aria-label', i18n.t('Previous snapshot files (read-only)'))
    previewInfo.textContent = preview ? i18n.t('{size} bytes; showing the first {shown} bytes as text and hexadecimal. Download the ZIP for full contents.', preview) : ''
    const retry = splash.querySelector('[data-id="workspaceStorageRetry"]')
    if (retry) retry.disabled = busy
  }
  unsubscribe = i18n.subscribe(render); render()
  const show = (key, args = {}) => { message = key; values = args; render() }
  const run = async action => {
    if (busy || ready) return
    busy = true; show('Reading or preparing recovery data…')
    try { await action() } catch (error) {
      if (isUiError(error)) show('{reason} Reload before trying recovery again.', { reason: uiErrorMessage(error) })
      else show('Recovery failed. Previous data was kept. Check browser storage access and free disk space, then try again.')
    } finally { busy = false; render(); if (ready) reloadButton.focus() }
  }
  const selectFile = () => {
    const entry = snapshot && snapshot.entries[Number(files.value)]
    preview = entry && entry.type === 'file' ? previewBytes(entry.content) : null
    text.textContent = preview ? preview.text : ''; hex.textContent = preview ? preview.hex : ''
    render()
  }
  const readSnapshot = async () => {
    snapshot = await (await loadRecovery()).inspect()
    files.textContent = ''
    snapshot.entries.forEach((entry, index) => {
      const option = document.createElement('option'); option.value = String(index)
      option.textContent = entry.path + (entry.type === 'directory' ? '/' : '')
      files.appendChild(option)
    })
    files.hidden = !snapshot.entries.length
    files.value = String(Math.max(0, snapshot.entries.findIndex(entry => entry.type === 'file')))
    selectFile()
    return snapshot
  }
  files.addEventListener('change', selectFile)
  inspect.addEventListener('click', () => run(async () => {
    const data = await readSnapshot()
    show('Previous snapshot: {count} file(s), {bytes} bytes. Read-only; newer IndexedDB edits may be missing.', { count: data.fileCount, bytes: data.totalBytes })
  }))
  exportZip.addEventListener('click', () => run(async () => {
    const data = await readSnapshot()
    await download(await snapshotArchive(data))
    show('ZIP download requested. File bytes and empty folders are preserved; backslashes in old names are encoded as %5C for portable restoration.')
  }))
  fresh.addEventListener('click', () => { if (!canCreateStorage()) return render(); legacyConfirmation.hidden = true; confirmation.hidden = false; cancel.focus() })
  cancel.addEventListener('click', () => { confirmation.hidden = true; fresh.focus() })
  confirm.addEventListener('click', () => {
    if (!canCreateStorage()) return render()
    return run(async () => {
      await (await loadRecovery()).startFresh(true)
      ready = true; confirmation.hidden = true; reloadButton.hidden = false
      show('Empty storage is ready. Reload to open it. Previous databases and snapshots were kept.')
      reloadButton.focus()
    })
  })
  reloadButton.addEventListener('click', () => { if (ready) reload() })
  if (legacy) {
    legacy.addEventListener('click', () => { confirmation.hidden = true; legacyConfirmation.hidden = false; legacyCancel.focus() })
    legacyCancel.addEventListener('click', () => { legacyConfirmation.hidden = true; legacy.focus() })
    legacyConfirm.addEventListener('click', () => run(async () => { await openSnapshot() }))
  }
  return () => { unsubscribe(); panel.remove() }
}

// This UI chunk is already loaded for explicit legacy-snapshot entry. Keep the
// normal startup path cold and preserve the original warning node/listener.
function installSnapshotNotice (document, i18n = require('../../../../../libs/remix-ui/i18n')) {
  const container = document.getElementById('tronide-workspace-storage-status')
  if (container?.dataset.state !== 'snapshot' || container.querySelector('[data-id="workspaceSnapshotDetails"]')) return
  const message = container.querySelector('[data-id="workspaceStorageStatusMessage"]')
  if (!message) return
  i18n.registerMessages(require('./startup-recovery-locales.cjs'))
  const details = document.createElement('details'); details.dataset.id = 'workspaceSnapshotDetails'; details.open = true
  const summary = document.createElement('summary'); summary.dataset.id = 'workspaceSnapshotSummary'
  message.replaceWith(details); details.append(summary, message)
  let unsubscribe = () => {}
  const render = () => {
    if (!container.isConnected) { unsubscribe(); return }
    summary.textContent = i18n.t('Previous snapshot — details')
  }
  unsubscribe = i18n.subscribe(render); render()
}

module.exports = { showStartupRecovery, previewBytes, installSnapshotNotice, downloadZip }
