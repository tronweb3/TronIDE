/* Copyright 2026 [TronIDE]. Licensed under the Apache License, Version 2.0. */
/* Node-only local reference transport. It is not a production cloud service. */

import { createServer } from 'node:http'
import { timingSafeEqual, createHash } from 'node:crypto'
import { validateSyncEnvelope } from './tron-encrypted-sync.js'

const MAX_BODY_BYTES = 12 * 1024 * 1024
const SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/
const hash = (value) => createHash('sha256').update(String(value)).digest('hex')
const equalSecret = (actual, expected) => {
  const a = Buffer.from(String(actual || ''))
  const b = Buffer.from(String(expected || ''))
  return a.length === b.length && timingSafeEqual(a, b)
}

const readJson = async (request) => {
  let size = 0
  const chunks = []
  for await (const chunk of request) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) throw Object.assign(new Error('PAYLOAD_TOO_LARGE'), { status: 413, code: 'PAYLOAD_TOO_LARGE' })
    chunks.push(chunk)
  }
  if (!chunks.length) return {}
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch (error) { throw Object.assign(new Error('INVALID_JSON'), { status: 400, code: 'INVALID_JSON' }) }
}

const send = (response, status, body) => {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
  response.end(JSON.stringify(body))
}

/**
 * Start a loopback-only HTTP reference service for browser integration tests.
 * It stores ciphertext only, uses owner-bound revisions, and requires an
 * idempotency key for every mutation. Production deployments need a durable
 * database/storage CAS and real session revocation; this helper intentionally
 * does not claim those properties.
 */
export async function startTronSyncReferenceServer ({ token, ownerId, quotaBytes = 16 * 1024 * 1024 } = {}) {
  if (!SAFE_ID.test(String(ownerId || ''))) throw new Error('ownerId must be a bounded stable identifier.')
  if (typeof token !== 'string' || token.length < 16) throw new Error('A test session token is required.')
  const owner = String(ownerId)
  const records = new Map()
  const idempotency = new Map()
  const server = createServer(async (request, response) => {
    try {
      const host = String(request.headers.host || '')
      if (!/^127\.0\.0\.1:\d+$/.test(host) && !/^localhost:\d+$/.test(host)) return send(response, 403, { ok: false, code: 'HOST_DENIED' })
      const origin = request.headers.origin
      if (origin && origin !== `http://${host}`) return send(response, 403, { ok: false, code: 'ORIGIN_DENIED' })
      const auth = /^Bearer (.+)$/.exec(String(request.headers.authorization || ''))
      if (!auth || !equalSecret(auth[1], token)) return send(response, 401, { ok: false, code: 'UNAUTHORIZED' })
      const parsed = new URL(request.url || '/', `http://${host}`)
      const match = /^\/v1\/workspaces\/([A-Za-z0-9_-]{1,80})(\/history)?$/.exec(parsed.pathname)
      if (!match) return send(response, 404, { ok: false, code: 'NOT_FOUND' })
      const workspaceId = match[1]
      const key = `${owner}:${workspaceId}`
      const record = records.get(key)
      if (request.method === 'GET') {
        if (!record || record.deleted) return send(response, 404, { ok: false, code: 'NOT_FOUND' })
        if (match[2]) return send(response, 200, { ok: true, workspaceId, revision: record.revision, history: record.history.slice(-8) })
        return send(response, 200, { ok: true, workspaceId, version: record.revision, envelope: record.envelope })
      }
      if (!['PUT', 'DELETE'].includes(request.method) || match[2]) return send(response, 405, { ok: false, code: 'METHOD_DENIED' })
      const operationId = String(request.headers['idempotency-key'] || '')
      if (!SAFE_ID.test(operationId)) return send(response, 428, { ok: false, code: 'IDEMPOTENCY_REQUIRED' })
      const previous = idempotency.get(`${key}:${operationId}`)
      if (previous) return send(response, 200, previous)
      const expectedHeader = String(request.headers['if-match'] || '')
      if (!/^\d+$/.test(expectedHeader) || !Number.isSafeInteger(Number(expectedHeader))) return send(response, 428, { ok: false, code: 'REVISION_REQUIRED', revision: record?.revision || 0 })
      const expectedRevision = Number(expectedHeader)
      const currentRevision = record?.revision || 0
      if (expectedRevision !== currentRevision) return send(response, 409, { ok: false, code: 'REVISION_CONFLICT', revision: currentRevision })
      const version = currentRevision + 1
      if (request.method === 'DELETE') {
        if (!record) return send(response, 404, { ok: false, code: 'NOT_FOUND' })
        const result = { ok: true, workspaceId, operationId, version }
        records.set(key, { revision: version, deleted: true, envelope: null, history: record.history.slice(-8) })
        idempotency.set(`${key}:${operationId}`, result)
        return send(response, 200, result)
      }
      const body = await readJson(request)
      if (body?.schemaVersion !== 1 || body.workspaceId !== workspaceId || Object.keys(body).some((field) => !['schemaVersion', 'workspaceId', 'envelope'].includes(field)) || !validateSyncEnvelope(body.envelope).ok) return send(response, 400, { ok: false, code: 'INVALID_ENVELOPE' })
      const envelope = body.envelope
      const serialized = JSON.stringify(envelope)
      if (serialized.length > MAX_BODY_BYTES) return send(response, 413, { ok: false, code: 'PAYLOAD_TOO_LARGE' })
      const ownedBytes = Array.from(records.values()).filter((item) => !item.deleted && item.owner === owner).reduce((total, item) => total + Buffer.byteLength(JSON.stringify(item.envelope)), 0) + Buffer.byteLength(serialized)
      if (ownedBytes > quotaBytes) return send(response, 413, { ok: false, code: 'QUOTA_EXCEEDED', revision: currentRevision })
      const history = record && !record.deleted ? record.history.concat({ version: currentRevision, envelope: record.envelope, digest: hash(JSON.stringify(record.envelope)) }).slice(-8) : []
      const result = { ok: true, workspaceId, operationId, version }
      records.set(key, { owner, revision: version, deleted: false, envelope, history })
      idempotency.set(`${key}:${operationId}`, result)
      return send(response, 200, result)
    } catch (error) {
      if (!response.headersSent) send(response, Number(error.status) || 400, { ok: false, code: error.code || 'INVALID_REQUEST' })
    }
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  return Object.freeze({ endpoint: `http://127.0.0.1:${address.port}`, close: () => new Promise((resolve) => server.close(resolve)) })
}
