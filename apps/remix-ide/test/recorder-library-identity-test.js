'use strict'
const test = require('tape')
const { isUiError } = require('../../../libs/remix-ui/i18n/messages')
const { recordedLibraries, resolveRecordedLibraries } = require('../src/app/tabs/runTab/model/recorded-libraries')
const { EventManager, loadRecorderModel, addressToHex } = require('./helpers/recorder-model-fixture')
const normalizeLibraries = (records, supplied) => resolveRecordedLibraries(records, supplied, addressToHex)
const left = '0x' + '11'.repeat(20)
const right = '0x' + '22'.repeat(20)
const slot = [{ start: 0, length: 20 }]
const record = refs => ({ record: { linkReferences: refs } })

// Data-only identity/compatibility checks. No compiler, VM, RPC or signing.
test('recorded library identity is source-qualified across the entire scenario', t => {
  const records = [record({ 'a/L.sol': { L: slot } }), record({ 'b/L.sol': { L: slot } })]
  const input = { 'a/L.sol:L': left, 'b/L.sol:L': right }
  const snapshot = JSON.stringify(records)
  t.deepEqual({ ...normalizeLibraries(records, input) }, input, 'distinct source bindings survive serialization')
  t.throws(() => normalizeLibraries(records, { L: left }), /ambiguous/, 'legacy ambiguity is rejected even across separate transactions')
  t.throws(() => normalizeLibraries(records, { ...input, 'b/L.sol:L': '' }), /Set the address/, 'missing explicit binding never borrows another source')
  t.equal(JSON.stringify(records), snapshot, 'input scenario is not mutated')
  t.deepEqual(recordedLibraries({ 'C:/contracts/L.sol': { L: slot, Unused: [] } }), [{ file: 'C:/contracts/L.sol', name: 'L', key: 'C:/contracts/L.sol:L' }], 'source punctuation is retained and empty slots ignored')
  t.end()
})

test('unambiguous old recordings remain compatible and explicit bindings win', t => {
  const records = [record({ 'a.sol': { L: slot } }), record({ 'a.sol': { L: slot } })]
  t.deepEqual({ ...normalizeLibraries(records, { L: 'created{1}' }) }, { 'a.sol:L': 'created{1}' })
  t.deepEqual({ ...normalizeLibraries(records, { L: left, 'a.sol:L': right }) }, { 'a.sol:L': right })
  for (const supplied of [{}, { L: '<address>' }, { L: null }]) t.throws(() => normalizeLibraries(records, supplied), /Set the address/)
  t.deepEqual({ ...normalizeLibraries([record({})], {}) }, {})
  t.end()
})

test('ordinary Recorder producer and replay consumer preserve a qualified source', t => {
  const links = []; const submitted = []
  const Recorder = loadRecorderModel({ linkLibraryStandardFromlinkReferences: (...args) => { links.push(args); return 'linked-bytecode' } })
  const blockchain = { event: new EventManager(), getAccounts: cb => cb(null, ['sender']), runTx: (...args) => { submitted.push(args[0]); args[4](null, {}, 'contract') } }
  const recorder = new Recorder(blockchain)
  const refs = { 'contracts/Math.sol': { Math: slot } }
  blockchain.event.trigger('initiatingTransaction', [1, { from: 'sender' }, { contractName: 'Example', contractABI: [], contractBytecode: 'unlinked', linkReferences: refs, funArgs: [], funAbi: { type: 'constructor' } }])
  t.deepEqual(recorder.getAll().linkReferences, { 'contracts/Math.sol:Math': '<address>' }, 'saved map contains the source identity')
  const scenario = { transactions: [{ timestamp: 1, record: { from: 'sender', type: 'constructor', abi: 'a', contractName: 'Example', bytecode: 'unlinked', linkReferences: refs, parameters: [] } }], abis: { a: [] }, linkReferences: { Math: '0x' + '11'.repeat(20) } }
  const noop = () => {}
  recorder.runScenario(JSON.stringify(scenario), noop, noop, noop, noop, noop, noop, null, error => {
    t.error(error)
    t.equal(links.length, 1)
    t.equal(links[0][0], 'Math')
    t.equal(links[0][4], 'contracts/Math.sol', 'consumer passes the source selector to the production linker API')
    t.equal(submitted[0].data.contractBytecode, 'linked-bytecode')
    t.end()
  })
})

test('missing library binding is rejected before a batch starts and keeps the previous journal', t => {
  const Recorder = loadRecorderModel()
  let submissions = 0
  const recorder = new Recorder({ event: new EventManager(), runTx: () => { submissions++ } })
  recorder.append(1, { type: 'function', name: 'previous' })
  const scenario = { transactions: [{ timestamp: 2, record: { type: 'constructor', linkReferences: { 'a.sol': { Math: slot } } } }] }
  const noop = () => {}
  let started = 0
  recorder.event.register('replayStarted', () => { started++ })
  recorder.runScenario(JSON.stringify(scenario), noop, noop, noop, noop, noop, noop, null, (error, result) => {
    t.equal(isUiError(error), true, 'local preflight refusal retains owned translation provenance')
    t.match(error.message, /Set the address/)
    t.match(error.message, /No transaction was sent\./)
    t.equal(result.nothingSent, true)
    t.equal(submissions, 0)
    t.equal(started, 0)
    t.equal(recorder.getAll().transactions[0].record.name, 'previous')
    t.notOk(recorder.data._replay)
    t.end()
  })
})
