import assert from 'node:assert/strict'
import test from 'node:test'
import { EncryptedSyncOutbox, createEncryptedSyncController, createSyncEnvelope, deriveSyncKey, decryptSyncPayload, validateSyncEnvelope, verifySyncEnvelopeIntegrity, workspaceSyncId } from './src/services/tron-encrypted-sync.js'

const storage = () => {
  const values = new Map()
  return { getItem: (key) => values.get(key) || null, setItem: (key, value) => values.set(key, value), removeItem: (key) => values.delete(key) }
}

test('encrypted sync round-trips without storing plaintext and rejects tampering', async () => {
  const passphrase = 'correct horse battery staple'
  const envelope = await createSyncEnvelope({ files: { 'Token.sol': 'contract Token {}' }, version: 1 }, { passphrase })
  assert.equal(validateSyncEnvelope(envelope).ok, true)
  assert.equal(await verifySyncEnvelopeIntegrity(envelope), true)
  assert.deepEqual(await decryptSyncPayload(envelope, { passphrase }), { files: { 'Token.sol': 'contract Token {}' }, version: 1 })
  assert.notEqual(envelope.ciphertext.includes('contract Token'), true)
  assert.equal(await verifySyncEnvelopeIntegrity({ ...envelope, ciphertext: envelope.ciphertext.slice(0, -2) + 'aa' }), false)
  await assert.rejects(decryptSyncPayload(envelope, { passphrase: 'wrong passphrase value' }), /invalid|modified/i)
})

test('encrypted sync outbox persists ciphertext, handles conflict, and keeps key in memory', async () => {
  const backing = storage()
  const outbox = new EncryptedSyncOutbox({ storage: backing, now: () => 100 })
  const controller = createEncryptedSyncController({ outbox, now: () => 100 })
  await assert.rejects(controller.queue({ hello: 'world' }, { id: 'x' }), /Unlock/)
  const salt = new Uint8Array(16).fill(7)
  await controller.unlock('correct horse battery staple', salt)
  await controller.queue({ hello: 'world' }, { id: 'workspace', version: 2 })
  const persisted = backing.getItem('tronide.encrypted-sync.outbox.v1')
  assert.doesNotMatch(persisted, /hello|world/)
  assert.equal(controller.status().hasKey, true)
  const conflict = await controller.sync(async () => ({ status: 409, conflict: true }))
  assert.equal(conflict.state, 'conflict')
  assert.equal(conflict.pending, 0)
  controller.close()
  assert.equal(controller.status().hasKey, false)
  assert.equal(JSON.parse(persisted)[0].envelope.ciphertext === '[encrypted]', false, 'persisted outbox contains ciphertext, not the UI redaction marker')
})

test('encrypted sync generates IDs with Web Crypto and does not synthesize IDs while removing', async () => {
  const outbox = new EncryptedSyncOutbox({ storage: storage() })
  await outbox.enqueue({ hello: 'world' }, { passphrase: 'correct horse battery staple' })
  const [entry] = outbox.list()
  assert.match(entry.id, /^sync-[0-9a-f]{32}$/)
  assert.equal(outbox.remove(), false)
  assert.equal(outbox.list().length, 1)
})

test('locking during key derivation cannot resurrect a stale recovery key', async () => {
  const controller = createEncryptedSyncController()
  const salt = Buffer.alloc(16, 1).toString('base64')
  const pending = controller.unlock('correct horse battery staple', salt)
  controller.close()
  await assert.rejects(pending, /Recovery settings changed/)
  assert.equal(controller.status().hasKey, false)
  assert.equal(controller.salt, null)
  await assert.rejects(controller.queue({ test: true }), /Unlock/)
  await controller.unlock('correct horse battery staple', salt)
  assert.equal(controller.status().hasKey, true)
})

