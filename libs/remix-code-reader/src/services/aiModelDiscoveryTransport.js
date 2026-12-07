/* Copyright 2026 [TronIDE]. Licensed under the Apache License, Version 2.0. */
// Loaded only for an explicit model refresh. The facade owns the total deadline
// and cancellation, including loading this chunk; no credentials are persisted.
import { BANK_OF_AI_MODELS_URL } from './aiProviderConfig.js'
import { isValidAIModelId } from './aiModelCatalog.js'
import { fail, cancelled, modelDiscoveryError } from './aiModelDiscoveryErrors.js'

const MAX_PAGES = 10
const MAX_MODELS = 500
const MAX_PAGE_BYTES = 1024 * 1024
// Match retired aliases, not 4.50/4.5x.
const isRetiredModelId = id => /(?:^|\/)claude-sonnet-4[-.]5(?:$|[-.:_])/i.test(id)

async function readBoundedJSON (response, signal) {
  const reader = response.body?.getReader?.()
  let raw = ''
  if (reader) {
    const decoder = new TextDecoder()
    let bytes = 0
    const cancelReader = () => { try { Promise.resolve(reader.cancel()).catch(() => {}) } catch (_) { /* cleanup cannot replace the bounded error */ } }
    signal.addEventListener('abort', cancelReader, { once: true })
    try {
      while (true) {
        if (signal.aborted) throw cancelled()
        const { value, done } = await reader.read()
        if (done) break
        bytes += value.byteLength
        if (bytes > MAX_PAGE_BYTES) throw fail('invalid')
        raw += decoder.decode(value, { stream: true })
      }
      raw += decoder.decode()
    } finally {
      // A broken server/fixture must not keep cancellation waiting on cleanup.
      signal.removeEventListener('abort', cancelReader)
      cancelReader()
    }
  } else {
    raw = await response.text()
    if (new TextEncoder().encode(raw).byteLength > MAX_PAGE_BYTES) throw fail('invalid')
  }
  try { return JSON.parse(raw) } catch (_) { throw fail('invalid') }
}

function pageContents (body, schema, page) {
  const rows = schema === 'google' || schema === 'xai' || schema === 'ollama' ? body?.models : schema === 'dashscope' ? body?.output?.models : body?.data
  if (!Array.isArray(rows) || rows.length > 2000) throw fail('invalid')
  let next = null
  if (schema === 'google' && body.nextPageToken != null && typeof body.nextPageToken !== 'string') throw fail('invalid')
  if (schema === 'anthropic' && body.has_more != null && typeof body.has_more !== 'boolean') throw fail('invalid')
  if (schema === 'google' && body.nextPageToken) next = { key: 'pageToken', value: body.nextPageToken }
  if (schema === 'anthropic' && body.has_more) next = { key: 'after_id', value: body.last_id }
  if (schema === 'dashscope') {
    const total = body.output.total
    const pageSize = body.output.page_size
    if (!Number.isSafeInteger(total) || total < 0 || !Number.isSafeInteger(pageSize) || pageSize <= 0 || body.output.page_no !== page) throw fail('invalid')
    if (page * pageSize < total) next = { key: 'page_no', value: String(page + 1) }
  }
  // A compatible endpoint advertising pagination without a known contract
  // cannot be presented as a complete list. Do not follow arbitrary URLs.
  if (schema === 'openai' && (body.has_more || body.next || body.next_page || body.nextPageToken)) throw fail('invalid')
  // eslint-disable-next-line no-control-regex -- Reject pagination tokens containing control characters.
  if (next && (typeof next.value !== 'string' || !next.value || next.value.length > 2048 || /[\u0000-\u001f\u007f]/.test(next.value) || !rows.length)) throw fail('invalid')
  return { rows, next }
}

