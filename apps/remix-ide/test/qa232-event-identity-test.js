/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'CommonJS', esModuleInterop: true } })
const { EventsDecoder } = require('../../../libs/remix-lib/src/execution/eventsDecoder.ts')
const { ethers } = require('ethers')
const solc = require('solc')
const sources = { 'A.sol': { content: 'pragma solidity ^0.8.0; contract Twin { event Alpha(uint value); function emitAlpha() external { emit Alpha(17); } }' }, 'B.sol': { content: 'pragma solidity ^0.8.0; contract Twin { event Beta(uint value); function emitBeta() external { emit Beta(29); } }' } }
const output = JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', sources, settings: { outputSelection: { '*': { '*': ['abi'] } } } })))
assert.deepEqual((output.errors || []).filter(e => e.severity === 'error'), [])
const compiled = output.contracts
const decoder = Object.create(EventsDecoder.prototype)
function log (file, event, value) { const abi = new ethers.utils.Interface(compiled[file].Twin.abi); return { address: '0x' + (file === 'A.sol' ? 'ab' : 'cd').repeat(20), ...abi.encodeEventLog(abi.getEvent(event), [value]) } }
function decode (logs, contracts) { return new Promise((resolve, reject) => decoder._decodeEvents({}, logs, 'Twin', contracts, (err, result) => err ? reject(err) : resolve(result))) }
for (const reverse of [false, true]) {
  for (const [file, event, value] of [['A.sol', 'Alpha', 17], ['B.sol', 'Beta', 29]]) {
    test(`II4 distinct event ${file}:${event} preserves identity, reverse=${reverse}`, async () => {
      const contracts = reverse ? { 'B.sol': compiled['B.sol'], 'A.sol': compiled['A.sol'] } : compiled
      const actual = await decode([log(file, event, value)], contracts)
      assert.equal(actual.decoded[0].event, event)
      assert.equal(actual.decoded[0].args.value, String(value))
    })
  }
}
test('II4 single-contract ordinary control decodes the real ABI log', async () => {
  const actual = await decode([log('A.sol', 'Alpha', 17)], { 'A.sol': compiled['A.sol'] })
  assert.equal(actual.decoded[0].event, 'Alpha'); assert.equal(actual.decoded[0].args.value, '17')
})
test('II4 unknown event retains original topics and data', async () => {
  const unknown = { address: '0x' + 'ab'.repeat(20), topics: ['0x' + 'ff'.repeat(32)], data: '0x' }
  const actual = await decode([unknown], compiled)
  assert.deepEqual(actual.raw, [unknown]); assert.equal(actual.decoded[0].event, undefined)
  assert.deepEqual(actual.decoded[0].topics, unknown.topics); assert.equal(actual.decoded[0].data, unknown.data)
})

test('II4 mixed emitters retain every event in original receipt order without mutating artifacts', async () => {
  const before = JSON.stringify(compiled)
  const logs = [log('B.sol', 'Beta', 29), log('A.sol', 'Alpha', 17)]
  const actual = await decode(logs, compiled)
  assert.deepEqual(actual.decoded.map(entry => entry.event), ['Beta', 'Alpha'])
  assert.deepEqual(actual.decoded.map(entry => entry.args.value), ['29', '17'])
  assert.deepEqual(actual.decoded.map(entry => entry.from), logs.map(entry => entry.address))
  assert.deepEqual(actual.raw, logs); assert.equal(JSON.stringify(compiled), before)
})
test('II4 same-signature indexed layouts decode both emitters independent of source order', async () => {
  // QA267 replaces the old last-artifact control with both indexed counts.
  // Equal-arity ambiguity and exact emitter selection have separate controls.
  const a = { abi: [{ type: 'event', name: 'Shared', anonymous: false, inputs: [{ name: 'value', type: 'uint256', indexed: true }] }] }
  const b = { abi: [{ type: 'event', name: 'Shared', anonymous: false, inputs: [{ name: 'value', type: 'uint256', indexed: false }] }] }
  for (const reverse of [false, true]) {
    const contracts = reverse ? { 'B.sol': { Twin: b }, 'A.sol': { Twin: a } } : { 'A.sol': { Twin: a }, 'B.sol': { Twin: b } }
    for (const artifact of [a, b]) {
      const abi = new ethers.utils.Interface(artifact.abi)
      const logs = [{ address: '0x' + 'ab'.repeat(20), ...abi.encodeEventLog(abi.getEvent('Shared'), [43]) }]
      const actual = await decode(logs, contracts)
      assert.equal(actual.decoded[0].event, 'Shared'); assert.equal(actual.decoded[0].args.value, '43')
    }
  }
})
