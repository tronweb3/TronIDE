'use strict'

function appendStorageNotice (document, notice) {
  let stack = document.getElementById('tronide-storage-recovery-notices')
  if (!stack) {
    stack = document.createElement('div')
    stack.id = 'tronide-storage-recovery-notices'
    document.body.appendChild(stack)
  }
  stack.appendChild(notice)
}

function showMigrationNameNotice (document, i18n, renamedPaths = []) {
  if (!renamedPaths.length || document.getElementById('tronide-migration-names')) return () => {}
  const notice = document.createElement('aside')
  notice.id = 'tronide-migration-names'
  notice.className = 'tronide-storage-status tronide-migration-names'
  notice.dataset.state = 'warning'
  notice.setAttribute('role', 'status')
  const details = document.createElement('details')
  const summary = document.createElement('summary')
  const explanation = document.createElement('p')
  const paths = document.createElement('pre')
  paths.dataset.id = 'workspaceMigrationRenamedPaths'
  paths.textContent = renamedPaths.map(({ from, to }) => `${from} → ${to}`).join('\n')
  details.append(summary, explanation, paths)
  const close = document.createElement('button')
  close.type = 'button'
  close.dataset.id = 'workspaceMigrationNamesClose'
  notice.append(details, close)
  const render = () => {
    summary.textContent = i18n.t('Legacy file names were adjusted during migration. Review changed paths.')
    explanation.textContent = i18n.t('Original browser files are unchanged. Copied file contents were preserved; update import paths or Git references if needed. This report is shown again after reload.')
    close.textContent = i18n.t('Close')
  }
  render()
  const unsubscribe = i18n.subscribe(render)
  const dismiss = () => { unsubscribe(); notice.remove() }
  close.addEventListener('click', dismiss)
  appendStorageNotice(document, notice)
  return dismiss
}

module.exports = { showMigrationNameNotice, appendStorageNotice }
