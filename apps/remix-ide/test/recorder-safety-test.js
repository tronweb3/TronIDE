/*
 * Focused regression tests for Recorder's fail-closed replay and journal
 * generation guards. These tests load the model without a browser or a
 * blockchain provider.
 */

'use strict'

var Module = require('module')
var test = require('tape')
const { addressToHex } = require('./helpers/recorder-model-fixture')

function EventManager () {
  this.listeners = {}
}

EventManager.prototype.register = function (name, handler) {
  if (!this.listeners[name]) this.listeners[name] = []
  this.listeners[name].push(handler)
}

EventManager.prototype.trigger = function (name, args) {
  ;(this.listeners[name] || []).slice().forEach(function (handler) {
    handler.apply(null, args || [])
  })
}

function loadRecorderModel () {
  var originalLoad = Module._load
  Module._load = function (request, parent, isMain) {
    if (request === '@remix-project/remix-lib') {
      return {
        EventManager: EventManager,
        util: { addressToHex },
        execution: {
          txFormat: {
            encodeData: function () { return { data: '00' } },
            linkLibraryStandardFromlinkReferences: function () { return '00' }
          },
          txHelper: {
            encodeFunctionId: function () { return '0x12345678' },
            serializeInputs: function () { return '()' },
            getFunction: function () { return { type: 'function', name: 'set' } },
            getConstructorInterface: function () { return { type: 'constructor', name: 'constructor' } },
            getFallbackInterface: function () { return { type: 'fallback', name: 'fallback' } },
            getReceiveInterface: function () { return { type: 'receive', name: 'receive' } }
          }
        }
      }
    }
    if (request === '../../../../lib/helper') return { addressToString: function (value) { return value } }
    return originalLoad.call(this, request, parent, isMain)
  }
  var modulePath = require.resolve('../src/app/tabs/runTab/model/recorder')
  delete require.cache[modulePath]
  try {
    return require(modulePath)
  } finally {
    Module._load = originalLoad
  }
}

function sleep (ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms) })
}

test('Recorder resolves only mapped senders and deployed targets', function (t) {
  var Recorder = loadRecorderModel()
  var recorder = Object.create(Recorder.prototype)
  recorder.data = { _createdContractsReverse: { 100: 'TResolved' } }

  t.deepEqual(recorder.resolveAddress({ from: 'account{0}', to: 'created{100}' }, { 'account{0}': 'TSender' }), {
    from: 'TSender',
    to: 'TResolved'
  }, 'mapped sender and target resolve')
  t.throws(function () {
    recorder.resolveAddress({ from: 'account{99}', to: 'created{100}' }, { 'account{0}': 'TSender' })
  }, /Cannot resolve recorded sender/, 'missing account token fails closed')
  t.throws(function () {
    recorder.resolveAddress({ from: 'account{0}', to: 'created{999}' }, { 'account{0}': 'TSender' })
  }, /Cannot resolve recorded contract/, 'missing created target fails closed')
  t.end()
})

test('Recorder resolves nested address tokens without mutating the scenario', function (t) {
  var Recorder = loadRecorderModel()
  var recorder = Object.create(Recorder.prototype)
  recorder.data = { _createdContracts: { TCreated: '123' }, _createdContractsReverse: { 123: 'TCreated' } }
  var nested = [{ owner: 'TCreated', values: ['TCreated', 7] }]
  var inputs = [{ type: 'tuple', components: [{ name: 'owner', type: 'address' }, { name: 'values', type: 'tuple', components: [{ type: 'address' }, { type: 'uint256' }] }] }]
  var tokenized = recorder._tokenizeCreatedAddresses(nested, inputs)
  t.deepEqual(tokenized, [{ owner: 'created{123}', values: ['created{123}', 7] }], 'arrays and tuple-like objects are tokenized')
  t.deepEqual(nested, [{ owner: 'TCreated', values: ['TCreated', 7] }], 'input parameters are not mutated')
  t.deepEqual(recorder._resolveCreatedAddresses(tokenized, inputs), nested, 'nested tokens resolve back to the new address')
  t.throws(function () { recorder._resolveCreatedAddresses([{ owner: 'created{999}' }], inputs) }, /Cannot resolve recorded contract/, 'nested unresolved token fails closed')
  t.end()
})

