/* Copyright 2026 [TronIDE]. Licensed under the Apache License, Version 2.0. */

// Vendor-neutral routing, usage and budget primitives. This module deliberately
// has no React, SDK or storage dependency: a late provider response can update
// the session ledger without gaining access to keys, prompts or workspace data.

import { AI_PROVIDER_DEFAULT_BASE_URLS, AI_ENDPOINT_TYPE, BANK_OF_AI_VENDOR, bankOfAIBaseUrl, isSafeAIBaseUrl, isAIModelMetadataBaseUrl, providerEndpointOrigin, isLocalAIProvider } from './aiProviderConfig.js'
import { isValidAIModelId, modelProtocol } from './aiModelCatalog.js'
import { getAIToolPolicy } from './aiToolPolicies.js'
import { createAIResponseError, inheritAIResponseError } from './aiResponseErrors.js'

export const AI_ROUTE_MODE = Object.freeze({ MANUAL: 'manual', AUTO: 'auto' })
export const AI_ROUTE_SCOPE = Object.freeze({
  SELECTED_PROVIDER: 'selected-provider',
  LOCAL_ONLY: 'local-only',
  ANY_CONFIGURED: 'any-configured'
})

export const DEFAULT_AI_SESSION_TOKEN_BUDGET = 100000
export const MAX_AI_SESSION_TOKEN_BUDGET = 10000000
export const MAX_AI_COST_BUDGET_USD = 100000
export const AI_BUDGET_SETTINGS_KEY = 'tronide.ai.budget.v1'

