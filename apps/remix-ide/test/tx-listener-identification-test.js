/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'CommonJS', target: 'ES2020', esModuleInterop: true } })
const solc = require('solc')
const { TxListener } = require('../../../libs/remix-lib/src/execution/txListener.ts')
const utils = require('../../../libs/remix-lib/src/util.ts')
const { EventManager } = require('../../../libs/remix-lib/src/eventManager.ts')

// Real compiler output, not hand-written bytecode or a mocked similarity score.
const compiled = JSON.parse(solc.compile(JSON.stringify({
  language: 'Solidity', sources: {
    'A.sol': { content: 'pragma solidity ^0.8.0; contract First { constructor(uint256) {} function first() external pure returns(uint){return 1;} }' },
    'B.sol': { content: 'pragma solidity ^0.8.0; contract Second { constructor(uint256) {} function second() external pure returns(uint){return 2;} }' }
  }, settings: { outputSelection: { '*': { '*': ['abi', 'evm.bytecode', 'evm.deployedBytecode', 'evm.methodIdentifiers'] } } }
})))
assert.equal((compiled.errors || []).filter(error => error.severity === 'error').length, 0)
const contracts = compiled.contracts
const target = contracts['B.sol'].Second
const listener = Object.create(TxListener.prototype)
listener._resolvedTransactions = {}

test('transaction logs prefer the actual deployed contract over an earlier similar contract', () => {
  for (const isCreation of [true, false]) {
    const key = isCreation ? 'bytecode' : 'deployedBytecode'
    const input = '0x' + target.evm[key].object
    assert.equal(utils.compareByteCode(input, '0x' + contracts['A.sol'].First.evm[key].object), true, 'fixture reaches the old fuzzy collision')
    const resolved = listener._tryResolveContract(input, contracts, isCreation)
    assert.equal(resolved.file, 'B.sol')
    assert.equal(resolved.name, 'Second')
    const call = listener._resolveFunction(resolved, { input: '0x' + target.evm.methodIdentifiers['second()'], hash: 'call-second', to: 'test-contract' }, false)
    assert.equal(call.fn, 'second()')
  }
})

test('exact contract identification accepts node hex and metadata variations', () => {
  const runtime = target.evm.deployedBytecode.object
  for (const input of [runtime, '0X' + runtime.toUpperCase(), utils.extractcborMetadata('0x' + runtime)]) {
    assert.equal(listener._tryResolveContract(input, contracts, false).file, 'B.sol')
  }
})

test('constructor arguments do not let an earlier fuzzy match win', () => {
  const input = '0x' + target.evm.bytecode.object + '2a'.padStart(64, '0')
  assert.equal(listener._tryResolveContract(input, contracts, true).file, 'B.sol')
  assert.equal(listener._tryResolveContract('0x', contracts, false), null)
})

test('late mined transactions retain original evidence without querying the new provider', () => {
  for (const change of ['provider', 'switch-back', 'same-provider-epoch']) {
    const udapp = new EventManager()
    const events = new EventManager()
    let provider = 'injected'
    let epoch = 0
    const context = {
      event: events,
      getProvider: () => provider,
      isVM: () => provider === 'vm',
      getProviderContextEpoch: () => epoch,
      web3: () => { throw new Error('Old transaction must not query current provider') }
    }
    const listener = new TxListener({ event: { udapp }, api: {} }, context)
    listener.startListening()
    const observed = []
    listener.event.register('newTransaction', (tx, receipt) => observed.push({ tx, receipt }))
    const operation = { pendingTransactionSnapshot: { workspace: 'request-owner' } }
    udapp.trigger('initiatingTransaction', [1, operation, {}])
    epoch++
    if (change !== 'same-provider-epoch') {
      provider = 'vm'
      events.trigger('contextChanged', [provider])
    }
    if (change === 'switch-back') {
      provider = 'injected'
      epoch++
      events.trigger('contextChanged', [provider])
    }
    const receipt = { status: true, gasUsed: 12, transactionHash: '0x123' }
    udapp.trigger('transactionExecuted', [null, 'from', null, 'data', false, { tx: { hash: '0x123' }, receipt }, 1, {}, operation])
    assert.equal(observed.length, 1)
    assert.equal(observed[0].receipt, receipt)
    assert.equal(observed[0].tx.envMode, 'injected')
    assert.equal(observed[0].tx.pendingTransactionSnapshot.workspace, 'request-owner')
    assert.equal(observed[0].tx.transactionCost, '12')
    listener.stopListening()
  }
})

