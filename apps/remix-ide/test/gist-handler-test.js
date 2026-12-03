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

require('@babel/register')({ cache: false, babelrc: false, configFile: false, plugins: ['@babel/plugin-transform-modules-commonjs'], ignore: [/node_modules/], extensions: ['.js'] })

var test = require('tape')
process.env.TRONIDE_GITHUB_BFF_ORIGIN = 'https://tronide-github-bff.test'
var GistHandler = require('../src/lib/gist-handler')
var githubAuth = require('../src/lib/github-auth')

test('GistHandler.handleLoad accepts direct gist ids', function (t) {
  t.plan(2)

  var handler = new GistHandler({})
  var calledWith = null
  var loading = handler.handleLoad({ gist: 'abcdef1234567890abcd' }, function (gistId) {
    calledWith = gistId
  })

  t.equal(loading, true)
  t.equal(calledWith, 'abcdef1234567890abcd')
})

test('GistHandler.handleLoad extracts ids from prompted urls', function (t) {
  t.plan(2)

  var modal = {
    prompt: function (_title, _text, _value, ok) {
      ok('https://gist.github.com/tron/abcdef1234567890abcd')
    },
    alert: function () {}
  }
  var handler = new GistHandler(modal)
  var calledWith = null
  var loading = handler.handleLoad({ gist: '' }, function (gistId) {
    calledWith = gistId
  })

  t.equal(loading, true)
  t.equal(calledWith, 'abcdef1234567890abcd')
})

test('GistHandler.handleLoad rejects an id-shaped substring in a URL parameter', function (t) {
  t.plan(2)

  var handler = new GistHandler({})
  var called = false
  var loading = handler.handleLoad({ gist: 'attacker-abcdef1234567890abcd-suffix' }, function () {
    called = true
  })

  t.equal(loading, false, 'invalid parameter is not treated as a gist load')
  t.equal(called, false, 'invalid parameter never reaches the fetch callback')
})

test('GistHandler.handleLoad redacts github token-like values before id extraction', function (t) {
  t.plan(2)

  var alertMessage = null
  var modal = {
    prompt: function (_title, _text, _value, ok) {
      ok('https://gist.github.com/?token=ghp_abcdefghijklmnopqrstuvwxyz')
    },
    alert: function (_title, message) {
      alertMessage = message
    }
  }
  var handler = new GistHandler(modal)
  var called = false
  var loading = handler.handleLoad({ gist: '' }, function () {
    called = true
  })

  t.equal(loading, true)
  t.equal(called || alertMessage === 'Error while loading gist. Please provide a valid Gist ID or URL.', true)
})

