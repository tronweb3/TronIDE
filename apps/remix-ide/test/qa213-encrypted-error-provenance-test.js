/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'); const path = require('node:path'); const Module = require('node:module')
const filename = require.resolve('./local-tools-qa-test.js'); const source = fs.readFileSync(filename, 'utf8')
const harness = new Module(filename, module); harness.filename = filename; harness.paths = Module._nodeModulePaths(path.dirname(filename))
harness._compile(source.slice(0, source.indexOf('\ntest(')) + '\nmodule.exports = { ui, mount, byId, tick };', filename)
const { ui, mount, byId, tick } = harness.exports
const sync = require('../../../libs/remix-code-reader/src/services/tron-encrypted-sync.js')
const i18n = require('../../../libs/remix-ui/i18n')
const { uiErrorMessage, isUiError } = require('../../../libs/remix-ui/i18n/messages')
const locales = ['en', 'zh-CN', 'zh-TW']
function translated (error, message) {
  assert.equal(error.message, message, 'service error remains English and serializable')
  assert.equal(isUiError(error), true, 'authored error retains trusted provenance')
  for (const locale of locales) {
    i18n.setLocale(locale)
    assert.equal(i18n.t(uiErrorMessage(error)), i18n.t(message))
    if (locale !== 'en') assert.notEqual(i18n.t(uiErrorMessage(error)), message)
  }
  i18n.setLocale('en')
  return true
}

test('QA213 encrypted restore: actual crypto failures preserve authored translations and English diagnostics', async () => {
  await assert.rejects(sync.decryptSyncPayload({}, {}), e => translated(e, 'Unsupported encrypted sync envelope.'))
  await assert.rejects(sync.deriveSyncKey('short', new Uint8Array(16)), e => translated(e, 'Recovery passphrase must contain at least 12 characters.'))
  await assert.rejects(sync.deriveSyncKey('synthetic recovery phrase', new Uint8Array(15)), e => translated(e, 'Sync salt is too short.'))
  const envelope = await sync.createSyncEnvelope({ files: { 'A.sol': 'unchanged' } }, { passphrase: 'synthetic recovery phrase' })
  const original = JSON.stringify(envelope)
  await assert.rejects(sync.decryptSyncPayload(envelope, { passphrase: 'wrong synthetic recovery phrase' }), e => translated(e, 'The recovery key is invalid or the encrypted sync payload was modified.'))
  await assert.rejects(sync.decryptSyncPayload({ ...envelope, iv: '' }, { passphrase: 'synthetic recovery phrase' }), e => translated(e, 'Encrypted sync envelope is malformed.'))
  assert.deepEqual(await sync.decryptSyncPayload(envelope, { passphrase: 'synthetic recovery phrase' }), { files: { 'A.sol': 'unchanged' } })
  assert.equal(JSON.stringify(envelope), original)
})

for (const size of [18 * 1024 * 1024 - 1, 18 * 1024 * 1024, 18 * 1024 * 1024 + 1]) {
  test('QA213 encrypted restore: real file handler size boundary ' + size + ' translates without writes', async () => {
    const controller = sync.createEncryptedSyncController({ outbox: sync.createEncryptedSyncOutbox({ storage: window.localStorage }) })
    const instance = mount({ _encryptedSyncController: controller, _getEncryptedSyncController: async () => controller })
    ui.renderEncryptedSync.call(instance, { loadEncryptedSyncModule: async () => sync }); await tick()
    let picker; let reads = 0
    const create = document.createElement.bind(document)
    document.createElement = (tag, options) => {
      const element = create(tag, options)
      if (tag === 'input') { picker = element; element.click = () => {} }
      return element
    }
    try {
      await byId('encryptedSyncRestore').onclick()
      Object.defineProperty(picker, 'files', { value: [{ size, text: async () => { reads++; return '[]' } }] })
      await picker.onchange()
      const key = size > 18 * 1024 * 1024 ? 'Encrypted outbox file is too large.' : 'No valid encrypted workspace backup was found.'
      for (const locale of locales) {
        i18n.setLocale(locale)
        assert.equal(byId('encryptedSyncStatus').textContent, i18n.t(key))
        if (locale !== 'en') assert.notEqual(byId('encryptedSyncStatus').textContent, key)
      }
      assert.equal(reads, size > 18 * 1024 * 1024 ? 0 : 1)
      assert.equal(controller.outbox.list().length, 0)
    } finally { document.createElement = create; i18n.setLocale('en'); document.body.replaceChildren() }
  })
}

test('QA213 encrypted restore: plain upstream text identical to a local key stays opaque', async () => {
  const error = new Error('No valid encrypted workspace backup was found.')
  assert.equal(isUiError(error), false)
  for (const locale of locales) { i18n.setLocale(locale); assert.equal(i18n.t(uiErrorMessage(error)), error.message) }
  i18n.setLocale('en')
})