const SAFE_ORIGINS = new Set(['localhost', '127.0.0.1', '[::1]'])
const integer = (value, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(value) && value >= 0 ? Math.min(value, max) : null
const finite = (value, max = Number.MAX_SAFE_INTEGER) => Number.isFinite(value) && value >= 0 ? Math.min(value, max) : null

const protocolFor = (config = {}) => modelProtocol(config.aiModelVendor, config.endpointType || config.aiEndpointType || AI_ENDPOINT_TYPE.ANTHROPIC)

const routeBaseUrl = (config = {}) => {
  const explicit = String(config.baseUrl || '').trim().replace(/\/+$/, '')
  if (explicit) return explicit
  if (config.aiModelVendor === BANK_OF_AI_VENDOR) return bankOfAIBaseUrl(config.endpointType || config.aiEndpointType || AI_ENDPOINT_TYPE.ANTHROPIC)
  return AI_PROVIDER_DEFAULT_BASE_URLS[config.aiModelVendor] || ''
}

export const safeRouteDestination = (config = {}) => {
  const raw = routeBaseUrl(config)
  if (!raw || !isSafeAIBaseUrl(raw)) return null
  try {
    const url = new URL(raw)
    // A request destination is display metadata, never a credential-bearing
    // URL. Query strings/fragments are intentionally dropped.
    return `${url.origin}${url.pathname.replace(/\/$/, '') || '/'}`
  } catch (_) { return null }
}

const localDestination = (destination) => {
  if (!destination) return false
  try { return SAFE_ORIGINS.has(new URL(destination).hostname) } catch (_) { return false }
}

export const modelCapabilityStatus = (config = {}, feature = 'chat') => {
  const report = config.modelCapabilities
  if (!report || !report.results?.[feature]) return 'untested'
  // A report from another model/provider/endpoint is not reusable. Recompute
  // the same context tuple as aiModelCapabilities instead of trusting a caller
  // supplied label; this matters when Auto considers more than one candidate.
  const model = config.model || config.gptv
  const base = String(config.baseUrl || '').trim().replace(/\/+$/, '')
  const expectedContext = JSON.stringify([config.aiModelVendor, config.endpointType || config.aiEndpointType || 'anthropic', model, base])
  if (report.context !== expectedContext) return 'untested'
  return ['supported', 'unsupported', 'inconclusive'].includes(report.results[feature].status)
    ? report.results[feature].status
    : 'untested'
}

const toolPolicy = (name) => {
  try { return getAIToolPolicy(name) } catch (_) { return null }
}

/**
 * Select the tool surface for one model request. Before a model has a verified
 * function-calling round trip, only R0 tools are exposed; this prevents a weak
 * or unknown model from being handed write/broadcast tools it cannot reliably
 * describe. An explicit provider rejection exposes no tools at all.
 */
export const getAIWorkspaceToolsForConfig = (allTools = [], config = {}) => {
  if (!Array.isArray(allTools) || config.enableWorkspaceActions === false) return []
  const status = modelCapabilityStatus(config, 'tools')
  if (status === 'unsupported') return []
  if (status === 'supported' || config.allowUnverifiedWorkspaceWrites === true) return allTools.slice()
  return allTools.filter((tool) => toolPolicy(tool?.name)?.riskLevel === 'R0')
}

export const workspaceToolSubsetSummary = (allTools = [], selectedTools = []) => {
  const all = new Set((allTools || []).map((tool) => tool?.name).filter(Boolean))
  const selected = new Set((selectedTools || []).map((tool) => tool?.name).filter(Boolean))
  return Object.freeze({
    total: all.size,
    exposed: selected.size,
    readOnlyOnly: selected.size < all.size,
    names: [...selected].slice(0, 128),
    hiddenCount: Math.max(0, all.size - selected.size)
  })
}

export const buildAIWorkspaceToolsNote = (tools = [], { capabilityStatus = 'untested' } = {}) => {
  const names = [...new Set((tools || []).map((tool) => tool?.name).filter(Boolean))]
  return `\nThis turn exposes only these Workspace Actions: ${names.length ? names.join(', ') : '(none)'}. Tools not listed are unavailable and must not be invented. Function-calling capability status: ${capabilityStatus}. A successful write result means the user already approved it and execution has finished. Report it as completed; never ask the user to approve it again. Prior tool evidence is historical data, not current file state; re-read if current state matters.\n`
}

const candidateConfig = (candidate, fallback) => {
  const vendor = candidate.vendor || candidate.aiModelVendor || fallback.aiModelVendor
  const sameVendor = vendor === fallback.aiModelVendor
  const endpointType = candidate.endpointType || candidate.aiEndpointType || (sameVendor ? fallback.aiEndpointType || fallback.endpointType : null) || AI_ENDPOINT_TYPE.ANTHROPIC
  const baseUrl = candidate.baseUrl == null ? (sameVendor ? fallback.baseUrl : '') : candidate.baseUrl
  const sameCredentialDestination = sameVendor &&
    providerEndpointOrigin({ vendor, baseUrl }) === providerEndpointOrigin({ vendor: fallback.aiModelVendor, baseUrl: fallback.baseUrl })
  return {
    ...fallback,
    aiModelVendor: vendor,
    endpointType,
    aiEndpointType: endpointType,
    model: candidate.model || candidate.gptv,
    gptv: candidate.model || candidate.gptv,
    baseUrl,
    // A partial candidate must never borrow a key from a different provider
    // or origin. Explicitly configured keys remain memory-only.
    apiKey: candidate.apiKey == null ? (sameCredentialDestination ? fallback.apiKey : '') : candidate.apiKey,
    modelCapabilities: candidate.modelCapabilities || (sameCredentialDestination &&
      (candidate.apiKey == null || candidate.apiKey === fallback.apiKey) ? fallback.modelCapabilities : null)
  }
}

export const aiRouteCandidateId = (config) => JSON.stringify([
  config.aiModelVendor, config.aiEndpointType || config.endpointType,
  config.gptv || config.model, safeRouteDestination(config)
])

/** An explicit settings snapshot, never written to browser storage. */
export const createAIRouteCandidate = (config) => {
  const candidate = candidateConfig(config, {})
  if (!isAIModelMetadataBaseUrl(routeBaseUrl(candidate)) || !candidateEligible(candidate, { ...candidate, routeFeature: 'configuration' }, AI_ROUTE_SCOPE.SELECTED_PROVIDER)) return null
  return Object.freeze({
    aiModelVendor: candidate.aiModelVendor,
    aiEndpointType: candidate.aiEndpointType,
    gptv: candidate.gptv,
    baseUrl: candidate.baseUrl || '',
    apiKey: String(candidate.apiKey || '').trim(),
    modelCapabilities: candidate.modelCapabilities ? JSON.parse(JSON.stringify(candidate.modelCapabilities)) : null
  })
}

export const aiRouteCandidateMetadata = (candidate) => Object.freeze({
  id: aiRouteCandidateId(candidate),
  vendor: candidate.aiModelVendor,
  model: candidate.gptv,
  endpointType: candidate.aiEndpointType,
  destination: safeRouteDestination(candidate)
})

const candidateEligible = (candidate, config, scope) => {
  const candidateRoute = candidateConfig(candidate, config)
  const model = candidateRoute.model || candidateRoute.gptv
  if ((!candidateRoute.apiKey && !isLocalAIProvider(candidateRoute.aiModelVendor)) || !isValidAIModelId(model) || !protocolFor(candidateRoute) || !safeRouteDestination(candidateRoute)) return false
  if (scope === AI_ROUTE_SCOPE.SELECTED_PROVIDER && candidateRoute.aiModelVendor !== config.aiModelVendor) return false
  if (scope === AI_ROUTE_SCOPE.LOCAL_ONLY && !localDestination(safeRouteDestination(candidateRoute))) return false
  const requiredFeatures = config.routeFeature === 'streaming' ? ['chat', 'streaming'] : [config.routeFeature || 'chat']
  if (requiredFeatures.some(feature => modelCapabilityStatus(candidateRoute, feature) === 'unsupported')) return false
  return true
}

/**
 * Resolve the actual vendor/model before an inference request. Auto is
 * intentionally conservative: it only considers candidates explicitly passed
 * by the caller and always includes the currently configured provider as the
 * final candidate. There is no silent cross-provider fallback.
 */
const selectAIRequestRoute = (config = {}, { mode = AI_ROUTE_MODE.MANUAL, scope = AI_ROUTE_SCOPE.SELECTED_PROVIDER, candidates = [], feature = 'chat' } = {}) => {
  const normalizedMode = mode === AI_ROUTE_MODE.AUTO ? AI_ROUTE_MODE.AUTO : AI_ROUTE_MODE.MANUAL
  const normalizedScope = normalizedMode === AI_ROUTE_MODE.AUTO && Object.values(AI_ROUTE_SCOPE).includes(scope) ? scope : AI_ROUTE_SCOPE.SELECTED_PROVIDER
  const baseConfig = { ...config, routeFeature: feature }
  const current = {
    vendor: config.aiModelVendor,
    model: config.gptv,
    endpointType: config.aiEndpointType || config.endpointType,
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    modelCapabilities: config.modelCapabilities
  }
  const pool = normalizedMode === AI_ROUTE_MODE.AUTO
    ? [...(Array.isArray(candidates) ? candidates : []), current]
    : [current]
  const seen = new Set()
  const eligible = pool.map((candidate) => candidateConfig(candidate, baseConfig)).filter((candidate) => {
    const key = JSON.stringify([candidate.aiModelVendor, candidate.gptv, candidate.endpointType, safeRouteDestination(candidate)])
    if (seen.has(key) || !candidateEligible(candidate, baseConfig, normalizedScope)) return false
    seen.add(key)
    return true
  })
  const chosen = normalizedMode === AI_ROUTE_MODE.AUTO
    ? eligible.sort((a, b) => (modelCapabilityStatus(b, feature) === 'supported' ? 1 : 0) - (modelCapabilityStatus(a, feature) === 'supported' ? 1 : 0))[0]
    : eligible[0]
  if (!chosen) {
    const error = new Error(normalizedMode === AI_ROUTE_MODE.AUTO
      ? 'Auto routing found no configured provider with the requested capability; no fallback request was sent.'
      : 'The selected AI provider/model is not configured for this request; no fallback request was sent.')
    error.name = 'AIRouteUnavailableError'
    error.code = 'AI_ROUTE_UNAVAILABLE'
    throw error
  }
  const destination = safeRouteDestination(chosen)
  const route = Object.freeze({
    mode: normalizedMode,
    scope: normalizedScope,
    vendor: chosen.aiModelVendor,
    model: chosen.gptv,
    endpointType: chosen.aiEndpointType || chosen.endpointType || AI_ENDPOINT_TYPE.ANTHROPIC,
    baseUrl: chosen.baseUrl || '',
    destination,
    dataScope: feature === 'tools' ? 'workspace tools may read files' : chosen.context === 'currentFile' ? 'current-file' : chosen.context === 'workspace' ? 'workspace' : 'conversation (including prior tool results)',
    selectionReason: normalizedMode === AI_ROUTE_MODE.AUTO
      ? (modelCapabilityStatus(chosen, feature) === 'supported' ? 'highest-priority configured candidate with verified capability' : 'first eligible configured candidate; capability is not verified')
      : 'explicitly selected provider and model',
    capabilityStatus: modelCapabilityStatus(chosen, feature),
    candidateCount: eligible.length,
    local: localDestination(destination)
  })
  return { route, chosen }
}

export const resolveAIRequestRoute = (config = {}, options = {}) => selectAIRequestRoute(config, options).route

// Inference must use the very same configuration that produced the displayed
// route; metadata deliberately excludes credentials and capability reports.
export const resolveAIRequestConfig = (config = {}, options = {}) => {
  const { route, chosen } = selectAIRequestRoute(config, options)
  return Object.freeze({ ...chosen, route, routeFeature: options.feature || 'chat' })
}

const usageNumber = (value) => integer(Number(value), Number.MAX_SAFE_INTEGER)
const usageField = (object, ...keys) => {
  for (const key of keys) {
    const value = usageNumber(object?.[key])
    if (value !== null) return value
  }
  return null
}

/** Normalize OpenAI, Anthropic, Gemini and common gateway usage envelopes. */
export const extractAIUsage = (response, protocol) => {
  const usage = response?.usage || response?.usageMetadata || response?.message?.usage || response?.delta?.usage
  if (!usage || typeof usage !== 'object') return null
  const inputTokens = usageField(usage, 'input_tokens', 'prompt_tokens', 'promptTokenCount', 'inputTokenCount')
  const outputTokens = usageField(usage, 'output_tokens', 'completion_tokens', 'candidatesTokenCount', 'outputTokenCount')
  const totalTokens = usageField(usage, 'total_tokens', 'totalTokenCount') ?? (inputTokens !== null && outputTokens !== null ? inputTokens + outputTokens : null)
  if (inputTokens === null && outputTokens === null && totalTokens === null) return null
  return Object.freeze({
    protocol: protocol || 'unknown',
    inputTokens,
    outputTokens,
    totalTokens,
    source: 'provider'
  })
}

/** Stream chunks can repeat a cumulative usage object; keep the greatest value. */
export const mergeAIUsage = (current, next) => {
  if (!current) return next || null
  if (!next) return current
  const maxValue = (a, b) => a === null || a === undefined ? b : b === null || b === undefined ? a : Math.max(a, b)
  const inputTokens = maxValue(current.inputTokens, next.inputTokens)
  const outputTokens = maxValue(current.outputTokens, next.outputTokens)
  // Anthropic reports input once, then cumulative output in later deltas.
  // An earlier derived total must grow with those components; an explicit
  // larger provider total may include additional tokens and must be retained.
  const componentTotal = inputTokens !== null && outputTokens !== null ? inputTokens + outputTokens : null
  const totalTokens = maxValue(maxValue(current.totalTokens, next.totalTokens), componentTotal)
  return Object.freeze({ protocol: next.protocol || current.protocol, inputTokens, outputTokens, totalTokens, source: 'provider' })
}

export const estimateAIRequestCost = (usage, pricing = {}) => {
  if (!usage || typeof pricing !== 'object') return null
  const inputPrice = finite(Number(pricing.inputUsdPerMillion), 1000000)
  const outputPrice = finite(Number(pricing.outputUsdPerMillion), 1000000)
  if (inputPrice === null || outputPrice === null || usage.inputTokens === null || usage.outputTokens === null) return null
  const amountUsd = (usage.inputTokens * inputPrice + usage.outputTokens * outputPrice) / 1000000
  return Number.isFinite(amountUsd) ? Object.freeze({ amountUsd, currency: 'USD', source: 'provider-pricing' }) : null
}

export const extractAIRequestCost = (response) => {
  const usage = response?.usage || response?.usageMetadata || response?.message?.usage || response?.delta?.usage
  const raw = response?.cost_usd ?? response?.costUsd ?? usage?.cost_usd ?? usage?.costUsd
  const amountUsd = finite(Number(raw), MAX_AI_COST_BUDGET_USD)
  return amountUsd === null ? null : Object.freeze({ amountUsd, currency: 'USD', source: 'provider' })
}

export const emptyAIUsageLedger = () => ({
  requests: 0,
  inputTokens: 0,
  outputTokens: 0,
  totalTokens: 0,
  usageReportedRequests: 0,
  usageUnknownRequests: 0,
  costUsd: null,
  costKnownRequests: 0,
  last: null
})

const cloneLedger = (ledger) => ({ ...emptyAIUsageLedger(), ...(ledger || {}) })

export const recordAIUsage = (ledger, { usage = null, cost = null, status = 'succeeded', route = null } = {}) => {
  const next = cloneLedger(ledger)
  if (!['succeeded', 'failed', 'cancelled'].includes(status)) return next
  next.requests += 1
  if (usage) {
    next.usageReportedRequests += 1
    next.inputTokens += usage.inputTokens || 0
    next.outputTokens += usage.outputTokens || 0
    next.totalTokens += usage.totalTokens ?? ((usage.inputTokens || 0) + (usage.outputTokens || 0))
  } else next.usageUnknownRequests += 1
  if (cost && Number.isFinite(cost.amountUsd)) {
    next.costUsd = (next.costUsd || 0) + cost.amountUsd
    next.costKnownRequests += 1
  }
  next.last = {
    status,
    usage: usage ? { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, totalTokens: usage.totalTokens } : null,
    costUsd: cost?.amountUsd ?? null,
    route: route ? { mode: route.mode, vendor: route.vendor, model: route.model, destination: route.destination, dataScope: route.dataScope } : null
  }
  return next
}

const normalizeBudgetValue = (value, max, fallback = null, integerOnly = true) => {
  if (value === null || value === undefined || value === '') return fallback
  const n = Number(value)
  if (!Number.isFinite(n) || n < 0) return fallback
  return Math.min(integerOnly ? Math.floor(n) : n, max)
}

export const normalizeAIBudgetSettings = (settings = {}) => ({
  maxTokens: normalizeBudgetValue(settings.maxTokens, MAX_AI_SESSION_TOKEN_BUDGET, DEFAULT_AI_SESSION_TOKEN_BUDGET),
  maxCostUsd: normalizeBudgetValue(settings.maxCostUsd, MAX_AI_COST_BUDGET_USD, null, false)
})

export const readAIBudgetSettings = (storage) => {
  try {
    const raw = (storage || globalThis.localStorage)?.getItem(AI_BUDGET_SETTINGS_KEY)
    return normalizeAIBudgetSettings(raw ? JSON.parse(raw) : {})
  } catch (_) { return normalizeAIBudgetSettings() }
}

export const writeAIBudgetSettings = (settings, storage) => {
  const normalized = normalizeAIBudgetSettings(settings)
  try { (storage || globalThis.localStorage)?.setItem(AI_BUDGET_SETTINGS_KEY, JSON.stringify(normalized)) } catch (_) {}
  return normalized
}

export class AIBudgetExceededError extends Error {
  constructor (message, code = 'AI_BUDGET_EXCEEDED') {
    super(message)
    this.name = 'AIBudgetExceededError'
    this.code = code
    inheritAIResponseError(createAIResponseError('aiSessionBudget'), this)
  }
}

/** Session budget with conservative preflight estimates and provider usage reconciliation. */
export class AISessionBudget {
  constructor ({ maxTokens = DEFAULT_AI_SESSION_TOKEN_BUDGET, maxCostUsd = null } = {}) {
    this.maxTokens = normalizeBudgetValue(maxTokens, MAX_AI_SESSION_TOKEN_BUDGET, DEFAULT_AI_SESSION_TOKEN_BUDGET)
    this.maxCostUsd = normalizeBudgetValue(maxCostUsd, MAX_AI_COST_BUDGET_USD, null, false)
    this.ledger = emptyAIUsageLedger()
  }

  check ({ estimatedTokens = 0, estimatedCostUsd = null } = {}) {
    const tokenEstimate = Math.max(0, Number(estimatedTokens) || 0)
    if (this.maxTokens !== null && this.ledger.totalTokens + tokenEstimate > this.maxTokens) {
      throw new AIBudgetExceededError(`The AI session token budget (${this.maxTokens.toLocaleString()}) would be exceeded; no new request was sent.`)
    }
    // Known spend exhausts the cap even when the next request has no pricing
    // estimate. Unknown spend remains unknown; it is not synthesized as $0.
    const knownCostReached = this.ledger.costUsd !== null && this.ledger.costUsd >= this.maxCostUsd
    const estimatedCostExceeded = Number.isFinite(estimatedCostUsd) && (this.ledger.costUsd || 0) + estimatedCostUsd > this.maxCostUsd
    if (this.maxCostUsd !== null && (knownCostReached || estimatedCostExceeded)) {
      throw new AIBudgetExceededError(`The AI session cost budget ($${this.maxCostUsd}) would be exceeded; no new request was sent.`)
    }
    return true
  }

  record (event = {}) {
    this.ledger = recordAIUsage(this.ledger, event)
    if (this.maxTokens !== null && this.ledger.totalTokens > this.maxTokens) {
      // The provider's actual usage is authoritative. The next check will stop
      // the loop; never mutate the recorded total to hide an overrun.
      this.ledger.last = { ...(this.ledger.last || {}), budgetExceeded: true }
    }
    if (this.maxCostUsd !== null && this.ledger.costUsd !== null && this.ledger.costUsd > this.maxCostUsd) {
      this.ledger.last = { ...(this.ledger.last || {}), budgetExceeded: true }
    }
    return { ...this.ledger }
  }

  reset () { this.ledger = emptyAIUsageLedger(); return { ...this.ledger } }
  snapshot () { return { maxTokens: this.maxTokens, maxCostUsd: this.maxCostUsd, ...this.ledger } }
}
