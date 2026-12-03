/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const { uiError } = require('../../../../../libs/remix-ui/i18n/messages')
const { getDappWriteGuard, dappWriteCancelled } = require('../../../../../libs/remix-code-reader/src/services/aiDappWriteCancellation')
const allowed = new Set(['dapp-manifest.json', 'index.html', 'app.js', 'styles.css', 'preview.html', 'README.md'])
const entries = files => Object.entries(files || {}).filter(([name]) => allowed.has(name))

function assertCurrent (manager, dir, context) {
  if (!manager._isFileReadContextCurrent(dir, context)) throw uiError('DApp settings changed. Check the current project and try again.')
}

async function fileState (manager, path, atomic) {
  if (atomic) return manager._workspaceBundleFileState(path)
  const exists = Boolean(await manager.exists(path))
  return { exists, saved: exists ? String((await manager.readFile(path)) ?? '') : null, buffer: null }
}

async function captureBaseline (manager, dir, files) {
  const provider = manager.fileProviderOf(dir)
  const context = manager._captureFileReadContext(dir, provider)
  const atomic = manager.mode === 'browser' && typeof provider?.setIfUnchanged === 'function'
  const states = {}
  for (const [name] of entries(files)) {
    assertCurrent(manager, dir, context)
    states[name] = await fileState(manager, `${dir}/${name}`, atomic)
  }
  assertCurrent(manager, dir, context)
  return { context, atomic, states }
}

async function writeFiles (manager, dir, files, { expected, assertActive = () => {} } = {}) {
  assertActive()
  const baseline = expected || await captureBaseline(manager, dir, files)
  const { context, atomic, states } = baseline
  const selected = entries(files).map(([name, content]) => ({ name, path: `${dir}/${name}`, content: String(content) }))
  assertCurrent(manager, dir, context)
  assertActive()
  // Check the whole confirmed preview, then compare again at each browser
  // mutation boundary. Neither a workspace switch nor a later edit is consent.
  for (const item of selected) {
    const current = await fileState(manager, item.path, atomic)
    assertCurrent(manager, dir, context)
    assertActive()
    if (JSON.stringify(current) !== JSON.stringify(states[item.name])) {
      throw new Error('The DApp project changed while confirmation was open; nothing was written. Review the current files and generate again.')
    }
  }
  const touched = []
  try {
    for (const item of selected) {
      assertCurrent(manager, dir, context)
      assertActive()
      // Include a failed durable write: its synchronous mirror may already
      // have changed. Rollback below only accepts this batch's exact bytes.
      try {
        if (atomic) await manager._applyWorkspaceBundleFile(item.path, item.content, states[item.name], context.mutationContext, item.content, assertActive)
        else await manager.writeFile(item.path, item.content, context.mutationContext)
      } catch (error) {
        if (error.fileWritten || !atomic) touched.push(item)
        throw error
      }
      touched.push(item)
      assertActive()
      assertCurrent(manager, dir, context)
    }
  } catch (failure) {
    let error = failure
    const rolledBack = []
    const rollbackErrors = []
    // Stop cannot undo an already accepted write, and must not start rollback
    // mutations either. Ordinary failures retain the exact-byte CAS recovery.
    try { assertActive() } catch (cancelled) { error = cancelled }
    for (const item of touched.slice().reverse()) {
      if (error.code === 'DAPP_WRITE_CANCELLED') break
      try {
        assertActive()
        assertCurrent(manager, dir, context)
        const before = states[item.name]
        const generated = { exists: true, saved: item.content, buffer: before.buffer === null ? null : item.content }
        const current = atomic ? manager._workspaceBundleFileState(item.path) : await fileState(manager, item.path, atomic)
        assertCurrent(manager, dir, context)
        assertActive()
        if (JSON.stringify(current) !== JSON.stringify(generated)) throw new Error('A later edit was preserved during rollback.')
        if (before.exists) {
          if (atomic) await manager._applyWorkspaceBundleFile(item.path, before.saved, generated, context.mutationContext, before.buffer, assertActive)
          else await manager.writeFile(item.path, before.saved, context.mutationContext)
        } else if (atomic) {
          // No await between the final comparison and provider removal. Using
          // FileManager.remove here would insert a permission/read race.
          manager._assertNoWorkspaceRewrite('remove generated files')
          if (await context.provider.remove(item.path, context.mutationContext) === false) throw new Error('Rollback removal was not persisted.')
        } else if (await manager.remove(item.path, context.mutationContext) === false) throw new Error('Rollback removal failed.')
        rolledBack.push(item.path)
      } catch (rollbackError) {
        if (rollbackError.code === 'DAPP_WRITE_CANCELLED') { error = rollbackError; break }
        rollbackErrors.push(item.path)
      }
    }
    const affected = touched.map(item => item.path)
    error.dappWriteResult = { ok: false, affected, rolledBack, remaining: affected.filter(path => !rolledBack.includes(path)), rollbackErrors, error: error.message || String(error), message: error.code === 'DAPP_WRITE_CANCELLED' ? 'Files already accepted may remain changed. No further writes or rollback were started after Stop; inspect the affected paths.' : rollbackErrors.length ? 'Some paths could not be safely rolled back; later edits were preserved.' : 'All accepted file changes were rolled back.' }
    throw error
  }
  return selected.map(item => item.path)
}

// A single short-lived, one-use preview per native AI panel. The apply request
// cannot replace its approved files, directory, or captured workspace context.
const aiPreviews = new WeakMap()
async function aiWriteProject (host, input = {}, request) {
  if (request?.from !== 'aiPanel') throw new Error('Only the native AI panel can write an approved DApp project.')
  const operationGuard = getDappWriteGuard(input.cancellationId)
  const assertActive = () => {
    operationGuard()
    if (host.currentRequest !== request) throw dappWriteCancelled()
  }
  assertActive()
  const pending = aiPreviews.get(host)
  if (input.phase === 'prepare') {
    aiPreviews.delete(host)
    const dir = String(input.dir || '')
    if (!dir || dir.length > 300 || dir.split('/').some(part => !part || part === '.' || part === '..')) throw new Error('Invalid DApp target directory.')
    const files = Object.fromEntries(entries(input.files))
    if (!Object.keys(files).length || Object.keys(files).length !== Object.keys(input.files || {}).length || Object.values(files).some(content => typeof content !== 'string' || content.length > 300000)) throw new Error('Invalid generated DApp files.')
    const expected = await captureBaseline(host.fileManager, dir, files)
    assertActive()
    if (!expected.atomic) throw new Error('Safe AI DApp generation requires a browser workspace.')
    const previewId = globalThis.crypto.randomUUID()
    aiPreviews.set(host, { previewId, dir, files, expected, operationGuard, expiresAt: Date.now() + 120000 })
    return { previewId }
  }
  if (input.phase !== 'apply' || !pending || pending.previewId !== input.previewId || pending.operationGuard !== operationGuard || pending.expiresAt <= Date.now()) throw new Error('The DApp preview expired or is no longer active. Generate and confirm it again.')
  aiPreviews.delete(host)
  try {
    return { ok: true, written: await writeFiles(host.fileManager, pending.dir, pending.files, { expected: pending.expected, assertActive }) }
  } catch (error) {
    return error.dappWriteResult || { ok: false, affected: [], rolledBack: [], remaining: [], rollbackErrors: [], error: error.message || String(error) }
  }
}

module.exports = { captureBaseline, writeFiles, aiWriteProject }
