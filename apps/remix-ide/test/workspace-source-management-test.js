'use strict'

const test = require('tape')
const { EventEmitter } = require('events')
const actions = require('../../../libs/remix-ui/file-explorer/src/lib/actions/fileSystem.ts')
const { fileSystemReducer: reduce } = require('../../../libs/remix-ui/file-explorer/src/lib/reducers/fileSystem.ts')
const utils = require('../../../libs/remix-ui/file-explorer/src/lib/utils/index.ts')

const settle = () => new Promise(resolve => setImmediate(resolve))

test('rename refreshes both parents, including queued cross-directory moves', async t => {
  const provider = { workspace: 'qa', event: new EventEmitter() }
  const listings = {
    qa: { 'contracts': { isDirectory: true }, 'dest': { isDirectory: true }, 'Escape.sol': { isDirectory: false } },
    contracts: {},
    dest: { 'dest/Moved.sol': { isDirectory: false } }
  }
  provider.resolveDirectory = (folder, callback) => setImmediate(() => callback(null, listings[folder]))
  let state = reduce(undefined, actions.fetchProviderSuccess(provider))
  state = reduce(state, actions.fetchDirectorySuccess('qa', { qa: {
    contracts: { path: 'contracts', isDirectory: true, child: { 'Alpha.sol': { path: 'contracts/Alpha.sol' } } },
    dest: { path: 'dest', isDirectory: true },
    'Other.sol': { path: 'Other.sol' }
  } }))
  const before = state.files.files
  const stop = actions.init(provider, { emit () {} }, {})(action => { state = reduce(state, action) })
  provider.event.emit('fileRenamed', 'contracts/Alpha.sol', 'Escape.sol')
  for (let i = 0; i < 5; i++) await settle()
  t.ok(state.files.files.qa['Escape.sol'], 'moved file appears at root without another user action')
  t.notOk(state.files.files.qa.contracts.child['Alpha.sol'], 'old nested entry is removed')
  provider.event.emit('fileRenamed', 'Other.sol', 'dest/Moved.sol')
  provider.event.emit('fileRenamed', 'dest/Old.sol', 'dest/New.sol')
  for (let i = 0; i < 10; i++) await settle()
  t.ok(state.files.files.qa.dest.child?.['Moved.sol'], 'queued move refreshes its destination too')
  t.notOk(state.files.files.qa['Other.sol'], 'old root entry is removed')
  t.ok(before.qa.contracts.child['Alpha.sol'], 'previous state remains immutable')
  stop()
  t.equal(provider.event.listenerCount('fileRenamed'), 0, 'listeners clean up')
  t.end()
})

test('rename changes the basename, never a matching parent directory', t => {
  t.equal(typeof utils.getRenamedPath, 'function', 'rename path utility is available')
  if (utils.getRenamedPath) {
    t.equal(utils.getRenamedPath('qa/Echo.sol-dir/Echo.sol', 'Renamed.sol'), 'qa/Echo.sol-dir/Renamed.sol')
    t.equal(utils.getRenamedPath('Echo.sol', '中文.sol'), '中文.sol')
    t.equal(utils.getRenamedPath('qa/contracts/Alpha.sol', '../Escape.sol'), 'qa/contracts/../Escape.sol', 'relative moves still pass through provider path validation')
    t.equal(utils.getRenamedPath('qa/A/A', 'B'), 'qa/A/B', 'same token in several segments')
  }
  t.end()
})
