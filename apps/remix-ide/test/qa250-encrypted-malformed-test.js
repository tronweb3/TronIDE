/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const test = require('node:test')
const assert = require('node:assert/strict')
const filename = require.resolve('./local-tools-qa-test.js')
const source = fs.readFileSync(filename, 'utf8')
const harness = new Module(filename, module)
harness.filename = filename
harness.paths = Module._nodeModulePaths(path.dirname(filename))
harness._compile(source.slice(0, source.indexOf('\ntest(')) + '\nmodule.exports = { ui, mount, byId, tick, load };', filename)
const { ui, mount, byId, tick, load } = harness.exports
const sync = require('../../../libs/remix-code-reader/src/services/tron-encrypted-sync.js')
const i18n = require('../../../libs/remix-ui/i18n')
const { uiErrorMessage, isUiError } = require('../../../libs/remix-ui/i18n/messages')
for (const content of ['', 'not a JSON backup', '[{"envelope":']) {
  test('QA250 encrypted malformed: malformed selectedbackup ' + JSON.stringify(content), async () => {
    const controller = sync.createEncryptedSyncController({
      outbox: sync.createEncryptedSyncOutbox({ storage: window.localStorage })
    })
    let previews = 0
    let imports = 0
    const instance = mount({
      _encryptedSyncController: controller,
      _getEncryptedSyncController: async () => controller,
      fileManager: {
        previewWorkspaceBundle: () => {
          previews++
          assert.fail('invalid JSON must not preview')
        },
        importWorkspaceBundle: () => {
          imports++
          assert.fail('invalid JSON must not write')
        }
      }
    })
    ui.renderEncryptedSync.call(instance, { loadEncryptedSyncModule: async () => sync })
    await tick()
    let picker
    const create = document.createElement.bind(document)
    document.createElement = (tag, ...args) => {
      const node = create(tag, ...args)
      if (tag === 'input') {
        picker = node
        node.click = () => {}
      }
      return node
    }
    try {
      await byId('encryptedSyncRestore').onclick()
      Object.defineProperty(picker, 'files', { value: [{ size: Buffer.byteLength(content), text: async () => content }] })
      await picker.onchange()
      for (const locale of ['en', 'zh-CN', 'zh-TW']) {
        i18n.setLocale(locale)
        assert.equal(byId('encryptedSyncStatus').textContent, i18n.t('No valid encrypted workspace backup was found.'))
      }
      assert.equal(previews, 0)
      assert.equal(imports, 0)
      assert.equal(controller.outbox.list().length, 0)
      assert.equal(controller.status().hasKey, false)
    } finally {
      document.createElement = create
      i18n.setLocale('en')
      document.body.replaceChildren()
    }
  })
}
for (const field of ['salt', 'iv', 'ciphertext']) {
  test('QA250 encrypted malformed: invalid base64 ' + field + ' localizes without altering envelope', async () => {
    const envelope = await sync.createSyncEnvelope({ safe: 'unchanged bytes' }, { passphrase: 'synthetic recovery phrase' })
    const malformed = { ...envelope, [field]: '%%%' }
    const before = JSON.stringify(malformed)
    await assert.rejects(sync.decryptSyncPayload(malformed, { passphrase: 'synthetic recovery phrase' }), (error) => {
      assert.equal(error.message, 'Encrypted sync envelope is malformed.')
      assert.equal(isUiError(error), true)
      for (const locale of ['en', 'zh-CN', 'zh-TW']) {
        i18n.setLocale(locale)
        assert.equal(i18n.t(uiErrorMessage(error)), i18n.t('Encrypted sync envelope is malformed.'))
      }
      return true
    })
    assert.equal(JSON.stringify(malformed), before)
    i18n.setLocale('en')
  })
}

