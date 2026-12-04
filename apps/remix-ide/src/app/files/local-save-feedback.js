/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const { uiMessage } = require('../../../../../libs/remix-ui/i18n/runtime')
const { uiErrorMessage } = require('../../../../../libs/remix-ui/i18n/messages')
const { localSaveError, isCurrentLocalSaveError, watchLocalSave } = require('./local-save-error')
const { I18nText } = require('../../../../../libs/remix-ui/i18n/react')
const React = require('react')
const notification = require('antd/lib/notification').default
const noticeKey = file => `local-save-failed:${file}`
const subscriptions = new Map()
function showLocalSaveFailure (host, file, provider, error) {
  // A lazy handler can arrive after a successful retry or a root/session change.
  if (typeof host.editor.get(file) !== 'string' || host.fileProviderOf(file) !== provider || !isCurrentLocalSaveError(error, provider) || provider.filesContent[file] === host.editor.get(file)) return
  subscriptions.get(file)?.()
  const epoch = provider._formatEpoch
  const release = watchLocalSave(provider, file, content => {
    if (provider._formatEpoch === epoch && host.fileProviderOf(file) === provider && host.editor.get(file) === content) clearLocalSaveFailure(file)
  })
  subscriptions.set(file, release)
  const dispose = () => { if (subscriptions.get(file) === release) { release(); subscriptions.delete(file) } }
  notification.error({ key: noticeKey(file), duration: 0, onClose: dispose, message: React.createElement(I18nText, { message: uiMessage('Local file not saved: {file}', { file: file.replace(/^localhost\//, '') }) }), description: React.createElement(I18nText, { message: uiErrorMessage(localSaveError(error)) }) })
}
function clearLocalSaveFailure (file) { subscriptions.get(file)?.(); subscriptions.delete(file); notification.destroy(noticeKey(file)) }
module.exports = { localSaveError, showLocalSaveFailure, clearLocalSaveFailure }
