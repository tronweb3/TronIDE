/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
require('./execution-tools-locales')
const { html: yo, i18nText } = require('../../../../../libs/remix-ui/i18n/dom')
const { helpTooltip } = require('../../../../../libs/remix-ui/helper-tooltip')
const { uiError, uiErrorMessage } = require('../../../../../libs/remix-ui/i18n/messages')
const { uiMessage, t } = require('../../../../../libs/remix-ui/i18n/runtime')
const { importFailureMessage, isOwnedImportFailureResult } = require('../../lib/workspace-storage/workspace-operation-journal')
const css = require('../tabs/styles/run-tab-styles')
const JSZip = require('jszip')
const toaster = require('../ui/tooltip')
const { repairPersistedVMSnapshots, VM_SNAPSHOT_INVALID_DATA } = require('./vm-snapshot-storage.js')
function downloadVMSnapshot (snapshot) {
  if (!snapshot || typeof window === 'undefined' || !window.URL || typeof window.URL.createObjectURL !== 'function') return
  const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' })
  const url = window.URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `${String(snapshot.label || 'tronide-vm-snapshot').normalize('NFC').replace(/[^\p{L}\p{N}._-]+/gu, '-').slice(0, 64) || 'tronide-vm-snapshot'}.json`
  link.click()
  setTimeout(() => window.URL.revokeObjectURL(url), 0)
}

function confirmVMSnapshotRestore () {
  return window.confirm(t('Restore this VM snapshot? Current contract cards and the Recorder journal will be cleared. Save the recording first if needed.'))
}