export async function readAIProviderModels ({ endpoint, key, headers, fetchImpl, signal }) {
  const models = []; const seen = new Set(); const cursors = new Set()
  const url = new URL(endpoint.url)
  const containsKey = value => value === key || (key.length >= 8 && value.includes(key))
  for (let page = 1; page <= MAX_PAGES; page++) {
    if (signal.aborted) throw cancelled()
    const response = await fetchImpl(url.href, { method: 'GET', headers, signal, credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer' })
    if (signal.aborted) throw cancelled()
    if (response?.redirected) throw fail('connection')
    if (!response?.ok) {
      const status = Number(response?.status) || 0
      if (status === 401 || status === 403) throw fail('authorization')
      if (status === 404 || status === 405 || status === 501) throw fail('unavailable')
      throw fail('http', { status: Math.max(0, Math.min(999, status)) })
    }
    const body = await readBoundedJSON(response, signal)
    if (signal.aborted) throw cancelled()
    const { rows, next } = pageContents(body, endpoint.schema, page)
    for (const row of rows) {
      if (endpoint.schema === 'google' && !(Array.isArray(row?.supportedGenerationMethods) && row.supportedGenerationMethods.includes('generateContent'))) continue
      if (endpoint.schema === 'dashscope' && !(Array.isArray(row?.capabilities) && row.capabilities.includes('TG'))) continue
      const raw = endpoint.schema === 'google' ? row?.name : endpoint.schema === 'dashscope' ? row?.model : endpoint.schema === 'ollama' ? row?.name : row?.id
      const id = typeof raw === 'string' ? (endpoint.schema === 'google' ? raw.replace(/^models\//, '') : raw) : ''
      if (!isValidAIModelId(id) || isRetiredModelId(id) || containsKey(id) || seen.has(id)) continue
      seen.add(id)
      // Ignore arbitrary upstream display names, prices and capability
      // declarations. An ID in a list is not a successful capability probe.
      models.push({ value: id, label: id })
      if (models.length > MAX_MODELS) return { models: models.slice(0, MAX_MODELS), truncated: true }
    }
    if (!next) {
      if (!models.length) throw fail('empty')
      return { models, truncated: false }
    }
    if (containsKey(next.value) || cursors.has(next.value)) throw fail('invalid')
    cursors.add(next.value)
    if (page === MAX_PAGES) {
      if (!models.length) throw fail('empty')
      return { models, truncated: true }
    }
    url.searchParams.set(next.key, next.value)
  }
}

const modelSupportsEndpoint = (model, endpointType) => {
  const endpoints = model?.supported_endpoint_types
  // A missing capability declaration is not proof that the model speaks the
  // requested protocol. Keep live discovery fail-closed and leave the bounded
  // fallback list available when a provider response is incomplete.
  if (!Array.isArray(endpoints) || !endpoints.length) return false
  const normalized = endpoints.map((value) => String(value || '').toLowerCase())
  return normalized.some((value) => value === endpointType || value.includes(endpointType))
}

export async function readBankOfAIModels ({ key, endpointType, fetchImpl, signal }) {
  if (signal.aborted) return null
  const response = await fetchImpl(BANK_OF_AI_MODELS_URL, {
    method: 'GET',
    headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
    signal
  })
  if (signal.aborted) return null
  if (!response?.ok) throw modelDiscoveryError('Unable to load Bank of AI models (HTTP {status}).', { status: response?.status || 0 })
  const body = await response.json().catch(() => null)
  const rows = Array.isArray(body?.data) ? body.data : (Array.isArray(body) ? body : [])
  const seen = new Set()
  const models = []
  for (const row of rows) {
    const id = String(row?.id || '').trim()
    if (!id || id.length > 120 || isRetiredModelId(id) || seen.has(id) || !modelSupportsEndpoint(row, endpointType)) continue
    seen.add(id)
    const displayName = String(row?.name || row?.display_name || id).trim().slice(0, 160)
    models.push({ value: id, label: `${displayName} · via Bank of AI`, displayName })
    if (models.length >= 100) break
  }
  if (!models.length) throw modelDiscoveryError('Bank of AI returned no {endpointType}-compatible models.', { endpointType })
  return models
}
