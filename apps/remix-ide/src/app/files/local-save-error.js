/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const { uiError, isUiError } = require('../../../../../libs/remix-ui/i18n/messages')
const { registerMessages } = require('../../../../../libs/remix-ui/i18n/runtime')
const message = 'Local file was not saved. Your edits are still open. Check file and parent-folder permissions, hard links, or external changes. Copy your edits before retrying.'
registerMessages({
  'zh-CN': {
    'Local file not saved: {file}': '本地文件未保存：{file}',
    [message]: '本地文件未保存，编辑内容仍保留在标签页中。请检查文件及父目录权限、硬链接或外部更改，重试前请先复制编辑内容。'
  },
  'zh-TW': {
    'Local file not saved: {file}': '本機檔案未儲存：{file}',
    [message]: '本機檔案未儲存，編輯內容仍保留在分頁中。請檢查檔案及父目錄權限、硬連結或外部變更，重試前請先複製編輯內容。'
  }
})
// The transport error may contain absolute native paths. Retain it as a cause
// for diagnostics, never interpolate it into the user-visible owned message.
const contexts = new WeakMap()
const acknowledged = new WeakMap()
function watchLocalSave (provider, file, callback) {
  let files = acknowledged.get(provider)
  if (!files) acknowledged.set(provider, files = new Map())
  files.set(file, callback)
  provider._hasLocalSaveObserver = true
  return () => { if (files.get(file) === callback) { files.delete(file); provider._hasLocalSaveObserver = files.size > 0 } }
}
function localSaveAcknowledged (provider, file, content, epoch) {
  if (epoch !== provider._formatEpoch || provider.filesContent[file] !== content) return
  acknowledged.get(provider)?.get(file)?.(content)
}
function localSaveError (cause, provider, epoch) {
  const error = isUiError(cause) ? cause : Object.defineProperty(Object.assign(uiError(message), { code: 'LOCAL_SAVE_FAILED' }), 'cause', { value: cause })
  if (provider) contexts.set(error, { provider, epoch })
  return error
}
const isCurrentLocalSaveError = (error, provider) => { const context = contexts.get(error); return !context || (context.provider === provider && context.epoch === provider._formatEpoch) }
module.exports = { localSaveError, isCurrentLocalSaveError, watchLocalSave, localSaveAcknowledged }
