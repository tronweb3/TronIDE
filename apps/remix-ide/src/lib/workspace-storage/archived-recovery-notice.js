'use strict'
const { appendStorageNotice } = require('./migration-notice')
const { snapshotArchive } = require('./startup-recovery')
const { downloadZip } = require('./startup-recovery-ui')

async function showArchivedRecoveryNotice (document, i18n, recovery, download = bytes => downloadZip(document, bytes, 'tronide-previous-workspaces.zip')) {
  if (!recovery?.archives || document.getElementById('tronide-archived-recovery')) return
  const { stores } = await recovery.archives()
  if (!stores.length) return
  i18n.registerMessages(require('./legacy-recovery-locales.cjs'))
  const notice = document.createElement('aside'); notice.id = 'tronide-archived-recovery'
  notice.className = 'tronide-storage-status tronide-migration-names'; notice.dataset.state = 'warning'
  const details = document.createElement('details'); const summary = document.createElement('summary')
  const explanation = document.createElement('p')
  const select = document.createElement('select'); select.dataset.id = 'archivedWorkspaceStores'
  for (const store of stores) {
    const option = document.createElement('option'); option.value = store.targetStore; option.textContent = store.targetStore; select.appendChild(option)
  }
  const action = document.createElement('button'); action.type = 'button'; action.dataset.id = 'archivedWorkspaceExport'
  const result = document.createElement('p'); result.dataset.id = 'archivedWorkspaceResult'; result.setAttribute('role', 'status')
  details.append(summary, explanation, select, action, result); notice.append(details)
  let busy = false; let message = ''; let unsubscribe = () => {}
  const render = () => {
    if (!notice.isConnected) { unsubscribe(); return }
    summary.textContent = i18n.t('Previous IndexedDB workspaces — download backup')
    explanation.textContent = i18n.t('Empty storage was created. Previous databases were kept. Download their ZIP to restore through the existing workspace import. This does not replace current workspaces. ZIP files may contain private source files; keep them secure.')
    select.setAttribute('aria-label', i18n.t('Previous workspace database'))
    action.textContent = i18n.t(busy ? 'Reading or preparing recovery data…' : 'Download previous snapshot ZIP')
    action.disabled = busy; select.disabled = busy; result.textContent = i18n.t(message)
  }
  action.addEventListener('click', async () => {
    if (busy) return
    busy = true; message = ''; render()
    try {
      await download(await snapshotArchive(await recovery.inspectArchive(select.value)))
      message = 'ZIP download requested. File bytes and empty folders are preserved; backslashes in old names are encoded as %5C for portable restoration.'
    } catch (_) { message = 'Recovery failed. Previous data was kept. Check browser storage access and free disk space, then try again.' } finally { busy = false; render() }
  })
  appendStorageNotice(document, notice); unsubscribe = i18n.subscribe(render); render()
}
module.exports = { showArchivedRecoveryNotice }