// Regression for "gist file shows in the tree but opens empty": loadFromGist must
// write a file's inline content, backfill a truncated file from its raw_url, and
// skip (with an alert) a file whose content cannot be recovered — never writing a
// blank file. fetch + fileManager are stubbed so this is deterministic.
test('GistHandler.loadFromGist writes content, backfills truncated files, and skips unrecoverable ones', function (t) {
  t.plan(6)
  var GID = 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6'
  var INLINE = 'contract Inline { uint256 a = 1; }'
  var BIG = 'contract Big { uint256 b = 2; }'
  var boundContext = { workspace: 'gist-sample', generation: 7 }
  var contextCaptured = false
  global.window = {
    fetch: function (url) {
      var u = String(url)
      if (u.indexOf('api.github.com/gists/') !== -1) {
        t.equal(contextCaptured, true, 'workspace context captured before the gist request starts')
        var payload = JSON.stringify({
          id: GID,
          files: {
            'Inline.sol': { truncated: false, content: INLINE, raw_url: 'https://gist.githubusercontent.com/raw/' + GID + '/Inline.sol' },
            'Big.sol': { truncated: true, content: '', raw_url: 'https://gist.githubusercontent.com/raw/' + GID + '/Big.sol' },
            'Lost.sol': { truncated: true, content: '', raw_url: 'https://gist.githubusercontent.com/raw/' + GID + '/Lost.sol' }
          }
        })
        return Promise.resolve({ ok: true, status: 200, text: function () { return Promise.resolve(payload) } })
      }
      if (u.indexOf('/Big.sol') !== -1) return Promise.resolve({ ok: true, status: 200, text: function () { return Promise.resolve(BIG) } })
      return Promise.resolve({ ok: false, status: 403, text: function () { return Promise.resolve('rate limited') } }) // Lost.sol raw fails
    }
  }
  var alertMsg = null
  var handler = new GistHandler({ prompt: function () {}, alert: function (_title, m) { alertMsg = m } })
  var fileManager = {
    captureWorkspaceMutationContext: function () {
      contextCaptured = true
      return boundContext
    },
    getProvider: function () { return { lastLoadedGistId: null } },
    setBatchFiles: function (obj, _ws, _override, cb, mutationContext) {
      var keyOf = function (name) { return Object.keys(obj).filter(function (k) { return k.indexOf('/' + name) !== -1 })[0] }
      var inlineKey = keyOf('Inline.sol')
      var bigKey = keyOf('Big.sol')
      t.equal(mutationContext, boundContext, 'the pre-fetch workspace context reaches the batch write')
      t.equal(inlineKey && obj[inlineKey].content, INLINE, 'inline file written with its content')
      t.equal(bigKey && obj[bigKey].content, BIG, 'truncated Big.sol backfilled from raw_url')
      t.equal(keyOf('Lost.sol'), undefined, 'unrecoverable Lost.sol is NOT written (no blank file)')
      t.equal(/Lost\.sol/.test(require('../../../libs/remix-ui/i18n/messages').englishMessage(alertMsg)), true, 'an alert names the file that could not be loaded')
      delete global.window
      if (cb) cb()
    }
  }
  handler.loadFromGist({ gist: GID }, fileManager)
})

// Regression for "local compiles but gist read fails with a version-skew error"
// (e.g. Declaration "Arrays" not found): a gist that baked in the resolved dependency
// cache (.deps/npm/...) must NOT have those files written into the workspace — they
// would shadow the import resolver's fresh fetch. The real contract is still written;
// no raw fetch is even attempted for the skipped deps (and they don't show as unresolved).
test('GistHandler.loadFromGist strips .deps/ files baked into a gist', function (t) {
  t.plan(4)
  var GID = 'c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8'
  var SRC = 'contract GameItems {}'
  var rawFetched = []
  global.window = {
    fetch: function (url) {
      var u = String(url)
      if (u.indexOf('api.github.com/gists/') !== -1) {
        var payload = JSON.stringify({
          id: GID,
          files: {
            // gist keys are flattened with '...' (loadFromGist turns them back into '/').
            'TRC1155_self.sol': { truncated: false, content: SRC },
            '.deps...npm...@openzeppelin...contracts...utils...Arrays.sol': { truncated: true, content: '', raw_url: 'https://gist.githubusercontent.com/raw/' + GID + '/Arrays.sol' },
            '.deps...npm...@openzeppelin...contracts...token...ERC1155...ERC1155.sol': { truncated: false, content: 'stale' }
          }
        })
        return Promise.resolve({ ok: true, status: 200, text: function () { return Promise.resolve(payload) } })
      }
      rawFetched.push(u)
      return Promise.resolve({ ok: true, status: 200, text: function () { return Promise.resolve('should not be fetched') } })
    }
  }
  var alertMsg = null
  var handler = new GistHandler({ prompt: function () {}, alert: function (_title, m) { alertMsg = m } })
  var fileManager = {
    captureWorkspaceMutationContext: function () { return { workspace: 'gist-sample', generation: 1 } },
    getProvider: function () { return { lastLoadedGistId: null } },
    setBatchFiles: function (obj, _ws, _override, cb) {
      var keys = Object.keys(obj)
      t.equal(keys.filter(function (k) { return k.indexOf('TRC1155_self.sol') !== -1 }).length, 1, 'the real contract is written')
      t.equal(keys.filter(function (k) { return k.indexOf('.deps/') !== -1 }).length, 0, 'no .deps/ files written into the workspace')
      t.equal(rawFetched.length, 0, 'no raw fetch attempted for skipped .deps files')
      t.equal(alertMsg, null, 'skipped deps do not trigger an "unresolved" alert')
      delete global.window
      if (cb) cb()
    }
  }
  handler.loadFromGist({ gist: GID }, fileManager)
})

