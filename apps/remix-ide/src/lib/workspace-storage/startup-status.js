'use strict'

// Display-only subscription: switching locale must never retry storage,
// reacquire a workspace lock, or restart migration.
function createStartupStatus (document, i18n) {
  let currentMessage = 'Loading TRON IDE…'
  let failed = false
  let unsubscribe = () => {}
  const render = () => {
    const splash = document.getElementById('tronide-initial-splash')
    if (!splash) { unsubscribe(); return }
    splash.setAttribute('aria-label', i18n.t('Loading TRON IDE'))
    splash.classList.toggle('tronide-splash-error', failed)
    const status = document.getElementById('tronide-initial-status')
    if (status) status.textContent = i18n.t(currentMessage)
    const retry = splash.querySelector('[data-id="workspaceStorageRetry"]')
    if (retry) retry.textContent = i18n.t('Retry')
  }
  unsubscribe = i18n.subscribe(render)
  return {
    render,
    set (message, isError = false) { currentMessage = message; failed = isError; render() },
    dispose () { unsubscribe() }
  }
}

module.exports = { createStartupStatus }
