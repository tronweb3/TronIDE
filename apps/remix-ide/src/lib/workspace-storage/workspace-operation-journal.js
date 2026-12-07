/*
 * Copyright 2026 [TronIDE]
 * Licensed under the Apache License, Version 2.0.
 */

'use strict'

const WORKSPACE_OPERATION_JOURNAL_KEY = 'tronide.workspace-operation-journal.v1'
const WORKSPACE_OPERATION_JOURNAL_SCHEMA_VERSION = 1
const MAX_JOURNAL_ENTRIES = 32
const MAX_JOURNAL_HISTORY = 64
const MAX_JOURNAL_PATHS = 256
const MAX_JOURNAL_TEXT = 512
const OPERATION_ID = /^[A-Za-z0-9_-]{8,100}$/
const { isStorageQuotaError } = require('../git-error-messages')
const { uiError, joinUiMessages, isUiError, uiErrorMessage } = require('../../../../../libs/remix-ui/i18n/messages')
const { uiMessage, registerMessages } = require('../../../../../libs/remix-ui/i18n/runtime')
registerMessages({
  'zh-CN': {
    'Workspace import failed; all accepted file changes were rolled back.': '工作区导入失败，所有已接受的文件更改均已回滚。',
    'Project import failed; all accepted source and layer changes were rolled back.': '项目导入失败，所有已接受的源码及项目层更改均已回滚。',
    'Project import journal failed; all accepted source and layer changes were rolled back.': '项目导入日志保存失败，所有已接受的源码及项目层更改均已回滚。',
    'Project import journal failed and some paths could not be safely rolled back; inspect the recovery journal.': '项目导入日志保存失败，部分路径无法安全回滚，请检查恢复日志。',
    'Project import stopped and some paths could not be safely rolled back; inspect the recovery journal before retrying.': '项目导入已停止，部分路径无法安全回滚，请先检查恢复日志再重试。',
    'Workspace import stopped. {count} path(s) could not be safely rolled back; later edits were preserved. Inspect the recovery details before retrying.': '工作区导入已停止，有 {count} 个路径无法安全回滚，后续编辑已保留。请先检查恢复详情再重试。'
  },
  'zh-TW': {
    'Workspace import failed; all accepted file changes were rolled back.': '工作區匯入失敗，所有已接受的檔案變更均已還原。',
    'Project import failed; all accepted source and layer changes were rolled back.': '專案匯入失敗，所有已接受的原始碼及專案層變更均已還原。',
    'Project import journal failed; all accepted source and layer changes were rolled back.': '專案匯入日誌儲存失敗，所有已接受的原始碼及專案層變更均已還原。',
    'Project import journal failed and some paths could not be safely rolled back; inspect the recovery journal.': '專案匯入日誌儲存失敗，部分路徑無法安全還原，請檢查復原日誌。',
    'Project import stopped and some paths could not be safely rolled back; inspect the recovery journal before retrying.': '專案匯入已停止，部分路徑無法安全還原，請先檢查復原日誌再重試。',
    'Workspace import stopped. {count} path(s) could not be safely rolled back; later edits were preserved. Inspect the recovery details before retrying.': '工作區匯入已停止，有 {count} 個路徑無法安全還原，後續編輯已保留。請先檢查復原詳細資料再重試。'
  }
})

const quotaMessage = 'Browser storage is full. The recovery journal could not be saved. Free browser storage space and try again; back up important work before removing data.'
// Only the local rollback producer can associate a summary with its result.
// Cloned/provider results remain literal even when their English matches a key.
const ownedImportFailures = new WeakMap()
const markImportFailureResult = (result, descriptor) => { ownedImportFailures.set(result, descriptor); return result }
const isOwnedImportFailureResult = result => ownedImportFailures.has(result)
const importFailureMessage = (result, summary = ownedImportFailures.get(result) || uiMessage('{error}', { error: result?.message || '' })) => result?.storageFull ? joinUiMessages([summary, uiMessage(quotaMessage)]) : summary

