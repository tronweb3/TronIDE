// Validate new names only; legacy workspaces remain readable/renameable.
'use strict'

function normalizeNewWorkspaceName (value) {
  if (typeof value !== 'string' || !value.replace(/[\s\u200B-\u200D\u2060\uFEFF]/g, '')) {
    throw new Error('Workspace name cannot be blank.')
  }
  return value.trim()
}

module.exports = { normalizeNewWorkspaceName }
