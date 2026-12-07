/*
 * Copyright © 2026 TronIDE
 * Licensed under the Apache License, Version 2.0.
 */

'use strict'

var fs = require('fs')
var path = require('path')
var test = require('tape')

var root = path.resolve(__dirname, '../../..')
var isTopLevelWindow = require('../src/lib/frame-guard').isTopLevelWindow

function read (relativePath) {
  return fs.readFileSync(path.join(root, relativePath), 'utf8')
}

test('top-level runtime detection fails closed', function (t) {
  var topLevel = {}
  topLevel.self = topLevel
  topLevel.top = topLevel
  var framed = { self: {} }
  framed.top = {}
  var inaccessible = { self: {} }
  Object.defineProperty(inaccessible, 'top', { get: function () { throw new Error('blocked') } })

  t.equal(isTopLevelWindow(topLevel), true, 'a true top-level browsing context may initialize')
  t.equal(isTopLevelWindow(framed), false, 'an embedded browsing context cannot initialize')
  t.equal(isTopLevelWindow(inaccessible), false, 'an inaccessible parent fails closed')
  t.equal(isTopLevelWindow(null), false, 'a missing window fails closed')
  t.end()
})

test('static entry documents hide before attempting to escape a frame', function (t) {
  ;['apps/remix-ide/src/index.html', 'apps/remix-ide/src/release-notes.html'].forEach(function (relativePath) {
    var html = read(relativePath)
    var styleIndex = html.indexOf('id="tronide-frame-guard"')
    var scriptIndex = html.indexOf('data-id="tronideFrameGuard"')
    var firstExternalScript = html.search(/<script\s+src=/)

    t.ok(styleIndex !== -1 && /html \{ display: none !important; \}/.test(html), relativePath + ' starts hidden')
    t.ok(scriptIndex > styleIndex, relativePath + ' evaluates its frame state after applying the hidden style')
    t.ok(firstExternalScript === -1 || scriptIndex < firstExternalScript, relativePath + ' runs the guard before application bundles')
    t.ok(html.includes('window.self === window.top'), relativePath + ' reveals only a top-level document')
    t.ok(html.includes("window.top.location.replace(window.self.location.href)"), relativePath + ' attempts a safe top-level escape')
    t.ok(html.includes('window.stop()'), relativePath + ' stops parsing when it remains embedded')
    t.ok(html.includes("guard.parentNode.removeChild(guard)"), relativePath + ' removes the hidden style only after validation')
  })
  t.end()
})

test('bundled entries do not initialize application services inside a frame', function (t) {
  var main = read('apps/remix-ide/src/main.js')
  var release = read('apps/remix-ide/src/release-notes-entry.js')

  t.ok(/if \(isTopLevelWindow\(window\)\) \{[\s\S]*installExtensionErrorSuppressor\(window\)[\s\S]*window\.onload = startWorkbench[\s\S]*\}/.test(main), 'workbench startup is inside the runtime top-level gate')
  t.ok(/if \(isTopLevelWindow\(window\)\) \{[\s\S]*installExtensionErrorSuppressor\(window\)[\s\S]*renderReleaseNotes[\s\S]*\}/.test(release), 'Release Notes rendering is inside the runtime top-level gate')
  t.notOk(fs.existsSync(path.join(root, 'apps/remix-ide/src/webpack.index.html')), 'unused duplicate HTML entrypoint is removed')
  t.end()
})
