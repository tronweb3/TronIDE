/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'CommonJS', target: 'ES2020', esModuleInterop: true } })
const { TxRunnerWeb3 } = require('../../../libs/remix-lib/src/execution/txRunnerWeb3.ts')
const history = require('../src/app/lib/tron-transaction-history')
const intelligence = import('../src/app/udapp/ai-transaction-intelligence.js')
const hash = 'a'.repeat(64)
const log = { address: '11'.repeat(20), topics: ['22'.repeat(32)], data: '00'.repeat(32), privateDetail: 'must-not-be-exported' }
const receipt = (extra = {}) => ({ id: hash, blockNumber: 1, receipt: { result: 'SUCCESS' }, contract_address: '41' + '33'.repeat(20), log: [structuredClone(log)], ...extra })
async function status (input) { return (await intelligence).normalizeAITransactionStatus({ txHash: hash, receipt: input }) }

async function normalResult (info) {
  const tronWeb = {
    fullNode: { host: 'https://nile.trongrid.io' },
    defaultAddress: { base58: 'TFromAddress' },
    transactionBuilder: { triggerSmartContract: async () => ({ result: { result: true } }) },
    trx: { sign: async () => ({}), sendRawTransaction: async () => ({ result: true, transaction: { txID: hash } }), getUnconfirmedTransactionInfo: async () => info }
  }
  tronWeb.trx.tronWeb = tronWeb
  const runner = new TxRunnerWeb3({ isVM: () => false, detectNetwork: callback => callback(null, { name: 'TRON', id: 'nile' }) }, () => tronWeb, () => 0)
  const args = { from: 'TFromAddress', to: 'TContractAddress', data: '0x', value: '0', tokenId: '0x0', tokenValue: '0x0', gasLimit: '0x1', useCall: false, pendingTransactionSnapshot: { account: 'TFromAddress', network: 'TRON/nile' } }
  return new Promise(resolve => runner.runInTron(args, null, (_, proceed) => proceed(), null, (error, result) => resolve({ error, result })))
}

for (const outcome of ['SUCCESS', 'OUT_OF_ENERGY']) {
  test('QA250 #66 recovered native receipt matches actual runner history format: ' + outcome, async () => {
    const info = receipt({ receipt: { result: outcome } }); const original = structuredClone(info)
    const normal = await normalResult(info); assert.equal(Boolean(normal.error), outcome !== 'SUCCESS')
    const recovered = await status(info)
    assert.equal(recovered.status, outcome === 'SUCCESS' ? 'success' : 'reverted')
    const expected = [{ index: 0, address: '0x' + '11'.repeat(20), topics: ['0x' + '22'.repeat(32)], data: '0x' + '00'.repeat(32), eventName: null, truncated: false }]
    assert.deepEqual(recovered.receiptEvidence.logs, expected)
    assert.deepEqual(recovered.receiptEvidence.logs, history.normalizeLogs(normal.result.receipt))
    assert.equal(recovered.receiptEvidence.contractAddress, '0x' + '33'.repeat(20))
    assert.equal(recovered.receiptEvidence.contractAddress, normal.result.receipt.contractAddress)
    assert.deepEqual(info, original, 'neither path mutates provider receipt or nested topics')
  })
}

test('QA250 #66 Web3 evidence and already prefixed native logs do not gain another prefix', async () => {
  const canonical = { address: '0x' + log.address, topics: ['0x' + log.topics[0]], data: '0x' + log.data }
  for (const info of [receipt({ log: [canonical] }), receipt({ logs: [canonical], contractAddress: '0x' + '33'.repeat(20) })]) {
    const original = structuredClone(info); const result = await status(info)
    assert.deepEqual(result.receiptEvidence.logs, history.normalizeLogs({ logs: [canonical] }))
    assert.equal(result.receiptEvidence.contractAddress, '0x' + '33'.repeat(20))
    assert.deepEqual(info, original)
  }
})

