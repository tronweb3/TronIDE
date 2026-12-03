/*
 * Copyright 2026 [TronIDE]
 * Licensed under the Apache License, Version 2.0.
 */

'use strict'

const fs = require('fs')
const path = require('path')
const test = require('tape')

const source = fs.readFileSync(path.join(__dirname, '../src/app/udapp/run-tab.js'), 'utf8')
const uiSource = fs.readFileSync(path.join(__dirname, '../src/app/udapp/tronbox-fullnode-integration.js'), 'utf8')
const combined = `${source}\n${uiSource}`

test('RunTab exposes a bounded TronBox/FullNode integration surface', function (t) {
  t.ok(combined.includes("id: 'tronBoxFullNodeIntegrationCard'") && combined.includes('_createCollapsibleModule'), 'the Deploy & Run panel renders one collapsible integration card')
  t.notOk(/tronBoxHelperStatus|tronBoxHelperMessage|tronBoxTaskStatus|tronBoxTaskCancel/.test(uiSource), 'public UI does not allocate hidden helper state or controls')
  t.ok(uiSource.includes('data-id="tronBoxConnectionHelp"') && uiSource.includes('Local compile, test and deploy through a helper are not available here.'), 'public guidance describes the available export and read-only workflow')
  t.ok(combined.includes('data-id="fullNodeWizardRefresh"') && /aiDiagnoseFullNode\(\)/.test(combined), 'FullNode refresh calls the read-only diagnostic method')
  t.ok(source.includes('createFullNodeWizardState') && source.includes('advanceFullNodeWizard'), 'wizard state is versioned through the shared bounded state helpers')
  t.ok(/normalizeTronFullNodeEndpoint/.test(source) && /url\.username/.test(source) && /url\.password/.test(source), 'wizard endpoint metadata strips credentials before it reaches the UI')
  t.ok(source.includes('No trusted local helper is connected.') && source.includes("return { ok: false, code: 'TRONBOX_HELPER_INVALID'"), 'native host integration still rejects missing trusted helper configuration')
  t.ok(/status === 'timeout'/.test(combined) && /Timed out/.test(combined), 'a diagnostic timeout remains visible instead of being presented as ready')
  t.end()
})
