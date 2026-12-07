/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { ethers } = require('ethers')
require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'CommonJS', target: 'ES2020', esModuleInterop: true } })
const { TxListener } = require('../../../libs/remix-lib/src/execution/txListener.ts')
const { EventManager } = require('../../../libs/remix-lib/src/eventManager.ts')

const coder = ethers.utils.defaultAbiCoder
const iface = new ethers.utils.Interface(['function flag(uint256 n) returns (bool)', 'function pay(uint256 n) returns (uint256)', 'function note(uint256 n) returns (string)', 'function word(uint256 n) returns (bytes32)', 'error Denied(uint256)'])
const code = '600160005260206000f3'
const artifact = {
  abi: JSON.parse(iface.format(ethers.utils.FormatTypes.json)),
  evm: { deployedBytecode: { object: code }, methodIdentifiers: Object.fromEntries(Object.keys(iface.functions).map(fn => [fn, iface.getSighash(fn).slice(2)])) }
}
const contracts = { 'Receipt.sol': { Receipt: artifact } }
const to = '0x' + '12'.repeat(20)
const reason = '0x08c379a0' + coder.encode(['string'], ['qa-marker denied']).slice(2)
const panic = '0x4e487b71' + coder.encode(['uint256'], [0x11]).slice(2)

function fixture (route, execResult) {
  const udapp = new EventManager()
  const web3 = { eth: { getCode: (_to, done) => done(null, '0x' + code), getExecutionResultFromSimulator: async () => execResult }, fullNode: { request: async () => ({ runtimecode: code }) } }
  const context = { event: new EventManager(), isVM: () => route !== 'injected', getProvider: () => route === 'injected' ? 'injected' : 'vm', web3: () => web3 }
  const listener = new TxListener({ event: { udapp }, api: { contracts: () => contracts } }, context)
  if (route === 'cached') listener._contractCache()[to] = { name: 'Receipt', object: artifact }
  return { listener, udapp }
}
async function resolveOutput (route, receipt, method, bytes, txStatus) {
  const { listener } = fixture(route)
  const tx = { hash: 'fixture', to, input: iface.encodeFunctionData(method, [1]), returnValue: bytes, status: txStatus }
  const result = await new Promise((resolve, reject) => listener._resolveTx(tx, receipt, (err, value) => err ? reject(err) : resolve(value)))
  assert.equal(result.function.fn, method + '(uint256)')
  assert.equal(result.function.params['uint256 n'].toString(), '1', 'failed input is still decoded')
  assert.equal(tx.returnValue, bytes, 'raw output stays available to the terminal')
  assert.equal(listener.resolvedTransaction(tx.hash), result.function, 'check the actual cached terminal record')
  return result.function.decodedReturnValue
}

for (const [title, method, receipt, bytes, route] of [
  ['reason/bool', 'flag', { status: false }, reason, 'cached'],
  ['reason/uint', 'pay', { status: '0x0' }, reason, 'vm'],
  ['reason/string', 'note', { receipt: { result: 'REVERT' } }, reason, 'injected'],
  ['panic', 'flag', { status: 0 }, panic, 'vm'],
  ['custom error', 'flag', { result: 'FAILED', status: true }, iface.encodeErrorResult('Denied', [1]), 'cached'],
  ['empty revert bytes', 'note', { receipt: { result: 'OUT_OF_ENERGY' } }, '0x', 'injected'],
  ['revert without a selector', 'flag', { status: 'REVERTED' }, coder.encode(['bool'], [true]), 'cached'],
  ['partial receipt without an execution outcome', 'flag', { blockNumber: 10 }, reason, 'cached']
]) {
  test('QA306 mined output stays absent: ' + title, async () => {
    assert.equal(await resolveOutput(route, receipt, method, bytes, true), undefined)
  })
}
for (const [method, type, value, receipt] of [
  ['flag', 'bool', true, { status: true }], ['flag', 'bool', false, { status: 1 }],
  ['pay', 'uint256', 0, { status: '0x1' }], ['pay', 'uint256', 102, { receipt: { result: 'SUCCESS' } }],
  ['note', 'string', 'ok', { status: 'SUCCEEDED' }],
  ...['08c379a0', '4e487b71'].map(prefix => ['word', 'bytes32', '0x' + prefix.padEnd(64, '0'), { status: true }])
]) {
  test(`QA306 successful ${type} output is not filtered: ${value}`, async () => {
    assert.deepEqual(await resolveOutput('cached', receipt, method, coder.encode([type], [value])), { 0: `${type}: ${value}` })
  })
}
for (const [title, exceptionError, receipt, expected] of [
  ['normal call without mined status', undefined, undefined, { 0: 'bool: false' }],
  ['VM call returned revert bytes without an RPC error', { error: 'revert' }, undefined, undefined],
  ['call with explicit failed receipt', undefined, { status: false }, undefined]
]) {
  test('QA306 read-only execution: ' + title, async () => {
    const bytes = expected ? coder.encode(['bool'], [false]) : reason
    const { listener, udapp } = fixture('cached', { returnValue: bytes, exceptionError })
    listener.startListening()
    try {
      const received = new Promise(resolve => listener.event.register('newCall', tx => resolve(tx)))
      udapp.trigger('callExecuted', [null, 'sender', to, iface.encodeFunctionData('flag', [1]), true, { transactionHash: 'call', receipt }])
      const call = await received
      assert.equal(call.returnValue, bytes)
      assert.deepEqual(listener.resolvedTransaction(call.hash).decodedReturnValue, expected)
    } finally { listener.stopListening() }
  })
}
