/*
 * Copyright 2026 [TronIDE]
 * Licensed under the Apache License, Version 2.0.
 */

import { inheritAIResponseError } from './aiResponseErrors.js'

export const BANK_OF_AI_VENDOR = 'Bank of AI'
export const BANK_OF_AI_SOURCE = 'tronide'
export const BANK_OF_AI_API_ORIGIN = 'https://api.bankofai.io'
export const BANK_OF_AI_MODELS_URL = `${BANK_OF_AI_API_ORIGIN}/v1/models`
export const BANK_OF_AI_KEY_URL = `https://chat.bankofai.io/key?source=${BANK_OF_AI_SOURCE}&utm_source=${BANK_OF_AI_SOURCE}`
export const BANK_OF_AI_ACCOUNT_URL = `https://chat.bankofai.io/?source=${BANK_OF_AI_SOURCE}&utm_source=${BANK_OF_AI_SOURCE}`
export const LOCAL_AI_VENDOR = 'Ollama'
export const LOCAL_AI_DEFAULT_BASE_URL = 'http://127.0.0.1:11434/v1'
export const isLocalAIProvider = vendor => vendor === LOCAL_AI_VENDOR

// API keys are credentials for one provider at one network destination, not
// just reusable strings associated with a select option. Keeping the official
// origins here lets the settings panel bind an in-memory key even when the
// request URL field is empty (which means "use the provider default").
export const AI_PROVIDER_OFFICIAL_ORIGINS = Object.freeze({
  [BANK_OF_AI_VENDOR]: BANK_OF_AI_API_ORIGIN,
  Anthropic: 'https://api.anthropic.com',
  OpenAI: 'https://api.openai.com',
  Google: 'https://generativelanguage.googleapis.com',
  xAI: 'https://api.x.ai',
  DeepSeek: 'https://api.deepseek.com',
  Qwen: 'https://dashscope-intl.aliyuncs.com',
  [LOCAL_AI_VENDOR]: 'http://127.0.0.1:11434'
})

// Shared by inference and model discovery so an empty request URL resolves to
// the same provider destination in both paths. A user override remains exact.
export const AI_PROVIDER_DEFAULT_BASE_URLS = Object.freeze({
  ...AI_PROVIDER_OFFICIAL_ORIGINS,
  [BANK_OF_AI_VENDOR]: `${BANK_OF_AI_API_ORIGIN}/v1`,
  OpenAI: 'https://api.openai.com/v1',
  xAI: 'https://api.x.ai/v1',
  Qwen: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
  [LOCAL_AI_VENDOR]: LOCAL_AI_DEFAULT_BASE_URL
})

export const AI_ENDPOINT_TYPE = Object.freeze({
  ANTHROPIC: 'anthropic',
  OPENAI: 'openai'
})

// Enabled by default for v2.3.3, with a build-time kill switch so a provider
// incident can remove the entry without reverting the release branch.
export const BANK_OF_AI_ENABLED = process.env.TRON_BANK_OF_AI_ENABLED !== 'false'

export const DEFAULT_AI_VENDOR = BANK_OF_AI_ENABLED ? BANK_OF_AI_VENDOR : 'Anthropic'
export const DEFAULT_AI_ENDPOINT_TYPE = AI_ENDPOINT_TYPE.ANTHROPIC
// Share the Anthropic selection default with the non-Bank startup fallback.
export const DEFAULT_ANTHROPIC_MODEL = 'claude-opus-5'
export const DEFAULT_AI_MODEL = BANK_OF_AI_ENABLED ? 'claude-sonnet-4-6' : DEFAULT_ANTHROPIC_MODEL

