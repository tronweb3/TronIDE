/* Copyright 2026 [TronIDE]. Licensed under the Apache License, Version 2.0. */
import { AI_PROVIDER_OFFICIAL_ORIGINS, providerEndpointOrigin } from './aiProviderConfig.js'
import { usageAnalytics } from './usageAnalytics.js'
import { PRESET_MODEL_IDS } from './aiModelCatalog.js'

// Never send arbitrary model catalog / gateway strings, even if they resemble
// an ID: users and upstream catalogs can put credentials or source in them.
const MODELS = new Set(PRESET_MODEL_IDS)
const PROVIDERS = Object.freeze({ 'Bank of AI': 'bankofai', Anthropic: 'anthropic', OpenAI: 'openai', Google: 'google', DeepSeek: 'deepseek', Qwen: 'qwen', xAI: 'xai' })

// One observer per accepted user submission, NOT per tool iteration. Capture
// config and consent before async work: a settings switch cannot relabel a late
// request, and consent granted mid-request never uploads pre-consent activity.
export function createAIUsageObserver (config, mode = 'chat', analytics = usageAnalytics) {
  const vendor = config.aiModelVendor
  const origin = providerEndpointOrigin({ vendor, baseUrl: config.baseUrl })
  const fields = Object.freeze({
    ai_provider: PROVIDERS[vendor] && origin === AI_PROVIDER_OFFICIAL_ORIGINS[vendor] ? PROVIDERS[vendor] : 'custom',
    ai_model: MODELS.has(config.gptv) ? config.gptv : 'other',
    ai_mode: ['chat', 'workspace', 'completion'].includes(mode) ? mode : 'chat'
  })
  const token = analytics.capture()
  let promptReported = false
  return ({ status, durationMs } = {}) => {
    try {
      // Invalid/preflight results are not completed requests.
      if (!['succeeded', 'failed', 'cancelled'].includes(status)) return
      if (!promptReported && fields.ai_mode !== 'completion') {
        promptReported = true
        analytics.track('ai_prompt', fields, token)
      }
      analytics.track('ai_request', {
        ...fields,
        ai_result: status,
        ai_duration_ms: Number.isFinite(durationMs) ? Math.min(86400000, Math.max(0, Math.round(durationMs))) : 0
      }, token)
    } catch (_) { /* telemetry must never alter the model result */ }
  }
}