async function selectedBackup (content, run, { readError, previewErrors } = {}) {
  let imports = 0
  let previews = 0
  let confirmations = 0
  const controller = {
    outbox: { list: () => [] },
    status: () => ({ hasKey: true, status: 'unlocked' }),
    restore: async () => ({ synthetic: 'decrypted' })
  }
  const custom = load('app/udapp/execution-tools-ui.js', {
    './vm-snapshot-storage.js': {},
    '../tabs/styles/run-tab-styles': {},
    '../ui/tooltip': () => {},
    './workspace-restore-preview': {
      confirmWorkspaceRestore: () => {
        confirmations++
        assert.fail('No failed preview may request restore confirmation')
      },
      selectEncryptedRestoreEntry: () => assert.fail('single entry needs no selector'),
      requestRecoveryPassphrase: () => assert.fail('existing key must be used')
    }
  })
  const instance = mount({
    _encryptedSyncController: controller,
    _getEncryptedSyncController: async () => controller,
    _activeWorkspaceName: () => 'qa',
    fileManager: {
      previewWorkspaceBundle: async () => {
        previews++
        return { ok: false, errors: previewErrors }
      },
      importWorkspaceBundle: async () => {
        imports++
        assert.fail('invalid preview must not import')
      }
    }
  })
  custom.renderEncryptedSync.call(instance, { loadEncryptedSyncModule: async () => sync })
  await tick()
  let picker
  const create = document.createElement.bind(document)
  document.createElement = (tag, ...args) => {
    const node = create(tag, ...args)
    if (tag === 'input') {
      picker = node
      node.click = () => {}
    }
    return node
  }
  try {
    await byId('encryptedSyncRestore').onclick()
    Object.defineProperty(picker, 'files', {
      value: [
        {
          size: content.length,
          text: async () => {
            if (readError) throw readError
            return content
          }
        }
      ]
    })
    await picker.onchange()
    await run({ imports, previews, confirmations, controller })
  } finally {
    document.createElement = create
    i18n.setLocale('en')
    document.body.replaceChildren()
  }
}
for (const errors of [undefined, [], ['']]) {
  test('QA250 encrypted malformed: decrypted preview fallback is owned and localizes ' + JSON.stringify(errors), async () => {
    await selectedBackup(
      JSON.stringify([{ envelope: { salt: '', iterations: sync.TRON_SYNC_DEFAULT_ITERATIONS } }]),
      ({ imports, previews, confirmations }) => {
        assert.equal(previews, 1)
        assert.equal(imports, 0)
        assert.equal(confirmations, 0)
        for (const locale of ['en', 'zh-CN', 'zh-TW']) {
          i18n.setLocale(locale)
          const status = byId('encryptedSyncStatus').textContent
          assert.equal(status, i18n.t('The decrypted workspace could not be previewed.'))
          if (locale !== 'en') assert.notEqual(status, 'The decrypted workspace could not be previewed.')
        }
      },
      { previewErrors: errors }
    )
  })
}
test('QA250 encrypted malformed: upstream preview error stays opaque even when identical to an owned key', async () => {
  const raw = 'No valid encrypted workspace backup was found.'
  await selectedBackup(
    JSON.stringify([{ envelope: { salt: '', iterations: sync.TRON_SYNC_DEFAULT_ITERATIONS } }]),
    () => {
      for (const locale of ['zh-CN', 'zh-TW']) {
        i18n.setLocale(locale)
        assert.equal(byId('encryptedSyncStatus').textContent, raw)
      }
    },
    { previewErrors: [raw] }
  )
})
test('QA250 encrypted malformed: file reading failure is not reclassified as a JSON parsing error', async () => {
  const raw = 'No valid encrypted workspace backup was found.'
  await selectedBackup(
    '{not JSON',
    ({ previews, imports }) => {
      assert.equal(previews, 0)
      assert.equal(imports, 0)
      for (const locale of ['zh-CN', 'zh-TW']) {
        i18n.setLocale(locale)
        assert.equal(byId('encryptedSyncStatus').textContent, raw)
      }
    },
    { readError: new Error(raw) }
  )
})
for (const format of ['unpadded', 'whitespace']) {
  test('QA250 encrypted malformed: legal legacy ' + format + ' base64 still decrypts actual bytes', async () => {
    const payload = { safe: 'same exact bytes' }
    const encrypted = await sync.createSyncEnvelope(payload, { passphrase: 'synthetic recovery phrase' })
    const { integrity, ...envelope } = encrypted
    for (const field of ['salt', 'iv', 'ciphertext']) { envelope[field] = format === 'unpadded' ? envelope[field].replace(/=+$/, '') : ' \n' + envelope[field] + '\r\n' }
    assert.deepEqual(await sync.decryptSyncPayload(envelope, { passphrase: 'synthetic recovery phrase' }), payload)
  })
}
test('QA250 encrypted malformed: shared key derivation invalid base64 remains a localized authored refusal', async () => {
  await assert.rejects(sync.deriveSyncKey('synthetic recovery phrase', '%%%'), (error) => {
    assert.equal(error.message, 'Encrypted sync envelope is malformed.')
    assert.equal(isUiError(error), true)
    return true
  })
})

