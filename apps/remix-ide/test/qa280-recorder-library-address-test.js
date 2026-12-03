/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { EventManager, loadRecorderModel, addressToHex } = require('./helpers/recorder-model-fixture')
const { resolveRecordedLibraries } = require('../src/app/tabs/runTab/model/recorded-libraries')
const { isUiError, uiErrorMessage } = require('../../../libs/remix-ui/i18n/messages')
const runtime = require('../../../libs/remix-ui/i18n/runtime')
require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'CommonJS', target: 'ES2020' } })
const format = require('../../../libs/remix-lib/src/execution/txFormat.ts')
const hex = '1234567890abcdef1234567890abcdef12345678'
const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
function base58 (payload = hex, version = 0x41) {
  const data = Buffer.concat([Buffer.from([version]), Buffer.from(payload, 'hex')])
  const sum = createHash('sha256').update(createHash('sha256').update(data).digest()).digest().subarray(0, 4)
  const bytes = Buffer.concat([data, sum]); let n = BigInt('0x' + bytes.toString('hex')); let text = ''
  while (n) { text = alphabet[Number(n % 58n)] + text; n /= 58n }
  for (const b of bytes) { if (b !== 0) break; text = '1' + text }
  return text
}
const refs = { 'Main.sol': { L: [{ start: 2, length: 20 }] } }
const bytecode = '6000' + '_'.repeat(40) + '6001'
function scenario (value, timestamp = 1) {
  return {
    accounts: {},
    abis: { a: [] },
    linkReferences: { 'Main.sol:L': value },
    transactions: [
      { timestamp, record: { type: 'constructor', from: 'sender', abi: 'a', contractName: 'L', bytecode: '6000', parameters: [] } },
      { timestamp: 2, record: { type: 'constructor', from: 'sender', abi: 'a', contractName: 'Main', bytecode, parameters: [], linkReferences: refs } }
    ]
  }
}
function replay (value, generated = '0x' + 'ab'.repeat(20), timestamp = 1) {
  const sent = []; const alerts = []; const events = []; const ended = []; const steps = []
  const Recorder = loadRecorderModel({ linkLibraryStandardFromlinkReferences: format.linkLibraryStandardFromlinkReferences.bind(format) })
  const recorder = new Recorder({
    event: new EventManager(),
    runTx: (record, c, a, p, cb) => {
      sent.push(record)
      cb(null, { transactionHash: String(sent.length).repeat(64), receipt: { status: true } }, generated)
    }
  })
  recorder.append('previous', { name: 'preserved', type: 'function' })
  recorder.event.register('replayStarted', () => events.push('started'))
  recorder.event.register('replayEnded', () => events.push('ended'))
  recorder.event.register('replayStepUpdated', (index, status, error) => steps.push({ index, status, error }))
  const input = scenario(value, timestamp); const bytes = JSON.stringify(input)
  recorder.runScenario(bytes, () => {}, () => {}, m => alerts.push(m), () => {}, () => {}, () => {}, null, (error, result) => ended.push({ error, result }))
  assert.equal(ended.length, 1)
  assert.equal(JSON.stringify(input), bytes)
  return { recorder, input, bytes, sent, alerts, events, steps, ...ended[0] }
}
for (const [name, address] of [['0x', '0x' + hex], ['uppercase', '0x' + hex.toUpperCase()], ['41', '41' + hex], ['Base58', base58()]]) {
  test('QA280 fixed ' + name + ' links the exact20byte payload before two sends', () => {
    const f = replay(address)
    assert.ifError(f.error); assert.equal(f.sent.length, 2)
    assert.equal(f.sent[1].data.contractBytecode, '6000' + hex + '6001')
    assert.equal(f.result.completed, 2); assert.equal(f.result.nothingSent, false)
  })
}
const valid = base58()
const invalid = [
  ['missing', undefined], ['empty', ''], ['blank', ' '], ['null', null], ['number', 123], ['boolean', true], ['array', []], ['object', {}], ['placeholder', '<address>'],
  ['spaces', ' ' + valid + ' '], ['word', 'not-an-address'], ['raw40', hex], ['nonhex', '41' + 'g'.repeat(40)],
  ['checksum', valid.slice(0, -1) + (valid.endsWith('1') ? '2' : '1')], ['short-base58', valid.slice(1)], ['long-base58', valid + '1'],
  ...[19, 21].map(n => ['base58-payload-' + n, base58('12'.repeat(n))]),
  ...[0x40, 0x42].map(v => ['version-' + v, base58(hex, v)]),
  ...[39, 41].flatMap(n => [['0x-digits-' + n, '0x' + 'a'.repeat(n)], ['41-digits-' + n, '41' + 'a'.repeat(n)]]),
  ['created-empty', 'created{}'], ['created-malformed', 'created{1}trailer']
]
for (const [name, address] of invalid) {
  test('QA280 later fixed ' + name + ' prevents the entire batch before step1', () => {
    const f = replay(address)
    assert.ok(f.error); assert.equal(f.sent.length, 0)
    assert.equal(isUiError(f.error), true)
    assert.match(f.error.message, /No transaction was sent\./)
    assert.deepEqual(f.events, [])
    assert.equal(f.result.nothingSent, true); assert.equal(f.result.receiptPending, false)
    assert.deepEqual(f.result.transactions, [])
    assert.equal(f.recorder.getAll().transactions[0].record.name, 'preserved')
    assert.equal(f.recorder.data._replay, false)
  })
}
for (const key of [1, 'legacy-key']) {
  for (const address of ['0x' + hex, '41' + hex, base58()]) {
    test('QA280 created reference ' + key + ' normalizes generated ' + address.slice(0, 4), () => {
      const f = replay('created{' + key + '}', address, key)
      assert.ifError(f.error); assert.equal(f.sent.length, 2)
      assert.equal(f.sent[1].data.contractBytecode, '6000' + hex + '6001')
    })
  }
}
test('QA280 invalid generated address preserves exactly one earlier confirmed effect', () => {
  for (const [locale, word] of [['en', 'Invalid address'], ['zh-CN', '地址无效'], ['zh-TW', '位址無效']]) {
    runtime.setLocale(locale, false)
    try {
      const f = replay('created{1}', 'invalid-generated-address')
      assert.ok(f.error); assert.equal(f.sent.length, 1)
      assert.equal(f.result.completed, 1); assert.equal(f.result.nothingSent, false)
      assert.equal(f.result.transactions.length, 1); assert.equal(f.result.transactions[0].status, 'confirmed')
      assert.match(f.error.message || f.error, /1 transaction/)
      const failedStep = f.steps.find(step => step.status === 'failed')
      assert.equal(typeof failedStep.error, 'string', 'the actual row.title consumer requires a string')
      assert.match(failedStep.error, /Main.sol:L/)
      assert.ok(failedStep.error.includes(word))
      assert.doesNotMatch(failedStep.error, /\[object Object\]/)
    } finally { runtime.setLocale('en', false) }
  }
})
test('QA280 qualified references and explicit precedence remain intact without mutation', () => {
  const records = [{ record: { linkReferences: refs } }, { record: { linkReferences: { 'Other.sol': { L: [{ start: 0, length: 20 }] } } } }]
  const input = { 'Main.sol:L': '41' + hex, 'Other.sol:L': '0x' + 'ab'.repeat(20) }; const before = JSON.stringify(input)
  assert.deepEqual({ ...resolveRecordedLibraries(records, input, addressToHex) }, { 'Main.sol:L': '0x' + hex, 'Other.sol:L': '0x' + 'ab'.repeat(20) })
  assert.throws(() => resolveRecordedLibraries(records, { L: '0x' + hex }, addressToHex), /ambiguous/)
  assert.equal(JSON.stringify(input), before)
})
test('QA280 invalid fixed address keeps owned descriptor at the actual preflight boundary', () => {
  const f = replay('not-an-address')
  assert.equal(isUiError(f.error), true)
  const copy = uiErrorMessage(f.error)
  for (const [locale, text] of [['en', 'Replay did not start. No transaction was sent. Invalid address for library "Main.sol:L". Use a 0x, 41-hex or Base58 TRON address.'], ['zh-CN', '重放未开始，未发送任何交易。程序库“Main.sol:L”的地址无效。请使用 0x、41 十六进制或 Base58 TRON 地址。'], ['zh-TW', '重放未開始，未傳送任何交易。程式庫「Main.sol:L」的位址無效。請使用 0x、41 十六進位或 Base58 TRON 位址。']]) {
    runtime.setLocale(locale, false); assert.equal(runtime.t(copy), text)
  }
  runtime.setLocale('en', false)
})

