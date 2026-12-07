/* Copyright © 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'

// Workbench compatibility entry. Adapters and standalone pages import runtime
// instead, so using translation never implicitly downloads these catalogs.
const runtime = require('./runtime')
const catalogs = require('./workbench-catalogs.cjs')
runtime.registerMessages(catalogs)

module.exports = {
  ...runtime,
  createI18n: environment => runtime.createI18n(environment, catalogs)
}
