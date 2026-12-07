'use strict'

// Startup already reports/retries the asynchronous legacy check. Keep its
// recovery implementation off the cold main bundle without blocking IDE boot.
function createLegacyRecovery (options) {
  let pending
  const load = () => {
    if (!pending) {
      pending = import(/* webpackChunkName: "workspace-legacy-recovery" */ './legacy-recovery-implementation.js')
        .then(module => module.createLegacyRecovery(options))
        .catch(error => { pending = null; throw error })
    }
    return pending
  }
  return Object.freeze(Object.fromEntries(['check', 'recover', 'dismiss', 'archives', 'inspectArchive'].map(method => [method, async (...args) => (await load())[method](...args)])))
}
module.exports = { createLegacyRecovery }
