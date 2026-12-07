import assert from 'node:assert/strict'
import test from 'node:test'
import { createEncryptedSyncTransport } from './src/services/tron-encrypted-sync-transport.js'
import { EncryptedSyncOutbox, createEncryptedSyncController, createSyncEnvelope, decryptSyncPayload } from './src/services/tron-encrypted-sync.js'
import { startTronSyncReferenceServer } from './src/services/tron-sync-reference-server.mjs'

const storage = () => {
  const values = new Map()
  return { getItem: (key) => values.get(key) || null, setItem: (key, value) => values.set(key, value), removeItem: (key) => values.delete(key) }
}

test('browser transport performs encrypted PUT/GET/history with revision and idempotency binding', async () => {
  const server = await startTronSyncReferenceServer({ token: 'local-reference-token-1234', ownerId: 'owner-a' })
  try {
    const transport = createEncryptedSyncTransport({ endpoint: server.endpoint, ownerId: 'owner-a', workspaceId: 'workspace-a', sessionToken: 'local-reference-token-1234' })
    const envelope = await createSyncEnvelope({ files: { 'Token.sol': 'contract Token {}' } }, { passphrase: 'correct horse battery staple', salt: new Uint8Array(16).fill(8) })
    const first = await transport.put({ envelope, expectedRevision: 0, idempotencyKey: 'operation-1' })
    assert.deepEqual(first, { ok: true, operationId: 'operation-1', version: 1 })
    assert.deepEqual(await transport.put({ envelope, expectedRevision: 0, idempotencyKey: 'operation-1' }), first)
    const current = await transport.get()
    assert.equal(current.version, 1)
    assert.equal(JSON.stringify(current).includes('contract Token'), false)
    assert.deepEqual(await decryptSyncPayload(current.envelope, { passphrase: 'correct horse battery staple' }), { files: { 'Token.sol': 'contract Token {}' } })
    assert.equal((await transport.history()).history.length, 0)
    await assert.rejects(transport.put({ envelope, expectedRevision: 0, idempotencyKey: 'operation-2' }), error => error.status === 409 && error.code === 'REVISION_CONFLICT')
  } finally { await server.close() }
})

test('controller syncTransport clears the outbox only after an operation-specific durable acknowledgement', async () => {
  const server = await startTronSyncReferenceServer({ token: 'local-reference-token-5678', ownerId: 'owner-b' })
  try {
    const outboxStorage = storage()
    const testController = createEncryptedSyncController({ outbox: new EncryptedSyncOutbox({ storage: outboxStorage, now: () => 100 }), now: () => 100 })
    const salt = new Uint8Array(16).fill(9)
    await testController.unlock('correct horse battery staple', salt)
    await testController.queue({ hello: 'world' }, { id: 'workspace-b', version: 0 })
    const transport = createEncryptedSyncTransport({ endpoint: server.endpoint, ownerId: 'owner-b', workspaceId: 'workspace-b', sessionToken: 'local-reference-token-5678' })
    const result = await testController.syncTransport(transport)
    assert.equal(result.state, 'synced')
    assert.equal(result.pending, 0)
    assert.equal(testController.status().hasKey, true)
  } finally { await server.close() }
})

test('outbox retains ciphertext when a sender returns no durable acknowledgement', async () => {
  const outbox = new EncryptedSyncOutbox({ storage: storage(), now: () => 100 })
  const controller = createEncryptedSyncController({ outbox, now: () => 100 })
  await controller.unlock('correct horse battery staple', new Uint8Array(16).fill(4))
  await controller.queue({ hello: 'world' }, { id: 'missing-ack', version: 0 })
  const result = await controller.sync(async () => undefined)
  assert.equal(result.state, 'pending')
  assert.equal(result.pending, 1)
  assert.match(result.entries[0].error, /durable acknowledgement/i)
})
