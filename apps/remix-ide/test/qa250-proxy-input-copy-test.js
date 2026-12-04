/* Copyright © 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test'); const assert = require('node:assert/strict'); const fs = require('node:fs'); const path = require('node:path'); const Module = require('node:module')
const native = path.join(__dirname, 'deploy-interaction-qa-test.js'); const text = fs.readFileSync(native, 'utf8'); const boundary = text.indexOf("\ntest('proxy interface transport failures")
assert.ok(boundary > 0)
const harness = new Module(native, module); harness.filename = native; harness.paths = Module._nodeModulePaths(path.dirname(native)); harness._compile(text.slice(0, boundary) + '\nmodule.exports = { load, dropdownStubs, remix }', native)
const { load, dropdownStubs, remix } = harness.exports
const i18n = require('../../../libs/remix-ui/i18n')
const messages = { en: 'Enter a valid proxy contract address (T… or hex).', 'zh-CN': '请输入有效的代理合约地址（T… 或十六进制）。', 'zh-TW': '請輸入有效的代理合約地址（T… 或十六進位）。' }
const alerts = []; const dialogs = []
const Dropdown = load('app/tabs/runTab/contractDropdown.js', { ...dropdownStubs, '../../ui/modaldialog': (...args) => dialogs.push(args), '../../ui/modal-dialog-custom': { alert: (...args) => alerts.push(args) } })
const base58 = 'TVm22VuHmhxAuxN9f1LfpmrJTWS8aAYG9R'; const hex = remix.util.addressToHex(base58)
function fixture () {
  alerts.length = 0; dialogs.length = 0
  const ui = Object.create(Dropdown.prototype); const writes = []
  ui.runView = { _deploymentExecutionContext: () => ({ provider: 'vm' }), _isDeploymentContextCurrent: () => true }
  ui.blockchain = { getProvider: () => 'vm', web3: () => ({ eth: { getCode: async () => '0x6000', getStorageAt: async () => '0x' + '0'.repeat(24) + 'cd'.repeat(20) } }) }
  ui.proxyDeploymentInProgress = false; ui.createInstance = (...args) => writes.push(args)
  const selected = { name: 'QA240Target', getConstructorInterface: () => ({ type: 'constructor', inputs: [] }) }
  return { ui, writes, selected }
}
for (const locale of ['en', 'zh-CN', 'zh-TW']) {
  for (const [label, value] of [['empty', ''], ['spaces', '  '], ['word', 'not-an-address'], ['markup', '<img src=x onerror=qa240()>'], ['base58-short', base58.slice(1)], ['base58-long', base58 + '1'], ['base58-checksum', base58.slice(0, -1) + '1'], ...[39, 41].flatMap(size => [['raw-' + size, 'a'.repeat(size)], ['evm-' + size, '0x' + 'a'.repeat(size)], ['tron-' + size, '41' + 'a'.repeat(size)]])]) {
    test('QA250 invalid proxy input is not described as a deployment result ' + locale + ' ' + label, async () => {
      i18n.setLocale(locale); const f = fixture()
      try { await f.ui.createUpgradeInstance(f.selected, '', value); assert.equal(alerts.length, 1); assert.equal(i18n.t(alerts[0][1]), messages[locale]); assert.equal(dialogs.length, 0); assert.deepEqual(f.writes, []); assert.equal(f.ui.proxyDeploymentInProgress, false) } finally { i18n.setLocale('en') }
    })
  }
  test('QA250 valid proxy forms preserve confirmation target and cancel without deployment ' + locale, async () => {
    i18n.setLocale(locale)
    try {
      for (const value of [base58, '  ' + base58 + '  ', hex, hex.slice(2), '41' + hex.slice(2)]) {
        const f = fixture(); await f.ui.createUpgradeInstance(f.selected, '', value); assert.equal(alerts.length, 0); assert.equal(dialogs.length, 1); assert.ok(dialogs[0][1].textContent.includes(hex)); dialogs[0][3].fn(); assert.deepEqual(f.writes, []); assert.equal(f.ui.proxyDeploymentInProgress, false)
        const approved = fixture(); await approved.ui.createUpgradeInstance(approved.selected, '', value); await dialogs[0][2].fn(); assert.equal(approved.writes.length, 1); assert.equal(approved.writes[0][2].proxyAddress, hex); assert.equal(approved.writes[0][2].type, 'upgrade')
      }
    } finally { i18n.setLocale('en') }
  })
  test('QA250 constructor error and pending operation retain their own diagnostics ' + locale, async () => {
    i18n.setLocale(locale); const f = fixture(); f.selected.getConstructorInterface = () => ({ type: 'constructor', inputs: [{ name: 'count', type: 'uint256' }] })
    try { await f.ui.createUpgradeInstance(f.selected, '', ''); assert.equal(alerts[0][1], 'QA240Target constructor expects 1 argument(s), received 0.'); assert.equal(dialogs.length, 0); assert.deepEqual(f.writes, []); alerts.length = 0; f.ui.proxyDeploymentInProgress = true; await f.ui.createUpgradeInstance(f.selected, '', ''); assert.equal(alerts[0][0], 'A proxy operation is already in progress. Wait for both transactions to finish before starting another one.'); assert.equal(f.ui.proxyDeploymentInProgress, true); assert.deepEqual(f.writes, []) } finally { i18n.setLocale('en') }
  })
}

// Independent byte oracle: this corpus never calls the production address encoder.
const { createHash } = require('node:crypto')
const alphabet58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
function base58Check (payload, version = 0x41, corruptChecksum = false) {
  const data = Buffer.concat([Buffer.from([version]), payload])
  const checksum = createHash('sha256').update(createHash('sha256').update(data).digest()).digest().subarray(0, 4)
  if (corruptChecksum) checksum[3] ^= 1
  const bytes = Buffer.concat([data, checksum]); let n = BigInt('0x' + bytes.toString('hex')); let encoded = ''
  while (n) { encoded = alphabet58[Number(n % 58n)] + encoded; n /= 58n }
  return encoded
}
// Pin the independent encoder to the existing zero-account fixture.
assert.equal(base58Check(Buffer.alloc(20)), 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb')
const payloads = [Buffer.alloc(20), Buffer.alloc(20, 255), Buffer.from('00' + 'ab'.repeat(19), 'hex'), Buffer.from('41' + 'ab'.repeat(19), 'hex'), ...Array.from({ length: 32 }, (_, n) => createHash('sha256').update('QA240-PROXY-INPUT-' + n).digest().subarray(0, 20))]
for (const locale of ['en', 'zh-CN', 'zh-TW']) {
  test('QA250 counterexample equivalent address forms preserve independently known bytes ' + locale, async () => {
    i18n.setLocale(locale)
    try {
      for (const payload of payloads) {
        const expected = '0x' + payload.toString('hex')
        const mixed = payload.toString('hex').split('').map((c, i) => i % 2 ? c.toUpperCase() : c).join('')
        for (const value of [expected, expected.slice(2), '41' + expected.slice(2), '0x' + expected.slice(2).toUpperCase(), '41' + mixed, base58Check(payload), '\u00a0' + base58Check(payload) + '\u2003']) {
          const f = fixture(); await f.ui.createUpgradeInstance(f.selected, '', value)
          assert.equal(alerts.length, 0, value); assert.equal(dialogs.length, 1, value); assert.ok(dialogs[0][1].textContent.includes(expected), value)
          dialogs[0][3].fn(); assert.deepEqual(f.writes, []); assert.equal(f.ui.proxyDeploymentInProgress, false)
        }
      }
    } finally { i18n.setLocale('en') }
  })
  test('QA250 counterexample valid checksum does not excuse wrong network or payload length ' + locale, async () => {
    i18n.setLocale(locale)
    try {
      for (const payload of payloads) {
        for (const value of [base58Check(payload, 0x42), base58Check(payload, 0x41, true), base58Check(payload.subarray(1)), base58Check(Buffer.concat([payload, Buffer.from([1])])), payload.toString('hex').slice(0, 19) + 'g' + payload.toString('hex').slice(20)]) {
          const f = fixture(); await f.ui.createUpgradeInstance(f.selected, '', value)
          assert.equal(alerts.length, 1, value); assert.equal(i18n.t(alerts[0][1]), messages[locale], value); assert.equal(dialogs.length, 0); assert.deepEqual(f.writes, []); assert.equal(f.ui.proxyDeploymentInProgress, false)
        }
      }
    } finally { i18n.setLocale('en') }
  })
  test('QA250 counterexample same instance recovers invalid input and cancel without retaining an old target ' + locale, async () => {
    i18n.setLocale(locale); const f = fixture(); const first = '0x' + '12'.repeat(20); const second = '0x' + 'ab'.repeat(20)
    try {
      await f.ui.createUpgradeInstance(f.selected, '', 'bad'); assert.equal(i18n.t(alerts[0][1]), messages[locale]); assert.deepEqual(f.writes, []); alerts.length = 0
      await f.ui.createUpgradeInstance(f.selected, '', first); assert.equal(alerts.length, 0); assert.equal(dialogs.length, 1); dialogs[0][3].fn(); assert.deepEqual(f.writes, []); assert.equal(f.ui.proxyDeploymentInProgress, false); dialogs.length = 0
      await f.ui.createUpgradeInstance(f.selected, '', second); assert.equal(dialogs.length, 1); assert.ok(dialogs[0][1].textContent.includes(second)); assert.ok(!dialogs[0][1].textContent.includes(first)); assert.deepEqual(f.writes, [])
      await dialogs[0][2].fn(); assert.equal(f.writes.length, 1); assert.equal(f.writes[0][2].proxyAddress, second)
    } finally { i18n.setLocale('en') }
  })
  test('QA250 counterexample isolated constructor and busy errors do not become proxy format errors ' + locale, async () => {
    i18n.setLocale(locale); const f = fixture(); const valid = '0x' + '12'.repeat(20)
    f.selected.getConstructorInterface = () => ({ type: 'constructor', inputs: [{ name: 'count', type: 'uint256' }] })
    try {
      await f.ui.createUpgradeInstance(f.selected, '', valid); assert.equal(alerts.length, 1); assert.equal(alerts[0][1], 'QA240Target constructor expects 1 argument(s), received 0.'); assert.equal(dialogs.length, 0); assert.deepEqual(f.writes, []); alerts.length = 0
      await f.ui.createUpgradeInstance(f.selected, '1', 'bad'); assert.equal(alerts.length, 1); assert.equal(i18n.t(alerts[0][1]), messages[locale]); assert.equal(dialogs.length, 0); assert.deepEqual(f.writes, []); alerts.length = 0
      f.ui.proxyDeploymentInProgress = true; await f.ui.createUpgradeInstance(f.selected, '1', valid); assert.equal(alerts.length, 1); assert.equal(alerts[0][0], 'A proxy operation is already in progress. Wait for both transactions to finish before starting another one.'); assert.equal(dialogs.length, 0); assert.deepEqual(f.writes, []); assert.equal(f.ui.proxyDeploymentInProgress, true)
    } finally { i18n.setLocale('en') }
  })
}
