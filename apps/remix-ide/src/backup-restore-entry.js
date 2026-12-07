/* Copyright © 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
const { t, subscribe, registerMessages } = require('../../../libs/remix-ui/i18n/runtime')
registerMessages(require('./assets/plugins/restorebackupzip/locales.json'))
window.TronIDERestoreI18n = { t, subscribe }
const update = () => {
  document.querySelectorAll('[data-i18n]').forEach(node => { node.textContent = t(node.dataset.i18n) })
}
subscribe(update)
update()
