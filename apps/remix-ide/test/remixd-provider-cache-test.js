/* Regression coverage for the remixd provider's path-keyed cache. */

'use strict'

var Module = require('module')
var test = require('tape')

function loadProvider () {
  var originalLoad = Module._load
  function FileProvider (name) {
    this.type = name
    this.event = { emit: function () {} }
  }
  FileProvider.prototype.removePrefix = function (path) {
    var unprefixed = path.indexOf(this.type) === 0 ? path.replace(this.type, '') : path
    if (unprefixed[0] === '/') return unprefixed.substring(1)
    return unprefixed === '' ? '/' : unprefixed
  }
  Module._load = function (request, parent, isMain) {
    if (request === './fileProvider') return FileProvider
    return originalLoad.call(this, request, parent, isMain)
  }
  var babelRegister = require('@babel/register')
  babelRegister({ extensions: ['.js'], cache: false })
  var modulePath = require.resolve('../src/app/files/remixDProvider')
  delete require.cache[modulePath]
  try {
    return require(modulePath)
  } finally {
    Module._load = originalLoad
    babelRegister.revert()
  }
}

test('RemixDProvider uses canonical cache keys and registers events once', async function (t) {
  var Provider = loadProvider()
  var registrations = []
  var manager = {
    on: function (plugin, event) { registrations.push(plugin + ':' + event) },
    call: function (plugin, method) {
      if (method === 'get') return Promise.resolve({ content: 'cached', readonly: true })
      if (method === 'folderIsReadOnly') return Promise.resolve(false)
      return Promise.resolve(true)
    }
  }
  var provider = new Provider(manager)
  provider._isReady = true
  await new Promise(function (resolve) { provider.get('localhost/contracts/A.sol', function () { resolve() }) })
  t.equal(provider.filesContent['localhost/contracts/A.sol'], 'cached', 'get stores content under the caller-visible path')
  await provider.remove('localhost/contracts/A.sol')
  t.equal(Object.prototype.hasOwnProperty.call(provider.filesContent, 'localhost/contracts/A.sol'), false, 'remove clears the same canonical cache key')

  provider.filesContent['localhost/contracts/Old.sol'] = 'old'
  provider._readOnlyFiles['localhost/contracts/Old.sol'] = 1
  await provider.rename('localhost/contracts/Old.sol', 'localhost/contracts/New.sol', false)
  t.equal(provider.filesContent['localhost/contracts/New.sol'], 'old', 'rename moves cached content to the new visible path')
  t.equal(provider._readOnlyFiles['localhost/contracts/New.sol'], 1, 'rename moves read-only metadata with the content')
  t.equal(Object.prototype.hasOwnProperty.call(provider.filesContent, 'localhost/contracts/Old.sol'), false, 'rename removes the old cache key')

  provider._isReady = false
  await new Promise(function (resolve, reject) {
    provider.init(function (error) { if (error) reject(error); else resolve() })
  })
  var firstRegistrationCount = registrations.length
  provider.close(function () {})
  await new Promise(function (resolve, reject) {
    provider.init(function (error) { if (error) reject(error); else resolve() })
  })
  t.equal(registrations.length, firstRegistrationCount, 'reconnects do not duplicate remixd listeners')
  t.end()
})

test('Review blocks direct local writes and invalidates old formatting contexts', async function (t) {
  var Provider = loadProvider()
  var calls = []
  var provider = new Provider({ on: () => {}, call: async (_, method) => { calls.push(method); return method === 'getMutationContext' ? 'fixture-token' : true } })
  provider._isReady = true
  var context = await provider.captureFormatContext()
  provider.setWorkspaceReviewMode(true)
  calls.length = 0
  for (const action of [() => provider.set('localhost/A.sol', 'x'), () => provider.createDir('localhost/new'), () => provider.remove('localhost/A.sol'), () => provider.rename('localhost/A.sol', 'localhost/B.sol', false)]) {
    try { await action(); t.fail('Review write must reject') } catch (error) { t.equal(error.code, 'REVIEW_MODE', 'direct provider mutation rejects explicitly') }
  }
  t.equal(calls.length, 0, 'no daemon write RPC is sent')
  t.equal(provider.isReadOnly('localhost/A.sol'), true, 'editor sees the local workspace as read-only')
  provider.setWorkspaceReviewMode(false)
  var error = await new Promise(resolve => provider.setFormattedIfUnchanged('localhost/A.sol', 'new', { exists: true, content: 'old' }, resolve, context))
  t.equal(error.code, 'AI_FILE_CHANGED', 'old formatter cannot resume after an on/off round trip')
  t.equal(calls.length, 0, 'stale formatter does not invoke the daemon')
  await provider.set('localhost/A.sol', 'fresh')
  t.deepEqual(calls, ['set'], 'fresh approved local writes still work')
  t.end()
})

test('only acknowledged writes in the same connection update the saved-content cache', async function (t) {
  var Provider = loadProvider()
  var complete
  var provider = new Provider({ on: () => {}, call: () => new Promise(resolve => { complete = resolve }) })
  provider._isReady = true
  provider.filesContent['README.md'] = 'original'
  var save = provider.set('README.md', 'saved')
  t.equal(provider.filesContent['README.md'], 'original', 'in-flight write is not counted as saved')
  complete(true)
  await save
  t.equal(provider.filesContent['README.md'], 'saved', 'successful acknowledgement updates the caller-visible key')
  save = provider.set('README.md', 'rejected')
  complete(false)
  await save
  t.equal(provider.filesContent['README.md'], 'saved', 'a rejected write cannot mask unsaved changes')
  save = provider.set('README.md', 'late')
  provider.close(() => {})
  provider._isReady = true
  complete(true)
  await save
  t.equal(provider.filesContent['README.md'], 'saved', 'an old connection acknowledgement cannot change the new connection cache')
  t.end()
})