// Regression for "all raw gist files fail with a CORS error even when connected":
// gist.githubusercontent.com only allows CORS-simple GETs, so the raw_url backfill must NOT
// send the BFF session header (that forces an unanswered preflight). Authenticated gist metadata
// goes through the BFF, while the raw request remains header-less.
test('GistHandler.loadFromGist does not send Authorization on raw_url fetches (CORS-simple)', function (t) {
  t.plan(3)
  var GID = 'b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7'
  var BIG = 'contract Big { uint256 b = 2; }'

  githubAuth.setSession('opaque_test_session', 'tron-user')

  var apiSession = 'MISSING'
  var rawAuth = 'MISSING'
  global.window = {
    fetch: function (url, opts) {
      var u = String(url)
      var headers = (opts && opts.headers) || {}
      var readHeader = function (name) {
        return headers && typeof headers.get === 'function' ? headers.get(name) : headers[name]
      }
      if (u.indexOf('tronide-github-bff.test/api/gists/') !== -1) {
        apiSession = readHeader('X-TronIDE-Session')
        var payload = JSON.stringify({
          id: GID,
          files: { 'Big.sol': { truncated: true, content: '', raw_url: 'https://gist.githubusercontent.com/raw/' + GID + '/Big.sol' } }
        })
        return Promise.resolve({ ok: true, status: 200, text: function () { return Promise.resolve(payload) } })
      }
      rawAuth = readHeader('Authorization')
      return Promise.resolve({ ok: true, status: 200, text: function () { return Promise.resolve(BIG) } })
    }
  }
  var handler = new GistHandler({ prompt: function () {}, alert: function () {} })
  var fileManager = {
    captureWorkspaceMutationContext: function () { return { workspace: 'gist-sample', generation: 1 } },
    getProvider: function () { return { lastLoadedGistId: null } },
    setBatchFiles: function (_obj, _ws, _override, cb) {
      t.equal(apiSession, 'opaque_test_session', 'BFF gist request carries only the opaque session')
      t.equal(rawAuth, undefined, 'raw_url request sends NO Authorization header (stays CORS-simple)')
      t.equal(_obj && Object.keys(_obj).length, 1, 'truncated file still backfilled from raw_url')
      delete global.window
      githubAuth.clearSession()
      if (cb) cb()
    }
  }
  handler.loadFromGist({ gist: GID }, fileManager)
})

test('QA233 cancelling a Gist import does not mark it loaded and permits a real retry', function (t) {
  t.plan(4)
  t.timeoutAfter(3000)
  githubAuth.clearSession()
  const previousWindow = global.window
  const gist = 'c'.repeat(32)
  const provider = { lastLoadedGistId: 'previous-gist' }
  let attempts = 0
  global.window = { fetch: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ id: gist, files: { 'A.sol': { content: 'contract A {}' } } }) }) }
  const handler = new GistHandler({ prompt () {}, alert (_title, message) { t.fail(String(message)) } })
  const manager = {
    captureWorkspaceMutationContext: () => ({ workspace: 'fixture', generation: 1 }),
    getProvider: () => provider,
    setBatchFiles (files, target, override, callback) {
      attempts++
      t.equal(target, 'workspace', 'the real workspace import branch is used')
      callback(null, attempts > 1)
      if (attempts === 1) {
        t.equal(provider.lastLoadedGistId, 'previous-gist', 'Cancel leaves the loaded identity unchanged')
        handler.loadFromGist({ gist }, manager)
      } else {
        t.equal(provider.lastLoadedGistId, gist, 'a later accepted import records the Gist identity')
        global.window = previousWindow
      }
    }
  }
  handler.loadFromGist({ gist }, manager)
})

