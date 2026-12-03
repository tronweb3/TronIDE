/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
const { t } = require('../../../../i18n/runtime')
const { uiErrorMessage, englishMessage } = require('../../../../i18n/messages')

// Add context at presentation, without replacing/mutating the resolver Error.
// Plugin API diagnostics stay English; UI diagnostics use the current locale.
module.exports = function formatCompilerImportError (url, error, localized = true) {
  let path = String(url)
  if (/^[a-z][\w+.-]*:\/\//i.test(path.trim())) path = path.trim().replace(/^([a-z][\w+.-]*:\/\/)[^/?#]*@/i, '$1').split(/[?#]/, 1)[0]
  const translate = localized ? t : englishMessage
  return `${translate('Unable to import source')}: "${path}": ${translate(uiErrorMessage(error))}`
}
