/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { File } = require('node:buffer')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const filename = require.resolve('./local-tools-qa-test.js')
const source = fs.readFileSync(filename, 'utf8')
const harness = new Module(filename, module)
harness.filename = filename; harness.paths = Module._nodeModulePaths(path.dirname(filename))
harness._compile(source.slice(0, source.indexOf('\ntest(')) + '\nmodule.exports = { load, mount, byId, tick };', filename)
const { load, mount, byId, tick } = harness.exports
const sync = require('../../../libs/remix-code-reader/src/services/tron-encrypted-sync.js')
const i18n = require('../../../libs/remix-ui/i18n')
const phrase = 'synthetic recovery phrase'
const limit = 18 * 1024 * 1024

async function selectRealFile (bytesFor, verify, cancelRecovery = false) {
  window.localStorage.clear()
  const controller = sync.createEncryptedSyncController({ outbox: sync.createEncryptedSyncOutbox({ storage: window.localStorage }) })
  await controller.unlock(phrase, new Uint8Array(16).fill(7))
  const payload = { files: { 'Keep.sol': 'exact saved bytes 界😀\n' } }
  await controller.queue(payload, { id: 'keep' })
  const envelope = controller.outbox.list().find(entry => entry.id === 'keep').envelope
  const key = controller.key
  const before = JSON.stringify(controller.outbox.list())
  const persisted = window.localStorage.getItem(sync.TRON_SYNC_OUTBOX_KEY)
  const files = new Map([['Keep.sol', payload.files['Keep.sol']]])
  const bytes = bytesFor(envelope)
  let reads = 0; let requests = 0; let previews = 0; let confirmations = 0; let writes = 0
  class SelectedFile extends File {
    async text () { reads++; return super.text() }
  }
  const selected = new SelectedFile([bytes], 'workspace-backup.json', { type: 'application/json' })
  assert.equal(selected.size, bytes.byteLength)
  assert.equal(Object.hasOwn(selected, 'size'), false, 'size is the native byte count, not a mocked property')
  assert.deepEqual(Buffer.from(await selected.arrayBuffer()), bytes)
  const ui = load('app/udapp/execution-tools-ui.js', {
    './vm-snapshot-storage.js': {},
    '../tabs/styles/run-tab-styles': {},
    '../ui/tooltip': () => {},
    './workspace-restore-preview': {
      selectEncryptedRestoreEntry: () => assert.fail('the selected file has one entry'),
      requestRecoveryPassphrase: async validate => {
        requests++
        if (cancelRecovery) return null
        await validate(phrase)
        return phrase
      },
      confirmWorkspaceRestore: async () => { confirmations++; return false }
    }
  })
  const instance = mount({
    _encryptedSyncController: controller,
    _getEncryptedSyncController: async () => controller,
    _activeWorkspaceName: () => 'qa251-owned',
    fileManager: {
      previewWorkspaceBundle: async bundle => {
        previews++
        assert.deepEqual(bundle, payload)
        return { ok: true, previewId: 'owned-preview', conflicts: [] }
      },
      importWorkspaceBundle: async bundle => {
        writes++
        for (const [file, content] of Object.entries(bundle.files)) files.set(file, content)
        return { ok: true, written: Object.keys(bundle.files), skipped: [] }
      }
    }
  })
  ui.renderEncryptedSync.call(instance, { loadEncryptedSyncModule: async () => sync })
  await tick()
  let picker
  const create = document.createElement.bind(document)
  document.createElement = (tag, ...args) => {
    const element = create(tag, ...args)
    if (tag === 'input') { picker = element; element.click = () => {} }
    return element
  }
  try {
    await byId('encryptedSyncRestore').onclick()
    Object.defineProperty(picker, 'files', { value: [selected] })
    await picker.onchange()
    verify({ reads, requests, previews, confirmations, selected })
    assert.equal(writes, 0)
    assert.deepEqual([...files], [['Keep.sol', payload.files['Keep.sol']]])
    assert.equal(controller.key, key)
    assert.equal(controller.status().hasKey, true)
    assert.equal(JSON.stringify(controller.outbox.list()), before)
    assert.equal(window.localStorage.getItem(sync.TRON_SYNC_OUTBOX_KEY), persisted)
  } finally {
    document.createElement = create
    i18n.setLocale('en')
    document.body.replaceChildren()
    controller.close()
    window.localStorage.clear()
  }
}

function statusIs (message) {
  for (const locale of ['en', 'zh-CN', 'zh-TW']) {
    i18n.setLocale(locale)
    assert.equal(byId('encryptedSyncStatus').textContent, i18n.t(message))
    if (locale !== 'en') assert.notEqual(byId('encryptedSyncStatus').textContent, message)
  }
}

for (const size of [limit - 1, limit, limit + 1]) {
  test(`QA251 #61 native File contains exactly ${size} bytes at the encrypted restore boundary`, async () => {
    await selectRealFile(() => {
      const bytes = Buffer.alloc(size, ' ')
      bytes.write('[{"envelope":{},"label":"界😀"}]', 'utf8')
      assert.ok(bytes.toString('utf8').length < limit, 'UTF-16 character count cannot stand in for byte size')
      return bytes
    }, ({ reads, requests, previews, confirmations, selected }) => {
      assert.equal(selected.size, size)
      assert.equal(reads, size > limit ? 0 : 1, 'oversized files must stop before reading or parsing')
      assert.equal(requests, size > limit ? 0 : 1, 'valid in-bound JSON must reach the recovery boundary')
      assert.equal(previews, 0); assert.equal(confirmations, 0)
      statusIs(size > limit ? 'Encrypted outbox file is too large.' : 'Restore cancelled; no workspace files changed.')
    }, true)
  })
}

for (const [kind, contents] of [['empty', ''], ['non-JSON', 'not a JSON backup 界😀'], ['truncated', '[{"envelope":']]) {
  test(`QA251 #61 native ${kind} file is refused without recovery or writes`, async () => {
    await selectRealFile(() => Buffer.from(contents, 'utf8'), ({ reads, requests, previews, confirmations }) => {
      assert.equal(reads, 1)
      assert.equal(requests, 0); assert.equal(previews, 0); assert.equal(confirmations, 0)
      statusIs('No valid encrypted workspace backup was found.')
    })
  })
}
for (const field of ['salt', 'iv', 'ciphertext']) {
  test(`QA251 #61 native file with invalid ${field} base64 fails through the actual restore handler`, async () => {
    await selectRealFile(envelope => Buffer.from(JSON.stringify([{ envelope: { ...envelope, [field]: '%%%' } }])), ({ reads, requests, previews, confirmations }) => {
      assert.equal(reads, 1); assert.equal(requests, 1)
      assert.equal(previews, 0); assert.equal(confirmations, 0)
      statusIs('Encrypted sync envelope is malformed.')
    })
  })
}
test('QA251 #61 a real valid encrypted file decrypts and previews but does not restore without approval', async () => {
  await selectRealFile(envelope => Buffer.from(JSON.stringify([{ envelope }])), ({ reads, requests, previews, confirmations }) => {
    assert.equal(reads, 1); assert.equal(requests, 1)
    assert.equal(previews, 1); assert.equal(confirmations, 1)
    statusIs('Restore cancelled after preview; no workspace files changed.')
  })
})
