/* Copyright 2026 [TronIDE]. Licensed under the Apache License, Version 2.0. */

import { uiMessage } from '../../../remix-ui/i18n/runtime.js'
import { uiError, uiErrorMessage, englishMessage } from '../../../remix-ui/i18n/messages.js'
import { LOCAL_AI_DEFAULT_BASE_URL, LOCAL_AI_VENDOR, isSafeAIBaseUrl } from './aiProviderConfig.js'
import { isValidAIModelId } from './aiModelCatalog.js'

export const LOCAL_AI_DISCOVERY_TIMEOUT_MS = 5000
export const LOCAL_AI_MAX_MODELS = 500
export const LOCAL_AI_MAX_RESPONSE_BYTES = 1024 * 1024
export const LOCAL_AI_CAPABILITY_FEATURES = Object.freeze(['chat', 'tools', 'streaming', 'completion'])
export const LOCAL_AI_WIZARD_STEPS = Object.freeze(['endpoint', 'connection', 'models', 'capabilities', 'ready'])

const localHost = (value) => {
  try {
    const url = new URL(String(value || ''))
    return ['localhost', '127.0.0.1'].includes(url.hostname)
  } catch (_) { return false }
}

export const normalizeLocalAIEndpoint = (value = LOCAL_AI_DEFAULT_BASE_URL) => {
  const raw = String(value || '').trim().replace(/\/+$/, '')
  if (!raw || !isSafeAIBaseUrl(raw) || !localHost(raw)) return null
  try {
    const url = new URL(raw)
    if (url.username || url.password || url.search || url.hash) return null
    return `${url.origin}${url.pathname || ''}`.replace(/\/+$/, '') || url.origin
  } catch (_) { return null }
}

const discoveryUrl = (endpoint) => {
  const normalized = normalizeLocalAIEndpoint(endpoint)
  if (!normalized) return null
  const url = new URL(normalized)
  // Ollama's native catalog lives at /api/tags even when inference uses its
  // OpenAI-compatible /v1 endpoint. Never turn a user path into a remote URL.
  url.pathname = '/api/tags'
  url.search = ''
  url.hash = ''
  return url.href
}

const openAIModelUrl = (endpoint) => {
  const normalized = normalizeLocalAIEndpoint(endpoint)
  if (!normalized) return null
  const url = new URL(normalized)
  url.pathname = '/v1/models'
  url.search = ''
  url.hash = ''
  return url.href
}

const boundedJSON = async (response) => {
  const contentLength = Number(response?.headers?.get?.('content-length') || response?.headers?.['content-length'])
  if (Number.isFinite(contentLength) && contentLength > LOCAL_AI_MAX_RESPONSE_BYTES) return null
  if (typeof response?.text === 'function') {
    try {
      const text = await response.text()
      const byteLength = typeof TextEncoder === 'function' ? new TextEncoder().encode(text).byteLength : text.length
      if (byteLength > LOCAL_AI_MAX_RESPONSE_BYTES) return null
      return JSON.parse(text)
    } catch (_) { return null }
  }
  // Test doubles and older adapters may expose only json(). Real browser
  // Response objects take the bounded text path above.
  if (typeof response?.json !== 'function') return null
  try { return await response.json() } catch (_) { return null }
}

const modelId = (row) => typeof row === 'string' ? row : row?.name || row?.id

export const normalizeLocalAIModels = (payload) => {
  const rows = Array.isArray(payload?.models) ? payload.models : Array.isArray(payload?.data) ? payload.data : Array.isArray(payload) ? payload : []
  const seen = new Set()
  const models = []
  for (const row of rows) {
    const id = String(modelId(row) || '').trim()
    if (!isValidAIModelId(id) || seen.has(id)) continue
    seen.add(id)
    models.push({ value: id, label: id })
    if (models.length >= LOCAL_AI_MAX_MODELS) break
  }
  return models
}

const localError = (code, summary, values = {}) => Object.assign(uiError(summary, values), { name: 'LocalAIProviderError', code, displayMessage: { message: summary, values } })

