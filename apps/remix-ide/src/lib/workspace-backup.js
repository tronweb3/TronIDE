'use strict'

const JSZip = require('jszip')
const { populateWorkspaceBackup, workspaceBackupName } = require('./workspace-backup-name')
const changed = () => new Error('The workspace or editor changed during backup. Retry the backup.')

// Shared by the Home and header ZIP producers. The snapshot is short-lived
// operation data, not a new draft cache, and never writes Review buffers.
async function createWorkspaceBackup (host, context) {
  const provider = context.provider
  const workspace = context.mutationContext?.workspace
  if (host.mode !== 'browser' || !workspace || provider !== host._deps.workspaceExplorer || typeof provider?.copyFolderToJson !== 'function') {
    throw new Error('Backups are available only for an active browser workspace.')
  }
  const assertCurrent = () => {
    if (host._workspaceRewriteLock || host._workspaceTransitionLock || host._workspaceMutationOwner != null ||
      !host._isFileReadContextCurrent('/', context)) throw changed()
  }
  assertCurrent()
  if (!host._reviewMode) {
    const current = host.currentFile()
    if (!current || host.fileProviderOf(current) === provider) await host._saveCurrentFileChecked()
    await provider._workspaceStorage?.()?.whenIdle()
    assertCurrent()
  }
  // The provider walker otherwise treats a missing root as an empty backup.
  if (!provider.isDirectory('/')) throw changed()
  const root = provider.removePrefix('/')
  const inputs = []
  const buffers = new Map()
  for (const path of Object.keys(host.openedFiles)) {
    if (host.fileProviderOf(path) !== provider) continue
    const scoped = path.replace(/^\/+/, '')
    if (scoped.startsWith(provider.workspacesPath + '/') && !provider.isSubDirectory(root, provider._normalizeWorkspacePath(scoped))) continue
    const key = provider.removePrefix(path)
    const content = host.editor.get(path)
    if (typeof content !== 'string') continue
    if (buffers.has(key) && buffers.get(key) !== content) throw changed()
    buffers.set(key, content)
    inputs.push({ path, content, session: host.editor.sessions?.[path] })
  }
  const assertInputs = () => {
    assertCurrent()
    for (const input of inputs) {
      if (!host.openedFiles[input.path] || host.fileProviderOf(input.path) !== provider ||
        host.editor.get(input.path) !== input.content || host.editor.sessions?.[input.path] !== input.session) throw changed()
    }
  }
  const zip = new JSZip()
  const included = new Set()
  await populateWorkspaceBackup(zip, provider, workspace, (path, content) => {
    const key = provider.removePrefix(path)
    included.add(key)
    return buffers.has(key) ? buffers.get(key) : content
  })
  assertInputs()
  if ([...buffers.keys()].some(key => !included.has(key))) throw changed()
  const blob = await zip.generateAsync({ type: 'blob' })
  assertInputs()
  return { blob, name: workspaceBackupName(workspace), context: context.mutationContext }
}

module.exports = { createWorkspaceBackup }
