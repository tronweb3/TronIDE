/* Copyright 2026 [TronIDE]. Licensed under the Apache License, Version 2.0. */
import { AI_PROVIDER_DEFAULT_BASE_URLS, BANK_OF_AI_VENDOR, DEFAULT_AI_ENDPOINT_TYPE, isOfficialBankOfAIBaseUrl, isAIModelMetadataBaseUrl, isSafeAIBaseUrl, isLocalAIProvider } from './aiProviderConfig.js'
import { isValidAIModelId, modelProtocol } from './aiModelCatalog.js'

import { ModelDiscoveryError, fail, cancelled, modelDiscoveryError } from './aiModelDiscoveryErrors.js'
export { MODEL_DISCOVERY_MESSAGES, modelDiscoveryDisplayMessage } from './aiModelDiscoveryErrors.js'

const loadModelDiscoveryTransport = () => import(/* webpackChunkName: "ai-model-discovery" */ './aiModelDiscoveryTransport.js')
  .catch(() => { throw fail('connection') })
const PAGE_SIZE = 100
const isDashScopeHost = host => /^(dashscope(?:-intl)?\.aliyuncs\.com|cn-hongkong\.dashscope\.aliyuncs\.com|[a-z0-9-]+\.(?:cn-beijing|ap-southeast-1|eu-central-1|ap-northeast-1|us-east-1)\.maas\.aliyuncs\.com)$/i.test(host)

/** No request, credential or state mutation. Custom gateways never fall back
 * to an official host, and pagination can change only a query on this URL. */
export function modelDiscoveryEndpoint (config = {}) {
  const vendor = config.aiModelVendor
  if (vendor === BANK_OF_AI_VENDOR) return null // Keep Bank's protocol-filtered loader unchanged.
  const protocol = modelProtocol(vendor, config.endpointType)
  const base = String(config.baseUrl || '').trim().replace(/\/+$/, '') || AI_PROVIDER_DEFAULT_BASE_URLS[vendor] || ''
  if (!protocol || !base || !isAIModelMetadataBaseUrl(base) || !isSafeAIBaseUrl(base, vendor)) return null
  try {
    const url = new URL(base)
    let schema = protocol
    if (isLocalAIProvider(vendor)) {
      // Native Ollama model discovery is intentionally separate from the
      // OpenAI-compatible inference path and never needs an Authorization
      // header. Its endpoint is always rewritten to loopback /api/tags.
      schema = 'ollama'
      url.pathname = '/api/tags'
      url.search = ''
    } else if (protocol === 'anthropic') {
      url.pathname = `${url.pathname.replace(/\/$/, '')}/v1/models`
      url.searchParams.set('limit', PAGE_SIZE)
    } else if (protocol === 'google') {
      url.pathname = `${url.pathname.replace(/\/$/, '')}/v1beta/models`
      url.searchParams.set('pageSize', PAGE_SIZE)
    } else if (vendor === 'Qwen' && isDashScopeHost(url.hostname) && url.pathname === '/compatible-mode/v1') {
      // Official DashScope discovery is not the OpenAI-compatible /models API.
      // Stay on the exact same origin the user selected for inference/key binding.
      schema = 'dashscope'
      url.pathname = '/api/v1/models'
      url.searchParams.set('capabilities', 'TG')
      url.searchParams.set('supports', 'inference')
      url.searchParams.set('page_size', PAGE_SIZE)
      url.searchParams.set('page_no', '1')
    } else if (vendor === 'xAI' && url.origin === 'https://api.x.ai' && url.pathname === '/v1') {
      schema = 'xai'
      url.pathname = '/v1/language-models'
    } else {
      url.pathname = `${url.pathname.replace(/\/$/, '')}/models`
    }
    return { url: url.href, protocol, schema }
  } catch (_) { return null }
}

export const modelDiscoveryContext = config => {
  const endpoint = modelDiscoveryEndpoint(config)
  return endpoint ? JSON.stringify([config.aiModelVendor, endpoint.schema, endpoint.url]) : null
}

