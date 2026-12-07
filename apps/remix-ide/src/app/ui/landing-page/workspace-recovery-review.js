'use strict'
const { uiError } = require('../../../../../../libs/remix-ui/i18n/messages')

// Native Home review only: a missing destination is a reason to make the
// record reachable, never proof that its files can be discarded automatically.
function missingDestination (fileManager, workspace) {
  if (typeof workspace !== 'string' || !workspace || workspace === '.' || workspace === '..' || /[/\\]/.test(workspace)) return false
  const root = fileManager._deps?.workspaceExplorer?.workspacesPath
  const fs = typeof window !== 'undefined' && window.remixFileSystem
  if (!root || typeof fs?.existsSync !== 'function') throw uiError('The recovery record or workspace changed. Close and reopen the recovery review.')
  return !fs.existsSync(`${root}/${workspace}`)
}
function recoveryReviewEntries (fileManager, workspace) {
  if (typeof fileManager.getWorkspaceRecoveryState !== 'function') return []
  return fileManager.getWorkspaceRecoveryState().filter(entry => entry.workspace === workspace || entry.summary?.previousWorkspace === workspace || missingDestination(fileManager, entry.workspace))
    .map(entry => ({ ...entry, destinationMissing: entry.workspace !== workspace && missingDestination(fileManager, entry.workspace) }))
}
function acknowledgeRecoveryReview (fileManager, entry, reviewedWorkspace) {
  const assertCurrent = () => {
    if (fileManager._workspaceMutationOwner != null || fileManager._workspaceRewriteLock || fileManager._workspaceTransitionLock) {
      throw uiError('A workspace operation is in progress. Wait before acknowledging recovery details.')
    }
    if (fileManager.mode !== 'browser' || fileManager._workspaceBundleName() !== reviewedWorkspace || !Number.isSafeInteger(entry?.revision)) {
      throw uiError('The recovery record or workspace changed. Close and reopen the recovery review.')
    }
  }
  assertCurrent()
  if (entry.workspace === reviewedWorkspace) return fileManager._acknowledgeWorkspaceRecovery(entry)
  const missing = missingDestination(fileManager, entry.workspace)
  assertCurrent()
  const retained = entry.summary?.previousWorkspace === reviewedWorkspace && entry.destinationMissing === false
  if ((retained ? missing : !missing) || !fileManager._getWorkspaceOperationJournal()?.clear(entry.id, { revision: entry.revision, workspace: entry.workspace })) {
    throw uiError('The recovery record or workspace changed. Close and reopen the recovery review.')
  }
  return true
}
module.exports = { recoveryReviewEntries, acknowledgeRecoveryReview }
