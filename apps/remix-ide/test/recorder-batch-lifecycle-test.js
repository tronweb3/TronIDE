'use strict'

const test = require('tape')
const { EventManager, loadRecorderModel } = require('./helpers/recorder-model-fixture')
const i18n = require('../../../libs/remix-ui/i18n')
const noop = () => {}
const scenario = (count = 1) => JSON.stringify({
  transactions: Array.from({ length: count }, (_, index) => ({ timestamp: index + 1, record: { from: 'TSender', to: 'TExisting', type: 'function', name: 'set', inputs: '()', parameters: [], abi: 'a' } })),
  abis: { a: [{ type: 'function', name: 'set', inputs: [] }] }
})
function fixture () {
  const pending = []
  const submitted = []
  const blockchain = { event: new EventManager(), runTx: (...args) => { submitted.push(args[0]); pending.push(args[4]) } }
  const Recorder = loadRecorderModel()
  const recorder = new Recorder(blockchain)
  const run = (content, ended, log = noop) => recorder.runScenario(content, noop, noop, noop, noop, log, noop, null, ended)
  return { pending, submitted, blockchain, recorder, run }
}

test('QA251 live non-replay transactions retain their initiating Clear generation', t => {
  const { blockchain, recorder } = fixture()
  blockchain.getAccounts = callback => callback(null, ['sender'])
  const payload = { contractName: 'Live', contractABI: [], contractBytecode: '6000', funArgs: [], funAbi: { type: 'constructor', inputs: [] } }
  blockchain.event.trigger('initiatingTransaction', [1, { from: 'sender' }, payload])
  t.equal(payload.recorderContextGeneration, recorder.data._contextGeneration, 'bind the live transaction before any asynchronous receipt')
  recorder.clearAll()
  blockchain.event.trigger('transactionExecuted', [null, 'sender', null, '', false, { receipt: { contractAddress: '0x' + '1'.repeat(40), status: true } }, 1, payload])
  t.deepEqual(recorder.getAddressBook(), [], 'a late live receipt cannot restore cleared instances')
  t.end()
})

for (const oldFirst of [false, true]) test(`QA252 Clear instances isolates late deployment events (old first: ${oldFirst})`, t => {
  const { pending, submitted, blockchain, recorder, run } = fixture()
  const content = JSON.parse(scenario(3))
  content.transactions[0].record = { from: 'TSender', type: 'constructor', contractName: 'Counter', bytecode: '00', parameters: [], abi: 'a' }
  content.transactions.slice(1).forEach(tx => { tx.record.to = 'created{1}' })
  const ends = []; const oldEnds = []
  recorder.event.register('replayEnded', error => ends.push(error))
  run(JSON.stringify(content), error => oldEnds.push(error))
  recorder.clearAll()
  run(JSON.stringify(content), noop)
  const complete = (index, address) => {
    const tx = submitted[index]
    blockchain.event.trigger('transactionExecuted', [null, tx.from, tx.to, '', false, { receipt: { contractAddress: address, status: true } }, 1, tx.data])
    pending[index](null, {}, address)
  }
  if (oldFirst) complete(0, 'TOldContract')
  complete(1, 'TNewContract')
  if (!oldFirst) complete(0, 'TOldContract')
  t.equal(submitted[2].to, 'TNewContract', 'first write uses the new deployment')
  pending[2](null, {})
  t.equal(submitted[3].to, 'TNewContract', 'late old receipt cannot redirect the second write')
  pending[3](null, {})
  t.match(oldEnds[0], /instances cleared/, 'clear reports its actual cancellation reason')
  t.deepEqual(ends, [null], 'only the new batch finishes the visible replay')
  t.deepEqual(recorder.getAddressBook().map(x => x.address), ['TNewContract'])
  t.equal(submitted.length, 4, 'no old follow-up or automatic resend')
  t.end()
})

test('QA250 preflight rejection settles only its caller without replacing an earlier replay summary', t => {
  const { pending, recorder, run } = fixture()
  const ends = []; const rejected = []
  recorder.event.register('replayEnded', error => ends.push(error))
  run(scenario(), noop); pending[0](null, {})
  run(JSON.stringify({ transactions: [] }), error => rejected.push(error))
  recorder.run([], [], {}, {}, {}, noop, noop, noop, noop, noop, noop, null, error => rejected.push(error))
  t.deepEqual(ends, [null], 'preflight never emits a terminal event for a batch that did not start')
  t.equal(rejected.length, 2, 'both public entry points settle their scoped caller')
  t.equal(pending.length, 1, 'invalid input sends nothing')
  t.end()
})

