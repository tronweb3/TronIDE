'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { EventManager, loadRecorderModel } = require('./helpers/recorder-model-fixture')
const { uiError } = require('../../../libs/remix-ui/i18n/messages')
const noop = () => {}
const hash = 'ab'.repeat(32)
function subject () {
  const pending = []; const sent = []; const events = []; const ends = []
  const chain = { event: new EventManager(), runTx: (record, a, b, c, done) => { sent.push(record); pending.push(done) } }
  const Recorder = loadRecorderModel(); const recorder = new Recorder(chain)
  recorder.event.register('replayEnded', (error, result) => events.push({ error, result }))
  const scenario = { transactions: [1, 2].map(timestamp => ({ timestamp, record: { type: 'constructor', from: 'TSender', contractName: timestamp === 1 ? 'Library' : 'Main', bytecode: '00', parameters: [], abi: 'a' } })), abis: { a: [] } }
  const raw = JSON.stringify(scenario)
  recorder.runScenario(raw, noop, noop, noop, noop, noop, noop, null, (error, result) => ends.push({ error, result }))
  return { pending, sent, events, ends, recorder, scenario, raw, chain }
}
const noSend = { compatibilityRejected: true, broadcastStarted: false, nothingSent: true }

test('QA259 Recorder: a later cancellation preserves the prior confirmed deployment', () => {
  const f = subject()
  f.pending[0](null, { transactionHash: hash, receipt: { status: true, contractAddress: 'TLibrary' } }, 'TLibrary')
  f.pending[1](uiError('Deployment cancelled. Nothing was sent.'), noSend)
  assert.equal(f.ends.length, 1)
  const { error, result } = f.ends[0]
  assert.equal(result.completed, 1)
  assert.equal(result.priorTransactions, true)
  assert.equal(result.nothingSent, false)
  assert.equal(result.transactions[0].transactionHash, hash)
  assert.equal(result.transactions[0].status, 'confirmed')
  assert.match(String(error.message || error), /earlier|previous|completed/i)
  assert.doesNotMatch(String(error.message || error), /Nothing was sent/)
  assert.equal(f.events[0].result.transactions[0].transactionHash, hash)
  assert.equal(f.sent.length, 2)
  assert.equal(JSON.stringify(f.scenario), f.raw)
})

test('QA259 Recorder: first-step proven cancellation reports zero batch effects', () => {
  const f = subject(); f.pending[0](uiError('Deployment cancelled. Nothing was sent.'), noSend)
  const result = f.ends[0].result
  assert.equal(result.nothingSent, true)
  assert.equal(result.priorTransactions, false)
  assert.equal(result.completed, 0)
  assert.deepEqual(result.transactions, [])
  assert.equal(f.sent.length, 1)
})

for (const receipt of [undefined, { status: false }]) {
  test(`QA259 Recorder: ${receipt ? 'reverted' : 'unknown'} transaction keeps its identity and never resends`, () => {
    const f = subject()
    f.pending[0](new Error(receipt ? 'REVERT' : 'receipt pending'), { transactionHash: hash, ...(receipt ? { receipt } : { broadcastUncertain: true }) })
    const result = f.ends[0].result
    assert.equal(result.nothingSent, false)
    assert.equal(result.transactions[0].transactionHash, hash)
    assert.equal(result.transactions[0].status, receipt ? 'reverted' : 'unknown')
    assert.equal(result.receiptPending, !receipt)
    assert.equal(f.sent.length, 1)
  })
}

for (const [prior, blocked] of [[false, false], [true, false], [false, true], [true, true]]) {
  test(`QA259 Recorder compatibility display: formatting evidence never grants consent (prior=${prior}, blocked=${blocked})`, async () => {
    const fs = require('node:fs'); const path = require('node:path'); const Module = require('node:module'); const vm = require('node:vm'); const ts = require('typescript')
    const messages = require('../../../libs/remix-ui/i18n/messages')
    const { createReplayOutcome, registerReplayFailureContext } = require('../src/app/lib/replay-outcome')
    const source = path.resolve(__dirname, '../src/app/udapp/deployment-compatibility.js')
    const imports = Module.createRequire(source); const module = { exports: {} }; const notices = []; let prompts = 0
    vm.runInNewContext(ts.transpileModule(fs.readFileSync(source, 'utf8'), { compilerOptions: { module: 1, target: 7 } }).outputText, {
      module,
      exports: module.exports,
      console,
      require: name => {
        if (name === '../ui/tooltip') return message => notices.push(messages.englishMessage(message))
        if (name === './protocol-analysis-confirmation.js') return { confirmIncompleteDeployment: async (_name, guard) => { guard(); prompts++; throw uiError('Deployment cancelled. Nothing was sent.') } }
        return imports(name)
      }
    })
    const outcome = createReplayOutcome()
    if (prior) outcome.record(0, { contractName: 'Library' }, null, { transactionHash: hash, receipt: { status: true } })
    const data = { contractName: 'Main' }; registerReplayFailureContext(data, outcome.formatFailure)
    const wallet = {}; const target = {
      blockchain: { web3: () => wallet },
      _deploymentCompatibilityContext: () => 'same',
      _deploymentBytecodeScan: () => ({ dependencies: blocked ? [{ id: 'synthetic', label: 'Known dependency', upgrade: 'prague', blocking: true }] : [], workLimitReached: true }),
      _deploymentCompatibilityUiMessage: () => require('../../../libs/remix-ui/i18n/runtime').uiMessage('OWNED_UI_BLOCK'),
      _requestProtocolCapabilities: async () => ({ prague: { status: 'unsupported' }, osaka: { status: 'unsupported' } }),
      _setProtocolCompatibilityMessage: () => {}
    }
    const error = await new Promise(resolve => module.exports.validateDeploymentCompatibility.call(target, data, resolve))
    assert.equal(prompts, blocked ? 0 : 1, 'known blockers never offer override; otherwise the guard still asks')
    if (!blocked || prior) assert.equal(messages.isUiError(error), true, 'authored replay failure keeps translation provenance')
    assert.match(error.message, blocked ? /blocked|Known dependency/ : /Deployment cancelled/)
    if (blocked) assert.match(notices[0], /OWNED_UI_BLOCK/, 'authored UI descriptor is retained before any prior transaction')
    if (prior) {
      assert.doesNotMatch(error.message, /Nothing was sent/)
      assert.match(notices[0], /Earlier replay steps/)
      assert.doesNotMatch(notices[0], /Nothing was sent/)
    } else if (!blocked) assert.match(error.message, /Nothing was sent/)
  })
}

