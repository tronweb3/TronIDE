/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'

require('../../../../../libs/remix-code-reader/src/services/tron-workspace-bundle-locales.cjs')
const modal = require('../ui/modal-dialog-custom')
const { html, i18nText } = require('../../../../../libs/remix-ui/i18n/dom')
const helper = require('../../lib/helper')
const { uiError, uiErrorMessage } = require('../../../../../libs/remix-ui/i18n/messages')
const { importFailureMessage } = require('../../lib/workspace-storage/workspace-operation-journal')

async function setBatchFiles (manager, files, providerName, override, context) {
  const provider = manager._deps.filesProviders[providerName]
  if (providerName === 'workspace' && override) {
    manager._assertWorkspaceWriteProvider(provider, context)
    // Recovery must already be available before the first accepted write.
    // A failed recovery chunk download must not strand a partial new import.
    await import(/* webpackChunkName: "tron-project-bundle-layer-storage" */ './project-bundle-layer-storage.js')
    manager._assertWorkspaceWriteProvider(provider, context)
    const entries = Object.entries(files).map(([path, file]) => {
      path = path.replace(/^\/+/, '')
      return { path, content: file.content, before: manager._workspaceBundleFileState(path) }
    })
    const conflicts = entries.filter(({ content, before }) => before.exists && (before.saved !== content || (before.buffer !== null && before.buffer !== content)))
    if (conflicts.length) {
      const approved = await new Promise(resolve => modal.confirm('Replace existing files', html`<div>
        <p>${i18nText('The local and Gist versions differ. Replace the local files with the Gist versions?')}</p>
        <ul>${conflicts.map(({ path }) => html`<li><code>${path}</code></li>`)}</ul>
      </div>`, () => resolve(true), () => resolve(false)))
      if (!approved) return false
    }
    // Validate the entire selection before the first write, then use the same
    // durable CAS as workspace imports to preserve edits made during a flush.
    for (const { path, before } of entries) {
      if (JSON.stringify(manager._workspaceBundleFileState(path)) !== JSON.stringify(before)) throw uiError('Import target changed after preview: {path}. Start the import again.', { path })
    }
    // Keep navigation from moving the destination during a durable flush. Use
    // the project import's CAS/rollback path rather than leaving half a Gist
    // replaced if a later file is edited or storage refuses a write.
    manager._assertWorkspaceWriteProvider(provider, context)
    const token = manager.beginWorkspaceMutation('import a Gist')
    let journal
    let entry
    try {
      journal = manager._getWorkspaceOperationJournal()
      entry = journal?.begin({ operation: 'import Gist', operationCode: 'gist-import', workspace: context?.workspace, generation: context?.generation, paths: entries.map(item => item.path), summary: { fileCount: entries.length } })
      let result = await manager._applyProjectBundleItems(entries, { mutationContext: context, token, journalEntry: entry, expectedStates: new Map(entries.map(item => [item.path, item.before])) })
      if (result.ok) {
        try {
          if (entry && journal.complete(entry.id, { count: result.written.length }) === false) throw new Error('The Gist import journal checkpoint could not be persisted.')
          return true
        } catch (error) {
          result = await manager._rollbackProjectBundleItems({ items: entries, states: result.states, mutationContext: context, token, journalEntry: entry, createdDirs: result.createdDirs, written: result.written, error })
        }
      }
      try { if (entry) journal.fail(entry.id, result.cause || new Error(result.error), { count: result.written.length, rollbackErrors: result.rollbackErrors }) } catch (journalError) {}
      let error = result.rollbackErrors.length
        ? uiError('Gist import stopped. These paths could not be safely restored: {paths}. Later edits were preserved. Inspect these files before importing again.', { paths: result.rollbackErrors.join(', ') })
        : uiError('Gist import failed. All accepted file changes were restored; later edits were preserved. Import the Gist again.')
      if (result.storageFull) error = uiError('{reason}', { reason: importFailureMessage(result, uiErrorMessage(error)) })
      Object.assign(error, { code: result.code, storageFull: result.storageFull, written: result.written, rolledBack: result.rolledBack, rollbackErrors: result.rollbackErrors })
      throw error
    } finally { manager.endWorkspaceMutation(token) }
  }
  for (const [path, file] of Object.entries(files)) {
    const name = override ? path : await new Promise((resolve, reject) => helper.createNonClashingName(path, provider, (error, name) => error ? reject(error) : resolve(name)))
    if (!override && helper.checkSpecialChars(name)) throw new Error('Special characters are not allowed')
    await new Promise((resolve, reject) => {
      const accepted = provider.set(name, file.content, error => error ? reject(error) : resolve(true), context)
      if (accepted === false) reject(new Error('Workspace changed before the files could be written.'))
      if (accepted?.catch) accepted.catch(reject)
    })
    await manager._syncEditor(providerName + name)
  }
  return true
}

module.exports = { setBatchFiles }
