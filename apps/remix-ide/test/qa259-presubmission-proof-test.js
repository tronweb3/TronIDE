'use strict'
const test = require('node:test'); const assert = require('node:assert/strict')
const { compileFunction } = require('node:vm')
const fs = require('node:fs'); const path = require('node:path'); const { createRequire } = require('node:module')
const root = path.resolve(__dirname, '../../..'); const req = createRequire(path.join(root, 'package.json')); const ts = req('typescript')
const file = path.join(root, 'libs/remix-lib/src/execution/txRunnerWeb3.ts')
const source = fs.readFileSync(file, 'utf8'); const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
const declaration = ast.statements.find(n => ts.isClassDeclaration(n) && n.name.text === 'TxRunnerWeb3')
const method = declaration.members.find(n => n.name?.getText(ast) === 'runInNode')
const code = ts.transpileModule('class Harness { ' + method.getText(ast) + ' }', { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText
const Harness = compileFunction(code + ';return Harness', ['TRANSACTION_CANCELLED_ERROR', 'takeVMPreExecutionFailure'])('Transaction cancelled before submission', error => req(root + '/libs/remix-lib/src/execution/pre-execution-failure').takeVMPreExecutionFailure(error))
process.env.TS_NODE_PROJECT = root + '/libs/remix-simulator/tsconfig.json'; req('ts-node/register')
const { createReplayOutcome } = req(root + '/apps/remix-ide/src/app/lib/replay-outcome')
const hash = 'ab'.repeat(32)
function fixture (mode, noConfirm = false) {
  const h = new Harness(); const sends = []; const callbacks = []; let cancelled = mode === 'initial-cancel'; let later
  h._api = { isVM: () => true, config: { getUnpersistedProperty: () => noConfirm }, detectNetwork (cb) { if (mode === 'network-cancel') cancelled = true; cb(mode === 'network-error' ? new Error('network probe unavailable') : null, { name: 'VM' }); if (mode === 'duplicate-network-pending') cb(null, { name: 'VM' }); if (mode === 'late-network-error-pending') cb(new Error('late probe error')) } }
  h.getWeb3 = () => ({ eth: { estimateGas (_tx, cb) { if (mode === 'estimate-cancel') cancelled = true; cb(mode === 'estimate-error' ? new Error('insufficient balance') : mode === 'invalid-rpc' ? new Error('Invalid JSON RPC response') : null, mode === 'limit' ? 101 : mode === 'block-limit' ? 80 : 10) } } })
  h.currentblockGasLimit = () => 50
  h._executeTx = (tx, network, fee, api, prompt, cb) => { sends.push(tx); if (mode.endsWith('-pending')) return; cb(mode === 'after-entry' ? new Error('response unavailable') : null, mode === 'after-entry' ? undefined : { transactionHash: hash, receipt: { status: true } }) }
  const confirm = (_network, _tx, _gas, proceed, reject) => {
    if (mode === 'confirmation-cancel') cancelled = true
    if (mode === 'decline') { later = proceed; reject(new Error('declined')); return }
    proceed(null); if (mode === 'duplicate-confirm-pending') proceed(null)
  }
  const force = (error, proceed, reject) => {
    if (mode === 'estimate-error') assert.match(error.message, /insufficient balance/)
    if (['estimate-error', 'limit', 'block-limit'].includes(mode)) { later = proceed; reject(); return }
    proceed()
  }
  h.runInNode('synthetic-from', undefined, '0x00', '0', 0, 0, 100, false, 1, { isCancelled: () => cancelled }, confirm, force, () => {}, (error, result) => callbacks.push({ error, result }))
  return { sends, callbacks, later: () => later?.() }
}
for (const mode of ['initial-cancel', 'estimate-cancel', 'invalid-rpc', 'estimate-error', 'network-cancel', 'network-error', 'confirmation-cancel', 'decline', 'limit', 'block-limit']) {
  test('QA259 proven pre-execution ' + mode + ' does not invent an uncertain transaction', () => {
    const f = fixture(mode); assert.equal(f.sends.length, 0); assert.equal(f.callbacks.length, 1, 'every pre-execution failure settles once')
    assert.ok(f.callbacks[0].error)
    const outcome = createReplayOutcome(); outcome.record(0, {}, f.callbacks[0].error, f.callbacks[0].result)
    assert.deepEqual(outcome.snapshot(), { transactions: [], priorTransactions: false, nothingSent: true, receiptPending: false })
    assert.equal(outcome.formatFailure(f.callbacks[0].error), f.callbacks[0].error, 'do not append earlier-transactions warning')
  })
}
for (const noConfirm of [false, true]) {
  test('QA259 execution-entry error remains unknown noConfirm=' + noConfirm, () => {
    const f = fixture('after-entry', noConfirm); assert.equal(f.sends.length, 1); assert.equal(f.callbacks.length, 1)
    const outcome = createReplayOutcome(); outcome.record(0, {}, f.callbacks[0].error, f.callbacks[0].result)
    assert.equal(outcome.snapshot().receiptPending, true); assert.equal(outcome.snapshot().nothingSent, false)
  })
  test('QA259 valid VM execution retains the confirmed hash noConfirm=' + noConfirm, () => {
    const f = fixture('valid', noConfirm); assert.equal(f.sends.length, 1); assert.equal(f.callbacks.length, 1); assert.equal(f.callbacks[0].error, null)
    const outcome = createReplayOutcome(); outcome.record(0, {}, null, f.callbacks[0].result)
    assert.equal(outcome.snapshot().transactions[0].transactionHash, hash); assert.equal(outcome.snapshot().transactions[0].status, 'confirmed')
  })
}
test('QA259 earlier confirmed transaction survives a later balance refusal', () => {
  const f = fixture('estimate-error'); const outcome = createReplayOutcome(); outcome.record(0, {}, null, { transactionHash: hash, receipt: { status: true } }); outcome.record(1, {}, f.callbacks[0].error, f.callbacks[0].result)
  assert.equal(outcome.snapshot().transactions.length, 1); assert.equal(outcome.snapshot().nothingSent, false); assert.equal(outcome.snapshot().receiptPending, false); assert.equal(outcome.snapshot().transactions[0].transactionHash, hash)
})
for (const mode of ['decline', 'estimate-error']) {
  test('QA259 stale proceed after settled ' + mode + ' cannot execute', () => {
    const f = fixture(mode); f.later(); assert.equal(f.sends.length, 0); assert.equal(f.callbacks.length, 1)
  })
}

for (const mode of ['duplicate-confirm-pending', 'duplicate-network-pending', 'late-network-error-pending']) {
  test('QA259 ' + mode + ' cannot start two executions while the first is pending', () => {
    const f = fixture(mode, mode !== 'duplicate-confirm-pending'); assert.equal(f.callbacks.length, 0); assert.equal(f.sends.length, 1)
  })
}

for (const conflict of [
  { transactionHash: hash }, { txID: hash }, { txHash: hash }, { txid: hash },
  { receipt: { status: true } }, { receipt: { status: false } }, { tx: {} },
  { priorTransactions: true }, { broadcastUncertain: true }, { receiptPending: true },
  { broadcastStarted: true }, { nothingSent: false }
]) {
  test('QA259 submission evidence wins over contradictory no-execution flags ' + JSON.stringify(conflict), () => {
    const outcome = createReplayOutcome()
    outcome.record(0, {}, new Error('ambiguous provider result'), { preflightRejected: true, broadcastStarted: false, nothingSent: true, ...conflict })
    assert.equal(outcome.snapshot().transactions.length, 1); assert.equal(outcome.snapshot().nothingSent, false)
  })
}
test('QA259 local VM error proof cannot be copied, serialized, forged or consumed twice', () => {
  const { markVMPreExecutionFailure, takeVMPreExecutionFailure } = req(root + '/libs/remix-lib/src/execution/pre-execution-failure')
  const error = new Error('owned local rejection'); assert.equal(markVMPreExecutionFailure(error), error)
  assert.equal(takeVMPreExecutionFailure(new Error(error.message)), false)
  assert.equal(takeVMPreExecutionFailure({ ...error, preflightRejected: true }), false)
  assert.equal(takeVMPreExecutionFailure(JSON.parse(JSON.stringify(error))), false)
  assert.equal(takeVMPreExecutionFailure(error), true); assert.equal(takeVMPreExecutionFailure(error), false)
})