test('workspace backup IDs preserve spaces, Unicode and long-name identity without replacing legacy backups', async () => {
  const backing = storage()
  const controller = createEncryptedSyncController({ outbox: new EncryptedSyncOutbox({ storage: backing }) })
  await controller.unlock('correct horse battery staple', new Uint8Array(16).fill(1))
  await controller.queue({ legacy: true }, { id: 'qa-sync-ab' })
  const names = ['qa-sync-a b', 'qa-sync-ab', '中文', '日文', 'x'.repeat(81) + 'a', 'x'.repeat(81) + 'b']
  const ids = await Promise.all(names.map(workspaceSyncId))
  assert.equal(new Set(ids).size, names.length)
  for (const [index, name] of names.entries()) {
    assert.match(ids[index], /^workspace-[a-f0-9]{64}$/)
    assert.equal(await workspaceSyncId(name), ids[index])
    await controller.queue({ name }, { id: ids[index] })
  }
  await controller.queue({ name: names[0], updated: true }, { id: await workspaceSyncId(names[0]) })
  const reloaded = new EncryptedSyncOutbox({ storage: backing })
  assert.equal(reloaded.list().length, names.length + 1)
  for (const [index, name] of names.entries()) {
    const restored = await controller.restore(reloaded.list().find(item => item.id === ids[index]).envelope)
    assert.equal(restored.name, name)
    if (index === 0) assert.equal(restored.updated, true)
  }
  assert.deepEqual(await controller.restore(reloaded.list().find(item => item.id === 'qa-sync-ab').envelope), { legacy: true })
})

test('failed outbox persistence preserves memory, status and the previous downloadable ciphertext', async () => {
  const backing = storage()
  let fail = false
  const originalSet = backing.setItem
  backing.setItem = (...args) => { if (fail) throw new Error('QuotaExceededError'); originalSet(...args) }
  const outbox = new EncryptedSyncOutbox({ storage: backing })
  const controller = createEncryptedSyncController({ outbox })
  await controller.unlock('correct horse battery staple', new Uint8Array(16).fill(2))
  for (const existing of [false, true]) {
    if (existing) await controller.queue({ revision: 1 }, { id: 'workspace' })
    const before = JSON.stringify({ entries: outbox.list(), status: controller.status() })
    const persisted = backing.getItem('tronide.encrypted-sync.outbox.v1')
    fail = true
    await assert.rejects(controller.queue({ revision: 2 }, { id: 'workspace' }), /nothing was queued/)
    assert.equal(JSON.stringify({ entries: outbox.list(), status: controller.status() }), before)
    assert.equal(backing.getItem('tronide.encrypted-sync.outbox.v1'), persisted)
    assert.deepEqual(new EncryptedSyncOutbox({ storage: backing }).list(), outbox.list())
    fail = false
  }
  await controller.queue({ revision: 2 }, { id: 'workspace' })
  assert.equal(outbox.list().length, 1)
  assert.deepEqual(await controller.restore(outbox.list()[0].envelope), { revision: 2 })
})

function holdFirstEncryption () {
  const subtle = globalThis.crypto.subtle
  const original = subtle.encrypt
  let calls = 0
  let release
  let firstEncrypted
  const gate = new Promise(resolve => { release = resolve })
  const started = new Promise(resolve => { firstEncrypted = resolve })
  subtle.encrypt = async function (...args) {
    const index = ++calls
    const ciphertext = await original.apply(this, args)
    if (index === 1) {
      firstEncrypted()
      await gate
    }
    return ciphertext
  }
  return { started, release, calls: () => calls, restore: () => { release(); subtle.encrypt = original } }
}

test('concurrent same-workspace backups commit in request order and snapshot payload/options', async () => {
  const passphrase = 'ordered backup recovery phrase'
  const salt = new Uint8Array(16).fill(3)
  const key = await deriveSyncKey(passphrase, salt, { iterations: 100000 })
  const backing = storage()
  const outbox = new EncryptedSyncOutbox({ storage: backing })
  const gate = holdFirstEncryption()
  const pending = []
  try {
    pending.push(outbox.enqueue({ files: { 'Late.sol': 'OLD' } }, { id: 'workspace', version: 1, key, salt, iterations: 100000 }))
    await gate.started
    const latest = { files: { 'Late.sol': 'NEW' } }
    const options = { id: 'workspace', version: 2, key, salt: salt.slice(), iterations: 100000 }
    const second = outbox.enqueue(latest, options)
    pending.push(second)
    latest.files['Late.sol'] = 'MUTATED AFTER QUEUE'
    options.version = 99
    options.salt.fill(9)
    const callsWhileHeld = gate.calls()
    // Preserve a deterministic red witness on the concurrent implementation:
    // its newer write can finish while the first encrypted result is held.
    if (callsWhileHeld > 1) await second
    gate.release()
    await Promise.all(pending)
    const reloaded = new EncryptedSyncOutbox({ storage: backing })
    const entries = reloaded.list()
    assert.equal(entries.length, 1)
    assert.equal(entries[0].id, 'workspace')
    assert.equal(entries[0].version, 2)
    assert.deepEqual(await decryptSyncPayload(entries[0].envelope, { passphrase }), { files: { 'Late.sol': 'NEW' } })
    assert.equal(callsWhileHeld, 1, 'the newer encryption waits until the preceding queue operation settles')
  } finally {
    gate.release()
    await Promise.allSettled(pending)
    gate.restore()
  }
})