export function modelListGroups (presets = [], liveModels, selectedModel) {
  if (!Array.isArray(liveModels)) return { live: [], presets }
  const known = new Map(presets.map(model => [model.value, model]))
  const ids = new Set(liveModels.map(model => model.value))
  const live = liveModels.map(model => known.get(model.value) || model)
  const fallback = presets.filter(model => !ids.has(model.value))
  // Refreshing is never permission to change a user's chosen model, including
  // a previously discovered ID which disappeared from the latest response.
  if (isValidAIModelId(selectedModel) && !ids.has(selectedModel) && !known.has(selectedModel)) fallback.push({ value: selectedModel, label: selectedModel })
  return { live, presets: fallback }
}

/** Explicit GET-only refresh. No inference, SDK retries, storage, telemetry,
 * workspace context, cookies or redirect-following. The deadline also includes
 * loading the transport chunk. All returned data is bounded. */
export async function fetchAIProviderModels (config = {}, { fetchImpl = globalThis.fetch, signal, timeoutMs = 15000 } = {}) {
  const endpoint = modelDiscoveryEndpoint(config)
  const key = String(config.apiKey || '').trim()
  if (!endpoint || (!isLocalAIProvider(config.aiModelVendor) && !key) || typeof fetchImpl !== 'function') throw fail('configuration')
  const headers = { Accept: 'application/json' }
  if (endpoint.protocol === 'anthropic') Object.assign(headers, { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' })
  else if (endpoint.protocol === 'google') headers['x-goog-api-key'] = key
  else if (!isLocalAIProvider(config.aiModelVendor)) headers.Authorization = `Bearer ${key}`

  const controller = new AbortController()
  let rejectAbort
  const aborted = new Promise((resolve, reject) => { rejectAbort = reject })
  const abort = error => { controller.abort(); rejectAbort(error) }
  const onAbort = () => abort(cancelled())
  signal?.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => abort(fail('timeout')), Math.min(30000, Math.max(1, timeoutMs)))
  try {
    if (signal?.aborted) onAbort()
    return await Promise.race([aborted, (async () => {
      if (controller.signal.aborted) throw cancelled()
      const { readAIProviderModels } = await loadModelDiscoveryTransport()
      return readAIProviderModels({ endpoint, key, headers, fetchImpl, signal: controller.signal })
    })()])
  } catch (error) {
    if (error instanceof ModelDiscoveryError) throw error
    if (error?.name === 'AbortError') throw cancelled()
    // Never retain/reflect upstream bodies, SDK errors, URLs or credentials.
    throw fail('connection')
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
    controller.abort()
  }
}

/**
 * Loads Bank of AI models only after the user explicitly requests it. The key,
 * response and upstream metadata stay in memory; only bounded model identifiers
 * and display names reach React state. Provider-owned suffixes are localized by
 * the UI without translating the model name or changing the legacy label.
 */
export const fetchBankOfAIModels = async ({ apiKey, endpointType = DEFAULT_AI_ENDPOINT_TYPE, baseUrl = '', fetchImpl = globalThis.fetch, signal, timeoutMs = 15000 } = {}) => {
  const key = String(apiKey || '').trim()
  if (!key) throw modelDiscoveryError('Enter a Bank of AI API key before loading models.')
  // This endpoint is operated by Bank of AI. Never forward a custom-gateway
  // credential to it: custom gateways keep using the bundled fallback list.
  if (!isOfficialBankOfAIBaseUrl(baseUrl)) {
    throw modelDiscoveryError('Live Bank of AI models are unavailable for a custom gateway.')
  }
  if (typeof fetchImpl !== 'function') throw modelDiscoveryError('Model loading is unavailable in this browser.')
  const controller = new AbortController()
  let rejectAbort
  const aborted = new Promise((resolve, reject) => { rejectAbort = reject })
  const abort = error => { rejectAbort(error); controller.abort() }
  const onAbort = () => abort(cancelled())
  signal?.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => abort(modelDiscoveryError('Model-list refresh timed out. Existing choices are unchanged.')), Math.min(30000, Math.max(1, Number(timeoutMs) || 15000)))
  try {
    // Race the whole response (including body consumption), not just headers.
    // A non-cooperative transport must not keep the UI waiting after cancel.
    if (signal?.aborted) onAbort()
    return await Promise.race([aborted, (async () => {
      if (controller.signal.aborted) throw cancelled()
      const { readBankOfAIModels } = await loadModelDiscoveryTransport()
      return readBankOfAIModels({ key, endpointType, fetchImpl, signal: controller.signal })
    })()])
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}
