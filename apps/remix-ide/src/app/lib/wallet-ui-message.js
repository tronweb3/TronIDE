'use strict'

const { uiMessage } = require('../../../../../libs/remix-ui/i18n/runtime')

// Only the adapter's finite authored diagnostics are translation keys. An
// arbitrary provider message remains literal even if it matches a UI label.
function walletUiMessage (message, knownMessages) {
  const value = String(message)
  return Object.values(knownMessages || {}).includes(value)
    ? uiMessage(value)
    : uiMessage('{error}', { error: value })
}

module.exports = { walletUiMessage }