test('VM listener rechecks context after pending transaction/result RPCs', async () => {
  for (const stage of ['transaction', 'execution-result', 'rejected-result']) {
    const udapp = new EventManager()
    const events = new EventManager()
    let epoch = 0
    let finishTransaction
    let finishResult
    let rejectResult
    let resultLookups = 0
    const originalWeb3 = { eth: {
      getTransaction: (_hash, callback) => { finishTransaction = callback },
      getExecutionResultFromSimulator: () => {
        resultLookups++
        return new Promise((resolve, reject) => { finishResult = resolve; rejectResult = reject })
      }
    } }
    const context = {
      event: events,
      getProvider: () => 'vm',
      isVM: () => true,
      getProviderContextEpoch: () => epoch,
      web3: () => {
        assert.equal(epoch, 0, 'old completion must not query the replacement VM')
        return originalWeb3
      }
    }
    const listener = new TxListener({ event: { udapp }, api: {} }, context)
    listener.startListening()
    const observed = []
    listener.event.register('newTransaction', (tx, receipt) => observed.push({ tx, receipt }))
    const operation = { pendingTransactionSnapshot: { workspace: 'request-owner' } }
    const tx = { hash: '0x123', input: '0x', to: null }
    const receipt = { status: true, gasUsed: 12, transactionHash: tx.hash }
    udapp.trigger('initiatingTransaction', [1, operation, {}])
    udapp.trigger('transactionExecuted', [null, 'from', null, 'data', false, { transactionHash: tx.hash, receipt }, 1, {}, operation])
    if (stage === 'transaction') {
      epoch++
      await finishTransaction(null, tx)
      assert.equal(resultLookups, 0, 'stale getTransaction callback does not start another RPC')
    } else {
      const completion = finishTransaction(null, tx)
      epoch++
      if (stage === 'rejected-result') rejectResult(new Error('Synthetic original VM unavailable'))
      else finishResult({ returnValue: Buffer.from([]) })
      await completion
      assert.equal(resultLookups, 1)
    }
    assert.equal(observed.length, 1)
    assert.equal(observed[0].receipt, receipt)
    assert.equal(observed[0].tx.envMode, 'vm')
    assert.equal(observed[0].tx.pendingTransactionSnapshot.workspace, 'request-owner')
    assert.equal(observed[0].tx.hash, tx.hash)
    listener.stopListening()
  }
})

test('QA251-33 live web3 listener keeps the captured workspace before contract resolution', () => {
  const udapp = new EventManager(); const events = new EventManager()
  const listener = new TxListener({ event: { udapp }, api: {} }, { event: events, getProvider: () => 'injected', isVM: () => false, getProviderContextEpoch: () => 1 })
  listener.startListening()
  const observed = []
  listener._resolve = (transactions, done) => { observed.push(...transactions); done() }
  const operation = { pendingTransactionSnapshot: { workspace: 'origin' } }
  udapp.trigger('initiatingTransaction', [1, operation, {}])
  operation.pendingTransactionSnapshot.workspace = 'later-workspace'
  udapp.trigger('transactionExecuted', [null, 'from', 'to', 'data', false, { tx: { hash: '0x123' }, receipt: { status: true } }, 1, {}, operation])
  assert.equal(observed.length, 1)
  assert.equal(observed[0].pendingTransactionSnapshot?.workspace, 'origin')
  listener.stopListening()
})