/**
 * Discover models from a local Ollama instance. This sends an unauthenticated
 * GET only to loopback, never uploads workspace context, and never fabricates
 * tool/streaming support from a model name. The returned capability status is
 * intentionally "untested" until the existing synthetic capability check is
 * run against the selected model.
 */
export async function discoverLocalAIModels ({ endpoint = LOCAL_AI_DEFAULT_BASE_URL, fetchImpl = globalThis.fetch, signal, timeoutMs = LOCAL_AI_DISCOVERY_TIMEOUT_MS } = {}) {
  const normalized = normalizeLocalAIEndpoint(endpoint)
  if (!normalized) throw localError('LOCAL_ENDPOINT_INVALID', 'Ollama endpoint must be HTTP on localhost/127.0.0.1 without credentials or query data.')
  if (typeof fetchImpl !== 'function') throw localError('LOCAL_FETCH_UNAVAILABLE', 'Local model discovery is unavailable in this browser.')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), Math.min(30000, Math.max(250, Number(timeoutMs) || LOCAL_AI_DISCOVERY_TIMEOUT_MS)))
  const onAbort = () => controller.abort()
  signal?.addEventListener('abort', onAbort, { once: true })
  const urls = [discoveryUrl(normalized), openAIModelUrl(normalized)]
  try {
    for (const url of urls) {
      if (signal?.aborted) throw localError('LOCAL_CANCELLED', 'Local model discovery was cancelled.')
      let response
      try {
        response = await fetchImpl(url, { method: 'GET', headers: { Accept: 'application/json' }, credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer', signal: controller.signal })
      } catch (error) {
        if (error?.name === 'AbortError') throw localError(signal?.aborted ? 'LOCAL_CANCELLED' : 'LOCAL_TIMEOUT', signal?.aborted ? 'Local model discovery was cancelled.' : 'Ollama model discovery timed out.')
        if (url === urls[urls.length - 1]) throw localError('LOCAL_CONNECTION', 'Could not reach the local Ollama endpoint. Check that Ollama is running and allows browser CORS.')
        continue
      }
      if (response?.redirected) throw localError('LOCAL_REDIRECT', 'Ollama discovery refused a redirect.')
      if (!response?.ok) {
        if (Number(response.status) === 404 || Number(response.status) === 405) continue
        throw localError('LOCAL_HTTP', 'Ollama model discovery returned HTTP {status}.', { status: Number(response.status) || 0 })
      }
      const models = normalizeLocalAIModels(await boundedJSON(response))
      if (!models.length) {
        if (url === urls[urls.length - 1]) throw localError('LOCAL_EMPTY', 'Ollama returned no usable model IDs.')
        continue
      }
      return { ok: true, vendor: LOCAL_AI_VENDOR, endpoint: normalized, source: url.endsWith('/api/tags') ? 'ollama-api-tags' : 'openai-compatible-models', models, capabilities: { chat: 'untested', streaming: 'untested', tools: 'untested', completion: 'untested' }, credentialMode: 'not-required-local' }
    }
    throw localError('LOCAL_UNAVAILABLE', 'This local endpoint does not expose an Ollama or OpenAI-compatible model-list API.')
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
    controller.abort()
  }
}

export const createLocalModelCapabilityState = (model, report = null) => {
  const results = Object.fromEntries(LOCAL_AI_CAPABILITY_FEATURES.map((feature) => [feature, report?.results?.[feature]?.status || 'untested']))
  return {
    model: String(model || ''),
    destination: 'loopback-only',
    localOnly: true,
    capabilities: results,
    checkedAt: report?.checkedAt || null,
    report: report || null
  }
}

/**
 * Small, serialisable state machine for the Ollama setup panel.  The UI can
 * persist this state in memory while changing endpoints; no key, prompt, or
 * model output is stored here.  A failed connection stays local and never
 * enables a hosted-provider fallback.
 */
export const createLocalAIWizardState = ({ endpoint = LOCAL_AI_DEFAULT_BASE_URL } = {}) => ({
  step: 'endpoint',
  endpoint: normalizeLocalAIEndpoint(endpoint) || String(endpoint || ''),
  status: 'idle',
  message: 'Enter an Ollama loopback endpoint.',
  models: [],
  selectedModel: null,
  capabilities: {},
  destination: 'loopback-only',
  generation: 0,
  error: null
})

export const advanceLocalAIWizard = (state = {}, patch = {}) => {
  const current = { ...createLocalAIWizardState(), ...(state || {}) }
  const next = { ...current, ...patch, generation: (Number(current.generation) || 0) + 1, destination: 'loopback-only' }
  if (patch.endpoint !== undefined) next.endpoint = normalizeLocalAIEndpoint(patch.endpoint) || String(patch.endpoint || '')
  if (patch.models && Array.isArray(patch.models)) {
    next.models = patch.models.slice(0, LOCAL_AI_MAX_MODELS)
    next.step = 'models'
  }
  if (patch.selectedModel !== undefined) next.selectedModel = patch.selectedModel || null
  if (patch.capabilities !== undefined) {
    next.capabilities = patch.capabilities || {}
    next.step = 'capabilities'
  }
  if (patch.status === 'ready') next.step = 'ready'
  return next
}

// Keep the serializable state and diagnostic API English. Only the UI consumes
// descriptors; opaque upstream errors/model IDs never become translation keys.
export const localAIWizardDisplayMessage = (state = {}) => {
  if (state.error) return state.errorDisplay || uiMessage('{error}', { error: String(state.error).slice(0, 300) })
  if (state.status === 'checking') return uiMessage('Checking the loopback Ollama endpoint; hosted providers are not used.')
  if (state.status === 'ready') return uiMessage('Local model {model} is ready for the capabilities that passed their checks.', { model: state.selectedModel || uiMessage('(not selected)') })
  if (state.step === 'models' && !state.models?.length) return uiMessage('Ollama returned no usable models. Install a model locally, then refresh.')
  return uiMessage(state.message || 'Local Ollama setup is not complete.')
}
export const localAIWizardMessage = (state = {}) => englishMessage(localAIWizardDisplayMessage(state))
export const localAIErrorDisplayMessage = (error) => uiErrorMessage(error)

/**
 * Probe one Ollama model using the same inert capability harness as hosted
 * vendors. A failed local probe is surfaced as a local error; it never invokes
 * a cloud route or changes the configured endpoint.
 */
export async function probeLocalAIModel ({ model, endpoint = LOCAL_AI_DEFAULT_BASE_URL, apiKey = '', request, signal, timeoutMs = 20000, onProgress } = {}) {
  const normalized = normalizeLocalAIEndpoint(endpoint)
  if (!normalized) throw localError('LOCAL_ENDPOINT_INVALID', 'Ollama endpoint must be a loopback HTTP(S) endpoint without credentials.')
  const id = String(model || '').trim()
  if (!isValidAIModelId(id)) throw localError('LOCAL_MODEL_INVALID', 'Ollama model ID is invalid.')
  const { detectAIModelCapabilities } = await import('./aiModelCapabilities.js')
  const report = await detectAIModelCapabilities({
    aiModelVendor: LOCAL_AI_VENDOR,
    endpointType: 'openai',
    model: id,
    baseUrl: normalized,
    apiKey
  }, { signal, request, timeoutMs, onProgress })
  return { ok: true, ...createLocalModelCapabilityState(id, report), endpoint: normalized, credentialMode: 'not-required-local' }
}

export async function discoverLocalAIModelsWithCapabilities (options = {}) {
  const discovered = await discoverLocalAIModels(options)
  const probe = options.probe === false ? [] : await Promise.all(discovered.models.slice(0, 32).map(async (model) => {
    try {
      return await probeLocalAIModel({ ...options, endpoint: discovered.endpoint, model: model.value })
    } catch (error) {
      return { ...createLocalModelCapabilityState(model.value), ok: false, error: error.code || 'LOCAL_PROBE_FAILED', message: error.message || 'Local capability probe failed.' }
    }
  }))
  return { ...discovered, models: discovered.models.map((model) => ({ ...model, ...(probe.find((item) => item.model === model.value) || createLocalModelCapabilityState(model.value)) })), destination: 'loopback-only' }
}
