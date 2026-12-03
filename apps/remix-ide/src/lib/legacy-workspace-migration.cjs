/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const { uiError, uiErrorMessage } = require('../../../../libs/remix-ui/i18n/messages')
const failed = 'Legacy migration failed: {error}. Original files were kept. Use Download all files to back them up before retrying.'
const retained = 'Legacy migration failed: {error}. Original files were kept. Workspace "{name}" was retained for recovery; inspect it before retrying. Use Download all files to back up the original files.'
require('../../../../libs/remix-ui/i18n/runtime').registerMessages({
  'zh-CN': {
    [failed]: '旧文件迁移失败：{error}。原文件已保留。请先使用“下载全部文件”备份，再重试。',
    [retained]: '旧文件迁移失败：{error}。原文件已保留。工作区“{name}”已保留供恢复，请检查后再重试。请使用“下载全部文件”备份原文件。'
  },
  'zh-TW': {
    [failed]: '舊檔案遷移失敗：{error}。原檔案已保留。請先使用「下載全部檔案」備份，再重試。',
    [retained]: '舊檔案遷移失敗：{error}。原檔案已保留。工作區「{name}」已保留供復原，請檢查後再重試。請使用「下載全部檔案」備份原檔案。'
  }
})

const write = (provider, method, args) => new Promise((resolve, reject) => {
  const accepted = provider[method](...args, error => error ? reject(error instanceof Error ? error : new Error(String(error))) : resolve())
  if (accepted === false) reject(new Error('Legacy migration write was refused.'))
  if (accepted && typeof accepted.catch === 'function') accepted.catch(reject)
})

async function migrateToWorkspace (fileManager, filePanel, { previousFingerprint = null, filter, fingerprint } = {}) {
  const provider = fileManager.getProvider('browser')
  const created = []
  let token
  let workspaceName
  let workspacePath
  let cleanupFailed = false
  const disk = window.remixFileSystem
  const assertWritable = () => { fileManager.assertWorkspaceMutationToken(token); provider._assertStorageWritable() }
  const persist = () => provider._completeStorageMutation(() => {})
  const mkdir = async path => {
    assertWritable()
    // Exclusive allocation is essential: processCreateWorkspace accepts an
    // existing name. Never copy into or clean up somebody else's workspace.
    disk.mkdirSync(path)
    created.push(path)
    provider.event.emit('folderAdded', provider._normalizePath(path))
    await persist()
  }
  const populate = async json => {
    for (const name of Object.keys(json).sort()) {
      // BrowserProvider snapshots contain full root-relative keys at every
      // depth, not names relative to the enclosing JSON object.
      const relative = name.replace(/^\/+/, '')
      if (!relative || relative.split('/').some(part => !part || part === '.' || part === '..') || /[\\\0]/.test(relative)) throw new Error('Invalid legacy file path.')
      const path = workspacePath + '/' + relative
      if (json[name].content === undefined) {
        await mkdir(path)
        await populate(json[name].children)
      } else {
        assertWritable()
        if (disk.existsSync(path)) throw new Error('Legacy migration destination changed before copying.')
        await write(provider, 'set', ['browser' + path, json[name].content])
      }
    }
  }
  try {
    const files = filter(await provider.copyFolderToJson('/'))
    if (!Object.keys(files).length) throw new Error('No file to migrate')
    const sourceFingerprint = fingerprint(files)
    if (previousFingerprint && previousFingerprint === sourceFingerprint) {
      const error = new Error('Legacy files are already migrated and unchanged.')
      error.code = 'MIGRATION_ALREADY_CURRENT'
      throw error
    }
    token = fileManager.beginWorkspaceMutation('migrate legacy files')
    const root = provider.removePrefix('browser/' + fileManager.getProvider('workspace').workspacesPath)
    workspaceName = 'workspace_migrated_' + Date.now()
    workspacePath = root + '/' + workspaceName
    assertWritable()
    await write(provider, 'createDir', ['browser' + root])
    await mkdir(workspacePath)
    await populate(files)
    await filePanel.getWorkspaces()
    if (typeof filePanel.setWorkspace === 'function') await filePanel.setWorkspace(workspaceName, true, true, token)
    return { workspaceName, sourceFingerprint }
  } catch (error) {
    // rmdirSync is an atomic empty-only operation. Never call the provider's
    // recursive remove: copied files, late edits and uncertain durable writes
    // must remain visible for recovery, even when that prevents cleanup.
    for (const path of created.slice().reverse()) {
      try {
        assertWritable()
        disk.rmdirSync(path)
        provider.event.emit('fileRemoved', provider._normalizePath(path))
        await persist()
      } catch (_) { cleanupFailed = true }
    }
    if (created.length) {
      try { await filePanel.getWorkspaces() } catch (_) { cleanupFailed = true }
    }
    if (error.message === 'No file to migrate' || error.code === 'MIGRATION_ALREADY_CURRENT') throw error
    const recovery = created.length > 0 && (cleanupFailed || disk.existsSync(workspacePath))
    const failure = uiError(recovery ? retained : failed, { error: error.message || String(error), name: workspaceName })
    failure.migrationMessage = uiErrorMessage(failure)
    failure.cause = error
    failure.code = error.code || 'LEGACY_MIGRATION_FAILED'
    if (recovery) failure.workspaceName = workspaceName
    throw failure
  } finally {
    if (token !== undefined) fileManager.endWorkspaceMutation(token)
  }
}
module.exports = { migrateToWorkspace }