test('QA250 unknown receipt or submission must not become a removable failed recording', t => {
  const { blockchain, recorder } = fixture()
  for (const [index, error, result, failed] of [
    [1, new Error('Receipt not available after lookup budget'), undefined, false],
    [2, 'Transaction submission is unconfirmed.', { broadcastUncertain: true, transactionHash: '0xsynthetic' }, false],
    [3, 'REVERT', { receipt: { status: false } }, true],
    [4, 'Transaction cancelled: declined in wallet. Nothing was broadcast.', undefined, true]
  ]) {
    recorder.append(index, { type: 'function', name: 'set' })
    blockchain.event.trigger('transactionExecuted', [error, 'TSender', 'TExisting', '', false, result, index])
    t.equal(recorder.getAll().transactions.find(tx => tx.timestamp === index).record.failed === true, failed, String(error))
  }
  blockchain.event.trigger('transactionExecuted', [null, 'TSender', 'TExisting', '', false, { receipt: { status: true } }, 1])
  t.notOk(recorder.getAll().transactions.find(tx => tx.timestamp === 1).record.failed, 'late success remains included')
  t.end()
})

test('TRONIDE-252: stale context completion cannot end or update a newer replay', t => {
  const { pending, blockchain, recorder, run } = fixture()
  const oldResults = []; const newResults = []; const globalEnds = []; const steps = []
  recorder.event.register('replayEnded', error => globalEnds.push(error))
  recorder.event.register('replayStepUpdated', (...args) => steps.push(args))
  const oldId = run(scenario(), error => oldResults.push(error))
  blockchain.event.trigger('contextChanged', [])
  const newId = run(scenario(2), error => newResults.push(error))
  t.notEqual(oldId, newId, 'batches have distinct identity across context reset')
  const stepsBefore = steps.slice()
  pending[0](null, {}, 'TOldAddress')
  t.match(oldResults[0], /context changed/, 'old caller receives only its own cancellation')
  t.deepEqual(newResults, [], 'new caller is still waiting')
  t.deepEqual(globalEnds, [], 'stale completion never ends the current UI batch')
  t.deepEqual(steps, stepsBefore, 'stale failure cannot replace the new running step')
  t.equal(recorder.data._replay, true, 'new batch remains active')
  t.deepEqual(recorder.data._createdContractsReverse, {}, 'old addresses never contaminate the new batch')
  recorder.abortReplay('old timer expired', oldId)
  t.equal(recorder.data._abortReplay, null, 'old timeout cannot abort the new batch')
  pending[1](null, {})
  t.equal(pending.length, 3, 'new batch proceeds to its second transaction')
  pending[2](null, {})
  t.deepEqual(newResults, [null], 'new caller succeeds exactly once')
  t.deepEqual(globalEnds, [null], 'only current completion ends the UI batch')
  t.equal(recorder.data._replay, false, 'current completion releases the replay lock')
  t.end()
})

test('TRONIDE-250: fresh failure stops the batch with consistent one-based progress', t => {
  const { pending, recorder, run } = fixture()
  const logs = []; const results = []
  recorder.event.register('replayEnded', (error, result) => results.push({ error, result }))
  const raw = scenario(4)
  run(raw, noop, text => logs.push(text))
  pending[0](null, {})
  pending[1](null, {})
  pending[2]('test provider rejection')
  t.equal(pending.length, 3, 'failure never submits the fourth transaction')
  t.equal(results.length, 1, 'one terminal result')
  t.match(results[0].error, /test provider rejection/, 'the original failure reason is retained')
  const { total, completed, failedIndex } = results[0].result
  t.deepEqual({ total, completed, failedIndex }, { total: 4, completed: 2, failedIndex: 2 }, 'UI receives exact stopped/remaining counts')
  t.equal(results[0].result.transactions.length, 3, 'earlier effects and the unproven failed submission remain visible')
  t.equal(results[0].result.receiptPending, true, 'empty synthetic receipts are not proof of confirmation')
  t.ok(logs.includes('Execution failed at step 3/4: test provider rejection'), 'terminal uses the same third-step position as the UI')
  t.equal(raw, scenario(4), 'the approved scenario is unchanged')
  t.end()
})

test('TRONIDE-250: replay progress is localized in both Chinese locales', t => {
  for (const locale of ['zh-CN', 'zh-TW']) {
    i18n.setLocale(locale, false)
    const { pending, run } = fixture()
    const logs = []
    run(scenario(), noop, text => logs.push(text))
    pending[0]('test provider rejection')
    t.ok(logs[0].startsWith('正在回放 1'), locale + ' translates the running message')
    t.match(logs[3], /第 1\/1 步.*test provider rejection/, locale + ' translates the failed step without altering the provider reason')
  }
  i18n.setLocale('en', false)
  t.end()
})

test('TRONIDE-252: new completion before the old callback preserves subsequent recording', t => {
  const { pending, blockchain, recorder, run } = fixture()
  const results = []
  recorder.event.register('replayEnded', error => results.push(error))
  const oldId = run(scenario(), noop)
  blockchain.event.trigger('contextChanged', [])
  run(scenario(), noop)
  recorder.abortReplay('old timeout while its provider is still pending', oldId)
  t.equal(recorder.data._abortReplay, null, 'pending old timeout is scoped too')
  pending[1](null, {})
  recorder.append(100, { name: 'new user transaction' })
  pending[0](null, {})
  t.deepEqual(results, [null], 'late old completion emits no second terminal event')
  t.equal(recorder.data.journal.length, 1, 'new live recording is not cleared by an old callback')
  t.equal(recorder.data.journal[0].timestamp, 100)
  t.end()
})