test('Recorder journal generation changes for appends, failures and clears', function (t) {
  var Recorder = loadRecorderModel()
  var blockchain = { event: new EventManager(), getAccounts: function () {} }
  var recorder = new Recorder(blockchain)

  t.equal(recorder.getJournalGeneration(), 0, 'new recorder starts at generation zero')
  recorder.append(1, { type: 'function', name: 'set' })
  t.equal(recorder.getJournalGeneration(), 1, 'append advances the journal generation')
  blockchain.event.trigger('transactionExecuted', [null, null, null, null, null, { result: 'FAILED' }, 1])
  t.equal(recorder.getJournalGeneration(), 2, 'recording a failed outcome advances the generation')
  t.equal(recorder.getAll().transactions[0].record.failed, true, 'failed outcome is attached to the journal entry')
  recorder.clearAll()
  t.equal(recorder.getJournalGeneration(), 3, 'clear advances the journal generation')
  t.end()
})

test('Recorder ignores a late account lookup after clear and context change', async function (t) {
  var Recorder = loadRecorderModel()
  var blockchain = { event: new EventManager(), getAccounts: function (callback) { setTimeout(function () { callback(null, ['TSender']) }, 10) } }
  var recorder = new Recorder(blockchain)
  blockchain.event.trigger('initiatingTransaction', [1, { from: 'TSender', to: null, value: '0', tokenId: '0x1', tokenValue: '0x2' }, {
    funArgs: [],
    contractABI: [],
    contractName: 'C',
    contractBytecode: '00',
    linkReferences: {},
    funAbi: { name: 'constructor', type: 'constructor' }
  }])
  recorder.clearAll()
  await sleep(25)
  t.equal(recorder.data.journal.length, 0, 'late callback cannot resurrect a cleared journal')

  recorder.data._replay = true
  blockchain.event.trigger('contextChanged')
  t.equal(recorder.data._replay, false, 'context change stops replay state')
  t.equal(recorder.data._abortReplay, 'Replay aborted: execution context changed.', 'context change records an abort reason')
  t.end()
})

test('Recorder rejects malformed scenarios without entering replay mode', function (t) {
  var Recorder = loadRecorderModel()
  var recorder = Object.create(Recorder.prototype)
  recorder.data = { _replay: false }
  recorder.event = new EventManager()
  var ended = []
  var scoped = []
  recorder.event.register('replayEnded', function (error) { ended.push(error) })
  recorder.runScenario(JSON.stringify({ transactions: { bad: true } }), function () {}, function () {}, function () {}, function () {}, function () {}, function () {}, null, error => scoped.push(error))
  t.equal(recorder.data._replay, false, 'malformed input never enables replay')
  t.equal(ended.length, 0, 'preflight rejection does not overwrite an existing replay summary')
  t.equal(scoped.length, 1, 'preflight rejection settles its caller once')
  t.ok(/transaction/.test(String(scoped[0])), 'scoped result explains the invalid transactions field')
  t.end()
})

