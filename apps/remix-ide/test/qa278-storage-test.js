/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test'); const assert = require('node:assert/strict'); const fs = require('node:fs'); const path = require('node:path'); const Module = require('node:module'); const ts = require('typescript')
const file = path.resolve(__dirname, '../../../libs/remix-simulator/src/methods/blocks.ts')
const compiled = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText
const loaded = new Module(file, module); loaded.filename = file; loaded.paths = Module._nodeModulePaths(path.dirname(file)); loaded._compile(compiled, file)
const { Blocks } = loaded.exports
const address = '0x' + 'ab'.repeat(20); const slot = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc'
const word = n => '0x' + BigInt(n).toString(16).padStart(64, '0')
function fixture () {
  const reads = []; const values = new Map([[word(0), '01'], [word(1), '02'], [slot, 'ab'.repeat(20)]]); let failure
  const stateManager = { getStorage: async (addr, key) => { reads.push([addr.toString().toLowerCase(), '0x' + Buffer.from(key).toString('hex')]); if (failure) throw failure; return Buffer.from(values.get(reads.at(-1)[1]) || '', 'hex') } }
  // Legacy debug cache intentionally conflicts with live data and slot order.
  const blocks = new Blocks({ vm: () => ({ stateManager }), web3: () => ({ debug: { storageRangeAt: (_b, _t, _a, _p, _l, cb) => cb(null, { storage: { fake: { key: word(0), value: '0xff' } } }) } }) })
  const read = (position, block = 'latest', target = address) => new Promise((resolve, reject) => blocks.eth_getStorageAt({ params: [target, position, block] }, (error, value) => error ? reject(error) : resolve(value)))
  return { read, values, reads, fail: error => { failure = error } }
}
for (const tag of ['latest', 'pending', undefined]) test('QA278 exact live ERC1967 slot with ' + String(tag), async () => { const f = fixture(); assert.equal(await f.read(slot, tag), '0x' + '0'.repeat(24) + 'ab'.repeat(20)); assert.deepEqual(f.reads, [[address, slot]]) })
for (const position of ['0x0', '0x1', '0x' + 'e'.repeat(63), '0x' + 'f'.repeat(63), '0x' + 'f'.repeat(64), '0x' + 'f'.repeat(63) + 'e']) test('QA278 exact uint256 storage boundary ' + position, async () => { const f = fixture(); const expected = word(position === '0x0' ? 1 : position === '0x1' ? 2 : 0); assert.equal(await f.read(position), expected); assert.deepEqual(f.reads, [[address, word(position)]]) })
for (const position of ['-1', '0x', '0x' + 'f'.repeat(65), '0x1' + '0'.repeat(64), '0xg1', '1.5', null]) test('QA278 malformed storage position refuses ' + String(position), async () => { const f = fixture(); await assert.rejects(f.read(position)); assert.equal(f.reads.length, 0) })
for (const target of ['', '0x' + 'a'.repeat(39), '0x' + 'a'.repeat(41), '0x' + 'g'.repeat(40)]) test('QA278 malformed storage address refuses ' + target, async () => { const f = fixture(); await assert.rejects(f.read(slot, 'latest', target)); assert.equal(f.reads.length, 0) })
test('QA278 committed storage changes are visible immediately and empty is full zero word', async () => { const f = fixture(); assert.equal(await f.read('0x0'), word(1)); f.values.set(word(0), 'c8'); assert.equal(await f.read('0x0'), word(200)); f.values.delete(word(0)); assert.equal(await f.read('0x0'), word(0)) })
for (const tag of ['earliest', '0x0', '0x1', 'safe', 'finalized']) test('QA278 unsupported historical storage is not relabelled latest ' + tag, async () => { const f = fixture(); await assert.rejects(f.read(slot, tag)); assert.equal(f.reads.length, 0) })
test('QA278 live storage failure is preserved', async () => { const f = fixture(); const error = new Error('synthetic storage unavailable'); f.fail(error); await assert.rejects(f.read(slot), e => e === error) })