test('concurrent backups for different workspaces retain both independently decryptable entries', async () => {
  const passphrase = 'independent workspace recovery'
  const salt = new Uint8Array(16).fill(4)
  const backing = storage()
  const controller = createEncryptedSyncController({ outbox: new EncryptedSyncOutbox({ storage: backing }) })
  await controller.unlock(passphrase, salt)
  const gate = holdFirstEncryption()
  const pending = []
  try {
    pending.push(controller.queue({ workspace: 'first' }, { id: 'workspace-a' }))
    await gate.started
    pending.push(controller.queue({ workspace: 'second' }, { id: 'workspace-b' }))
    gate.release()
    await Promise.all(pending)
    const entries = new EncryptedSyncOutbox({ storage: backing }).list()
    assert.equal(entries.length, 2)
    for (const [id, name] of [['workspace-a', 'first'], ['workspace-b', 'second']]) {
      assert.deepEqual(await decryptSyncPayload(entries.find(entry => entry.id === id).envelope, { passphrase }), { workspace: name })
    }
    assert.equal(controller.status().status, 'queued')
    assert.equal(controller.status().outbox.pending, 2)
  } finally {
    gate.release()
    await Promise.allSettled(pending)
    gate.restore()
  }
})

for (const failure of ['encryption', 'persistence']) {
  test(`a failed ${failure} operation does not poison the next queued backup`, async () => {
    const passphrase = 'failure recovery backup phrase'
    const salt = new Uint8Array(16).fill(5)
    const key = await deriveSyncKey(passphrase, salt, { iterations: 100000 })
    const backing = storage()
    const outbox = new EncryptedSyncOutbox({ storage: backing })
    const originalSet = backing.setItem
    const subtle = globalThis.crypto.subtle
    const originalEncrypt = subtle.encrypt
    let encryptions = 0
    let writes = 0
    subtle.encrypt = async function (...args) {
      const number = ++encryptions
      const ciphertext = await originalEncrypt.apply(this, args)
      if (failure === 'encryption' && number === 1) throw new Error('Synthetic encryption failure')
      return ciphertext
    }
    backing.setItem = (...args) => {
      if (++writes === 1 && failure === 'persistence') throw new Error('QuotaExceededError')
      originalSet(...args)
    }
    try {
      const results = await Promise.allSettled([
        outbox.enqueue({ revision: 1 }, { id: 'workspace', key, salt, iterations: 100000 }),
        outbox.enqueue({ revision: 2 }, { id: 'workspace', key, salt, iterations: 100000 })
      ])
      assert.equal(results[0].status, 'rejected')
      assert.match(results[0].reason.message, failure === 'encryption' ? /Synthetic encryption failure/ : /nothing was queued/)
      assert.equal(results[1].status, 'fulfilled')
      const entries = new EncryptedSyncOutbox({ storage: backing }).list()
      assert.equal(entries.length, 1)
      assert.deepEqual(await decryptSyncPayload(entries[0].envelope, { passphrase }), { revision: 2 })
      assert.equal(outbox.status.pending, 1)
    } finally {
      subtle.encrypt = originalEncrypt
      backing.setItem = originalSet
    }
  })
}

const outboxKey = 'tronide.encrypted-sync.outbox.v1'

