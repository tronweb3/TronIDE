/* Copyright 2026 [TronIDE]. Licensed under the Apache License, Version 2.0. */

import { validateSyncEnvelope } from './tron-encrypted-sync.js'

export const TRON_SYNC_TRANSPORT_SCHEMA_VERSION = 1
const SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])
const MAX_RESPONSE_BYTES = 512 * 1024

export function validateSyncTransportEndpoint (endpoint) {
  try {
    const url = new URL(String(endpoint || ''))
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname))) return { ok: false, error: 'Sync transport must use HTTPS or a loopback HTTP endpoint.' }
    if (url.username || url.password || url.search || url.hash) return { ok: false, error: 'Sync transport credentials and tokens must not be placed in the URL.' }
    return { ok: true, url }
  } catch (error) { return { ok: false, error: 'Sync transport endpoint is invalid.' } }
}

const checkId = (value, label) => {
  const id = String(value || '')
  if (!SAFE_ID.test(id)) throw new Error(`${label} must be a bounded stable identifier.`)
  return id
}

const parseResponse = async (response) => {
  if (!response || typeof response.json !== 'function') throw new Error('Sync service returned an invalid response.')
  const contentLength = Number(response.headers?.get?.('content-length'))
  if (Number.isFinite(contentLength) && contentLength > MAX_RESPONSE_BYTES) throw new Error('Sync service response is too large.')
  let data
  try { data = await response.json() } catch (error) { throw new Error('Sync service returned invalid JSON.') }
  const serialized = JSON.stringify(data)
  if (serialized.length > MAX_RESPONSE_BYTES) throw new Error('Sync service response is too large.')
  return data && typeof data === 'object' ? data : {}
}

/**
 * Browser transport for the encrypted sync contract.  The bearer token is
 * held only by this closure and is never put into a URL, envelope, outbox, or
 * error message. The server must bind the token to its owner identity.
 */
export function createEncryptedSyncTransport ({ endpoint, ownerId, workspaceId, sessionToken, fetchImpl = globalThis.fetch, timeoutMs = 10000 } = {}) {
  const checked = validateSyncTransportEndpoint(endpoint)
  if (!checked.ok) throw new Error(checked.error)
  const owner = checkId(ownerId, 'ownerId')
  const workspace = checkId(workspaceId, 'workspaceId')
  if (typeof fetchImpl !== 'function') throw new Error('Fetch is unavailable; encrypted sync transport is not ready.')
  const base = checked.url.toString().replace(/\/$/, '')
  const request = async (method, suffix = '', body, { expectedRevision, idempotencyKey, signal } = {}) => {
    const controller = !signal && typeof AbortController === 'function' ? new AbortController() : null
    const timer = controller && Number.isFinite(timeoutMs) && timeoutMs > 0 ? setTimeout(() => controller.abort(), timeoutMs) : null
    const headers = { Accept: 'application/json' }
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    if (sessionToken) headers.Authorization = `Bearer ${String(sessionToken)}`
    if (Number.isSafeInteger(expectedRevision) && expectedRevision >= 0) headers['If-Match'] = String(expectedRevision)
    if (idempotencyKey) headers['Idempotency-Key'] = checkId(idempotencyKey, 'idempotencyKey')
    try {
      const response = await fetchImpl(`${base}/v1/workspaces/${encodeURIComponent(workspace)}${suffix}`, {
        method,
        redirect: 'error',
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: signal || controller?.signal
      })
      const data = await parseResponse(response)
      if (!response.ok) {
        const error = new Error(typeof data.error === 'string' ? data.error.slice(0, 160) : `SYNC_HTTP_${response.status}`)
        error.status = response.status
        error.code = typeof data.code === 'string' ? data.code.slice(0, 80) : 'SYNC_HTTP_ERROR'
        error.revision = Number.isSafeInteger(data.revision) ? data.revision : null
        throw error
      }
      return data
    } finally { if (timer) clearTimeout(timer) }
  }

  return Object.freeze({
    schemaVersion: TRON_SYNC_TRANSPORT_SCHEMA_VERSION,
    ownerId: owner,
    workspaceId: workspace,
    async get ({ signal } = {}) { return request('GET', '', undefined, { signal }) },
    async history ({ signal } = {}) { return request('GET', '/history', undefined, { signal }) },
    async put ({ envelope, expectedRevision = 0, idempotencyKey, signal } = {}) {
      if (!validateSyncEnvelope(envelope).ok) throw new Error('A valid encrypted sync envelope is required.')
      const operationId = checkId(idempotencyKey, 'idempotencyKey')
      const result = await request('PUT', '', { schemaVersion: TRON_SYNC_TRANSPORT_SCHEMA_VERSION, workspaceId: workspace, envelope }, { expectedRevision, idempotencyKey: operationId, signal })
      if (result.ok !== true || result.operationId !== operationId || !Number.isSafeInteger(result.version)) {
        throw new Error('Sync service did not acknowledge the encrypted write.')
      }
      return { ok: true, operationId, version: result.version }
    },
    async remove ({ expectedRevision = 0, idempotencyKey, signal } = {}) {
      const operationId = checkId(idempotencyKey, 'idempotencyKey')
      const result = await request('DELETE', '', undefined, { expectedRevision, idempotencyKey: operationId, signal })
      if (result.ok !== true || result.operationId !== operationId || !Number.isSafeInteger(result.version)) throw new Error('Sync service did not acknowledge the encrypted delete.')
      return { ok: true, operationId, version: result.version }
    }
  })
}