for (const length of [63, 64, 65]) {
  test(`QA259 replay transaction identifier boundary ${length}`, () => {
    const { createReplayOutcome } = require('../src/app/lib/replay-outcome')
    for (const key of ['transactionHash', 'txHash', 'txID', 'txid']) {
      const value = 'a'.repeat(length); const outcome = createReplayOutcome()
      outcome.record(0, {}, new Error('pending'), { [key]: value })
      assert.equal(outcome.snapshot().transactions[0].transactionHash, length === 64 ? value : undefined)
      assert.equal(outcome.snapshot().nothingSent, false)
    }
  })
}

test('QA259 malformed hash formatting cannot erase a possibly submitted transaction', () => {
  const { createReplayOutcome } = require('../src/app/lib/replay-outcome')
  const outcome = createReplayOutcome()
  assert.doesNotThrow(() => outcome.record(0, {}, new Error('pending'), { transactionHash: { toString () { throw new Error('bad hash') } } }))
  assert.equal(outcome.snapshot().nothingSent, false)
  assert.equal(outcome.snapshot().receiptPending, true)
})

test('QA259 duplicate provider callbacks cannot advance replay or replace earlier evidence', () => {
  const f = subject()
  f.pending[0](null, { transactionHash: hash, receipt: { status: true } }, 'TLibrary')
  assert.doesNotThrow(() => f.pending[0](new Error('late duplicate'), { transactionHash: 'cd'.repeat(32), broadcastUncertain: true }))
  assert.equal(f.sent.length, 2)
  f.pending[1](uiError('Deployment cancelled. Nothing was sent.'), noSend)
  assert.equal(f.ends.length, 1)
  assert.equal(f.ends[0].result.completed, 1)
  assert.equal(f.ends[0].result.transactions.length, 1)
  assert.equal(f.ends[0].result.transactions[0].transactionHash, hash)
})

test('QA259 replay evidence never retains a mutable malformed contract-name object', () => {
  const { createReplayOutcome } = require('../src/app/lib/replay-outcome')
  const outcome = createReplayOutcome(); const name = { value: 'not a contract name' }
  outcome.record(0, { contractName: name }, null, { transactionHash: hash, receipt: { status: true } })
  assert.equal(outcome.snapshot().transactions[0].contractName, null)
})

for (const key of ['transactionHash', 'txHash', 'txID', 'txid']) {
  test(`QA259 ${key} evidence overrides contradictory pre-broadcast cancellation metadata`, () => {
    const { createReplayOutcome } = require('../src/app/lib/replay-outcome')
    for (const prefix of ['', '0x']) {
      const outcome = createReplayOutcome()
      outcome.record(0, {}, new Error('cancelled'), { ...noSend, [key]: prefix + hash })
      assert.equal(outcome.snapshot().nothingSent, false)
      assert.equal(outcome.snapshot().receiptPending, true)
      assert.equal(outcome.snapshot().transactions[0].transactionHash, prefix + hash)
    }
  })
}

test('QA259 a late old receipt settles only its caller with that transaction evidence', () => {
  const f = subject(); const fresh = []
  f.recorder.clearAll()
  f.recorder.runScenario(f.raw, noop, noop, noop, noop, noop, noop, null, (error, result) => fresh.push({ error, result }))
  f.pending[0](null, { transactionHash: hash, receipt: { status: true } }, 'TLibrary')
  assert.equal(f.ends.length, 1)
  assert.equal(f.ends[0].result.transactions[0].transactionHash, hash)
  assert.equal(f.ends[0].result.nothingSent, false)
  assert.equal(f.events.length, 0)
  assert.equal(f.recorder.data._replay, true)
  f.pending[1](uiError('Deployment cancelled. Nothing was sent.'), noSend)
  assert.equal(fresh.length, 1)
  assert.equal(fresh[0].result.nothingSent, true)
  assert.deepEqual(fresh[0].result.transactions, [])
})