test('QA221 direct encrypted export bypasses unavailable storage and preserves existing backups', async () => {
  const backing = storage()
  const outbox = new EncryptedSyncOutbox({ storage: backing })
  const controller = createEncryptedSyncController({ outbox })
  const passphrase = 'direct export recovery phrase'
  await assert.rejects(() => controller.export({ file: 'locked' }), /Unlock/)
  await controller.unlock(passphrase, new Uint8Array(16).fill(6))
  await controller.queue({ file: 'retained' }, { id: 'retained' })
  const before = JSON.stringify({ entries: outbox.list(), status: controller.status() })
  const oldGet = backing.getItem
  const oldSet = backing.setItem
  backing.getItem = () => { throw new Error('Storage access denied') }
  backing.setItem = () => { throw new Error('QuotaExceededError') }
  const entry = await controller.export({ file: 'DIRECT 中文😀' })
  assert.match(entry.id, /^sync-[a-f0-9]{32}$/)
  assert.deepEqual(await decryptSyncPayload(entry.envelope, { passphrase }), { file: 'DIRECT 中文😀' })
  assert.equal(JSON.stringify({ entries: outbox.list(), status: controller.status() }), before)
  backing.getItem = oldGet
  backing.setItem = oldSet
  assert.equal(JSON.parse(backing.getItem(outboxKey)).length, 1)
  await controller.queue({ file: 'next' }, { id: 'next' })
  assert.equal(outbox.list().length, 2)
})

for (const size of [12582911, 12582912, 12582913]) {
  test(`QA221 direct export checks ${size} canonical payload bytes`, async () => {
    const controller = createEncryptedSyncController({ outbox: new EncryptedSyncOutbox({ storage: storage() }) })
    const passphrase = 'large direct export recovery'
    await controller.unlock(passphrase, new Uint8Array(16).fill(7))
    // The canonical JSON string for {file:''} uses 11 ASCII bytes.
    const payload = { file: 'x'.repeat(size - 11) }
    assert.equal(Buffer.byteLength(JSON.stringify(payload)), size)
    if (size > 12582912) await assert.rejects(() => controller.export(payload), /size limit/)
    else {
      const entry = await controller.export(payload)
      assert.equal(entry.envelope.plaintextBytes, size)
      assert.ok(Buffer.byteLength(JSON.stringify([entry], null, 2)) < 18874368)
      assert.deepEqual(await decryptSyncPayload(entry.envelope, { passphrase }), payload)
    }
    assert.equal(controller.outbox.list().length, 0)
  })
}

test('QA221 locking during direct encryption prevents a late download result', async () => {
  const controller = createEncryptedSyncController({ outbox: new EncryptedSyncOutbox({ storage: storage() }) })
  await controller.unlock('cancel direct download phrase', new Uint8Array(16).fill(8))
  const gate = holdFirstEncryption()
  let pending
  try {
    pending = controller.export({ file: 'cancelled' })
    await gate.started
    controller.close()
    gate.release()
    await assert.rejects(pending, /Recovery settings changed/)
    assert.equal(controller.status().hasKey, false)
    assert.equal(controller.outbox.list().length, 0)
  } finally { gate.restore(); if (pending) await Promise.allSettled([pending]) }
})

test('QA221 deletion persists exactly one displayed backup and retains newer or unrelated entries', async () => {
  const backing = storage()
  const first = new EncryptedSyncOutbox({ storage: backing })
  const options = { passphrase: 'single delete recovery phrase' }
  await first.enqueue({ file: 'first' }, { ...options, id: 'first' })
  const original = first.list()[0]
  const second = new EncryptedSyncOutbox({ storage: backing })
  await second.enqueue({ file: 'second' }, { ...options, id: 'second' })
  assert.equal(first.remove('first', { expectedIntegrity: original.envelope.integrity }), true)
  assert.deepEqual(first.list().map(entry => entry.id), ['second'])
  assert.equal(first.status.pending, 1)
  assert.deepEqual(new EncryptedSyncOutbox({ storage: backing }).list(), first.list())
  const unchanged = backing.getItem(outboxKey)
  assert.equal(first.remove('missing'), false)
  assert.equal(first.remove(), false)
  assert.equal(backing.getItem(outboxKey), unchanged)
  const displayed = first.list()[0]
  await second.enqueue({ file: 'updated' }, { ...options, id: 'second' })
  const newer = backing.getItem(outboxKey)
  assert.throws(() => first.remove('second', { expectedIntegrity: displayed.envelope.integrity }), /changed/)
  assert.equal(backing.getItem(outboxKey), newer)
})

