/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test'); const assert = require('node:assert/strict'); const fs = require('node:fs'); const path = require('node:path'); const Module = require('node:module'); const { createHash } = require('node:crypto')
const file = require.resolve('./qa275-configured-libraries-test.js'); const source = fs.readFileSync(file, 'utf8'); const end = source.indexOf('\nfor (const field of [')
assert.ok(end > 0)
const h = new Module(file, module); h.filename = file; h.paths = Module._nodeModulePaths(path.dirname(file)); h._compile(source.slice(0, end) + '\nmodule.exports={setup,meta,security};', file)
const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
function base58 (hex, version = 0x41) {
  const payload = Buffer.concat([Buffer.from([version]), Buffer.from(hex, 'hex')]); const sum = createHash('sha256').update(createHash('sha256').update(payload).digest()).digest().subarray(0, 4); const bytes = Buffer.concat([payload, sum]); let n = BigInt('0x' + bytes.toString('hex')); let text = ''
  while (n) { text = alphabet[Number(n % 58n)] + text; n /= 58n }
  for (const b of bytes) { if (b !== 0) break; text = '1' + text }
  return text
}
async function run (address) {
  const f = h.exports.setup(); const meta = h.exports.meta(); const metadata = { autoDeployLib: false, linkReferences: { 'One.sol': { One: address } } }; const contracts = JSON.stringify(f.contracts); const before = JSON.stringify(metadata); let callbacks = 0
  const result = await new Promise(resolve => f.chain.deployContractWithLibrary(f.selected, '7', metadata, f.contracts, { statusCb: () => {}, finalCb: (...args) => { callbacks++; resolve(args) } }, () => {}, meta))
  assert.equal(callbacks, 1); assert.equal(JSON.stringify(f.contracts), contracts); assert.equal(JSON.stringify(metadata), before)
  return { f, meta, result }
}
for (const hex of ['00'.repeat(20), '12'.repeat(20), 'abcdef0123456789'.repeat(2) + 'abcdef01']) {
  for (const [form, address] of [['EVM', '0x' + hex], ['TRON-hex', '41' + hex], ['Base58', base58(hex)]]) {
    test('QA250257 explicit ' + form + ' links exact payload ' + hex.slice(0, 6), async () => {
      const { f, meta, result } = await run(address); assert.equal(result[0], null); assert.equal(f.sent.length, 1)
      let expected = f.selected.object.evm.bytecode.object
      for (const { start, length } of f.selected.bytecodeLinkReferences['One.sol'].One) { assert.equal(length, 20); expected = expected.slice(0, start * 2) + hex + expected.slice((start + length) * 2) }
      assert.equal(f.sent[0].data.dataHex, expected + '0'.repeat(63) + '7')
      for (const key of Object.keys(meta)) assert.equal(f.sent[0][key], meta[key], key)
      assert.equal(h.exports.security.isExternalPluginTransaction(f.sent[0]), true)
    })
  }
}
test('QA250257 existing uppercase 0x address remains accepted without changing payload', async () => { const { f, result } = await run('0x' + 'AB'.repeat(20)); assert.equal(result[0], null); assert.equal(f.sent.length, 1); for (const { start, length } of f.selected.bytecodeLinkReferences['One.sol'].One) assert.equal(f.sent[0].data.dataHex.slice(start * 2, (start + length) * 2).toLowerCase(), 'ab'.repeat(20)) })
const valid = base58('12'.repeat(20))
const invalid = [
  ['empty', ''], ['null', null], ['number', 123], ['boolean', true], ['object', {}], ['array', []], ['word', 'not-an-address'], ['raw40', 'ab'.repeat(20)], ['spaces', ' ' + valid + ' '],
  ['checksum', valid.slice(0, -1) + (valid.endsWith('1') ? '2' : '1')], ['base58-short', valid.slice(1)], ['base58-long', valid + '1'],
  ...[19, 21].map(n => ['payload' + n, base58('12'.repeat(n))]), ...[0x40, 0x42].map(v => ['version' + v, base58('12'.repeat(20), v)]),
  ...[39, 41].flatMap(n => [['evm' + n, '0x' + 'a'.repeat(n)], ['tron' + n, '41' + 'a'.repeat(n)]]), ['nonhex', '41' + 'g'.repeat(40)]
]
for (const [name, value] of invalid) test('QA250257 malformed ' + name + ' rejects before submission and leaves artifacts untouched', async () => { const { f, result } = await run(value); assert.ok(result[0]); assert.equal(f.sent.length, 0); assert.equal(result[3].preflightRejected, true); assert.equal(result[3].broadcastStarted, false); assert.equal(result[3].nothingSent, true) })
