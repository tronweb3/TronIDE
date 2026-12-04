'use strict'
const { uiError } = require('../../../../libs/remix-ui/i18n/messages')

// Native in-process evidence, not a message/code guessed from a transport error.
// The creator marks only a rejection before creating or selecting anything.
const rejectedNames = new WeakMap()
function workspaceCreationRejected (name, message) {
  const error = uiError(message)
  rejectedNames.set(error, name)
  return error
}
function workspaceAlreadyExists (name) {
  return workspaceCreationRejected(name, 'A workspace with this name already exists.')
}
function isWorkspaceCreationRejected (error, name) {
  return !!error && typeof error === 'object' && rejectedNames.has(error) && rejectedNames.get(error) === name
}
module.exports = { workspaceAlreadyExists, workspaceCreationRejected, isWorkspaceCreationRejected }