test('QA212 delayed receipt identifies its initiating compiler artifacts after workspace invalidation', () => {
  for (const nextContracts of [null, { 'A.sol': contracts['A.sol'] }]) {
    const udapp = new EventManager(); const events = new EventManager()
    let active = contracts
    const receipt = { status: true, blockNumber: 7000, contractAddress: '0x' + '1'.repeat(40), logs: [] }
    const subject = new TxListener({ event: { udapp }, api: { contracts: () => active, resolveReceipt: (_tx, done) => done(null, receipt) } }, { event: events, getProvider: () => 'injected', isVM: () => false, getProviderContextEpoch: () => 1 })
    subject.startListening()
    const observed = []
    subject.event.register('newTransaction', (tx, actualReceipt, compilerContracts) => observed.push({ tx, actualReceipt, compilerContracts }))
    const operation = { pendingTransactionSnapshot: { workspace: 'original-workspace' } }
    udapp.trigger('initiatingTransaction', [1, operation, {}])
    active = nextContracts
    const tx = { hash: '0x212', to: null, input: '0x' + target.evm.bytecode.object + '07'.padStart(64, '0') }
    udapp.trigger('transactionExecuted', [null, 'from', null, tx.input, false, { tx, receipt }, 1, {}, operation])
    assert.equal(observed.length, 1)
    assert.equal(subject.resolvedTransaction(tx.hash)?.contractName, 'Second', 'known card uses original artifacts, never missing or newly compiled workspace contracts')
    assert.equal(observed[0].actualReceipt, receipt)
    assert.equal(observed[0].compilerContracts, contracts, 'event decoder receives the same initiating ABI context')
    subject.stopListening()
  }
})

test('QA212 missing or unavailable initiating compiler metadata never blocks receipt delivery', () => {
  for (const throwing of [false, true]) {
    const udapp = new EventManager(); const events = new EventManager(); let reads = 0
    const receipt = { status: true, blockNumber: 7000 }
    const api = { resolveReceipt: (_tx, done) => done(null, receipt), ...(throwing ? { contracts: () => { reads++; throw new Error('compiler registry unavailable') } } : {}) }
    const subject = new TxListener({ event: { udapp }, api }, { event: events, getProvider: () => 'injected', isVM: () => false, getProviderContextEpoch: () => 1 })
    const observed = []; subject.event.register('newTransaction', (tx, result) => observed.push([tx, result])); subject.startListening()
    const operation = {}
    udapp.trigger('initiatingTransaction', [1, operation, {}])
    udapp.trigger('transactionExecuted', [null, 'from', null, '0x00', false, { tx: { hash: 'unknown', input: '0x00' }, receipt }, 1, {}, operation])
    assert.equal(observed.length, 1)
    assert.equal(observed[0][1], receipt)
    assert.equal(subject.resolvedTransaction('unknown'), undefined)
    assert.equal(reads, throwing ? 1 : 0, 'metadata failure is not retried against a later workspace')
    subject.stopListening()
  }
})

test('QA251 #35 a stale receipt keeps its initiating contracts without resolving against the new epoch', () => {
  const udapp = new EventManager(); const events = new EventManager()
  let epoch = 1; let provider = 'injected'; let active = contracts
  const receipt = { status: true, blockNumber: 7001, logs: [] }
  const listener = new TxListener({ event: { udapp }, api: { contracts: () => active } }, { event: events, getProvider: () => provider, isVM: () => false, getProviderContextEpoch: () => epoch })
  const observed = []
  listener.event.register('newTransaction', (...args) => observed.push(args))
  listener.startListening()
  try {
    const operation = { pendingTransactionSnapshot: { workspace: 'origin' } }
    udapp.trigger('initiatingTransaction', [1, operation, {}])
    epoch++; provider = 'web3'; active = null
    const tx = { hash: '0x25135', input: '0x00' }
    udapp.trigger('transactionExecuted', [null, 'from', null, tx.input, false, { tx, receipt }, 1, {}, operation])
    assert.equal(observed.length, 1)
    assert.equal(observed[0][1], receipt)
    assert.equal(observed[0][2], contracts)
    assert.equal(observed[0][0].envMode, 'injected')
    assert.deepEqual(observed[0][0].pendingTransactionSnapshot, { workspace: 'origin' })
    assert.equal(listener.resolvedTransaction(tx.hash), undefined)
  } finally { listener.stopListening() }
})
