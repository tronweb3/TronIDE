/* Copyright © 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const { uiMessage, isUiMessage } = require('../../../../libs/remix-ui/i18n/runtime')
const { englishMessage, uiErrorMessage } = require('../../../../libs/remix-ui/i18n/messages')

function homeActionErrorMessage (error) {
  const text = String(error?.message || error || '')
  if (error?.name === 'ChunkLoadError' || /^Loading (?:CSS )?chunk [\w-]+ failed\b/i.test(text)) {
    return uiMessage('This feature could not load. Check your connection and try again, or refresh the page.')
  }
  return uiErrorMessage(error)
}

// Persist authored copy separately from paths, account names and upstream errors.
// Raw fields stay compatible with older notifications and keep deduplication stable.
function notificationFields (title, message) {
  return { title, message: englishMessage(message), ...(isUiMessage(message) ? messageFields(message) : {}) }
}
function messageFields (message) {
  const values = {}; const descriptors = {}
  for (const [key, value] of Object.entries(message.values || {})) {
    Object.defineProperty(values, key, { value: isUiMessage(value) ? englishMessage(value) : value, enumerable: true })
    if (isUiMessage(value)) Object.defineProperty(descriptors, key, { value: messageFields(value), enumerable: true })
  }
  return { messageKey: message.message, messageValues: values, ...(Object.keys(descriptors).length ? { messageDescriptors: descriptors } : {}) }
}
function notificationMessage (item) {
  if (typeof item.messageKey !== 'string') return uiMessage('{message}', { message: item.message || '' })
  const values = { ...item.messageValues }
  for (const [key, descriptor] of Object.entries(item.messageDescriptors || {})) {
    if (descriptor && typeof descriptor.messageKey === 'string' && Object.hasOwn(values, key)) {
      Object.defineProperty(values, key, { value: notificationMessage(descriptor), enumerable: true, configurable: true })
    }
  }
  return uiMessage(item.messageKey, values)
}
// Match only FileManager's owned success summaries against their structured
// counts. New or upstream messages stay opaque rather than losing warnings.
function projectImportMessage (result) {
  const written = Array.isArray(result.written) ? result.written : []
  if (!result.message) return uiMessage('Imported {count} source file(s).', { count: written.length })
  if (result.message === 'Nothing to import.') return uiMessage('Nothing to import.')
  const persisted = Array.isArray(result.persistedLayers?.paths) ? result.persistedLayers.paths : []
  const descriptor = persisted.length
    ? uiMessage('Imported {count} source file(s) and persisted {layers} safe project layer file(s). No scripts, installs, snapshots, or transactions were executed.', { count: written.filter(path => !persisted.includes(path)).length, layers: persisted.length })
    : uiMessage('Imported {count} source file(s). Generated artifacts and optional components remain data-only until explicitly restored.', { count: written.length })
  return englishMessage(descriptor) === result.message ? descriptor : uiMessage('{message}', { message: result.message })
}

module.exports = { notificationFields, notificationMessage, homeActionErrorMessage, projectImportMessage }
