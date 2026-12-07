'use strict'

// Keep the editable catalogs separate. The browser build packs their shared
// English keys once; Node consumers retain the same two plain dictionaries.
module.exports = {
  'zh-CN': require('./locales/zh-CN.json'),
  'zh-TW': require('./locales/zh-TW.json')
}