test('Recorder persists transaction settings without capturing runtime cancellation', function (t) {
  var Recorder = loadRecorderModel()
  var blockchain = { event: new EventManager(), getAccounts: function (callback) { callback(null, ['TSender']) } }
  var recorder = new Recorder(blockchain)
  var cancelState = { isCancelled: function () { return false } }
  var compiler = { version: '0.8.20', settings: { optimizer: { enabled: true, runs: 777 } } }
  var tx = { from: 'TSender', value: '0', feeLimit: '123', tokenId: '1000001', tokenValue: '2', permissionId: 3, cancelState: cancelState }
  var abi = [{ type: 'constructor', inputs: [] }, { type: 'function', name: 'store', inputs: [] }]
  blockchain.event.trigger('initiatingTransaction', [1, tx, {
    compiler: compiler,
    funArgs: [],
    contractABI: abi,
    contractName: 'Storage',
    contractBytecode: '00',
    linkReferences: {},
    funAbi: abi[0]
  }])
  compiler.settings.optimizer.runs = 200
  t.equal(recorder.getAll().transactions[0].record.compiler.settings.optimizer.runs, 777, 'recording snapshots compiler settings before later edits')
  recorder.data._createdContracts.TCreated = 1
  blockchain.event.trigger('initiatingTransaction', [2, { ...tx, to: 'TCreated' }, {
    funArgs: ['42'], contractABI: abi, funAbi: abi[1]
  }])
  var records = recorder.getAll().transactions.map(function (entry) { return entry.record })
  t.equal(records.length, 2, 'both deployment and method call were recorded')
  records.forEach(function (record) {
    t.notOk(Object.prototype.hasOwnProperty.call(record, 'cancelState'), record.type + ' excludes the ephemeral cancellation closure')
    t.equal(record.feeLimit, '123', 'fee limit remains recorded')
    t.equal(record.tokenId, '1000001', 'TRC10 token remains recorded')
    t.equal(record.tokenValue, '2', 'TRC10 amount remains recorded')
    t.equal(record.permissionId, 3, 'real permission metadata is not dropped')
  })
  t.equal(tx.cancelState, cancelState, 'recording leaves the live transaction cancellation guard intact')
  t.equal(tx.cancelState.isCancelled(), false, 'live cancellation remains callable')
  t.end()
})

test('Recorder substitutes only ABI address leaves, never string or bytes contents', function (t) {
  var Recorder = loadRecorderModel()
  var recorder = Object.create(Recorder.prototype)
  recorder.data = { _createdContracts: { TCreated: '123' }, _createdContractsReverse: { 123: 'TNew' } }
  var inputs = [{ type: 'string' }, { type: 'bytes' }, { type: 'tuple[]', components: [{ name: 'owner', type: 'address' }, { name: 'memo', type: 'string' }, { name: 'count', type: 'uint256' }] }]
  var values = ['created{123}', 'TCreated', [{ owner: 'TCreated', memo: 'TCreated', count: '9007199254740993' }]]
  var recorded = recorder._tokenizeCreatedAddresses(values, inputs)
  t.deepEqual(recorded, ['created{123}', 'TCreated', [{ owner: 'created{123}', memo: 'TCreated', count: '9007199254740993' }]], 'recording uses ABI types')
  t.deepEqual(recorder._resolveCreatedAddresses(recorded, inputs), ['created{123}', 'TCreated', [{ owner: 'TNew', memo: 'TCreated', count: '9007199254740993' }]], 'replay relocates only the address')
  t.equal(values[2][0].owner, 'TCreated', 'original values stay unchanged')
  t.deepEqual(recorder._resolveCreatedAddresses(['prefix created{999} suffix'], [{ type: 'string' }]), ['prefix created{999} suffix'], 'unresolved string markers are literals')
  t.end()
})