// eslint-disable-next-line no-control-regex -- Strip control characters from bounded journal metadata.
const text = (value, max = MAX_JOURNAL_TEXT) => String(value == null ? '' : value).replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, max)
const safePaths = (paths) => (Array.isArray(paths) ? paths : []).map((path) => text(path, 300)).filter((path) => path && !path.includes('..')).slice(0, MAX_JOURNAL_PATHS)
const randomId = () => {
  if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID().replace(/-/g, '')
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 14)}`
}

function parseEntries (raw) {
  if (!raw) return []
  try {
    const value = JSON.parse(raw)
    return Array.isArray(value) ? value.filter((entry) => entry && typeof entry === 'object' && entry.schemaVersion === WORKSPACE_OPERATION_JOURNAL_SCHEMA_VERSION) : []
  } catch (error) { return [] }
}

class WorkspaceOperationJournal {
  constructor ({ storage = globalThis.localStorage, now = () => Date.now() } = {}) {
    this.storage = storage && typeof storage.getItem === 'function' && typeof storage.setItem === 'function' ? storage : null
    this.now = now
    this.available = Boolean(this.storage)
  }

  _read () {
    if (!this.storage) return []
    return parseEntries(this.storage.getItem(WORKSPACE_OPERATION_JOURNAL_KEY))
  }

  _write (entries) {
    if (!this.storage) return false
    if (entries.length > MAX_JOURNAL_ENTRIES) throw uiError('Workspace recovery journal is full. Review and acknowledge an earlier operation before continuing.')
    const encoded = JSON.stringify(entries)
    if (encoded.length > 256 * 1024) throw new Error('Workspace recovery journal exceeds its storage limit.')
    try { this.storage.setItem(WORKSPACE_OPERATION_JOURNAL_KEY, encoded) } catch (error) {
      if (isStorageQuotaError(error)) throw Object.assign(uiError(quotaMessage), { name: 'QuotaExceededError', code: 'WORKSPACE_JOURNAL_QUOTA' })
      throw error
    }
    // localStorage is synchronous, but a browser extension or test adapter can
    // still reject/overwrite a write. Read-back turns that into an explicit
    // conflict instead of claiming a durable checkpoint.
    if (this.storage.getItem(WORKSPACE_OPERATION_JOURNAL_KEY) !== encoded) {
      const error = new Error('Workspace recovery journal changed in another tab; retry the operation.')
      error.code = 'WORKSPACE_JOURNAL_CONFLICT'
      throw error
    }
    return true
  }

  _nextRevision (entries) {
    return entries.reduce((max, entry) => Math.max(max, Number.isSafeInteger(entry.revision) ? entry.revision : 0), 0) + 1
  }

  begin ({ operation, operationCode, workspace, generation, paths = [], summary = {} } = {}) {
    if (!this.storage) return null
    const entries = this._read()
    const id = randomId()
    const revision = this._nextRevision(entries)
    const entry = {
      schemaVersion: WORKSPACE_OPERATION_JOURNAL_SCHEMA_VERSION,
      id,
      operation: text(operation || 'workspace mutation', 120),
      ...(['project-import', 'workspace-import', 'gist-import'].includes(operationCode) ? { operationCode } : {}),
      workspace: text(workspace, 160),
      generation: Number.isSafeInteger(generation) ? generation : null,
      paths: safePaths(paths),
      summary: typeof summary === 'object' && summary ? { ...summary } : {},
      state: 'pending',
      stage: 'started',
      history: [{ stage: 'started', at: this.now() }],
      revision,
      startedAt: this.now(),
      updatedAt: this.now()
    }
    try {
      this._write([...entries.filter((item) => item.state !== 'completed'), entry])
    } catch (error) {
      // No import files have been written when the initial journal checkpoint
      // fails. Later checkpoint failures must keep their existing rollback path.
      if (isStorageQuotaError(error)) throw uiError('Browser storage is full. The import could not start. Free browser storage space and try again; back up important work before removing data.')
      throw error
    }
    return { ...entry }
  }

  record (id, stage, detail = {}) {
    if (!this.storage || !OPERATION_ID.test(String(id || ''))) return false
    const entries = this._read()
    const index = entries.findIndex((entry) => entry.id === id)
    if (index < 0) return false
    const entry = { ...entries[index] }
    const history = Array.isArray(entry.history) ? entry.history.slice(-MAX_JOURNAL_HISTORY + 1) : []
    const event = { stage: text(stage || 'unknown', 80), at: this.now() }
    if (detail && typeof detail === 'object') {
      if (detail.path) event.path = text(detail.path, 300)
      if (detail.error) event.error = text(detail.error?.message || detail.error, 400)
      if (detail.count != null && Number.isSafeInteger(detail.count)) event.count = detail.count
    }
    history.push(event)
    entry.stage = event.stage
    entry.history = history
    entry.revision = this._nextRevision(entries)
    entry.updatedAt = this.now()
    this._write(entries.slice(0, index).concat(entry, entries.slice(index + 1)))
    return true
  }

  complete (id, detail = {}) {
    return this._finish(id, 'completed', detail)
  }

  fail (id, error, detail = {}) {
    return this._finish(id, 'failed', { ...detail, error })
  }

  _finish (id, state, detail) {
    if (!this.storage || !OPERATION_ID.test(String(id || ''))) return false
    const entries = this._read()
    const index = entries.findIndex((entry) => entry.id === id)
    if (index < 0) return false
    const entry = { ...entries[index], state, finishedAt: this.now() }
    const history = Array.isArray(entry.history) ? entry.history.slice(-MAX_JOURNAL_HISTORY + 1) : []
    const event = { stage: state, at: this.now() }
    if (detail?.error) {
      event.error = text(detail.error?.message || detail.error, 400)
      const descriptor = isUiError(detail.error) && uiErrorMessage(detail.error)
      // Only authored, bounded scalar parameters survive JSON. Never promote a
      // provider lookalike or a truncated diagnostic into a translated message.
      if (descriptor && descriptor.message.length <= 400 && detail.error.message === event.error && Object.values(descriptor.values).every(value => value === null || ['string', 'boolean'].includes(typeof value) || Number.isFinite(value)) && Object.keys(descriptor.values).every(key => /^\w+$/.test(key) && descriptor.message.includes('{' + key + '}'))) {
        event.errorMessageKey = descriptor.message
        if (Object.keys(descriptor.values).length) event.errorMessageValues = { ...descriptor.values }
      }
    }
    if (Number.isSafeInteger(detail?.count)) event.count = detail.count
    if (Array.isArray(detail?.rollbackErrors)) event.rollbackErrors = safePaths(detail.rollbackErrors)
    history.push(event)
    entry.stage = state
    entry.history = history
    entry.revision = this._nextRevision(entries)
    entry.updatedAt = this.now()
    this._write(entries.slice(0, index).concat(entry, entries.slice(index + 1)))
    return true
  }

  list ({ workspace, includeCompleted = false } = {}) {
    const entries = this._read().filter((entry) => (workspace == null || entry.workspace === text(workspace, 160)) && (includeCompleted || entry.state !== 'completed'))
    return entries.map((entry) => ({ ...entry, paths: [...(entry.paths || [])], history: [...(entry.history || [])] }))
  }

  recover ({ workspace, generation } = {}) {
    return this.list({ workspace }).filter((entry) => generation == null || entry.generation == null || entry.generation === generation)
      .map((entry) => ({ ...entry, recovery: 'manual-review-required', message: 'A workspace operation was interrupted. Inspect the listed paths before continuing; no automatic replay or execution is performed.' }))
  }

  clear (id, expected) {
    if (!this.storage || !OPERATION_ID.test(String(id || ''))) return false
    const entries = this._read()
    if (expected && !entries.some((entry) => entry.id === id && entry.revision === expected.revision && entry.workspace === expected.workspace)) return false
    const next = entries.filter((entry) => entry.id !== id)
    if (next.length === entries.length) return false
    this._write(next)
    return true
  }
}

module.exports = {
  importFailureMessage,
  isOwnedImportFailureResult,
  markImportFailureResult,
  WORKSPACE_OPERATION_JOURNAL_KEY,
  WORKSPACE_OPERATION_JOURNAL_SCHEMA_VERSION,
  MAX_JOURNAL_ENTRIES,
  WorkspaceOperationJournal,
  createWorkspaceOperationJournal: (options) => new WorkspaceOperationJournal(options)
}
