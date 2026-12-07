/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const { workspaceAlreadyExists } = require('./workspace-creation-rejection')
const { uiMessage, registerMessages } = require('../../../../libs/remix-ui/i18n/runtime')
const retained = 'The failed import destination "{name}" was retained for recovery. Inspect its files and the recovery review before removing it. No existing workspace was deleted.'
const restoreFailed = 'The previous workspace could not be restored automatically. Your files and editor tabs were kept. Select it manually after checking the recovery review.'
registerMessages({
  'zh-CN': { [retained]: '失败的导入目标“{name}”已保留供恢复。请先检查其中的文件及恢复详情，再决定是否移除。未删除任何已有工作区。', [restoreFailed]: '无法自动恢复之前选择的工作区。文件及编辑标签页均已保留，请检查恢复详情后手动选择原工作区。' },
  'zh-TW': { [retained]: '失敗的匯入目標「{name}」已保留供復原。請先檢查其中的檔案及復原詳細資料，再決定是否移除。未刪除任何既有工作區。', [restoreFailed]: '無法自動還原先前選取的工作區。檔案及編輯分頁均已保留，請檢查復原詳細資料後手動選取原工作區。' }
})
// Native-only receipt. An existence check, a name or a foreign RPC result is
// never enough to authorize deleting a directory. The workspace lease covers
// supported create/rename/delete operations for this receipt's entire lifetime.
const allocations = new WeakMap()
async function allocate (panel, name, token) {
  const manager = panel._deps.fileManager
  const browser = panel._deps.fileProviders.browser
  const workspace = panel._deps.fileProviders.workspace
  manager.assertWorkspaceMutationToken(token)
  if (allocations.has(manager)) throw new Error('A project import destination is already allocated.')
  require('./workspace-name').normalizeNewWorkspaceName(name)
  if (/[/\\]/.test(name) || name === '.' || name === '..') throw new Error('Use a safe project workspace name with no path separators.')
  const root = `browser/${workspace.workspacesPath}`
  if (!await browser.exists(root)) await browser.createDir(root)
  manager.assertWorkspaceMutationToken(token)
  browser._assertStorageWritable()
  const disk = window.remixFileSystem
  const path = browser.removePrefix(`${root}/${name}`)
  try { disk.mkdirSync(path) } catch (error) {
    if (error.code === 'EEXIST') throw workspaceAlreadyExists(name)
    throw error
  }
  const receipt = { token, name, path, root, disk, browser, durable: false }
  allocations.set(manager, receipt)
  browser.event.emit('folderAdded', browser._normalizePath(path))
  await browser._completeStorageMutation(() => {})
  receipt.durable = true
}

async function finish (manager, token, previous, succeeded) {
  const receipt = allocations.get(manager)
  if (!receipt || receipt.token !== token) return null
  allocations.delete(manager)
  if (succeeded) return { completed: true }
  let restored = Boolean(previous) && manager._deps.workspaceExplorer.getWorkspace() === previous
  let removed = false
  try {
    manager.assertWorkspaceMutationToken(token)
    if (receipt.disk !== window.remixFileSystem) throw new Error('The workspace filesystem changed.')
    if (previous && !await receipt.browser.exists(`${receipt.root}/${previous}`)) { restored = false; throw new Error('The previous workspace no longer exists.') }
    manager.assertWorkspaceMutationToken(token)
    if (receipt.disk !== window.remixFileSystem) throw new Error('The workspace filesystem changed.')
    // Use the normal component transition so dirty tabs are saved/kept by the
    // same guards as an explicit user switch; never force-discard a draft.
    if (previous && !restored && manager._deps.workspaceExplorer.getWorkspace() === receipt.name) {
      await manager.call('filePanel', 'setWorkspace', previous, true, true, token)
      restored = manager._deps.workspaceExplorer.getWorkspace() === previous
    }
    manager.assertWorkspaceMutationToken(token)
    if (!restored || !receipt.durable || receipt.disk !== window.remixFileSystem) throw new Error('Import recovery ownership is no longer current.')
    receipt.browser._assertStorageWritable()
    // Native empty-only operation, not recursive provider.remove(). A late
    // file (or a protected/cold destination) prevents removal atomically.
    receipt.disk.rmdirSync(receipt.path)
    receipt.browser.event.emit('fileRemoved', receipt.browser._normalizePath(receipt.path))
    await receipt.browser._completeStorageMutation(() => {})
    removed = true
    await manager.call('filePanel', 'getWorkspaces')
  } catch (_) { /* Unknown ownership, later edits and uncertain commits survive. */ }
  const messages = []
  if (!removed) messages.push(uiMessage(retained, { name: receipt.name }))
  if (previous && !restored) messages.push(uiMessage(restoreFailed))
  return { completed: false, restored, removed, workspace: receipt.name, messages }
}
module.exports = { allocate, finish }
