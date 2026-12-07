/* Copyright © 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'

const { registerMessages } = require('../../../remix-ui/i18n/runtime')

// Imported only by the existing lazy AI UI entry, before any component mounts.
// Language switches stay synchronous and never fetch a separate dictionary.
registerMessages({
  'zh-CN': require('./zh-CN.json'),
  'zh-TW': require('./zh-TW.json')
})