test('QA250 encrypted malformed: bad restore preserves an unlocked key and downloadable backups', async () => {
  const controller = sync.createEncryptedSyncController({
    outbox: sync.createEncryptedSyncOutbox({ storage: window.localStorage })
  })
  await controller.unlock('synthetic recovery phrase', new Uint8Array(16).fill(9))
  await controller.queue({ files: { 'Keep.sol': 'exact original bytes' } }, { id: 'keep' })
  const key = controller.key
  const envelope = controller.outbox.list().find((item) => item.id === 'keep').envelope
  const before = JSON.stringify(controller.outbox.list())
  const persisted = window.localStorage.getItem(sync.TRON_SYNC_OUTBOX_KEY)
  for (const field of ['salt', 'iv', 'ciphertext']) {
    await assert.rejects(controller.restore({ ...envelope, [field]: '%%%' }), (error) => {
      assert.equal(error.message, 'Encrypted sync envelope is malformed.')
      assert.equal(isUiError(error), true)
      return true
    })
    assert.equal(controller.key, key)
    assert.equal(controller.status().hasKey, true)
    assert.equal(JSON.stringify(controller.outbox.list()), before)
    assert.equal(window.localStorage.getItem(sync.TRON_SYNC_OUTBOX_KEY), persisted)
  }
  assert.deepEqual(await controller.restore(envelope), { files: { 'Keep.sol': 'exact original bytes' } })
  controller.close()
  window.localStorage.clear()
})

test('QA250 encrypted malformed: invalid salt refuses encryption before crypto while payload remains unchanged', async () => {
  const payload = { files: { 'Keep.sol': 'exact original bytes' } }
  const before = JSON.stringify(payload)
  await assert.rejects(sync.encryptSyncPayload(payload, { passphrase: 'synthetic recovery phrase', salt: '%%%' }), (error) => {
    assert.equal(error.message, 'Encrypted sync envelope is malformed.')
    assert.equal(isUiError(error), true)
    return true
  })
  assert.equal(JSON.stringify(payload), before)
})

test('QA250 encrypted malformed: invalid unlock cannot retain or invent a recovery key', async () => {
  const controller = sync.createEncryptedSyncController({
    outbox: sync.createEncryptedSyncOutbox({ storage: window.localStorage })
  })
  await assert.rejects(controller.unlock('synthetic recovery phrase', '%%%'), (error) => {
    assert.equal(error.message, 'Encrypted sync envelope is malformed.')
    assert.equal(isUiError(error), true)
    return true
  })
  assert.equal(controller.key, null)
  assert.equal(controller.salt, null)
  assert.equal(controller.status().hasKey, false)
  assert.deepEqual(controller.outbox.list(), [])
})

test('QA250 encrypted malformed: bad encoding stops before any cryptographic operation', async () => {
  const envelope = await sync.createSyncEnvelope({ unchanged: true }, { passphrase: 'synthetic recovery phrase' })
  const subtle = globalThis.crypto.subtle
  const names = ['importKey', 'deriveKey', 'encrypt', 'decrypt', 'digest']
  const original = Object.fromEntries(names.map((name) => [name, subtle[name]]))
  const calls = []
  for (const name of names) {
    subtle[name] = function (...args) {
      calls.push(name)
      return original[name].apply(this, args)
    }
  }
  const malformed = (error) => {
    assert.equal(error.message, 'Encrypted sync envelope is malformed.')
    assert.equal(isUiError(error), true)
    return true
  }
  try {
    for (const field of ['salt', 'iv', 'ciphertext']) {
      await assert.rejects(
        sync.decryptSyncPayload({ ...envelope, [field]: '%%%' }, { passphrase: 'synthetic recovery phrase' }),
        malformed
      )
    }
    await assert.rejects(sync.deriveSyncKey('synthetic recovery phrase', '%%%'), malformed)
    await assert.rejects(
      sync.encryptSyncPayload({ unchanged: true }, { passphrase: 'synthetic recovery phrase', salt: '%%%' }),
      malformed
    )
    assert.deepEqual(calls, [])
  } finally {
    for (const name of names) subtle[name] = original[name]
  }
})