for (const failure of ['write', 'read']) {
  test(`QA221 ${failure} failure does not hide or erase a backup and deletion can retry`, async () => {
    const backing = storage()
    const outbox = new EncryptedSyncOutbox({ storage: backing })
    await outbox.enqueue({ file: 'retained' }, { id: 'retained', passphrase: 'delete failure recovery phrase' })
    const before = JSON.stringify({ entries: outbox.list(), status: outbox.status })
    const oldGet = backing.getItem; const oldSet = backing.setItem
    const persisted = oldGet(outboxKey)
    if (failure === 'write') backing.setItem = () => { throw new Error('Storage write refused') }
    else backing.getItem = () => { throw new Error('Storage read refused') }
    assert.throws(() => outbox.remove('retained'), /could not be (removed|read)/)
    assert.equal(JSON.stringify({ entries: outbox.list(), status: outbox.status }), before)
    assert.equal(oldGet(outboxKey), persisted)
    backing.getItem = oldGet; backing.setItem = oldSet
    assert.equal(outbox.remove('retained'), true)
    assert.equal(outbox.status.pending, 0)
    assert.deepEqual(new EncryptedSyncOutbox({ storage: backing }).list(), [])
  })
}

test('QA221 completing another backup does not resurrect a deleted entry', async () => {
  const backing = storage()
  const outbox = new EncryptedSyncOutbox({ storage: backing })
  const options = { passphrase: 'concurrent delete recovery phrase' }
  await outbox.enqueue({ file: 'remove' }, { ...options, id: 'remove' })
  const gate = holdFirstEncryption()
  let pending
  try {
    pending = outbox.enqueue({ file: 'new' }, { ...options, id: 'new' })
    await gate.started
    const second = new EncryptedSyncOutbox({ storage: backing })
    assert.equal(second.remove('remove'), true)
    gate.release()
    await pending
    assert.deepEqual(new EncryptedSyncOutbox({ storage: backing }).list().map(entry => entry.id), ['new'])
  } finally { gate.restore(); if (pending) await Promise.allSettled([pending]) }
})

test('QA221 deletion preserves all unrelated legacy entries even beyond the enqueue cap', () => {
  for (const count of [63, 64, 65, 66]) {
    const backing = storage()
    const entries = Array.from({ length: count }, (_, index) => ({ id: `legacy-${index}`, envelope: { integrity: `revision-${index}` }, state: 'pending' }))
    backing.setItem(outboxKey, JSON.stringify(entries))
    const outbox = new EncryptedSyncOutbox({ storage: backing })
    assert.equal(outbox.remove('legacy-0', { expectedIntegrity: 'revision-0' }), true)
    assert.deepEqual(JSON.parse(backing.getItem(outboxKey)), entries.slice(1))
  }
})

test('QA221 corrupt outbox blocks destructive operations and refresh keeps the previous view', async () => {
  const backing = storage()
  const outbox = new EncryptedSyncOutbox({ storage: backing })
  await outbox.enqueue({ file: 'retained' }, { id: 'retained', passphrase: 'unreadable backup recovery phrase' })
  const before = outbox.list()
  const persisted = backing.getItem(outboxKey)
  for (const invalid of ['not-json', '{}']) {
    backing.setItem(outboxKey, invalid)
    assert.throws(() => outbox.refresh(), /could not be read/)
    assert.throws(() => outbox.remove('retained'), /could not be read/)
    await assert.rejects(() => outbox.enqueue({ file: 'new' }, { id: 'new', passphrase: 'unreadable backup recovery phrase' }), /could not be read/)
    assert.equal(backing.getItem(outboxKey), invalid)
    assert.deepEqual(outbox.list(), before)
  }
  backing.setItem(outboxKey, persisted)
  assert.deepEqual(outbox.refresh(), before)
})