for (const [status, code, expected] of [
  [503, 'github_control_overloaded', /temporarily busy.*7 seconds/],
  [429, 'rate_limited', /limit reached.*7 seconds/],
  [403, 'github_api_operation_not_allowed', /not supported.*Git panel/]
]) {
  test('QA251 actual Gist import retains typed ' + status + ' feedback and permits a fresh retry', async function (t) {
    t.timeoutAfter(3000)
    const previousWindow = global.window
    const gist = 'e'.repeat(32); const alerts = []; let requests = 0; let writes = 0; let recover = false
    githubAuth.clearSession()
    global.window = {
      fetch: async () => {
        requests++
        return recover ? Response.json({ files: { 'A.sol': { content: 'contract A {}' } } }) : Response.json({ error: code }, { status, headers: { 'Retry-After': '7' } })
      }
    }
    const handler = new GistHandler({ alert: (_title, message) => alerts.push(message) })
    const manager = {
      captureWorkspaceMutationContext: () => ({ workspace: 'qa251', generation: 1 }),
      getProvider: () => ({}),
      setBatchFiles (files, _provider, _override, callback) {
        writes++
        t.equal(files['/gist-' + gist + '/A.sol'].content, 'contract A {}')
        callback(null, true)
      }
    }
    try {
      handler.loadFromGist({ gist }, manager); await handler.pendingLoad
      t.equal(alerts.length, 1)
      t.ok(expected.test(require('../../../libs/remix-ui/i18n/messages').englishMessage(alerts[0])), 'authored guidance preserves the specific cause and retry interval')
      t.equal(requests, 1, 'the failed read is not silently replayed')
      t.equal(writes, 0, 'a failed Gist response cannot write files')
      recover = true
      handler.loadFromGist({ gist }, manager); await handler.pendingLoad
      t.equal(requests, 2); t.equal(writes, 1); t.equal(alerts.length, 1)
    } catch (error) { t.error(error) } finally { global.window = previousWindow; t.end() }
  })
}

for (const mode of ['expired-public', 'valid-denied', 'reconnected']) test('QA207 real Gist/BFF read path: ' + mode, function (t) {
  t.timeoutAfter(3000)
  const previousWindow = global.window
  const calls = []
  const gist = 'd'.repeat(32)
  const finish = () => { githubAuth.clearSession(); global.window = previousWindow; t.end() }
  githubAuth.setSession('synthetic-expired', 'fixture')
  global.window = {
    fetch: async (url, options) => {
      calls.push({ url, options })
      if (url.includes('tronide-github-bff.test')) {
        if (mode === 'reconnected') githubAuth.setSession('synthetic-replacement', 'other')
        return Response.json({ error: mode === 'valid-denied' ? 'forbidden' : 'invalid_session' }, { status: mode === 'valid-denied' ? 403 : 401 })
      }
      return Response.json({ files: { 'Public.sol': { content: 'contract Public {}' } } })
    }
  }
  const handler = new GistHandler({ prompt () {}, alert (_title, message) {
    t.notEqual(mode, 'expired-public', 'public expiry recovers in one user action: ' + message)
    t.equal(calls.length, 1, 'denial or replacement never sends an anonymous request')
    t.equal(githubAuth.getSession(), mode === 'reconnected' ? 'synthetic-replacement' : 'synthetic-expired')
    finish()
  } })
  handler.loadFromGist({ gist }, {
    captureWorkspaceMutationContext: () => ({ workspace: 'qa207', generation: 1 }),
    getProvider: () => ({}),
    setBatchFiles (files, _provider, _override, callback) {
      t.equal(mode, 'expired-public')
      t.equal(calls.length, 2, 'one BFF GET and exactly one anonymous GET')
      t.ok(calls[1].url.startsWith('https://api.github.com/gists/'))
      t.deepEqual(calls[1].options.headers, { Accept: 'application/vnd.github+json' })
      t.equal(githubAuth.getSession(), '')
      t.equal(files['/gist-' + gist + '/Public.sol'].content, 'contract Public {}')
      callback(null, true); finish()
    }
  })
})
