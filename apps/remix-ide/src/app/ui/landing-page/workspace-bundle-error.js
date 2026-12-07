/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
const { i18nText } = require('../../../../../../libs/remix-ui/i18n/dom')

// Keep the validator's string API stable. This UI adapter recognizes only its
// exact owned template; the path is a raw parameter, never markup or a key.
module.exports = function workspaceBundleError (message) {
  const excluded = typeof message === 'string' && message.match(/^Excluded (.+): (sensitive or generated path|credential-shaped content)\.$/)
  if (excluded) return i18nText(excluded[2] === 'credential-shaped content' ? 'Excluded {path}: credential-shaped content.' : 'Excluded {path}: sensitive or generated path.', { path: excluded[1] })
  const prefix = 'File manifest integrity check failed for '
  if (typeof message === 'string' && message.startsWith(prefix) && message.endsWith('.') && message.length > prefix.length + 1) {
    return i18nText('File manifest integrity check failed for {path}.', { path: message.slice(prefix.length, -1) })
  }
  return i18nText(message)
}
