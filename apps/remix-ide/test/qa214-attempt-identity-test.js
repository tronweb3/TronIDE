/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')
const { JSDOM } = require(require.resolve('jsdom', { paths: [path.dirname(require.resolve('nightwatch/package.json'))] }))
const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://qa.invalid' })
for (const key of ['window', 'document', 'Element', 'Node', 'HTMLElement']) global[key] = dom.window[key]
const { TransactionAttemptLogger } = require('../src/app/udapp/transaction-attempt-logger')
const source = fs.readFileSync(path.join(__dirname, '../src/blockchain/blockchain.js'), 'utf8')
const ast = ts.createSourceFile('blockchain.js', source, ts.ScriptTarget.Latest, true)
const names = ['deployContractAndLibraries', 'deployContractWithLibrary', 'createContract', 'runOrCallContractMethod']
const methods = []
function visit (node) {
  if (ts.isMethodDeclaration(node) && names.includes(node.name.getText(ast))) methods.push(node.getText(ast))
  ts.forEachChild(node, visit)
}
visit(ast)
assert.equal(methods.length, names.length)
const helper = path.join(__dirname, '../src/app/lib/transaction-attempt-context.js')
const Blockchain = vm.runInNewContext(ts.transpileModule('(class { ' + methods.join('\n') + ' })', { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText, {
  ...(fs.existsSync(helper) ? require(helper) : {}),
  txFormat: {
    buildData: (_name, _abi, _contracts, _create, _fun, _args, done) => done(null, { dataHex: '00' }),
    encodeConstructorCallAndLinkLibraries: (_object, _args, _constructor, _links, _refs, done) => done(null, { dataHex: '00' })
  },
  compilerSnapshot: value => value,
  inheritExternalPluginTransaction: () => {},
  isWalletRejectedBeforeBroadcast: () => false,
  console
})
const selected = { name: 'Same', object: {}, abi: [], getConstructorInterface: () => ({ inputs: [] }) }

for (const origin of ['deploy', 'linked-deploy', 'write']) {
  for (const order of [[0, 1], [1, 0]]) {
    test(`QA214 concurrent same-name ${origin} owns its receipt in completion order ${order}`, () => {
      const logger = new TransactionAttemptLogger(node => document.body.append(node))
      const callbacks = []
      const blockchain = new Blockchain()
      blockchain.runTx = (_tx, _confirm, _continue, _prompt, done) => callbacks.push(done)
      const log = (message, context) => logger.log(message, context)
      const start = () => {
        if (origin === 'write') blockchain.runOrCallContractMethod('Same', [], { type: 'function', name: 'set', stateMutability: 'nonpayable' }, {}, '', 'target', '', false, 'transact to Same.set', log, () => {}, () => {}, () => {}, () => {})
        else blockchain[origin === 'deploy' ? 'deployContractAndLibraries' : 'deployContractWithLibrary'](selected, '', { linkReferences: {} }, {}, { statusCb: log, finalCb () {} })
      }
      start(); start()
      assert.equal(callbacks.length, 2)
      const [first, second] = logger.attempts
      assert.equal(logger.attempts.length, 2)
      for (const index of order) callbacks[index](index === 0 ? new Error('revert-first') : null, { transactionHash: String(index + 1).repeat(64), receipt: { status: index === 1 } }, 'target')
      assert.equal(first.status, 'error', 'first call failed, regardless of callback order')
      assert.equal(second.status, 'success', 'second call succeeded, regardless of callback order')
      assert.equal(first.context.txResult.transactionHash, '1'.repeat(64))
      assert.equal(second.context.txResult.transactionHash, '2'.repeat(64))
      assert.equal(logger.attempts.length, 2, 'terminal callbacks must not invent extra attempts')
    })
  }
}

for (const mode of ['sync-noop', 'async-noop', 'reject', 'throw']) {
  test(`QA214 retry ${mode} cannot label a later unrelated operation as its continuation`, async () => {
    const logger = new TransactionAttemptLogger(node => document.body.append(node))
    const retry = () => {
      if (mode === 'throw') throw new Error('refused')
      if (mode === 'reject') return Promise.reject(new Error('refused'))
      if (mode === 'async-noop') return Promise.resolve()
    }
    logger.log('creation of Same pending...', { retry })
    const failed = logger.log('creation of Same errored: transaction signature timed out')
    failed.root.querySelector('[data-id=transactionAttemptRetry]').click()
    await new Promise(resolve => setImmediate(resolve))
    const later = logger.log('creation of Other pending...')
    assert.doesNotMatch(later.root.textContent, /Retry of Attempt/)
    assert.equal(logger.retrySource, null)
  })
}

for (const mode of ['missing-id', 'different-id', 'legacy-completion']) {
  test(`QA214 ${mode} completion cannot consume another identified pending attempt`, () => {
    const logger = new TransactionAttemptLogger(node => document.body.append(node))
    const operation = 'creation of IdentityProbe'
    const pending = logger.log(`${operation} pending...`, { attemptId: 'pending-owned' })
    const context = mode === 'legacy-completion' ? {} : { attemptId: mode === 'missing-id' ? 'never-started' : 'other-owned' }
    if (mode === 'different-id') logger.log(`${operation} pending...`, context)
    const completed = logger.log(`${operation} succeeded.`, { ...context, txResult: { transactionHash: '3'.repeat(64) } })
    assert.notEqual(completed, pending)
    assert.equal(pending.status, 'pending')
    assert.equal(completed.status, 'success')
    assert.equal(completed.context.txResult.transactionHash, '3'.repeat(64))
  })
}

test('QA214 legacy unidentified pending and terminal messages still share their own card', () => {
  const logger = new TransactionAttemptLogger(node => document.body.append(node))
  const pending = logger.log('creation of Legacy pending...')
  assert.equal(logger.log('creation of Legacy succeeded.'), pending)
  assert.equal(logger.attempts.length, 1)
})

for (const delayed of [false, true]) {
  test(`QA214 ${delayed ? 'async' : 'sync'} retry carries its explicit source without stealing an unrelated attempt`, async () => {
    const logger = new TransactionAttemptLogger(node => document.body.append(node))
    let release
    const gate = new Promise(resolve => { release = resolve })
    let received
    let continuation
    const retry = context => {
      received = context
      const start = () => { continuation = logger.log('creation of Retried pending...', { ...context, attemptId: 'retry-owned' }) }
      return delayed ? gate.then(start) : start()
    }
    logger.log('creation of Original pending...', { attemptId: 'original', retry })
    const failed = logger.log('creation of Original errored: transaction signature timed out', { attemptId: 'original' })
    failed.root.querySelector('[data-id=transactionAttemptRetry]').click()
    const unrelated = logger.log('creation of Other pending...', { attemptId: 'unrelated' })
    release()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(received?.retryOf, failed.number)
    assert.doesNotMatch(unrelated.root.textContent, /Retry of Attempt/)
    assert.match(continuation.root.textContent, new RegExp('Retry of Attempt ' + failed.number))
    assert.match(failed.root.textContent, new RegExp('Retry continued as Attempt ' + continuation.number))
    assert.equal(logger.retrySource, null)
  })
}

for (const [label, result, canRetry] of [
  ['proven wallet refusal', { walletRejected: true, broadcastStarted: false, nothingSent: true }, true],
  ['confirmed revert', { transactionHash: '4'.repeat(64), receipt: { result: 'REVERT' } }, true],
  ['confirmed RPC failure', { transactionHash: '4'.repeat(64), receipt: { status: '0x0' } }, true],
  ['missing receipt', { transactionHash: '4'.repeat(64) }, false],
  ['failure without transaction identity', { receipt: { status: false } }, false],
  ['broadcast uncertainty', { transactionHash: '4'.repeat(64), broadcastUncertain: true, receipt: { status: false } }, false],
  ['pending receipt', { transactionHash: '4'.repeat(64), receiptPending: true, receipt: { status: false } }, false]
]) {
  test(`QA214 ${label} ${canRetry ? 'offers' : 'never offers'} an explicit retry`, async () => {
    const logger = new TransactionAttemptLogger(node => document.body.append(node))
    const retries = []
    const attempt = logger.log('creation of Proxy pending...', { attemptId: label, retry: context => retries.push(context) })
    logger.log('creation of Proxy errored: provider execution ended', { attemptId: label, txResult: result })
    const button = attempt.root.querySelector('[data-id=transactionAttemptRetry]')
    assert.equal(Boolean(button), canRetry)
    assert.equal(retries.length, 0, 'retry must never be automatic')
    if (button) {
      button.click()
      await new Promise(resolve => setImmediate(resolve))
      assert.deepEqual(retries, [{ retryOf: attempt.number }])
    }
  })
}
