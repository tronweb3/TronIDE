/*
 * Copyright © 2026 TronIDE
 * Licensed under the Apache License, Version 2.0.
 */

'use strict'

var fs = require('fs')
var path = require('path')
var test = require('tape')

function read (relativePath) {
  return fs.readFileSync(path.join(__dirname, '..', relativePath), 'utf8')
}

test('modular QA fixes keep startup and restored-workspace feedback responsive', function (t) {
  var app = read('src/app.js')
  var terminal = read('src/app/panels/terminal.js')
  var tests = read('src/app/tabs/test-tab.js')

  t.ok(app.includes('window.requestAnimationFrame(revealApp)'), 'the themed shell reveals on the next paint')
  t.notOk(/revealApp\(\)[\s\S]{0,30},\s*1500/.test(app), 'the shell has no unconditional 1.5 second reveal delay')
  t.ok(terminal.includes('WORKSPACE_SYNC_DELAYS_MS = [0, 100, 500, 1500, 4000]'), 'Terminal retries the workspace handshake for a bounded period')
  t.ok(terminal.includes("name !== NO_WORKSPACE"), 'Terminal rejects the transient no-workspace sentinel')
  t.ok(terminal.includes('this._stopWorkspaceSync()'), 'Terminal tears down workspace retry timers')
  t.ok(terminal.includes('tabindex="0" role="log" aria-label="Terminal output"'), 'Terminal output is keyboard focusable and named')
  t.ok(tests.includes("this.testRunPhase = 'Preparing test runner…'"), 'unit-test runs disclose their preparation phase')
  t.ok(tests.includes('testRunElapsedTimer = setInterval'), 'long compiler preparation shows changing elapsed time')
  t.ok(tests.includes('data-id="testTabRunProgress"'), 'test progress has a stable runtime selector')
  t.end()
})

test('generated Solidity sample starts green instead of teaching a default failure', function (t) {
  var source = read('src/app/tabs/testTab/testTab.js')

  t.ok(source.includes('function checkNotEqual()'), 'the sample explains a passing not-equal assertion')
  t.ok(source.includes('Assert.notEqual(uint(1), uint(2), "1 should not be equal to 2")'), 'the generated assertion passes as written')
  t.notOk(source.includes('function checkFailure()'), 'the generated suite no longer fails by default')
  t.end()
})

test('Git reconciles status whenever users return to its side panel', function (t) {
  var gitPanel = read('src/app/tabs/git-panel-tab.js')

  t.ok(gitPanel.includes("this.on('sidePanel', 'focusChanged', this._onSidePanelFocusChanged)"), 'Git listens for its side-panel focus event')
  t.ok(gitPanel.includes("if (name === profile.name) this.refresh()"), 'returning to Git requests a fresh worktree snapshot')
  t.ok(gitPanel.includes("this.off('sidePanel', 'focusChanged')"), 'Git removes the focus listener when deactivated')
  t.ok(gitPanel.includes('this._refreshPromise'), 'concurrent refresh triggers share one in-flight workspace read')
  t.ok(gitPanel.includes('GIT_WORKSPACE_TIMEOUT_MESSAGE'), 'workspace identity timeouts use an actionable fallback message')
  t.ok(gitPanel.includes('data-id="gitRefreshRetry"'), 'workspace identity timeouts expose a visible retry action')
  t.end()
})

test('rejected deep links recover into the normal workspace bootstrap', function (t) {
  var filePanel = read('src/app/panels/file-panel.js')

  t.ok(filePanel.includes('if (await this.importDeepLink(params, queryParams, navigation)) return'), 'only a successful source import exits workspace initialization')
  t.ok(filePanel.includes("this._consumeDeepLink(params, queryParams, navigation, ['code', 'url', 'remaps'])"), 'a rejected import is consumed before normal startup continues')
  t.ok(filePanel.includes("error.dialogTitle || 'Unable to import source'"), 'the actionable failure is shown after workspace bootstrap settles')
  t.end()
})

