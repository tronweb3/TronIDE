/* Copyright 2026 [TronIDE]. Licensed under the Apache License, Version 2.0. */

import { aiResponseErrorId, createAIResponseError, inheritAIResponseError } from './aiResponseErrors.js'

export const AI_MAX_REQUEST_RETRIES = 1
export const AI_MAX_RETRY_WAIT_MS = 10000

// SDKs expose different error envelopes. Read only the small diagnostic fields;
// never retain their request/config/headers (which can contain credentials).
const errorDetails = error => {
  let body = error?.error
  if (!body && typeof error?.message === 'string' && error.message.length <= 16000) {
    try { body = JSON.parse(error.message)?.error } catch (_) { /* plain SDK message */ }
  }
  body = body?.error || body
  const status = Number(error?.status ?? error?.response?.status ?? body?.status ?? body?.code)
  const codes = [body?.type, body?.code, error?.code, error?.type].filter(value => typeof value === 'string').map(value => value.slice(0, 100).toLowerCase())
  const message = String(body?.message || error?.message || (typeof error === 'string' ? error : '')).slice(0, 16000)
  return { status, codes, message }
}

export const classifyAIRequestError = error => {
  if (/abort/i.test(error?.name || '')) return undefined
  // Validation failures and partial responses must not be reclassified/retried.
  if (aiResponseErrorId(error)) return aiResponseErrorId(error)
  const { status, codes, message } = errorDetails(error)
  const hasCode = pattern => codes.some(code => pattern.test(code))
  // A budget failure may itself be HTTP 429 (or hidden inside a gateway 5xx).
  // Do not confuse it with transient RPM/TPM throttling.
  if (status === 402 || hasCode(/^(insufficient_quota|budget_exceeded|exceeded_budget|budgetexceedederror|insufficient_balance|billing_hard_limit_reached|credit_balance_too_low)$/) ||
    /budget (?:has been )?exceeded|\bExceededBudget\b|exceeded.?token.?budget|max budget limit reached|credit balance (?:is )?too low|insufficient (?:credits|balance|funds)|exceeded your current quota/i.test(message)) return 'aiQuota'
  if (status === 401 || hasCode(/^(authentication_error|invalid_api_key)$/)) return 'aiAuthentication'
  if (status === 403 || hasCode(/^permission_denied$/)) return 'aiPermission'
  if (hasCode(/^(context_length_exceeded|context_window_exceeded)$/) || /maximum context length|context window.*exceed|prompt is too long/i.test(message)) return 'aiContextLimit'
  if (status === 404 || hasCode(/^model_not_found$/)) return 'aiModelUnavailable'
  if (status === 429 || hasCode(/^(rate_limit_error|rate_limit_exceeded|throttling_error)$/)) return 'aiRateLimit'
  if ([500, 502, 503, 504, 529].includes(status) || hasCode(/^overloaded_error$/)) return 'aiUnavailable'
  if (status === 408 || /timeout|timed out/i.test(error?.name || '') || (!status && /timeout|timed out/i.test(message))) return 'aiTimeout'
  // Browsers deliberately hide HTTP status/body for failed CORS responses.
  // A connection failure is not evidence that the user's quota is exhausted.
  if (!status && (/APIConnectionError/.test(error?.name || '') || /failed to fetch|fetch failed|network.?error|network request failed|load failed|connection error|offline/i.test(message))) return 'aiConnection'
  return undefined
}

export const withAIRequestErrorDisplay = (source, safe) => {
  const id = classifyAIRequestError(source)
  return id ? inheritAIResponseError(createAIResponseError(id), safe) : safe
}

const headerValue = (headers, name) => {
  if (typeof headers?.get === 'function') return headers.get(name)
  const key = Object.keys(headers || {}).find(key => key.toLowerCase() === name)
  return key ? headers[key] : undefined
}

export const aiRequestRetryDelay = (error, now = Date.now(), random = Math.random()) => {
  if (!['aiRateLimit', 'aiUnavailable', 'aiTimeout', 'aiConnection'].includes(classifyAIRequestError(error))) return null
  const headers = error?.headers || error?.response?.headers
  if (headerValue(headers, 'x-should-retry') === 'false') return null
  const retryAfterMs = headerValue(headers, 'retry-after-ms')
  const retryAfter = headerValue(headers, 'retry-after')
  const delays = []
  if (retryAfterMs != null && /^\d+(\.\d+)?$/.test(String(retryAfterMs).trim())) delays.push(Number(retryAfterMs))
  if (retryAfter != null) {
    const value = String(retryAfter).trim()
    const delay = /^\d+(\.\d+)?$/.test(value) ? Number(value) * 1000 : Date.parse(value) - now
    if (Number.isFinite(delay)) delays.push(Math.max(0, delay))
  }
  const delay = Math.max(1000 + Math.floor(Math.max(0, Math.min(1, random)) * 250), ...delays)
  // If the server requests a longer cooldown, stop rather than retrying early
  // or keeping the UI waiting indefinitely. The user can try again later.
  return delay <= AI_MAX_RETRY_WAIT_MS ? delay : null
}

const abortError = () => Object.assign(new Error('aborted'), { name: 'AbortError' })
const waitForRetry = (delay, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) { reject(abortError()); return }
  const onAbort = () => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); reject(abortError()) }
  const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve() }, delay)
  signal?.addEventListener('abort', onAbort, { once: true })
})

// Wrap ONLY one model HTTP request, never the surrounding tool loop, validation
// or stream consumption. Once a response is accepted, no output/tool is replayed.
// OpenAI/Anthropic SDK retries must be disabled at each call site to avoid
// multiplicative retries. The pinned Google SDK has no internal retry loop.
export const requestAIWithRetry = async (request, { signal, maxRetries = AI_MAX_REQUEST_RETRIES } = {}) => {
  const retries = Math.max(0, Math.min(AI_MAX_REQUEST_RETRIES, Number(maxRetries) || 0))
  for (let attempt = 0; ; attempt++) {
    if (signal?.aborted) throw abortError()
    try {
      const response = await request()
      if (signal?.aborted) throw abortError()
      return response
    } catch (error) {
      if (signal?.aborted || /abort/i.test(error?.name || '')) throw abortError()
      const delay = attempt < retries ? aiRequestRetryDelay(error) : null
      if (delay === null) throw error
      await waitForRetry(delay, signal)
    }
  }
}
