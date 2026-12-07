'use strict'

const { createI18n, uiMessage } = require('./runtime')
const english = createI18n()
const errors = new WeakMap()

// Service/API Error.message stays English and serializable. Only the local
// UI can recover the authored descriptor, never an upstream lookalike object.
function uiError (message, values) {
  const descriptor = uiMessage(message, values)
  const error = new Error(english.t(descriptor))
  errors.set(error, descriptor)
  return error
}

// Test provenance on the Error itself, not on its always-wrapped display value.
const isUiError = error => errors.has(error)

function uiErrorMessage (error) {
  return errors.get(error) || uiMessage('{error}', { error: error && error.message ? error.message : String(error) })
}

function joinUiMessages (messages, separator = ' ') {
  const values = {}
  const template = messages.map((message, index) => {
    values[`item${index}`] = message
    return `{item${index}}`
  }).join(separator)
  return uiMessage(template, values)
}

module.exports = { uiError, isUiError, uiErrorMessage, joinUiMessages, englishMessage: english.t }
