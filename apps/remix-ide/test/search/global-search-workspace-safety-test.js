/*
 * Regression coverage for global-search operations that outlive a workspace
 * switch or close-all-files event.
 */

'use strict'

var assert = require('assert')
var EventEmitter = require('events')
var Module = require('module')

var originalLoad = Module._load
Module._load = function (request, parent, isMain) {
  if (request === 'yo-yo') return function () { return {} }
  if (request === 'csjs-inject') return function () { return {} }
  return originalLoad.call(this, request, parent, isMain)
}

global.window = {
  localStorage: {
    getItem: function () { return '[]' },
    setItem: function () {},
    removeItem: function () {}
  },
  setTimeout: setTimeout,
  clearTimeout: clearTimeout,
  confirm: function () { return true }
}

var GlobalSearchPanel = require('../../src/app/search/global-search-panel')
Module._load = originalLoad

var events = new EventEmitter()
var currentContext = { workspace: 'workspace-a', generation: 1 }
var provider = { captureMutationContext: function () { return currentContext } }
var writes = []
var contents = new Map([['contracts/A.sol', 'old'], ['A.sol', 'old-a'], ['B.sol', 'old-b']])
var fileManager = {
  events: events,
  fileProviderOf: function () { return provider },
  readFile: async function (path) { return contents.get(path) },
  _writeFileIfUnchanged: async function (path, content, expectedContent) {
    assert.strictEqual(contents.get(path), expectedContent)
    contents.set(path, content)
    writes.push(Array.from(arguments))
  }
}
var panel = new GlobalSearchPanel(fileManager, null)
panel.query = 'needle'
// Result counts must not switch units to the collector's 200-file limit.
for (const [matches, files, truncated, expected] of [
  [0, 0, false, ''], [999, 1, false, '999'], [1000, 1, false, '1000'],
  [1000, 1, true, '1000+'], [200, 200, false, '200'], [3, 1, true, '3+']
]) {
  panel.totalMatches = matches
  panel.fileMatches = files
  panel.truncated = truncated
  assert.strictEqual(panel.getBadge(), expected)
}
panel.totalMatches = 0
panel.fileMatches = 0
panel.truncated = false
panel.runSearchNow = async function () {}

panel.replacePreview = {
  canApply: true,
  totalMatches: 1,
  updates: [{ path: 'contracts/A.sol', content: 'new', previousContent: 'old' }]
}
panel._replaceIdentity = {
  identity: panel._captureWorkspaceIdentity(),
  epoch: panel._workspaceEpoch
}

;(async function () {
  await panel.applyReplace()
  assert.strictEqual(writes.length, 1, 'replace writes the preview exactly once')
  assert.deepStrictEqual(writes[0][3], currentContext, 'replace writes use the captured workspace context')

  currentContext = { workspace: 'workspace-b', generation: 2 }
  await panel.undoReplace()
  assert.strictEqual(writes.length, 1, 'undo does not write after the workspace changes')
  assert.strictEqual(panel.error.type, 'workspace', 'stale undo reports a workspace error')

  panel.results = [{ path: 'contracts/A.sol' }]
  panel.replacePreview = { canApply: true }
  events.emit('filesAllClosed')
  assert.deepStrictEqual(panel.results, [], 'close-all-files invalidates stale search results')
  assert.strictEqual(panel.replacePreview, null, 'close-all-files clears the replace preview')

  panel.onQueryInput('')
  assert.strictEqual(panel.replacePreview, null, 'clearing the query removes any replace preview')

  // A new query can cancel the preview while an already-confirmed write is
  // awaiting storage. Keep that transaction bound to its captured identity,
  // not a mutable UI preview that cancellation intentionally clears.
  panel.replacePreview = {
    canApply: true,
    totalMatches: 2,
    updates: [
      { path: 'A.sol', content: 'new-a', previousContent: 'old-a' },
      { path: 'B.sol', content: 'new-b', previousContent: 'old-b' }
    ]
  }
  panel._replaceIdentity = { identity: panel._captureWorkspaceIdentity(), epoch: panel._workspaceEpoch }
  fileManager._writeFileIfUnchanged = async function (path, content, expectedContent) {
    assert.strictEqual(contents.get(path), expectedContent)
    contents.set(path, content)
    writes.push(Array.from(arguments))
    panel.cancelSearch()
  }
  await panel.applyReplace()
  assert.strictEqual(writes.length, 3, 'confirmed multi-file replacement survives a cancelled preview')
  assert.strictEqual(panel.lastReplaceUndo.length, 2, 'Undo retains both confirmed files')
  await panel.undoReplace()
  assert.strictEqual(writes.length, 5, 'Undo still restores both confirmed writes')
  console.log('global search workspace safety tests passed')
})().catch(function (error) {
  console.error(error)
  process.exitCode = 1
})
