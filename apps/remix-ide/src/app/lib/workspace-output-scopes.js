/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'

// Output routing is session-local and independent of the immutable request
// name kept in transaction history. A name released by a rename receives a new
// identity when reused; these IDs are not persistent workspace identifiers.
const byName = new Map()
const byId = new Map()
let nextId = 0

function captureWorkspaceOutputId (name) {
  if (typeof name !== 'string' || !name) return undefined
  if (!byName.has(name)) {
    const scope = { id: `workspace-output-${++nextId}`, name }
    byName.set(name, scope)
    byId.set(scope.id, scope)
  }
  return byName.get(name).id
}

function renameWorkspaceOutputScope (previousName, name) {
  if (!previousName || !name || previousName === name) return
  const scope = byName.get(previousName)
  if (!scope) return
  byName.delete(previousName)
  scope.name = name
  byName.set(name, scope)
}

function resolveWorkspaceOutput (workspace, id) {
  if (workspace && typeof workspace === 'object') {
    id = workspace.outputId
    workspace = workspace.name
  }
  return byId.get(id)?.name || (typeof workspace === 'string' ? workspace : undefined)
}

module.exports = { captureWorkspaceOutputId, renameWorkspaceOutputScope, resolveWorkspaceOutput }
