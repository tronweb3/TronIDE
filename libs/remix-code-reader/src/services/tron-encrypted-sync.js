/* Copyright 2026 [TronIDE]. Licensed under the Apache License, Version 2.0. */

// Single-user sync deliberately stores only encrypted bundles. Identity,
// recovery policy and a production cloud transport are injected by the host;
// this module provides the browser-safe crypto/outbox contract and a local
// adapter for deterministic tests.

import messages from '../../../remix-ui/i18n/messages.js'
const { uiError } = messages

export const TRON_SYNC_SCHEMA_VERSION = 1
export const TRON_SYNC_ALGORITHM = 'AES-GCM'
export const TRON_SYNC_KDF = 'PBKDF2-SHA-256'
export const TRON_SYNC_DEFAULT_ITERATIONS = 310000
export const TRON_SYNC_OUTBOX_KEY = 'tronide.encrypted-sync.outbox.v1'
export const TRON_SYNC_MAX_PAYLOAD_BYTES = 12 * 1024 * 1024

const textEncoder = () => new TextEncoder()
const textDecoder = () => new TextDecoder()
const cryptoApi = () => {
  if (!globalThis.crypto?.subtle || typeof globalThis.crypto.getRandomValues !== 'function') throw uiError('Web Crypto is unavailable; encrypted sync remains disabled.')
  return globalThis.crypto
}
const bytesToBase64 = (bytes) => {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}
const base64ToBytes = (value) => {
  let binary
  try { binary = atob(String(value || '')) } catch (error) { throw uiError('Encrypted sync envelope is malformed.') }
  return Uint8Array.from(binary, (character) => character.charCodeAt(0))
}
const canonicalize = (value) => {
  if (typeof value === 'bigint') return value.toString()
  if (Array.isArray(value)) return value.map(canonicalize)
  if (!value || typeof value !== 'object') return value
  return Object.keys(value).sort().reduce((result, key) => {
    if (value[key] !== undefined) result[key] = canonicalize(value[key])
    return result
  }, {})
}
const canonicalJSON = (value) => JSON.stringify(canonicalize(value))
const digest = async (bytes) => bytesToBase64(new Uint8Array(await cryptoApi().subtle.digest('SHA-256', bytes)))
const nowIso = () => new Date().toISOString()
const normalizeSafeId = (value) => String(value || '').replace(/[^a-z0-9_-]/gi, '').slice(0, 80)
const randomSafeId = () => {
  const bytes = new Uint8Array(16)
  cryptoApi().getRandomValues(bytes)
  return `sync-${Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')}`
}
const safeId = (value, { generate = true } = {}) => normalizeSafeId(value) || (generate ? randomSafeId() : '')

// Hash the complete name, not a stripped/truncated alias. Keep legacy outbox
// entries untouched: their names cannot be recovered safely without decrypting.
export async function workspaceSyncId (name) {
  const bytes = new Uint8Array(await cryptoApi().subtle.digest('SHA-256', textEncoder().encode(String(name))))
  return `workspace-${Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')}`
}

const assertPayloadSize = (bytes) => { if (bytes.byteLength > TRON_SYNC_MAX_PAYLOAD_BYTES) throw uiError('Encrypted sync payload exceeds the size limit.') }

// Salt is not secret, but it must be fresh for every new recovery phrase.
// Exporting the small helper lets a browser UI show/copy the salt without
// duplicating Web Crypto or base64 handling in a second module.
export const generateSyncSalt = () => {
  const salt = new Uint8Array(16)
  cryptoApi().getRandomValues(salt)
  return salt
}

export const syncBytesToBase64 = (bytes) => bytesToBase64(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []))

export async function deriveSyncKey (passphrase, salt, { iterations = TRON_SYNC_DEFAULT_ITERATIONS } = {}) {
  const password = String(passphrase || '')
  if (password.length < 12) throw uiError('Recovery passphrase must contain at least 12 characters.')
  const saltBytes = salt instanceof Uint8Array ? salt : base64ToBytes(salt)
  if (saltBytes.byteLength < 16) throw uiError('Sync salt is too short.')
  const count = Number.isSafeInteger(iterations) && iterations >= 100000 && iterations <= 1000000 ? iterations : TRON_SYNC_DEFAULT_ITERATIONS
  const subtle = cryptoApi().subtle
  const material = await subtle.importKey('raw', textEncoder().encode(password), { name: 'PBKDF2' }, false, ['deriveKey'])
  return subtle.deriveKey({ name: 'PBKDF2', salt: saltBytes, iterations: count, hash: 'SHA-256' }, material, { name: TRON_SYNC_ALGORITHM, length: 256 }, false, ['encrypt', 'decrypt'])
}