test('QA250 #66 empty and omitted native fields preserve bounded evidence without invented events', async () => {
  assert.deepEqual((await status(receipt({ log: [] }))).receiptEvidence.logs, [])
  assert.equal((await status(receipt({ log: undefined }))).receiptEvidence.logs, undefined)
  const partial = await status(receipt({ log: [{ address: log.address }] }))
  assert.deepEqual(partial.receiptEvidence.logs[0], { index: 0, address: '0x' + log.address, topics: ['0x'], data: '0x', eventName: null, truncated: false })
  const malformed = await status(receipt({ log: [null, { address: 7, topics: [null], data: 8 }] }))
  assert.equal(malformed.receiptEvidence.logs.length, 2)
})

test('QA250 #66 native event count and topic truncation retain their existing boundaries', async () => {
  for (const count of [63, 64, 65]) {
    const result = await status(receipt({ log: Array.from({ length: count }, () => structuredClone(log)) }))
    assert.equal(result.receiptEvidence.eventLogCount, count)
    assert.equal(result.receiptEvidence.logs.length, Math.min(count, 64))
    assert.equal(result.receiptEvidence.eventsTruncated, count > 64)
  }
  for (const count of [7, 8, 9]) {
    const result = await status(receipt({ log: [{ ...log, topics: Array(count).fill('22'.repeat(32)) }] }))
    assert.equal(result.receiptEvidence.logs[0].topics.length, Math.min(count, 8))
    assert.equal(result.receiptEvidence.logs[0].truncated, count > 8)
    assert.equal(result.receiptEvidence.logs[0].topics[0], '0x' + '22'.repeat(32))
  }
})

test('QA250 #66 data is bounded after native prefixing and contract address limits remain intact', async () => {
  for (const length of [2047, 2048, 2049]) {
    const result = await status(receipt({ log: [{ ...log, data: 'a'.repeat(length - 2) }] }))
    assert.equal(result.receiptEvidence.logs[0].data, ('0x' + 'a'.repeat(length - 2)).slice(0, 2048))
    assert.equal(result.receiptEvidence.logs[0].truncated, length > 2048)
  }
  for (const length of [127, 128, 129]) {
    const address = 'x'.repeat(length)
    assert.equal((await status(receipt({ contract_address: address }))).receiptEvidence.contractAddress, length <= 128 ? address : undefined)
  }
})

test('QA250 #66 non-final and foreign receipts cannot contribute recovered evidence', async () => {
  for (const info of [receipt({ receipt: {} }), receipt({ id: 'b'.repeat(64) })]) assert.equal((await status(info)).receiptEvidence, undefined)
})

test('QA250 #66 native address and topic text keep their existing post-prefix limits', async () => {
  for (const length of [63, 64, 65]) {
    const result = await status(receipt({ log: [{ ...log, address: 'a'.repeat(length - 2) }] }))
    assert.equal(result.receiptEvidence.logs[0].address, ('0x' + 'a'.repeat(length - 2)).slice(0, 64))
  }
  for (const length of [127, 128, 129]) {
    const result = await status(receipt({ log: [{ ...log, topics: ['a'.repeat(length - 2)] }] }))
    assert.equal(result.receiptEvidence.logs[0].topics[0], ('0x' + 'a'.repeat(length - 2)).slice(0, 128))
  }
})

test('QA250 #66 conversion never visits events or topics beyond the existing evidence limit', async () => {
  const logs = Array.from({ length: 65 }, () => structuredClone(log))
  Object.defineProperty(logs, 64, { get: () => assert.fail('event outside retained evidence was visited') })
  const topics = Array(9).fill('22'.repeat(32))
  Object.defineProperty(topics, 8, { get: () => assert.fail('topic outside retained evidence was visited') })
  logs[0].topics = topics
  const result = await status(receipt({ log: logs }))
  assert.equal(result.receiptEvidence.logs.length, 64)
  assert.equal(result.receiptEvidence.logs[0].topics.length, 8)
})
