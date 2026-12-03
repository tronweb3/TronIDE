/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { scanCatalogs } = require('./helpers/i18n-catalog-fixture.cjs')

test('QA251 #46 every authored registration participates in cross-catalog conflict checks', t => {
  const result = scanCatalogs()
  assert.deepEqual(result.unsupported, [], 'a newly non-static catalog must be reviewed, never silently skipped')
  assert.ok(result.sources.includes('apps/remix-ide/src/backup-restore-entry.js'), 'standalone ZIP catalog participates too')
  assert.deepEqual(result.conflicts, [], 'loading lazy catalogs in another order must not change a shared label')
  t.diagnostic(JSON.stringify({ files: result.files, registrations: result.registrations, translations: result.translations }))
})
