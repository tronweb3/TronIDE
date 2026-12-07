'use strict'
const { appendStorageNotice } = require('./migration-notice')

async function showLegacyRecoveryNotice (document, i18n, recovery, reload) {
  if (!recovery) return () => {}
  i18n.registerMessages(require('./legacy-recovery-locales.cjs'))
  let preview; let failure
  try { preview = await recovery.check(); if (!preview.changed || preview.dismissed) return () => {} } catch (error) { failure = error }
  if (document.getElementById('tronide-legacy-recovery')) return () => {}
  const notice = document.createElement('aside')
  notice.id = 'tronide-legacy-recovery'
  notice.className = 'tronide-storage-status tronide-migration-names'
  notice.dataset.state = 'warning'
  notice.setAttribute('role', 'status')
  const details = document.createElement('details')
  details.open = true
  const summary = document.createElement('summary')
  const explanation = document.createElement('p')
  const result = document.createElement('pre')
  result.dataset.id = 'legacyRecoveryResult'
  const action = document.createElement('button')
  action.type = 'button'
  action.dataset.id = 'recoverLegacyChanges'
  const close = document.createElement('button')
  close.type = 'button'
  close.dataset.id = 'legacyRecoveryClose'
  details.append(summary, explanation, result, action)
  notice.append(details, close)
  let state = failure ? 'error' : 'changed'
  let busy = false
  let resultMessage = ''
  let errorMessage = failure ? failure.message : ''
  let resultPaths = []
  const render = () => {
    const title = state === 'success' ? 'Recovered workspaces are saved. Reload the IDE to show them in the workspace list.'
      : state === 'error' ? 'Legacy recovery could not finish. Current and original workspaces were not replaced; any partial copies are listed below.'
        : 'Changes were found in the previous browser workspace storage.'
    summary.textContent = i18n.t(title)
    explanation.textContent = i18n.t(preview?.reset
      ? 'Empty storage was created. The previous LocalStorage snapshot is still available. Recovery copies changed previous workspaces into separate workspaces without replacing current workspaces.'
      : 'An older TRON IDE tab may have saved after migration. Close or refresh older tabs. Recovery copies changed previous workspaces into new workspaces without replacing current workspaces.')
    action.textContent = i18n.t(busy ? 'Recovering legacy workspaces…' : state === 'success' ? 'Reload' : preview ? 'Recover legacy changes' : 'Check again')
    action.disabled = busy
    close.disabled = busy
    close.textContent = i18n.t('Close')
    result.textContent = [resultMessage && i18n.t(resultMessage), errorMessage && i18n.t(errorMessage), ...resultPaths].filter(Boolean).join('\n')
  }
  const unsubscribe = i18n.subscribe(render)
  const dismiss = () => { unsubscribe(); notice.remove() }
  close.addEventListener('click', async () => {
    if (busy) return
    busy = true; render()
    try {
      if (preview && state !== 'success' && recovery.dismiss) await recovery.dismiss(preview.fingerprint)
      dismiss()
    } catch (error) { errorMessage = error.message } finally { busy = false; render() }
  })
  action.addEventListener('click', async () => {
    if (busy) return
    if (state === 'success') { reload(); return }
    busy = true; render()
    try {
      const current = await recovery.check()
      if (!current.changed) { dismiss(); return }
      if (!preview || current.fingerprint !== preview.fingerprint) {
        preview = current
        state = 'changed'
        resultMessage = 'Legacy files changed again. Review the recovery notice, then retry.'
        errorMessage = ''; resultPaths = []
        return
      }
      const copied = await recovery.recover(preview.fingerprint)
      state = 'success'
      resultMessage = ''; errorMessage = ''
      resultPaths = [...copied.workspaces, ...copied.renamedPaths.map(item => `${item.from} → ${item.to}`)]
    } catch (error) {
      state = 'error'
      resultMessage = ''; errorMessage = error.message
      if (Array.isArray(error.recoveredWorkspaces)) resultPaths = error.recoveredWorkspaces
    } finally { busy = false; render() }
  })
  render()
  appendStorageNotice(document, notice)
  return dismiss
}
module.exports = { showLegacyRecoveryNotice }
