'use strict'

function showStartupNotices (document, i18n, service, reload, load = () => import(/* webpackChunkName: "workspace-startup-notices" */ './startup-notices.js')) {
  if (!service.legacyRecovery && !service.renamedPaths?.length) return Promise.resolve()
  let busy = false; let failed = false
  const notice = document.createElement('div')
  notice.className = 'tronide-storage-status'; notice.dataset.state = 'warning'; notice.dataset.id = 'startupNoticesUnavailable'; notice.setAttribute('role', 'status')
  const message = document.createElement('span'); const retry = document.createElement('button'); retry.type = 'button'
  notice.append(message, retry); document.body.appendChild(notice)
  const render = () => {
    notice.setAttribute('role', failed ? 'alert' : 'status')
    message.textContent = i18n.t(failed
      ? 'Could not check previous workspace changes. Retry before relying on the current workspace.'
      : 'Checking previous workspace changes. Wait before relying on the current workspace.')
    retry.textContent = i18n.t('Retry'); retry.hidden = !failed; retry.disabled = busy
  }
  const unsubscribe = i18n.subscribe(render)
  async function run () {
    if (busy) return
    busy = true; failed = false; render()
    try {
      let legacyRecovery = service.legacyRecovery
      if (legacyRecovery) {
        try {
          const preview = await legacyRecovery.check()
          if ((!preview.changed || preview.dismissed) && !preview.archives?.length) legacyRecovery = null
        } catch (_) { /* Load the full notice so the check failure remains actionable. */ }
      }
      if (legacyRecovery || service.renamedPaths?.length) {
        const module = await load()
        await module.showStartupNotices(document, i18n, { ...service, legacyRecovery }, reload)
      }
      unsubscribe(); notice.remove()
    } catch (error) {
      failed = true
    } finally { busy = false; render() }
  }
  retry.addEventListener('click', () => { run() })
  return run()
}
module.exports = { showStartupNotices }