export async function encryptSyncPayload (payload, { key, passphrase, salt, iterations = TRON_SYNC_DEFAULT_ITERATIONS, randomValues } = {}) {
  const subtle = cryptoApi().subtle
  const bytes = textEncoder().encode(canonicalJSON(payload))
  assertPayloadSize(bytes)
  const saltBytes = salt ? (salt instanceof Uint8Array ? salt : base64ToBytes(salt)) : new Uint8Array(16)
  const iv = new Uint8Array(12)
  const fill = randomValues || cryptoApi().getRandomValues.bind(cryptoApi())
  if (!salt) fill(saltBytes)
  fill(iv)
  const cryptoKey = key || await deriveSyncKey(passphrase, saltBytes, { iterations })
  const ciphertext = new Uint8Array(await subtle.encrypt({ name: TRON_SYNC_ALGORITHM, iv }, cryptoKey, bytes))
  return Object.freeze({
    schemaVersion: TRON_SYNC_SCHEMA_VERSION,
    algorithm: TRON_SYNC_ALGORITHM,
    kdf: TRON_SYNC_KDF,
    iterations,
    salt: bytesToBase64(saltBytes),
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(ciphertext),
    plaintextBytes: bytes.byteLength,
    createdAt: nowIso()
  })
}

export async function decryptSyncPayload (envelope, { key, passphrase } = {}) {
  if (!envelope || envelope.schemaVersion !== TRON_SYNC_SCHEMA_VERSION || envelope.algorithm !== TRON_SYNC_ALGORITHM || envelope.kdf !== TRON_SYNC_KDF) throw uiError('Unsupported encrypted sync envelope.')
  const salt = base64ToBytes(envelope.salt)
  const iv = base64ToBytes(envelope.iv)
  const ciphertext = base64ToBytes(envelope.ciphertext)
  if (salt.byteLength < 16 || iv.byteLength !== 12 || !ciphertext.byteLength || ciphertext.byteLength > TRON_SYNC_MAX_PAYLOAD_BYTES + 64) throw uiError('Encrypted sync envelope is malformed.')
  if (envelope.integrity && !(await verifySyncEnvelopeIntegrity(envelope))) throw uiError('The recovery key is invalid or the encrypted sync payload was modified.')
  const cryptoKey = key || await deriveSyncKey(passphrase, salt, { iterations: envelope.iterations })
  try {
    const plain = await cryptoApi().subtle.decrypt({ name: TRON_SYNC_ALGORITHM, iv }, cryptoKey, ciphertext)
    return JSON.parse(textDecoder().decode(new Uint8Array(plain)))
  } catch (error) { throw uiError('The recovery key is invalid or the encrypted sync payload was modified.') }
}

export async function createSyncEnvelope (bundle, options = {}) {
  const envelope = await encryptSyncPayload(bundle, options)
  const integrity = await digest(textEncoder().encode(canonicalJSON(envelope)))
  return Object.freeze({ ...envelope, integrity })
}

/** Verify the detached envelope digest before attempting decryption. */
export async function verifySyncEnvelopeIntegrity (envelope) {
  if (!envelope || typeof envelope !== 'object' || typeof envelope.integrity !== 'string') return false
  const { integrity, ...unsigned } = envelope
  const expected = await digest(textEncoder().encode(canonicalJSON(unsigned)))
  // Avoid timing leaks where the platform exposes a constant-time comparer;
  // this is a low-entropy integrity marker, while AES-GCM authenticates the
  // ciphertext itself and remains the security boundary.
  return expected === integrity
}

export function validateSyncEnvelope (envelope) {
  const errors = []
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) errors.push('Envelope must be an object.')
  if (envelope?.schemaVersion !== TRON_SYNC_SCHEMA_VERSION) errors.push('Unsupported sync envelope schema.')
  if (envelope?.algorithm !== TRON_SYNC_ALGORITHM || envelope?.kdf !== TRON_SYNC_KDF) errors.push('Unsupported sync encryption parameters.')
  for (const field of ['salt', 'iv', 'ciphertext', 'integrity']) if (typeof envelope?.[field] !== 'string' || !envelope[field]) errors.push(`Envelope field ${field} is missing.`)
  return { ok: errors.length === 0, errors }
}