test('Recorder retains raw calldata through its real journal and replay instead of encoding empty arguments', function (t) {
  var Recorder = loadRecorderModel()
  var calls = []
  var blockchain = {
    event: new EventManager(),
    getAccounts: function (callback) { callback(null, ['TSender']) },
    runTx: function (record, confirmation, continuation, prompt, callback) { calls.push(record); callback(null, {}) }
  }
  var recorder = new Recorder(blockchain)
  var calldata = '0x12345678' + '2a'.padStart(64, '0') + 'cafe'
  var abi = [{ type: 'function', name: 'set', inputs: [{ type: 'uint256' }] }, { type: 'fallback' }]
  for (var i = 0; i < 2; i++) {
    blockchain.event.trigger('initiatingTransaction', [i + 1, { from: 'TSender', to: 'TExisting', data: calldata, value: '0' }, {
      funArgs: [], funAbi: abi[i], contractABI: abi, rawCalldata: calldata
    }])
  }
  var scenario = JSON.parse(JSON.stringify(recorder.getAll()))
  t.equal(scenario.transactions[0].record.rawCalldata, calldata, 'function call retains exact encoded bytes including trailing data')
  t.equal(scenario.transactions[1].record.rawCalldata, calldata, 'fallback retains exact bytes')
  recorder.run(scenario.transactions, scenario.accounts, {}, scenario.abis, {}, function () {}, function () {}, function () {}, function (error) { t.fail(error) }, function () {}, function () {})
  t.deepEqual(calls.map(function (record) { return record.data.dataHex }), [calldata, calldata], 'actual replay sends the original bytes instead of re-encoding parameters')
  t.equal(scenario.transactions[0].record.to, 'TExisting', 'replay leaves the source scenario unchanged')
  for (var invalid of ['0x1', '0xnot-hex', 123, null]) {
    t.throws(function () { recorder._validateReplayRecords([{ timestamp: 1, record: { type: 'function', rawCalldata: invalid } }]) }, /raw calldata/, 'invalid raw calldata is rejected before replay')
  }
  var ended = []
  recorder.event.register('replayEnded', function (error) { ended.push(error) })
  var mismatched = JSON.parse(JSON.stringify(scenario.transactions.slice(0, 1)))
  mismatched[0].record.rawCalldata = '0xdeadbeef'
  recorder.run(mismatched, scenario.accounts, {}, scenario.abis, {}, function () {}, function () {}, function () {}, function () {}, function () {}, function () {})
  t.equal(calls.length, 2, 'mismatched selector never reaches the provider')
  t.ok(/function selector/.test(ended[0]), 'mismatched selector ends replay with an explicit error')
  var ordinary = JSON.parse(JSON.stringify(scenario.transactions.slice(0, 1)))
  delete ordinary[0].record.rawCalldata
  ordinary[0].record.parameters = ['42']
  recorder.run(ordinary, scenario.accounts, {}, scenario.abis, {}, function () {}, function () {}, function () {}, function (error) { t.fail(error) }, function () {}, function () {})
  t.equal(calls[2].data.dataHex, '00', 'ordinary ABI calls still use the normal encoder')
  t.deepEqual(calls[2].data.funArgs, ['42'], 'ordinary ABI arguments remain intact')
  t.end()
})

test('Recorder refuses overlapping manual and AI batches without ending the active replay', function (t) {
  var Recorder = loadRecorderModel()
  var pending = []
  var blockchain = {
    event: new EventManager(),
    getAccounts: function (callback) { callback(null, ['TSender']) },
    runTx: function (record, confirmation, continuation, prompt, callback) { pending.push(callback) }
  }
  var recorder = new Recorder(blockchain)
  blockchain.event.trigger('initiatingTransaction', [1, { from: 'TSender', to: 'TExisting', value: '0' }, {
    funArgs: [], funAbi: { type: 'function', name: 'set', inputs: [] }, contractABI: [{ type: 'function', name: 'set', inputs: [] }]
  }])
  var scenario = JSON.stringify(recorder.getAll())
  var ended = []
  recorder.event.register('replayEnded', function (error) { ended.push(error) })
  var noop = function () {}
  var replay = function (json) { recorder.runScenario(json, noop, noop, noop, noop, noop, noop) }
  replay(scenario)
  t.equal(pending.length, 1, 'first replay reaches the provider')
  t.throws(function () { replay(scenario) }, /replay is already running/, 'another valid scenario cannot start')
  t.throws(function () { replay('{') }, /replay is already running/, 'malformed concurrent input cannot emit a terminal event either')
  t.throws(function () { recorder.run([], [], {}, {}, {}, noop, noop, noop, noop, noop, noop) }, /replay is already running/, 'direct model entry has the same guard')
  t.equal(pending.length, 1, 'rejected entries never submit another transaction')
  t.deepEqual(ended, [], 'active replay listener is not settled by a rejected caller')
  pending[0](null, {})
  t.deepEqual(ended, [null], 'only the actual first completion ends its replay')
  replay(scenario)
  t.equal(pending.length, 2, 'explicit replay after completion is allowed')
  pending[1](null, {})
  t.deepEqual(ended, [null, null], 'subsequent completion remains independent')
  t.end()
})
