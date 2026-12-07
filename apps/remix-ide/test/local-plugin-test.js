/*
 * Original work Copyright © 2018-2021 Remix Team
 * Licensed under the MIT License.
 *
 * Modifications Copyright © 2022 TronIDE
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

'use strict'

var test = require('tape')
var LocalPlugin = require('../src/app/components/local-plugin')

test('LocalPlugin.assertSafePluginUrl accepts localhost and rejects unsafe URLs', function (t) {
  t.plan(10)

  t.equal(LocalPlugin.assertSafePluginUrl('http://localhost:3000').ok, true)
  t.equal(LocalPlugin.assertSafePluginUrl('https://127.0.0.1:8443').ok, true)
  t.throws(function () { LocalPlugin.assertSafePluginUrl('file:///tmp/plugin.html') }, /http\(s\)/)
  t.throws(function () { LocalPlugin.assertSafePluginUrl('https://evil.test/plugin') }, /Remote plugin URLs are disabled/)
  t.equal(LocalPlugin.assertSafePluginUrl('ws://localhost:3000', 'ws').ok, true)
  t.throws(function () { LocalPlugin.assertSafePluginUrl('wss://[::1]:8443', 'ws') }, /IPv6.*not supported/)
  t.equal(LocalPlugin.assertSafePluginUrl('wss://127.0.0.1:8443', 'ws').ok, true)
  t.throws(function () { LocalPlugin.assertSafePluginUrl('http://localhost:3000', 'ws') }, /ws\(s\)/)
  t.throws(function () { LocalPlugin.assertSafePluginUrl('wss://evil.test/plugin', 'ws') }, /Remote WebSocket plugin URLs are disabled/)
  t.throws(function () { LocalPlugin.assertSafePluginUrl('http://localhost:3000', ['ws']) }, /connection type/)
})

test('LocalPlugin permission identity changes with executable connection details', function (t) {
  var base = { name: 'demo', url: 'http://localhost:3000/', version: '1.0.0', type: 'iframe' }
  var fingerprint = LocalPlugin.profileHash(base)

  t.equal(LocalPlugin.profileHash({ ...base }), fingerprint, 'the same normalized profile has a stable identity')
  t.notEqual(LocalPlugin.profileHash({ ...base, url: 'http://localhost:4000/' }), fingerprint, 'changing URL invalidates remembered grants')
  t.notEqual(LocalPlugin.profileHash({ ...base, version: '2.0.0' }), fingerprint, 'changing version invalidates remembered grants')
  t.notEqual(LocalPlugin.profileHash({ ...base, type: 'ws' }), fingerprint, 'changing transport invalidates remembered grants')
  t.end()
})

test('HTTPS pages reject HTTP iframe input without rewriting it or blocking local WebSockets', function (t) {
  var previous = global.window
  global.window = { location: { protocol: 'https:' } }
  try {
    t.throws(() => LocalPlugin.assertSafePluginUrl('http://127.0.0.1:8000/plugin'), /HTTPS local plugin URL/)
    t.equal(LocalPlugin.assertSafePluginUrl('https://127.0.0.1:8000/plugin').normalizedUrl, 'https://127.0.0.1:8000/plugin')
    t.equal(LocalPlugin.assertSafePluginUrl('ws://127.0.0.1:65520', 'ws').ok, true)
    global.window.location.protocol = 'http:'
    t.equal(LocalPlugin.assertSafePluginUrl('http://127.0.0.1:8000/plugin').normalizedUrl, 'http://127.0.0.1:8000/plugin')
  } finally { global.window = previous }
  t.end()
})