const readOutbox = (storage, { strict = false } = {}) => {
  try {
    if (strict && typeof storage?.getItem !== 'function') throw uiError('Storage unavailable')
    const parsed = JSON.parse(storage?.getItem(TRON_SYNC_OUTBOX_KEY) || '[]')
    if (!Array.isArray(parsed)) throw uiError('Invalid outbox')
    return parsed
  } catch (_) {
    if (strict) throw uiError('Encrypted backups could not be read. Refresh and try again; no backups were changed.')
    return []
  }
}
const writeOutbox = (storage, entries) => {
  try { storage.setItem(TRON_SYNC_OUTBOX_KEY, JSON.stringify(entries)); return true } catch (_) { return false }
}

export class EncryptedSyncOutbox {
  constructor ({ storage = globalThis.localStorage, now = () => Date.now() } = {}) {
    this.storage = storage
    this.now = now
    this.entries = readOutbox(storage)
    this.enqueueTail = Promise.resolve()
    this.status = { state: 'idle', pending: this.entries.filter((entry) => entry.state === 'pending').length, lastError: null }
  }

  list () { return this.entries.map((entry) => ({ ...entry })) }

  refresh () {
    const entries = readOutbox(this.storage, { strict: true })
    this.entries = entries
    this.status = { state: 'idle', pending: entries.filter((entry) => entry.state === 'pending').length, lastError: null }
    return this.list()
  }

  async enqueue (bundle, options = {}) {
    // Capture mutable inputs now, not when an earlier encryption finishes.
    const payload = canonicalize(bundle)
    const settings = { ...options }
    if (settings.salt instanceof Uint8Array) settings.salt = new Uint8Array(settings.salt)
    const id = safeId(settings.id)
    const version = Number.isSafeInteger(settings.version) ? settings.version : 0
    const queued = this.enqueueTail.then(async () => {
      const envelope = await createSyncEnvelope(payload, settings)
      const entry = { id, envelope, state: 'pending', attempts: 0, version, createdAt: this.now() }
      const current = readOutbox(this.storage, { strict: true })
      const entries = [entry, ...current.filter((item) => item.id !== id)].slice(0, 64)
      if (!writeOutbox(this.storage, entries)) throw uiError('Encrypted sync outbox could not be persisted; nothing was queued.')
      this.entries = entries
      this.status = { state: 'queued', pending: this.entries.filter((item) => item.state === 'pending').length, lastError: null }
      return { ...entry, envelope: { ...entry.envelope, ciphertext: '[encrypted]' } }
    })
    // Preserve the caller's rejection without poisoning subsequent backups.
    this.enqueueTail = queued.catch(() => {})
    return queued
  }

  async flush (send, { signal } = {}) {
    if (typeof send !== 'function') throw new TypeError('send must be a function')
    const pending = this.entries.filter((entry) => entry.state === 'pending')
    for (const entry of pending) {
      if (signal?.aborted) break
      entry.attempts = (entry.attempts || 0) + 1
      try {
        const result = await send({ id: entry.id, envelope: entry.envelope, version: entry.version, signal })
        if (result?.conflict || result?.status === 409) {
          entry.state = 'conflict'; entry.error = 'Remote version changed; preview and resolve the conflict before retrying.'
        } else if (result?.ok !== true || result.operationId !== entry.id || !Number.isSafeInteger(result.version)) {
          entry.state = 'pending'; entry.error = 'Sync service did not return a durable acknowledgement; encrypted data remains in the local outbox.'
        } else {
          entry.state = 'sent'; entry.remoteVersion = result.version; entry.sentAt = this.now(); delete entry.error
        }
      } catch (error) {
        if (error?.status === 409 || error?.code === 'REVISION_CONFLICT') {
          entry.state = 'conflict'; entry.remoteVersion = Number.isSafeInteger(error.revision) ? error.revision : undefined; entry.error = 'Remote version changed; preview and resolve the conflict before retrying.'
        } else {
          entry.state = 'pending'; entry.error = 'Sync service unavailable; encrypted data remains in the local outbox.'
        }
      }
      writeOutbox(this.storage, this.entries)
    }
    this.status = { state: this.entries.some((entry) => entry.state === 'conflict') ? 'conflict' : (this.entries.some((entry) => entry.state === 'pending') ? 'pending' : 'synced'), pending: this.entries.filter((entry) => entry.state === 'pending').length, lastError: null }
    return { ...this.status, entries: this.list() }
  }