// Exercise the real AI replay consumer with the real Recorder model. Only the
// UI shell, file transport and wallet runner are replaced; no send classifier.
const fs = require('node:fs')
const { compileFunction } = require('node:vm')
const ts = require('typescript')
const uiFile = require.resolve('../src/app/tabs/runTab/recorder.js')
const uiAst = ts.createSourceFile(uiFile, fs.readFileSync(uiFile, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
let aiMethod
function visit (node) {
  if (ts.isMethodDeclaration(node) && node.name.getText(uiAst) === 'aiRunScenario') aiMethod = node.getText(uiAst)
  ts.forEachChild(node, visit)
}
visit(uiAst)
assert.ok(aiMethod)
const aiRunScenario = compileFunction('return ({' + aiMethod + '}).aiRunScenario', ['isExternalPluginTransaction', 'isUiError', 'uiErrorMessage', 't', 'isUiMessage'])(() => false, isUiError, uiErrorMessage, runtime.t, runtime.isUiMessage)
for (const [locale, expected] of [['en', 'No transaction was sent.'], ['zh-CN', '未发送任何交易'], ['zh-TW', '未傳送任何交易']]) {
  test('QA280 actual AI replay ' + locale + ' preserves zero-send proof and localized owned reason', async () => {
    runtime.setLocale(locale, false)
    try {
      let sends = 0
      const Recorder = loadRecorderModel()
      const recorder = new Recorder({ event: new EventManager(), runTx: () => { sends++ } })
      const target = { recorder, fileManager: { readFile: async () => JSON.stringify(scenario('not-an-address')) } }
      const result = await aiRunScenario.call(target, { path: 'bad.json' })
      assert.equal(result.ok, false); assert.equal(result.nothingSent, true)
      assert.equal(result.receiptPending, false); assert.equal(sends, 0)
      assert.deepEqual(result.transactions, []); assert.match(result.message, new RegExp(expected))
      assert.deepEqual(result.alerts, [result.message], 'owned alert notes remain readable, not [object Object]')
      assert.equal(recorder.data._replay, false)
    } finally { runtime.setLocale('en', false) }
  })
}
test('QA280 AI replay does not translate an upstream same-text error', async () => {
  const message = 'Replay did not start. No transaction was sent. {reason}'
  runtime.setLocale('zh-CN', false)
  try {
    const target = { recorder: { data: {}, runScenario: (...args) => { args[3](message); args[8](new Error(message), { nothingSent: false, receiptPending: true }) } }, fileManager: { readFile: async () => JSON.stringify(scenario('0x' + hex)) } }
    const result = await aiRunScenario.call(target, { path: 'owned.json' })
    assert.equal(result.message, message)
    assert.deepEqual(result.alerts, [message], 'foreign lookalike alert remains literal')
    assert.equal(result.receiptPending, true); assert.equal(result.nothingSent, false)
  } finally { runtime.setLocale('en', false) }
})
