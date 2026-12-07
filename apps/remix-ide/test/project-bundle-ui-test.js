/*
 * Copyright 2026 [TronIDE]
 * Licensed under the Apache License, Version 2.0.
 */

'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const root = path.resolve(__dirname, '../../..')
const landing = fs.readFileSync(path.join(root, 'apps/remix-ide/src/app/ui/landing-page/landing-page.js'), 'utf8')
const fileManager = fs.readFileSync(path.join(root, 'apps/remix-ide/src/app/files/fileManager.js'), 'utf8')
const executionTools = fs.readFileSync(path.join(root, 'apps/remix-ide/src/app/udapp/execution-tools-ui.js'), 'utf8')

test('Home exposes complete project hand-off controls and keeps optional data inert', () => {
  assert.match(landing, /data-id="landingProjectBundleExport"/, 'complete project export is discoverable')
  assert.match(landing, /data-id="landingProjectBundleImport"/, 'complete project import is discoverable')
  assert.match(landing, /exportProjectBundle\(/, 'Home calls the complete project export API')
  assert.match(landing, /previewProjectBundle\(/, 'Home previews a complete project before import')
  assert.match(landing, /importProjectBundle\(/, 'Home imports only after preview confirmation')
  assert.match(landing, /landingProjectBundleIncludeArtifacts/, 'generated artifacts are explicitly opt-in')
  assert.match(landing, /landingProjectBundleIncludeVmSnapshot/, 'VM snapshots are explicitly opt-in')
  assert.match(landing, /landingProjectBundleIncludeRecorder/, 'Recorder data is explicitly opt-in')
  assert.match(landing, /landingProjectBundleIncludeDelivery/, 'DApp delivery index is explicitly opt-in')
  assert.match(landing, /landingProjectBundleIncludeVerification/, 'verification index is explicitly opt-in')
  assert.match(landing, /landingProjectBundleDestination/, 'import destination is explicit')
  assert.match(landing, /landingProjectBundleConflict/, 'active-workspace conflicts are explicit')
  assert.match(landing, /data-i18n-placeholder="Optional workspace name" placeholder="Optional workspace name"/, 'workspace name placeholder uses the supported attribute localization binding')
  assert.doesNotMatch(landing, /placeholder=\$\{i18nText\('Optional workspace name'\)\}/, 'a text node is not interpolated into an HTML attribute')
  assert.match(landing, /scripts are not executed and wallet\/API credentials are not included/, 'import boundary is visible')
})

test('complete project import creates a destination through the exposed workspace API', () => {
  assert.match(fileManager, /_createProjectImportWorkspace\(destination, token\)/, 'new-workspace imports use the FilePanel workspace creator')
  assert.doesNotMatch(fileManager, /call\('filePanel',\s*'workspaceExists'/, 'import does not call the unexposed workspaceExists helper')
})

test('Home surfaces interrupted workspace operations without automatic replay', () => {
  assert.match(landing, /recoveryReviewEntries\(fileManager, workspaceStatus\.workspace\)/, 'Home reads current and reviewable missing-destination recovery records')
  assert.match(landing, /landingWorkspaceRecoveryReview/, 'recovery review has an actionable entry point')
  assert.match(landing, /not replayed automatically/, 'the recovery boundary is visible')
  assert.doesNotMatch(landing, /importProjectBundle\([^\n]*recovery/, 'recovery does not silently replay a project import')
})

test('encrypted sync restore keeps conflicts blocked while importing safe additions', () => {
  assert.match(executionTools, /conflict: conflictCount \? 'skip' : 'fail'/, 'same-workspace restore skips conflicts only after preview confirmation')
  assert.match(executionTools, /Array\.isArray\(result\?\.errors\)/, 'restore surfaces structured import errors instead of a generic failure')
  assert.match(executionTools, /uiMessage\('Restored \{written\} file\(s\); skipped \{skipped\} existing file\(s\)\.', \{ written: result.written\?\.length \|\| 0, skipped \}\)/, 'restore status reports the actual restored and skipped counts')
})
