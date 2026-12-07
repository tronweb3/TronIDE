/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const { uiMessage } = require('../../../../../libs/remix-ui/i18n/runtime')
const { uiError, uiErrorMessage } = require('../../../../../libs/remix-ui/i18n/messages')
const { isStorageQuotaError } = require('../../lib/git-error-messages')
const lastWorkspace = require('../../lib/last-workspace')

async function cloneUrl (url, transitionId) {
  const isPrivateHint = !this._hasGithubToken()
  // Remix auto-git-inits every workspace, so we can't clone into the current
  // (non-empty, already-initialized) one. Mirror upstream Remix: clone into a
  // fresh EMPTY workspace — createWorkspace(name, false) seeds no files — and
  // switch to it, then clone into that now-current dir.
  let previous = null
  try { previous = await this.call('filePanel', 'getCurrentWorkspace') } catch (e) { previous = null }
  const name = await this._uniqueWorkspaceName(this._repoNameFromUrl(url))
  this.setStatus(uiMessage('Cloning {url} into workspace "{name}"…{hint}', { url, name, hint: isPrivateHint ? uiMessage(' (private repos need "Connect to GitHub" first)') : '' }))
  // The clone target is PROVISIONAL until the clone succeeds: mute the
  // restore-on-boot stamp that createWorkspace->setWorkspace would write,
  // so a tab closed mid-clone (network clones may run for minutes) or a
  // failed clone can never make the half-created workspace the boot
  // target — regardless of whether the catch below ever runs.
  await lastWorkspace.suspendWhile(() => this.call('filePanel', 'createWorkspace', name, false, undefined, transitionId))
  let targetWorkspace = ''
  try {
    // Shallow objects, but keep every remote branch ref (dGitProvider.clone).
    const context = await this._gitMutationContext()
    targetWorkspace = context.workspace
    await this._git('clone', this._withGitContext({ url }, context))
  } catch (e) {
    // Don't leave the user stranded in the workspace the failed clone
    // created. setWorkspace only drives the REAL (component) switch with
    // syncComponent=true — the bare call is plugin bookkeeping and left
    // the user stuck while the status claimed "switched back". Verify the
    // switch actually took before claiming it in the message.
    let restored = false
    let targetStillActive = false
    try {
      const current = await this.call('filePanel', 'getCurrentWorkspace')
      targetStillActive = !!(current && current.name === name && (!targetWorkspace || current.absolutePath === targetWorkspace))
    } catch (e0) { targetStillActive = false }
    if (targetStillActive && previous && previous.name) {
      for (let attempt = 0; attempt < 3 && !restored; attempt++) {
        try { await this.call('filePanel', 'setWorkspace', previous.name, true, true, undefined, transitionId) } catch (e2) { /* verify below, retry */ }
        await new Promise((resolve) => setTimeout(resolve, 700))
        try {
          const cur = await this.call('filePanel', 'getCurrentWorkspace')
          restored = !!(cur && cur.name === previous.name)
        } catch (e3) { restored = false }
      }
      // No marker repair needed here: the createWorkspace stamp was muted
      // above, so the boot marker never left the previous workspace. The
      // switch-back (when it lands) re-stamps it through setWorkspace.
    }
    const raw = String((e && e.message) || e)
    // a raw QuotaExceededError reads like gibberish; say what actually
    // happened and what to do about it — but ONLY for a real storage
    // quota (see git-error-messages): a server-side error mentioning
    // "quota" must not advise the user to delete their workspaces
    const quota = isStorageQuotaError(e, raw)
      ? 'Browser storage is full — this repository does not fit in the workspace store (~5MB per site; binary files inflate further). Delete unused workspaces or clone a smaller repository. Details: '
      : ''
    throw uiError('{quota}{error}{recovery}', {
      quota: quota ? uiMessage(quota) : '',
      error: uiErrorMessage(e),
      recovery: restored
        ? uiMessage(' — switched back to your previous workspace; the empty workspace "{name}" can be deleted from the workspace list.', { name })
        : uiMessage(' — could not switch back automatically: pick your workspace from the list and delete the empty "{name}".', { name })
    })
  }
  // Only now may the clone workspace own the restore-on-boot marker (its
  // creation-time stamp was muted while the clone outcome was unknown). A
  // user can switch workspaces while the network request is in flight; never
  // force that choice back to the clone when it completes in the background.
  let targetStillActive = false
  try {
    const current = await this.call('filePanel', 'getCurrentWorkspace')
    targetStillActive = !!(current && current.name === name)
  } catch (e) { targetStillActive = false }
  if (targetStillActive) {
    lastWorkspace.set(name)
    this.setStatus(uiMessage('Cloned {url} into "{name}"', { url, name }))
  } else {
    this.setStatus(uiMessage('Cloned {url} into workspace "{name}"; your current workspace was left unchanged.', { url, name }))
  }
  await this.refresh()
  return name
}

module.exports = { cloneUrl }