function renderVMSnapshots ({ loadEncryptedSyncModule } = {}) {
  const snapshotList = yo`<div data-id="vmSnapshotList" class="mt-2"></div>`
  const labelInput = yo`<input class="form-control form-control-sm" data-id="vmSnapshotLabel" data-i18n-placeholder="Snapshot name" placeholder="Snapshot name" data-i18n-aria-label="Snapshot name" aria-label="Snapshot name">`
  const fileInput = yo`<input type="file" accept="application/json,.json" data-id="vmSnapshotImport" class="d-none">`

  const formatTime = (value) => {
    try { return new Date(value).toLocaleString() } catch (error) { return String(value || '') }
  }
  const isVM = () => this.blockchain?.getProvider?.() === 'vm'
  let saving = false
  const renderList = (items, complete = true) => {
    snapshotList.innerHTML = ''
    if (!items.length && complete) {
      snapshotList.appendChild(yo`<div class="small text-muted">${i18nText('No VM snapshots saved')}</div>`)
      return
    }
    items.forEach((item) => {
      const row = yo`
          <div class="border-top pt-1 mt-1" data-id="vmSnapshotRow">
            <div class="${css.toolHeader}">
              <span class="font-weight-bold text-truncate" style="min-width: 0" title="${item.label}">${item.label}</span>
              <span class="small text-muted ml-2 text-nowrap">${formatTime(item.createdAt)}</span>
            </div>
            <div class="small text-muted text-truncate" title="${item.contentHash || ''}">${item.accountCount ?? i18nText('Unknown')} ${i18nText('accounts')} · ${item.storageSlotCount || 0} ${i18nText('storage slots')} · ${item.source || 'local'}</div>
            <div class="${css.toolActions} mt-1">
              <button class="btn btn-sm btn-link p-0" type="button" data-id="vmSnapshotRestore">${i18nText('Restore')}</button>
              <button class="btn btn-sm btn-link p-0" type="button" data-id="vmSnapshotDownload">${i18nText('Download')}</button>
              <button class="btn btn-sm btn-link p-0 text-danger" type="button" data-id="vmSnapshotDelete">${i18nText('Delete')}</button>
            </div>
          </div>`
      row.querySelector('[data-id="vmSnapshotRestore"]').disabled = !isVM()
      row.querySelector('[data-id="vmSnapshotRestore"]').onclick = async () => {
        try {
          if (!confirmVMSnapshotRestore()) return
          const result = await this.aiRestoreVMSnapshot({ id: item.id })
          if (!result.ok) return toaster(uiMessage(result.message))
          if (result.ok) toaster(uiMessage('VM state restored. Use At Address to reopen contracts.'))
          await refresh()
        } catch (error) { toaster(uiMessage('VM snapshot restore failed: {error}', { error: uiErrorMessage(error) })) }
      }
      row.querySelector('[data-id="vmSnapshotDownload"]').onclick = async () => {
        try {
          const result = await this.aiExportVMSnapshot({ id: item.id })
          if (!result.ok) return toaster(uiMessage(result.message))
          downloadVMSnapshot(result.snapshot)
        } catch (error) { toaster(uiMessage('VM snapshot export failed: {error}', { error: uiErrorMessage(error) })) }
      }
      row.querySelector('[data-id="vmSnapshotDelete"]').onclick = async () => {
        try {
          if (!window.confirm(t('Delete snapshot \"{label}\"? This cannot be undone.', { label: item.label || item.id }))) return
          await this.aiDeleteVMSnapshot({ id: item.id })
          await refresh()
        } catch (error) { toaster(uiMessage('VM snapshot delete failed: {error}', { error: uiErrorMessage(error) })) }
      }
      snapshotList.appendChild(row)
    })
  }
  const refresh = async () => {
    repairButton.hidden = true
    createButton.disabled = saving || !isVM()
    importButton.disabled = fileInput.disabled = !isVM()
    environmentHint.hidden = isVM()
    try {
      const result = await this.aiListVMSnapshots()
      repairButton.hidden = result.message !== VM_SNAPSHOT_INVALID_DATA
      renderList(result.snapshots || [], result.ok !== false)
      if (result.ok === false) snapshotList.appendChild(yo`<div class="small text-danger" role="alert">${i18nText(result.message)}</div>`)
    } catch (error) {
      snapshotList.replaceChildren(yo`<div class="small text-danger" role="alert">${i18nText('VM snapshot list failed. Refresh to try again.')}</div>`)
      toaster(uiMessage('VM snapshot list failed: {error}', { error: uiErrorMessage(error) }))
    }
  }

  const repairButton = yo`<button class="btn btn-sm btn-link p-0" type="button" data-id="vmSnapshotRepair" hidden>${i18nText('Repair saved snapshot list')}</button>`
  repairButton.onclick = async () => {
    if (!window.confirm(t('Back up the invalid saved snapshot data and rebuild its list? Current VM state and workspace files will not change.'))) return
    const repaired = repairPersistedVMSnapshots()
    toaster(uiMessage(repaired ? 'Saved snapshot list is ready. Any invalid data was retained in a local backup.' : 'Snapshot list could not be repaired. Browser storage is unavailable or full; the original data was not replaced.'))
    await refresh()
  }

  const createButton = yo`<button class="btn btn-sm btn-primary" type="button" data-id="vmSnapshotCreate">${i18nText('Save VM state')}</button>`
  createButton.onclick = async (event) => {
    if (saving || event?.detail > 1) return
    saving = true
    createButton.disabled = true
    const label = labelInput.value
    try {
      const result = await this.aiSaveVMSnapshot({ label })
      if (!result.ok) return toaster(uiMessage(result.message))
      if (labelInput.value === label) labelInput.value = ''
      await refresh()
      toaster(uiMessage(result.message))
    } catch (error) { toaster(uiMessage('VM snapshot save failed: {error}', { error: uiErrorMessage(error) })) } finally {
      saving = false
      createButton.disabled = !isVM()
    }
  }
  const importButton = yo`<button class="btn btn-sm btn-secondary" type="button" data-id="vmSnapshotImportButton">${i18nText('Import')}</button>`
  importButton.onclick = () => fileInput.click()
  fileInput.onchange = () => {
    const file = fileInput.files && fileInput.files[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = async () => {
      try {
        const snapshot = JSON.parse(String(reader.result || ''))
        if (!confirmVMSnapshotRestore()) { fileInput.value = ''; return }
        const result = await this.aiImportVMSnapshot({ snapshot })
        if (!result.ok) return toaster(uiMessage(result.message))
        await refresh()
        toaster(uiMessage(result.message))
      } catch (error) { toaster(uiMessage('VM snapshot import failed: {error}', { error: uiErrorMessage(error) })) }
      fileInput.value = ''
    }
    reader.onerror = () => { fileInput.value = ''; toaster(uiMessage('VM snapshot import failed: file could not be read.')) }
    reader.readAsText(file)
  }

  const environmentHint = yo`<div class="small text-muted mt-1" data-id="vmSnapshotEnvironmentHint">${i18nText('Switch to JavaScript VM to save, restore or import state. Downloads remain available.')}</div>`
  const content = yo`
      <div>
        ${environmentHint}
        <div class="small text-muted mt-1">${i18nText('Only the 5 newest snapshots survive reload. Saving another replaces the oldest saved copy; download it to keep it.')}</div>
        <div class="${css.toolActions} mt-2">
          <button class="btn btn-sm btn-link p-0" type="button" data-id="vmSnapshotRefresh">${i18nText('Refresh')}</button>
          ${repairButton}
        </div>
        <div class="${css.snapshotForm} mt-2">
          ${labelInput}
          <div class="${css.toolActions}">${createButton}${importButton}</div>
          ${fileInput}
        </div>
        ${snapshotList}
      </div>`
  this.vmSnapshotCard = this._createCollapsibleModule({ id: 'vmSnapshotsCard', title: 'VM snapshots', actions: [helpTooltip('Save a portable JavaScript VM state without wallet keys.', { dataId: 'vmSnapshotHelp' })], content })
  this.vmSnapshotCard.querySelector('[data-id="vmSnapshotRefresh"]').onclick = refresh
  this._renderVMSnapshots = refresh
  refresh()
}

function renderTransactionHistory ({ loadEncryptedSyncModule } = {}) {
  const historyList = yo`<div data-id="transactionHistoryList" class="mt-2"></div>`
  const { renderHistoryRow, filterHistoryEntries } = require('./transaction-history-view')
  const searchInput = yo`<input type="search" class="form-control form-control-sm mt-2" data-id="transactionHistorySearch" data-i18n-placeholder="Search contract, address or transaction hash" placeholder="Search contract, address or transaction hash" data-i18n-aria-label="Search transaction history" aria-label="Search transaction history">`
  const workspaceOnly = yo`<input type="checkbox" class="mr-1" data-id="transactionHistoryWorkspaceOnly">`
  const hasFilters = () => workspaceOnly.checked || Boolean(searchInput.value.trim())
  const renderList = (entries, openRows = new Set()) => {
    historyList.innerHTML = ''
    if (!entries.length) {
      historyList.appendChild(yo`<div class="small text-muted">${i18nText(hasFilters() ? 'No transactions match these filters.' : 'No transactions in this environment')}</div>`)
      return
    }
    const context = this._transactionHistoryContext()
    const lookupContextKey = historyContextKey()
    const lookupRequestId = historyRequestId
    const earlier = yo`<details data-history-id="earlier"><summary class="small text-muted">${i18nText('Earlier VM sessions')}</summary></details>`
    earlier.open = openRows.has('earlier')
    entries.forEach(entry => {
      const row = renderHistoryRow(entry, context, async () => {
        // Recheck at click time: a provider/workspace switch may have happened
        // while this expanded history row was on screen.
        const current = this._transactionHistoryContext()
        if (entry.provider !== 'vm' || current.provider !== 'vm' || entry.sessionId !== current.sessionId || entry.workspace !== current.workspace) {
          toaster(uiMessage('This trace belongs to another VM session or workspace.'))
          return
        }
        try { await this._debugHistoryTransaction('0x' + entry.hash.replace(/^0x/, '')) } catch (error) { toaster(error.message || String(error)) }
      }, async () => {
        const current = () => {
          const active = this._transactionHistoryContext()
          return lookupRequestId === historyRequestId && lookupContextKey === historyContextKey() &&
            entry.provider === active.provider && entry.networkId === active.networkId
        }
        if (!current()) return { code: 'STATE_CHANGED' }
        // Reuse the bounded, network-bound read path. Never replay the original
        // operation, even when the node cannot find its persisted hash.
        const result = await this.aiGetTransactionStatus({ txHash: entry.hash })
        if (!current()) return { code: 'STATE_CHANGED' }
        if (result?.code !== 'STATE_CHANGED' && ['success', 'reverted'].includes(result?.status) &&
          String(result.txHash || '').replace(/^0x/i, '').toLowerCase() === String(entry.hash).replace(/^0x/i, '').toLowerCase()) {
          await this._renderTransactionHistory()
        }
        return result
      })
      row.open = openRows.has(entry.id)
      if (entry.provider === 'vm' && entry.sessionId !== context.sessionId) earlier.appendChild(row)
      else historyList.appendChild(row)
    })
    if (earlier.children.length > 1) historyList.appendChild(earlier)
  }
  const historyContextKey = () => {
    const { provider, networkId, sessionId, workspace } = this._transactionHistoryContext()
    return JSON.stringify({ provider, networkId, sessionId, workspace, query: searchInput.value, workspaceOnly: workspaceOnly.checked })
  }
  let historyRequestId = 0
  let historyLimit = 50
  let lastContextKey
  const moreButton = yo`<button class="btn btn-sm btn-link p-0 mt-1" type="button" data-id="transactionHistoryMore" hidden>${i18nText('Show more')}</button>`
  const historyCount = yo`<div class="small text-muted mt-1" data-id="transactionHistoryCount"></div>`
  moreButton.onclick = async () => {
    historyLimit = Math.min(200, historyLimit + 50)
    await this._renderTransactionHistory()
  }
  this._renderTransactionHistory = async () => {
    const requestId = ++historyRequestId
    const key = historyContextKey()
    if (key !== lastContextKey) { historyLimit = 50; lastContextKey = key }
    const limit = historyLimit
    const openRows = new Set(Array.from(historyList.querySelectorAll('details[open][data-history-id]')).map(row => row.getAttribute('data-history-id')))
    moreButton.disabled = true
    moreButton.hidden = true
    historyCount.replaceChildren()
    const current = () => requestId === historyRequestId && key === historyContextKey()
    historyList.replaceChildren(i18nText('Loading…'))
    try {
      // Filter all locally retained rows before pagination, not just the first page.
      // The provider still enforces the active provider/network scope.
      const result = await this.aiListTransactionHistory({ limit: hasFilters() ? 200 : Math.min(200, limit + 1) })
      if (current()) {
        const entries = filterHistoryEntries(result.entries || [], { query: searchInput.value, workspace: workspaceOnly.checked ? this._transactionHistoryContext().workspace : undefined })
        renderList(entries.slice(0, limit), openRows)
        moreButton.hidden = entries.length <= limit
        historyCount.replaceChildren(i18nText('Showing {count} transaction(s). Up to 200 recent transactions are stored across all environments.', { count: Math.min(limit, entries.length) }))
      }
    } catch (error) {
      if (current()) historyList.replaceChildren(yo`<div class="small text-danger" role="alert" data-id="transactionHistoryError">${i18nText('Local transaction history is unavailable. Refresh to try again.')}</div>`)
      console.debug('[udapp] transaction history read failed:', error)
    } finally { if (current()) moreButton.disabled = false }
  }
  searchInput.oninput = this._renderTransactionHistory
  workspaceOnly.onchange = this._renderTransactionHistory
  const refreshButton = yo`<button class="btn btn-sm btn-link p-0" type="button" data-id="transactionHistoryRefresh">${i18nText('Refresh')}</button>`
  refreshButton.onclick = this._renderTransactionHistory
  const exportButton = yo`<button class="btn btn-sm btn-link p-0" type="button" data-id="transactionHistoryExport">${i18nText('Export JSON')}</button>`
  exportButton.onclick = async () => {
    if (exportButton.disabled) return
    const key = historyContextKey()
    const context = this._transactionHistoryContext()
    const filters = { query: searchInput.value, workspace: workspaceOnly.checked ? context.workspace : undefined }
    exportButton.disabled = true
    try {
      const result = await this.aiListTransactionHistory({ limit: 200 })
      if (key !== historyContextKey()) {
        toaster(uiMessage('History filters or environment changed. Export again.'))
        return
      }
      const entries = filterHistoryEntries(result.entries || [], filters)
      if (!entries.length) { toaster(uiMessage('No transactions match these filters.')); return }
      const payload = { schemaVersion: 1, exportedAt: new Date().toISOString(), provider: context.provider, networkId: context.networkId, filters, entries }
      const url = window.URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }))
      const link = document.createElement('a')
      link.href = url
      link.download = `tronide-transactions-${new Date().toISOString().slice(0, 10)}.json`
      link.click()
      setTimeout(() => window.URL.revokeObjectURL(url), 0)
    } catch (error) {
      toaster(uiMessage('Transaction history export failed. Refresh and try again.'))
    } finally { exportButton.disabled = false }
  }
  const clearButton = yo`<button class="btn btn-sm btn-link p-0 text-danger" type="button" data-id="transactionHistoryClear">${i18nText('Clear all')}</button>`
  clearButton.onclick = async () => {
    if (typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm(t('Clear all local transaction history across all environments? This cannot be undone.'))) return
    try {
      const result = await this.aiClearTransactionHistory()
      if (!result?.ok) toaster(uiMessage('Local transaction history could not be cleared. Please try again.'))
    } catch (error) { toaster(uiMessage('Transaction history clear failed: {error}', { error: uiErrorMessage(error) })) }
  }
  const content = yo`
    <div>
      <div class="${css.toolActions} mt-1">${refreshButton}${exportButton}${clearButton}</div>
      ${searchInput}
      <label class="small mt-1 mb-0">${workspaceOnly}${i18nText('Only current workspace')}</label>
      ${historyList}${historyCount}${moreButton}
    </div>`
  this.transactionHistoryCard = this._createCollapsibleModule({ id: 'transactionHistoryCard', title: 'Transaction history', actions: [helpTooltip('History is separated by provider and network; it never re-signs or resends a transaction.', { dataId: 'transactionHistoryHelp' })], content })
  this._renderTransactionHistory()
}