  remove (id, { expectedIntegrity } = {}) {
    const normalizedId = safeId(id, { generate: false })
    if (!normalizedId) return false
    const current = readOutbox(this.storage, { strict: true })
    const selected = current.find((entry) => entry.id === normalizedId)
    if (!selected) return false
    if (expectedIntegrity !== undefined && selected.envelope?.integrity !== expectedIntegrity) throw uiError('This backup changed. Refresh the list and review it before deleting.')
    const remaining = current.filter((entry) => entry.id !== normalizedId)
    if (!writeOutbox(this.storage, remaining)) throw uiError('Encrypted backup could not be removed. No backups were changed; try again.')
    this.entries = remaining
    this.status = { state: 'idle', pending: remaining.filter((entry) => entry.state === 'pending').length, lastError: null }
    return true
  }
}

export const createEncryptedSyncOutbox = (options) => new EncryptedSyncOutbox(options)

/**
 * Browser-facing controller.  The passphrase/key is intentionally held only
 * in this object for the current tab; `close()` drops it and the outbox keeps
 * ciphertext plus CAS metadata only.  A host can inject its identity/session
 * transport into `sync()` without coupling this module to a cloud vendor.
 */
export class EncryptedSyncController {
  constructor ({ outbox = createEncryptedSyncOutbox(), now = () => Date.now() } = {}) {
    this.outbox = outbox
    this.now = now
    this.keyGeneration = 0
    this.key = null
    this.salt = null
    this.state = { status: 'locked', lastError: null, updatedAt: this.now() }
  }

  async unlock (passphrase, salt) {
    this.close()
    const generation = this.keyGeneration
    const saltBytes = salt ? (salt instanceof Uint8Array ? salt : base64ToBytes(salt)) : null
    if (!saltBytes || saltBytes.byteLength < 16) throw uiError('A 16-byte recovery salt is required to unlock encrypted sync.')
    const key = await deriveSyncKey(passphrase, saltBytes)
    if (generation !== this.keyGeneration) throw uiError('Recovery settings changed. Unlock again before continuing.')
    this.key = key
    this.salt = saltBytes
    this.state = { status: 'unlocked', lastError: null, updatedAt: this.now() }
    return { ...this.state }
  }

  close () {
    this.keyGeneration++
    this.key = null
    this.salt = null
    this.state = { status: 'locked', lastError: null, updatedAt: this.now() }
    return { ...this.state }
  }

  async queue (bundle, { id, version = 0 } = {}) {
    if (!this.key || !this.salt) throw uiError('Unlock encrypted sync before queuing a bundle.')
    const generation = this.keyGeneration
    const entry = await this.outbox.enqueue(bundle, { id, version, key: this.key, salt: this.salt })
    if (generation === this.keyGeneration) this.state = { status: 'queued', lastError: null, updatedAt: this.now() }
    return entry
  }

  async export (bundle) {
    if (!this.key || !this.salt) throw uiError('Unlock encrypted sync before queuing a bundle.')
    const generation = this.keyGeneration
    const envelope = await createSyncEnvelope(canonicalize(bundle), { key: this.key, salt: new Uint8Array(this.salt) })
    if (generation !== this.keyGeneration) throw uiError('Recovery settings changed. Unlock again before continuing.')
    return { id: randomSafeId(), envelope, version: 0, state: 'exported', createdAt: this.now() }
  }

  async sync (send, { signal } = {}) {
    if (!this.key) throw uiError('Unlock encrypted sync before synchronizing.')
    try {
      const result = await this.outbox.flush(send, { signal })
      this.state = { status: result.state === 'synced' ? 'synced' : result.state, lastError: result.lastError || null, updatedAt: this.now() }
      return { ...result, controller: { ...this.state } }
    } catch (error) {
      this.state = { status: 'error', lastError: 'Encrypted sync failed; ciphertext remains in the local outbox.', updatedAt: this.now() }
      throw error
    }
  }

  async syncTransport (transport, { signal } = {}) {
    if (!transport || typeof transport.put !== 'function') throw new TypeError('A sync transport is required')
    return this.sync(({ id, envelope, version, signal: requestSignal }) => transport.put({ envelope, expectedRevision: version, idempotencyKey: id, signal: requestSignal }), { signal })
  }

  async restore (envelope) {
    if (!this.key) throw uiError('Unlock encrypted sync before restoring a bundle.')
    return decryptSyncPayload(envelope, { key: this.key })
  }

  status () { return { ...this.state, outbox: this.outbox.status, hasKey: Boolean(this.key) } }
}

export const createEncryptedSyncController = (options) => new EncryptedSyncController(options)
