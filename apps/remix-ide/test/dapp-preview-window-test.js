/*
 * Copyright 2026 [TronIDE]
 * Licensed under the Apache License, Version 2.0.
 */

'use strict'

var test = require('tape')
var openDappPreviewWindow = require('../src/app/udapp/dapp-preview-window').openDappPreviewWindow

test('DApp preview opens synchronously, drops opener, then navigates when project data is ready', async function (t) {
  var events = []
  var resolveProject
  var navigatedTo = null
  var revoked = null
  var timer = null
  var cleared = false
  var popup = {
    opener: {},
    sessionStorage: { clear: function () { cleared = true } },
    closed: false,
    location: { replace: function (url) { navigatedTo = url; events.push('navigate') } },
    close: function () { this.closed = true }
  }
  var windowObject = {
    open: function (url, target, features) {
      events.push(['open', url, target, features])
      return popup
    },
    Blob: function (parts, options) { this.parts = parts; this.options = options },
    URL: {
      createObjectURL: function (blob) {
        t.ok(blob.parts[0].includes('sandbox="allow-scripts"'), 'the trusted shell enforces an opaque-origin sandbox')
        t.ok(blob.parts[0].includes('srcdoc="&lt;h1&gt;Isolated&lt;/h1&gt;"'), 'workspace HTML is only escaped iframe content')
        t.ok(blob.parts[0].includes("connect-src 'none'"), 'preview content cannot make network requests')
        t.equal(blob.options.type, 'text/html', 'the preview Blob is declared as HTML')
        events.push('create-url')
        return 'blob:https://test.invalid/preview'
      },
      revokeObjectURL: function (url) { revoked = url }
    },
    setTimeout: function (callback, delay) { timer = { callback: callback, delay: delay } }
  }

  var opening = openDappPreviewWindow(windowObject, function () {
    events.push('load-project')
    return new Promise(function (resolve) { resolveProject = resolve })
  })

  t.deepEqual(events, [
    ['open', 'about:blank', '_blank', undefined],
    'load-project'
  ], 'the popup is opened during the click before asynchronous project loading')
  t.equal(popup.opener, null, 'the same-origin blank tab is detached immediately')
  t.equal(cleared, true, 'the new tab does not retain the copied GitHub session')
  resolveProject({ files: { 'preview.html': '<h1>Isolated</h1>' } })
  var result = await opening

  t.deepEqual(result, { opened: true }, 'a successfully navigated preview is reported as open')
  t.equal(navigatedTo, 'blob:https://test.invalid/preview', 'the popup navigates to the generated preview')
  t.equal(timer.delay, 60000, 'the Blob URL remains available while the preview loads')
  timer.callback()
  t.equal(revoked, navigatedTo, 'the temporary Blob URL is eventually released')
  t.end()
})

test('DApp preview cannot break out of the trusted wrapper through HTML attributes', function (t) {
  var shell = require('../src/app/udapp/dapp-preview-window').isolatedPreviewShell('" onload="alert(1)"><script>parent.localStorage.clear()</script>')
  t.equal((shell.match(/<iframe /g) || []).length, 1, 'only the host-created iframe appears in the wrapper')
  t.equal((shell.match(/<script>/g) || []).length, 0, 'workspace scripts are not executable in the top-level document')
  t.ok(shell.includes('&quot; onload=&quot;'), 'attribute delimiters are escaped')
  t.end()
})

test('DApp preview reports a genuinely blocked popup without reading project files', async function (t) {
  var loaded = false
  var windowObject = { open: function () { return null } }
  var result = await openDappPreviewWindow(windowObject, function () { loaded = true })

  t.deepEqual(result, { opened: false }, 'a null window handle means the popup was blocked')
  t.equal(loaded, false, 'project file reads are skipped when the browser blocks the popup')
  t.end()
})