function renderEncryptedSync ({ loadEncryptedSyncModule } = {}) {
  let queuing = false
  const passphrase = yo`<input class="form-control form-control-sm" type="password" data-id="encryptedSyncPassphrase" autocomplete="new-password" data-i18n-placeholder="Recovery passphrase (12+ characters)" placeholder="Recovery passphrase (12+ characters)" data-i18n-aria-label="Recovery passphrase" aria-label="Recovery passphrase">`
  const reveal = yo`<input type="checkbox" data-id="encryptedSyncShowPassphrase" class="mr-1">`
  reveal.onchange = () => { passphrase.type = reveal.checked ? 'text' : 'password' }
  const hidePassphrase = () => { reveal.checked = false; passphrase.type = 'password' }
  const backupSummary = yo`<summary></summary>`
  const backupList = yo`<ul class="pl-3 mt-1 mb-1" data-id="encryptedSyncBackupList"></ul>`
  const backupDetails = yo`<details class="small mt-2" data-id="encryptedSyncBackups">${backupSummary}<div class="text-muted">${i18nText('Backup contents are encrypted. Stored workspace IDs are name fingerprints and can reveal a guessed workspace name.')}</div>${backupList}</details>`
  const salt = yo`<input class="form-control form-control-sm" data-id="encryptedSyncSalt" data-i18n-placeholder="Recovery salt (base64)" placeholder="Recovery salt (base64)" data-i18n-aria-label="Recovery salt" aria-label="Recovery salt">`
  const status = yo`<div class="small text-muted mt-2" data-id="encryptedSyncStatus" role="status" aria-live="polite">${i18nText('Locked. The key stays in this browser tab; only encrypted bundles are persisted.')}</div>`
  const omissions = yo`<ul class="small text-warning pl-3 mt-1" data-id="encryptedSyncOmissions" hidden></ul>`
  const setStatus = (message, kind = '') => {
    status.replaceChildren(i18nText(message))
    status.className = 'small mt-2 ' + (kind === 'error' ? 'text-danger' : kind === 'ok' ? 'text-success' : 'text-muted')
    queueButton.disabled = directButton.disabled = queuing || !this._encryptedSyncController?.status().hasKey
  }
  const refreshStatus = (message, kind = '') => {
    const state = this._encryptedSyncController?.status() || { status: 'locked', outbox: { pending: 0 } }
    const pending = state.outbox?.pending || 0
    const entries = this._encryptedSyncController?.outbox.list() || []
    backupSummary.replaceChildren(i18nText('Saved backups ({count})', { count: entries.length }))
    backupList.replaceChildren(...entries.map(entry => {
      const removeButton = yo`<button class="btn btn-sm btn-link text-danger" type="button" data-id="encryptedSyncDelete">${i18nText('Delete')}</button>`
      removeButton.onclick = async () => {
        if (!window.confirm(t('Delete this encrypted backup? Workspace files and other backups will not be changed.'))) return
        removeButton.disabled = true
        try {
          const controller = await this._getEncryptedSyncController()
          if (!controller.outbox.remove(entry.id, { expectedIntegrity: entry.envelope?.integrity })) throw new Error('This backup changed. Refresh the list and review it before deleting.')
          refreshStatus('Encrypted backup deleted. Workspace files and other backups were not changed.', 'ok')
        } catch (error) {
          setStatus(error.message || String(error), 'error')
          removeButton.disabled = false
        }
      }
      return yo`<li class="mb-1" data-id="encryptedSyncBackupRow" style="overflow-wrap:anywhere">${new Date(entry.createdAt).toLocaleString()} · ${i18nText('Workspace ID')}: ${String(entry.id).replace(/^workspace-/, '').slice(0, 12)} · ${i18nText('{bytes} bytes before encryption', { bytes: entry.envelope?.plaintextBytes || 0 })}${removeButton}</li>`
    }))
    backupDetails.hidden = !entries.length
    setStatus(message || uiMessage(state.hasKey ? 'Unlocked; {pending} encrypted bundle(s) pending. Cloud transport is not configured.' : 'Locked; {pending} encrypted bundle(s) pending. Cloud transport is not configured.', { pending }), kind)
  }
  let keyRevision = 0
  const invalidateKey = () => {
    keyRevision++
    this._encryptedSyncController?.close()
    setStatus('Recovery settings changed. Unlock again before continuing.')
  }
  salt.oninput = invalidateKey
  passphrase.oninput = invalidateKey
  const createSalt = async () => {
    invalidateKey()
    const revision = keyRevision
    try {
      const { generateSyncSalt, syncBytesToBase64 } = await loadEncryptedSyncModule()
      if (revision !== keyRevision) return
      salt.value = syncBytesToBase64(generateSyncSalt())
      setStatus('New recovery salt generated. Store it separately from the passphrase, then unlock again.', 'ok')
    } catch (error) { setStatus(error.message || String(error), 'error') }
  }
  let unlocking = false
  const unlock = async () => {
    if (unlocking) return
    invalidateKey()
    const revision = keyRevision
    const phrase = passphrase.value
    const requestedSalt = salt.value.trim()
    unlocking = true
    unlockButton.disabled = true
    unlockButton.setAttribute('aria-busy', 'true')
    setStatus('Unlocking…')
    try {
      const { generateSyncSalt, syncBytesToBase64 } = await loadEncryptedSyncModule()
      if (revision !== keyRevision) return
      if (!requestedSalt) salt.value = syncBytesToBase64(generateSyncSalt())
      const recoverySalt = requestedSalt || salt.value.trim()
      const controller = await this._getEncryptedSyncController()
      if (revision !== keyRevision) return
      await controller.unlock(phrase, recoverySalt)
      if (revision !== keyRevision) return
      passphrase.value = ''
      hidePassphrase()
      refreshStatus('Unlocked for this tab. The passphrase was cleared from the form and is not persisted.', 'ok')
    } catch (error) { if (revision === keyRevision) setStatus(error.message || String(error), 'error') } finally {
      unlocking = false
      unlockButton.disabled = false
      unlockButton.removeAttribute('aria-busy')
    }
  }
  const queue = async (downloadOnly = false) => {
    if (queuing) return
    queuing = true
    const revision = keyRevision
    const activeButton = downloadOnly ? directButton : queueButton
    activeButton.setAttribute('aria-busy', 'true')
    setStatus('Encrypting workspace backup…')
    try {
      const controller = await this._getEncryptedSyncController()
      if (!controller.status().hasKey) throw new Error('Unlock encrypted sync before queuing a workspace bundle.')
      const bundle = await this.fileManager.exportWorkspaceBundle()
      const workspace = bundle?.manifest?.workspaceName || 'workspace'
      const { workspaceSyncId } = await loadEncryptedSyncModule()
      const entry = downloadOnly
        ? await controller.export(bundle)
        : await controller.queue(bundle, { id: await workspaceSyncId(workspace), version: bundle?.manifest?.schemaVersion || 0 })
      if (revision === keyRevision) {
        if (downloadOnly) downloadEntries([entry])
        refreshStatus(downloadOnly ? 'Encrypted backup downloaded without saving in browser storage. Keep your recovery passphrase separate from this file.' : uiMessage('Latest encrypted backup saved ({bytes} bytes before encryption). Replaces any pending backup for this workspace; nothing was uploaded.', { bytes: entry.envelope.plaintextBytes || 0 }), 'ok')
        const skipped = Array.isArray(bundle.warnings) ? bundle.warnings : []
        const safetyWarnings = Array.isArray(bundle.safetyWarnings) ? bundle.safetyWarnings : []
        omissions.replaceChildren(...[
          ...skipped.map(item => yo`<li>${i18nText('Excluded files:')} ${String(item.path || '')} — ${i18nText(item.reason || 'file could not be read')}</li>`),
          ...safetyWarnings.map(item => yo`<li>${i18nText('Included files to review:')} ${String(item.path || '')} — ${i18nText(item.reason || 'file could not be read')}</li>`)
        ])
        omissions.hidden = !skipped.length && !safetyWarnings.length
        if (skipped.length) {
          status.appendChild(document.createTextNode(' '))
          status.appendChild(i18nText('Excluded {count} item(s) from this source-only backup.', { count: skipped.length }))
          status.className = 'small mt-2 text-warning'
        }
      }
    } catch (error) {
      if (revision === keyRevision) setStatus(error.message || String(error), 'error')
    } finally {
      queuing = false
      queueButton.disabled = directButton.disabled = !this._encryptedSyncController?.status().hasKey
      activeButton.removeAttribute('aria-busy')
    }
  }
  const downloadEntries = (entries) => {
    if (typeof window === 'undefined' || !window.URL?.createObjectURL) throw new Error('Browser download is unavailable.')
    const safeEntries = entries.map(({ id, envelope, version, state, remoteVersion, createdAt, sentAt }) => ({ id, envelope, version, state, remoteVersion, createdAt, sentAt }))
    const url = window.URL.createObjectURL(new Blob([JSON.stringify(safeEntries, null, 2)], { type: 'application/json' }))
    const link = document.createElement('a')
    link.href = url
    link.download = `tronide-encrypted-sync-outbox-${new Date().toISOString().replace(/[:.]/g, '-')}.json`
    document.body.appendChild(link); link.click(); link.remove()
    window.setTimeout(() => window.URL.revokeObjectURL(url), 0)
  }
  const download = async () => {
    try {
      const controller = await this._getEncryptedSyncController()
      const entries = controller.outbox.list()
      if (!entries.length) throw new Error('No encrypted bundle is queued yet.')
      downloadEntries(entries)
      refreshStatus('Encrypted outbox downloaded. Keep your recovery passphrase separate from this file; the recovery salt is included.', 'ok')
    } catch (error) { setStatus(error.message || String(error), 'error') }
  }
  const restore = async () => {
    const revision = keyRevision
    const assertKeyCurrent = () => {
      if (revision !== keyRevision) throw uiError('Recovery settings changed. Unlock again before continuing.')
    }
    try {
      const controller = await this._getEncryptedSyncController()
      if (typeof document === 'undefined') throw uiError('Browser file selection is unavailable.')
      const picker = document.createElement('input')
      picker.type = 'file'
      picker.accept = 'application/json,.json'
      picker.onchange = async () => {
        try {
          const selected = picker.files?.[0]
          if (!selected) return
          if (selected.size > 18 * 1024 * 1024) throw uiError('Encrypted outbox file is too large.')
          // File read failures remain external; only JSON syntax is ours.
          const text = await selected.text()
          let entries
          try { entries = JSON.parse(text) } catch (error) { throw uiError('No valid encrypted workspace backup was found.') }
          if (!Array.isArray(entries) || !entries.length || entries.some(entry => !entry?.envelope || typeof entry.envelope !== 'object')) throw uiError('No valid encrypted workspace backup was found.')
          const { confirmWorkspaceRestore, selectEncryptedRestoreEntry, requestRecoveryPassphrase } = await import(/* webpackChunkName: "workspace-restore-preview" */ './workspace-restore-preview')
          const entry = entries.length === 1 ? entries[0] : await selectEncryptedRestoreEntry(entries)
          if (!entry) return setStatus('Restore cancelled; no workspace files changed.')
          assertKeyCurrent()
          const { decryptSyncPayload, TRON_SYNC_DEFAULT_ITERATIONS } = await loadEncryptedSyncModule()
          assertKeyCurrent()
          let bundle
          if (controller.status().hasKey && entry.envelope.salt === salt.value.trim() && entry.envelope.iterations === TRON_SYNC_DEFAULT_ITERATIONS) {
            bundle = await controller.restore(entry.envelope)
          } else {
            const restored = await requestRecoveryPassphrase(async phrase => {
              assertKeyCurrent()
              // The envelope already carries its salt and KDF parameters.
              // One-off recovery must not replace the current tab's sync key.
              bundle = await decryptSyncPayload(entry.envelope, { passphrase: phrase })
              assertKeyCurrent()
            })
            if (restored === null) return setStatus('Restore cancelled; no workspace files changed.')
          }
          assertKeyCurrent()
          const workspace = this._activeWorkspaceName()
          const preview = await this.fileManager.previewWorkspaceBundle(bundle, { conflict: 'fail' })
          if (!preview?.ok) {
            const detail = (preview?.errors || []).join(' ')
            throw detail ? new Error(detail) : uiError('The decrypted workspace could not be previewed.')
          }
          const conflictCount = Array.isArray(preview.conflicts) ? preview.conflicts.length : 0
          const approved = await confirmWorkspaceRestore(preview, workspace || 'workspace')
          if (!approved) return setStatus('Restore cancelled after preview; no workspace files changed.', '')
          // A same-workspace restore commonly contains files that already
          // exist in the active context.  Keep those conflicts blocked after
          // the explicit confirmation, but still restore non-conflicting
          // files instead of making the whole encrypted bundle unusable.
          assertKeyCurrent()
          const result = await this.fileManager.importWorkspaceBundle(bundle, { previewId: preview.previewId, conflict: conflictCount ? 'skip' : 'fail' })
          if (!result?.ok && (result?.storageFull || isOwnedImportFailureResult(result))) throw uiError('{reason}', { reason: importFailureMessage(result) })
          if (!result?.ok) throw new Error((Array.isArray(result?.errors) && result.errors.length ? result.errors : [result?.message || 'Workspace restore did not complete.']).join(' '))
          const skipped = Array.isArray(result.skipped) ? result.skipped.length : 0
          refreshStatus(uiMessage('Restored {written} file(s); skipped {skipped} existing file(s).', { written: result.written?.length || 0, skipped }), 'ok')
        } catch (error) { setStatus(uiErrorMessage(error), 'error') }
      }
      picker.click()
    } catch (error) { setStatus(uiErrorMessage(error), 'error') }
  }
  const close = async () => {
    invalidateKey()
    try {
      const controller = await this._getEncryptedSyncController()
      controller.close()
      passphrase.value = ''
      hidePassphrase()
      refreshStatus('Locked. The in-memory recovery key was discarded; encrypted outbox entries remain local.', 'ok')
    } catch (error) { setStatus(error.message || String(error), 'error') }
  }
  const saltButton = yo`<button class="btn btn-sm btn-outline-secondary mr-1" type="button" data-id="encryptedSyncGenerateSalt">${i18nText('Generate salt')}</button>`
  const unlockButton = yo`<button class="btn btn-sm btn-primary mr-1" type="button" data-id="encryptedSyncUnlock">${i18nText('Unlock')}</button>`
  const queueButton = yo`<button class="btn btn-sm btn-secondary mr-1" type="button" data-id="encryptedSyncQueue" disabled>${i18nText('Back up workspace')}</button>`
  const directButton = yo`<button class="btn btn-sm btn-secondary mr-1" type="button" data-id="encryptedSyncDirectDownload" disabled>${i18nText('Download backup without saving')}</button>`
  const refreshButton = yo`<button class="btn btn-sm btn-link" type="button" data-id="encryptedSyncRefresh">${i18nText('Refresh')}</button>`
  refreshButton.onclick = async () => {
    try {
      const controller = await this._getEncryptedSyncController()
      controller.outbox.refresh()
      refreshStatus()
    } catch (error) { setStatus(error.message || String(error), 'error') }
  }
  const downloadButton = yo`<button class="btn btn-sm btn-secondary mr-1" type="button" data-id="encryptedSyncDownload">${i18nText('Download encrypted outbox')}</button>`
  const restoreButton = yo`<button class="btn btn-sm btn-secondary mr-1" type="button" data-id="encryptedSyncRestore">${i18nText('Preview / restore')}</button>`
  const closeButton = yo`<button class="btn btn-sm btn-link text-danger" type="button" data-id="encryptedSyncClose">${i18nText('Lock')}</button>`
  saltButton.onclick = createSalt
  unlockButton.onclick = unlock
  queueButton.onclick = () => queue()
  directButton.onclick = () => queue(true)
  downloadButton.onclick = download
  restoreButton.onclick = restore
  closeButton.onclick = close
  const localOnlyBadge = yo`<span class="badge badge-pill badge-secondary">${i18nText('Local only')}</span>`
  const content = yo`
      <div>
        <div class="small text-muted mt-1">${i18nText('Keep your recovery passphrase; it is not saved.')}</div>
        <div class="mt-2">${passphrase}</div>
        <label class="small mt-1 mb-0">${reveal}${i18nText('Show passphrase')}</label>
        <details class="small mt-2" data-id="encryptedSyncAdvanced">
          <summary>${i18nText('Advanced recovery settings')}</summary>
          <div class="text-muted mt-1">${i18nText('A recovery salt is generated automatically and included in the backup. Change it only to reuse an existing recovery setup.')}</div>
          <div class="form-row mt-1"><div class="col-md-8">${salt}</div><div class="col-md-4">${saltButton}</div></div>
        </details>
        <div class="mt-2">${unlockButton}${queueButton}${directButton}${downloadButton}${refreshButton}${restoreButton}${helpTooltip('To restore, choose Preview / restore and select your backup. Its recovery salt is read automatically.', { dataId: 'encryptedRestoreHelp' })}${closeButton}</div>
        <div class="small text-muted mt-1">${i18nText('Download without saving works even when browser storage is full.')}</div>
        ${status}${omissions}${backupDetails}
      </div>`
  this.encryptedSyncCard = this._createCollapsibleModule({ id: 'encryptedSyncCard', title: 'Single-user encrypted sync', actions: [localOnlyBadge, helpTooltip('Encrypt a workspace bundle locally; restore always decrypts, previews, and asks before writing. The browser never stores the recovery key and no cloud service is configured.', { dataId: 'encryptedBackupHelp' })], content })
  // Rehydrate the local outbox status after the lazy crypto module loads.
  // Do not overwrite a user action that wins the import race (unlock/queue).
  this._getEncryptedSyncController().then(() => { if (keyRevision === 0) refreshStatus() }).catch(() => {
    if (keyRevision === 0) setStatus('Backup tools could not load. Try Unlock again.', 'error')
  })
}
function renderZKTeaching ({ loadZKTeachingKit }) {
  const status = yo`<div class="small text-muted mt-1" data-id="zkTeachingStatus" role="status" aria-live="polite">${i18nText('Ready to download')}</div>`
  const download = yo`<button class="btn btn-sm btn-secondary mt-2" type="button" data-id="zkTeachingDownload">${i18nText('Download Groth16 project')}</button>`
  download.onclick = async () => {
    if (download.disabled) return
    download.disabled = true
    status.replaceChildren(i18nText('Preparing download…'))
    try {
      const { fetchGroth16TeachingPackage } = await loadZKTeachingKit()
      const packageData = await fetchGroth16TeachingPackage()
      if (typeof window === 'undefined' || !window.URL?.createObjectURL) throw new Error('Browser download is unavailable; the teaching package was not exported.')
      const zip = new JSZip()
      Object.entries(packageData.files).forEach(([path, content]) => zip.file(path, content instanceof Uint8Array ? content : String(content)))
      const blob = await zip.generateAsync({ type: 'blob' })
      const url = window.URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = 'tronide-groth16-teaching-package.zip'
      document.body.appendChild(link)
      link.click()
      link.remove()
      window.setTimeout(() => window.URL.revokeObjectURL(url), 0)
      status.replaceChildren(i18nText('Local Groth16 educational package'), document.createTextNode(' — '), i18nText('Download ready; fixed hashes include a valid and a tampered proof plus the TVM verification project.'))
    } catch (error) {
      status.replaceChildren(i18nText('The local Groth16 teaching package could not be exported; no wallet, secret, or chain request was used.'))
      toaster(error.message || String(error))
    } finally { download.disabled = false }
  }
  const localOnlyBadge = yo`<span class="badge badge-pill badge-secondary">${i18nText('Local only')}</span>`
  const content = yo`<div>${status}${download}</div>`
  this.zkTeachingCard = this._createCollapsibleModule({ id: 'zkTeachingCard', title: 'Local ZK educational package', actions: [localOnlyBadge, helpTooltip('Download the isolated Groth16 teaching project for local verification; it never uses a wallet or chain.', { dataId: 'zkTeachingHelp' })], content })
}
module.exports = { renderVMSnapshots, renderTransactionHistory, renderEncryptedSync, renderZKTeaching }
