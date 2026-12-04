/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
require('../../../../../../libs/remix-code-reader/src/services/tron-workspace-bundle-locales.cjs')
const { uiMessage, registerMessages } = require('../../../../../../libs/remix-ui/i18n/runtime')
const operations = { 'project-import': 'Import project bundle', 'workspace-import': 'Import workspace bundle', 'gist-import': 'Import Gist files' }
const stages = { pending: 'Recovery pending', started: 'Recovery started', staging: 'Recovery staging', writing: 'Recovery writing', rollback: 'Recovery rollback', failed: 'Recovery failed', completed: 'Recovery completed' }
registerMessages({
  'zh-CN': {
    'No path metadata': '无路径信息',
    ' (+{count} more)': '（另有 {count} 项）',
    'Import project bundle': '导入项目交接包',
    'Import workspace bundle': '导入工作区包',
    'Import Gist files': '导入 Gist 文件',
    'Recovery pending': '等待恢复检查',
    'Recovery started': '已开始',
    'Recovery staging': '准备写入',
    'Recovery writing': '正在写入',
    'Recovery rollback': '正在回滚',
    'Recovery failed': '未完成',
    'Recovery completed': '已完成',
    'Destination workspace was retained for recovery. Inspect it before removing files.': '目标工作区已保留供恢复，请先检查，再决定是否移除文件。',
    'Original diagnostic:': '原始诊断：',
    'Original operation metadata:': '原始操作信息：'
  },
  'zh-TW': {
    'No path metadata': '無路徑資訊',
    ' (+{count} more)': '（另有 {count} 項）',
    'Import project bundle': '匯入專案交接包',
    'Import workspace bundle': '匯入工作區套件',
    'Import Gist files': '匯入 Gist 檔案',
    'Recovery pending': '等待復原檢查',
    'Recovery started': '已開始',
    'Recovery staging': '準備寫入',
    'Recovery writing': '正在寫入',
    'Recovery rollback': '正在還原',
    'Recovery failed': '未完成',
    'Recovery completed': '已完成',
    'Destination workspace was retained for recovery. Inspect it before removing files.': '目標工作區已保留供復原，請先檢查，再決定是否移除檔案。',
    'Original diagnostic:': '原始診斷：',
    'Original operation metadata:': '原始操作資訊：'
  }
})
const literal = value => uiMessage('{value}', { value: String(value || '') })
// Operation labels require the explicit code produced by the native journal.
// Legacy/provider text stays literal under a separate, translated provenance label.
const recoveryOperation = entry => Object.hasOwn(operations, entry.operationCode) ? uiMessage(operations[entry.operationCode]) : uiMessage('Workspace operation')
const recoveryStage = value => Object.hasOwn(stages, value) ? uiMessage(stages[value]) : literal(value)
// Persisted records have lost WeakMap identity. Validate their explicit schema
// and English projection; old/provider text alone is never a translation key.
const { englishMessage } = require('../../../../../../libs/remix-ui/i18n/messages')
function hasOwnedError (event) {
  if (typeof event?.errorMessageKey !== 'string' || event.errorMessageKey.length > 400 || typeof event.error !== 'string' || event.error.length > 400) return false
  const values = event.errorMessageValues === undefined ? {} : event.errorMessageValues
  return !!values && typeof values === 'object' && !Array.isArray(values) &&
    Object.values(values).every(value => value === null || ['string', 'boolean'].includes(typeof value) || Number.isFinite(value)) &&
    Object.keys(values).every(key => /^\w+$/.test(key) && event.errorMessageKey.includes('{' + key + '}')) && englishMessage(uiMessage(event.errorMessageKey, values)) === event.error
}
const recoveryError = event => hasOwnedError(event) ? uiMessage(event.errorMessageKey, event.errorMessageValues) : literal(event.error)
module.exports = { recoveryOperation, recoveryStage, recoveryError, hasOwnedOperation: entry => Object.hasOwn(operations, entry.operationCode), hasOwnedError }
