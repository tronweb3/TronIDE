/*
 * Regression coverage for workspace name and path boundary checks.
 */

'use strict'

var Module = require('module')
var test = require('tape')

function loadWorkspaceProvider () {
  var originalLoad = Module._load
  var lastWorkspaceWrites = []

  class StubFileProvider {
    constructor (name) {
      this.type = name
    }

    removePrefix (value) {
      value = value.indexOf(this.type) === 0 ? value.replace(this.type, '') : value
      return value === '' ? '/' : value
    }

    set () { return true }
    _workspaceStorage () { return null }
  }

  var stubs = {
    './fileProvider': StubFileProvider,
    '../../lib/last-workspace': {
      set: function (value) { lastWorkspaceWrites.push(value) }
    }
  }

  Module._load = function (request, parent, isMain) {
    if (Object.prototype.hasOwnProperty.call(stubs, request)) return stubs[request]
    return originalLoad.call(this, request, parent, isMain)
  }

  var modulePath = require.resolve('../src/app/files/workspaceFileProvider')
  delete require.cache[modulePath]
  try {
    return { Provider: require(modulePath), lastWorkspaceWrites: lastWorkspaceWrites }
  } finally {
    Module._load = originalLoad
  }
}

test('WorkspaceFileProvider rejects unsafe names and preserves path boundaries', function (t) {
  var loaded = loadWorkspaceProvider()
  var provider = new loaded.Provider()

  provider.setWorkspace('foo')
  t.equal(provider.getWorkspace(), 'foo', 'a simple workspace name is accepted')
  t.equal(provider.removePrefix('foobar/secret.sol'), '.workspaces/foo/foobar/secret.sol', 'a sibling prefix cannot escape into another workspace')
  t.equal(provider.removePrefix('.workspaces/foo/contracts/A.sol'), '.workspaces/foo/contracts/A.sol', 'an already-scoped path remains in the active workspace')
  t.throws(function () { provider.removePrefix('foo/../secret.sol') }, /outside workspace/, 'dot-segment traversal is rejected')
  t.throws(function () { provider.removePrefix('foo\\..\\secret.sol') }, /POSIX separators/, 'backslash traversal is rejected')

  ;['..', '.', 'foo/bar', 'foo\\bar', ''].forEach(function (unsafe) {
    t.throws(function () { provider.setWorkspace(unsafe) }, /single safe path segment/, 'unsafe workspace name is rejected: ' + JSON.stringify(unsafe))
  })

  provider.setWorkspace('/bar/')
  t.equal(provider.getWorkspace(), 'bar', 'outer slashes are normalized without adding path segments')
  t.deepEqual(loaded.lastWorkspaceWrites, ['foo', 'bar'], 'only normalized names are persisted')
  t.end()
})

test('Review protects provider writes and invalidates old approval generations', function (t) {
  var provider = new (loadWorkspaceProvider().Provider)()
  provider.setWorkspace('source')
  var approved = provider.captureMutationContext()
  provider.setReviewMode(true)
  var error
  t.equal(provider.set('A.sol', 'changed', (caught) => { error = caught }), false, 'direct provider upload is refused')
  t.equal(error.code, 'REVIEW_MODE', 'direct upload reports an actionable Review error')
  for (const mutate of [
    () => provider.createDir('new'), () => provider.remove('A.sol'),
    () => provider.removeFile('A.sol'), () => provider.rename('A.sol', 'B.sol'),
    () => provider.beginGitWorkspaceRewrite(1)
  ]) t.throws(mutate, /Review mode/, 'file/Git mutation cannot bypass the provider guard')
  t.equal(provider.removePrefix('A.sol'), '.workspaces/source/A.sol', 'read path resolution remains available')
  provider.setReviewMode(false)
  error = null
  t.equal(provider.set('A.sol', 'stale', (caught) => { error = caught }, approved), false, 'on/off Review round trip invalidates the earlier approval')
  t.match(error.message, /workspace changed/, 'expired context stays rejected after Review is disabled')
  t.equal(provider.set('A.sol', 'fresh', undefined, provider.captureMutationContext()), true, 'a fresh approved write retains the normal path')
  provider.setReviewMode(true)
  provider.setWorkspace('editable-copy')
  t.equal(provider.isReviewModeEnabled(), false, 'another workspace has its own Review state')
  provider.setWorkspace('source')
  t.equal(provider.isReviewModeEnabled(), true, 'returning to source preserves its Review protection')
  t.end()
})

test('QA221 #9 provider binding remains synchronous and rejects a cold workspace without restamping state', async function (t) {
  const loaded = loadWorkspaceProvider()
  const provider = new loaded.Provider()
  provider.setWorkspace('source')
  const before = provider.captureMutationContext()
  let ready = false; let release; let events = 0
  provider.event.on('reviewModeChanged', () => { events++ })
  provider._workspaceStorage = () => ({
    prepareWorkspace: name => {
      t.equal(name, 'target', 'preparation uses a normalized, validated name')
      return new Promise(resolve => { release = () => { ready = true; resolve() } })
    },
    assertWorkspaceReady: name => { if (name === 'target' && !ready) throw new Error('workspace is cold') }
  })
  t.throws(() => provider.setWorkspace('target'), /cold/, 'synchronous binding cannot expose the empty placeholder')
  const preparing = provider.prepareWorkspace('/target/')
  t.deepEqual(provider.captureMutationContext(), before, 'loading does not mutate source generation or binding')
  t.deepEqual(loaded.lastWorkspaceWrites, ['source'], 'a loading target is not stamped as the restore target')
  t.equal(events, 0, 'no premature provider event')
  release(); await preparing
  provider.setWorkspace('target')
  t.equal(provider.getWorkspace(), 'target', 'prepared workspace is immediately bound')
  t.equal(events, 1, 'one actual transition emits one event')
  t.deepEqual(loaded.lastWorkspaceWrites, ['source', 'target'], 'only the completed selection is stamped')
  t.end()
})

test('write authorization observes callback-style failures without hiding awaited rejections', async function (t) {
  var provider = new (loadWorkspaceProvider().Provider)()
  provider.setWorkspace('source')
  var error = Object.assign(new Error('Synthetic quota failure'), { code: 'ENOSPC' })
  provider._withGitWriteAuthorization(null, 'save', () => Promise.reject(error))
  await new Promise(resolve => setImmediate(resolve))
  t.pass('an ignored callback-style completion produces no unhandled rejection')
  try {
    await provider._withGitWriteAuthorization(null, 'save', () => Promise.reject(error))
    t.fail('an awaiting save must not succeed')
  } catch (caught) {
    t.equal(caught, error, 'awaiting callers still receive the original storage failure')
  }
  t.equal(provider._gitRewriteAuthorization, null, 'temporary authorization is restored after failure')
  t.end()
})