export const bankOfAIModelFallbacks = Object.freeze({
  [AI_ENDPOINT_TYPE.ANTHROPIC]: Object.freeze([
    { value: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6 · via Bank of AI', displayName: 'Claude Sonnet 4.6' }
  ]),
  [AI_ENDPOINT_TYPE.OPENAI]: Object.freeze([
    { value: 'gpt-5.4', label: 'GPT-5.4 · via Bank of AI', displayName: 'GPT-5.4' }
  ])
})

const AI_ERROR_MESSAGE_LIMIT = 500
const AI_ERROR_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_.-]{0,80}$/
const AI_ERROR_REDACTIONS = Object.freeze([
  { pattern: /\bBearer\s+[^\s,;]+/gi, replacement: 'Bearer [REDACTED]' },
  { pattern: /((?:authorization|x-api-key|api[-_ ]?key|access[-_ ]?token|refresh[-_ ]?token|secret|password)\s*[:=]\s*)[^\s,;]+/gi, replacement: '$1[REDACTED]' },
  { pattern: /([?&](?:api[-_ ]?key|access[-_ ]?token|refresh[-_ ]?token|secret|password)=)[^&#\s]+/gi, replacement: '$1[REDACTED]' },
  { pattern: /\bsk-(?:ant-)?[A-Za-z0-9._~-]{8,}\b/gi, replacement: '[REDACTED_KEY]' }
])

const rawAIErrorMessage = (error) => {
  if (!error) return 'Unknown error'
  if (typeof error === 'string') return error
  if (typeof error?.error?.message === 'string') return error.error.message
  if (typeof error?.message === 'string') return error.message
  return 'Unknown error'
}

export const redactAIErrorText = (value) => {
  let message = String(value || '')
  for (const { pattern, replacement } of AI_ERROR_REDACTIONS) message = message.replace(pattern, replacement)
  return message.slice(0, AI_ERROR_MESSAGE_LIMIT)
}

/**
 * Convert an SDK/network error into a bounded, credential-free value. Error
 * objects from browser SDKs may carry request/config/response fields, so the
 * raw object must never cross the UI, metrics, task-history or console boundary.
 */
export const sanitizeAIError = (error) => {
  const safe = new Error(redactAIErrorText(rawAIErrorMessage(error)) || 'Unknown error')
  const name = typeof error?.name === 'string' && AI_ERROR_NAME_PATTERN.test(error.name) ? error.name : 'Error'
  safe.name = name
  const status = Number(error?.status ?? error?.cause?.status ?? error?.error?.status)
  if (Number.isFinite(status) && status >= 0 && status <= 999) safe.status = status
  if (typeof error?.code === 'string' && /^[A-Za-z0-9_.-]{1,80}$/.test(error.code)) safe.code = error.code
  return inheritAIResponseError(error, safe)
}

export const bankOfAIBaseUrl = (endpointType = DEFAULT_AI_ENDPOINT_TYPE) =>
  endpointType === AI_ENDPOINT_TYPE.OPENAI
    ? `${BANK_OF_AI_API_ORIGIN}/v1`
    : BANK_OF_AI_API_ORIGIN

export const providerEndpointOrigin = ({ vendor, baseUrl } = {}) => {
  const raw = String(baseUrl || '').trim()
  if (raw) {
    try { return new URL(raw).origin } catch (_) { return '' }
  }
  return AI_PROVIDER_OFFICIAL_ORIGINS[vendor] || ''
}

// A distinctive provider prefix can catch accidental pastes into a different
// official service. Generic sk- keys are ambiguous; explicit custom gateways
// may intentionally accept upstream credentials, so this is a UI warning only.
export const hasAIProviderKeyMismatch = ({ vendor, baseUrl, apiKey } = {}) => {
  if (!String(apiKey || '').trim().startsWith('sk-ant-')) return false
  const origin = providerEndpointOrigin({ vendor, baseUrl })
  return origin !== AI_PROVIDER_OFFICIAL_ORIGINS.Anthropic &&
    Object.entries(AI_PROVIDER_OFFICIAL_ORIGINS).some(([provider, official]) =>
      provider !== LOCAL_AI_VENDOR && official === origin)
}

export const providerApiKeyBinding = ({ vendor, endpointOrigin } = {}) => {
  const normalizedVendor = String(vendor || '').trim()
  const normalizedOrigin = String(endpointOrigin || '').trim().toLowerCase()
  return normalizedVendor && normalizedOrigin ? `${normalizedVendor}\n${normalizedOrigin}` : ''
}

// AI gateway URLs may receive both the in-memory API key and user/workspace
// context. Keep the transport rule in the provider layer so every adapter,
// completion path, and UI boundary enforces the same fail-closed policy:
// HTTPS for remote gateways, or plain HTTP only on loopback for local relays.
// An empty value means "use the provider's official endpoint" and is valid.
export const isSafeAIBaseUrl = (baseUrl, vendor) => {
  const raw = String(baseUrl || '').trim()
  if (!raw) return true
  try {
    const parsed = new URL(raw)
    const loopback = ['localhost', '127.0.0.1'].includes(parsed.hostname)
    // The HTTPS scheme source permits IPv6 gateways too; only plain HTTP
    // and the local-only provider require the supported loopback hosts.
    if (isLocalAIProvider(vendor) && (!loopback || parsed.username || parsed.password || parsed.search || parsed.hash)) return false
    if (parsed.protocol === 'https:') return true
    return parsed.protocol === 'http:' && loopback
  } catch (_) {
    return false
  }
}

// Metadata/check URLs have stricter structure than legacy inference URLs.
// Keep the transport policy unchanged while sharing this restriction with UI.
export const isAIModelMetadataBaseUrl = (baseUrl) => {
  if (!isSafeAIBaseUrl(baseUrl)) return false
  const raw = String(baseUrl || '').trim()
  if (!raw) return true
  const url = new URL(raw)
  return !url.username && !url.password && !url.search && !url.hash
}

/**
 * Resolve a key only for the provider + endpoint origin it was entered for.
 * The sole compatibility migration is Anthropic -> Bank of AI on the same
 * custom gateway origin. It intentionally excludes Bank's official origin:
 * an Anthropic key must never become a Bank credential merely because the UI
 * default changed.
 */
export const resolveProviderApiKey = ({ currentVendor, nextVendor, currentKey, currentEndpointOrigin, nextEndpointOrigin, rememberedKeys = {} } = {}) => {
  const nextBinding = providerApiKeyBinding({ vendor: nextVendor, endpointOrigin: nextEndpointOrigin })
  const remembered = String((nextBinding ? rememberedKeys?.[nextBinding] : '') || '').trim()
  if (remembered) return remembered
  const sameCustomGateway = currentVendor === 'Anthropic' &&
    nextVendor === BANK_OF_AI_VENDOR &&
    Boolean(currentEndpointOrigin) &&
    currentEndpointOrigin === nextEndpointOrigin &&
    nextEndpointOrigin !== BANK_OF_AI_API_ORIGIN
  if (sameCustomGateway) {
    return String(currentKey || '').trim()
  }
  return ''
}

export const isOfficialBankOfAIBaseUrl = (baseUrl) => {
  const raw = String(baseUrl || '').trim()
  if (!raw) return true
  try { return new URL(raw).origin === BANK_OF_AI_API_ORIGIN } catch (_) { return false }
}

// Kept pure so the async UI boundary has executable regression coverage. A
// response may update model state only if every part of the request identity
// still matches; generation changes also cover key edits and explicit aborts.
export const isBankModelLoadContextCurrent = (request, current) => {
  if (!request || !current || current.mounted !== true) return false
  return request.generation === current.generation &&
    request.vendor === current.vendor &&
    request.endpointType === current.endpointType &&
    request.endpointOrigin === current.endpointOrigin &&
    request.model === current.model &&
    request.keyBinding === current.keyBinding
}

export const classifyBankOfAIErrorCode = (error) => {
  if (error?.name === 'AbortError' || /abort/i.test(String(error?.name || ''))) return 'CANCELLED'
  const status = Number(error?.status || error?.cause?.status || error?.error?.status)
  if (status === 401 || status === 403) return 'AUTH'
  if (status === 429) return 'RATE_LIMIT'
  if (status >= 500) return 'UPSTREAM'
  const message = String(error?.message || '').toLowerCase()
  if (/timeout|timed out/.test(message)) return 'TIMEOUT'
  if (/network|fetch|offline|connection/.test(message)) return 'NETWORK'
  return 'OTHER'
}