test('Home, plugin manager, and editor tabs expose valid independent controls', function (t) {
  var home = read('src/app/ui/landing-page/landing-page.js')
  var pluginManager = read('src/app/components/plugin-manager-component.js')
  var tabs = read('src/app/panels/tab-proxy.js')

  t.ok(home.includes('<div class=${css.pluginCard} data-id=${dataId} onclick='), 'plugin card layout is no longer advertised as one giant button')
  t.notOk(home.includes('data-id=${dataId} role="button"'), 'plugin cards do not nest controls inside an interactive parent')
  t.ok(home.includes('<button type="button" class=${css.loadChip} data-i18n-aria-label=${actionLabel} aria-label=${actionLabel}'), 'each card has a dedicated Open button')
  t.ok(pluginManager.includes('background-color: #176644'), 'Activate uses a high-contrast green')
  t.notOk(pluginManager.includes('class="btn btn-success btn-sm"'), 'the low-contrast Bootstrap success button cannot return')
  t.ok(tabs.includes("tabList.setAttribute('role', 'toolbar')"), 'mixed Open/Close controls use toolbar semantics')
  t.ok(tabs.includes("title.setAttribute('role', 'button')"), 'each file selector remains keyboard operable')
  t.notOk(tabs.includes("tabList.setAttribute('role', 'tablist')"), 'invalid tablist semantics cannot return')
  t.end()
})

test('forms, images, and modal hosts keep accessible state and unique identifiers', function (t) {
  var verification = read('src/app/tabs/contract-verification-tab.js')
  var permissions = read('src/app/components/plugin-manager-settings.js')
  var panels = read('src/app/components/panel.js')
  var modal = fs.readFileSync(path.join(__dirname, '../../../libs/remix-ui/modal-dialog/src/lib/remix-ui-modal-dialog.tsx'), 'utf8')
  var compiler = fs.readFileSync(path.join(__dirname, '../../../libs/remix-ui/solidity-compiler/src/lib/solidity-compiler.tsx'), 'utf8')
  var aiSettings = fs.readFileSync(path.join(__dirname, '../../../libs/remix-code-reader/src/components/Chat/ChatSet/index.js'), 'utf8')
  var pluginManager = read('src/app/components/plugin-manager-component.js')

  t.ok(/data-id="contractVerificationCheckStatus"[\s\S]*disabled=\$\{[^}]*addressInvalid[^}]*\}/.test(verification), 'invalid verification addresses disable the network action')
  t.ok(permissions.includes('No permissions have been requested yet.'), 'empty permissions use clear copy')
  t.ok(/hasPermissions\s*\?\s*\{\s*label:\s*'Save'/.test(permissions), 'permission edits have an explicit Save action')
  t.ok(permissions.includes("hasPermissions ? 'Cancel' : 'Close'"), 'an empty permission dialog offers only one Close action')
  t.ok(panels.includes('id="${profile.name}-plugins"'), 'every panel host derives a unique DOM id from its profile')
  t.ok(modal.includes('const generatedId = useId()'), 'id-less React dialogs receive a stable unique id')
  t.ok(compiler.includes("id='solidityCompilerModalDialog'"), 'compiler and workspace dialogs do not share an id prefix')
  t.notOk(aiSettings.includes('readOnly={!apiKeyInputUnlocked}'), 'the API key field stays directly editable for users and automation')
  t.ok(aiSettings.includes('autoComplete="new-password"'), 'the API key field opts out of credential autofill semantics')
  t.ok(aiSettings.includes("window.addEventListener('pageshow', clearAfterRestore)"), 'BFCache/native restore is cleared on pageshow')
  t.ok(pluginManager.includes('alt="" aria-hidden="true"'), 'decorative plugin icons have explicit alternative-text semantics')
  t.end()
})
