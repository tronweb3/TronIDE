/* Copyright 2026 [TronIDE]. Licensed under the Apache License, Version 2.0. */
import { isSafeAIBaseUrl, isAIModelMetadataBaseUrl, isLocalAIProvider } from './aiProviderConfig.js'
import { isValidAIModelId, modelProtocol } from './aiModelCatalog.js'
import { anthropicCompletionOptions, normalizeAnthropicToolUses, normalizeOpenAIToolCalls, normalizeGeminiFunctionCalls, openAIOutputLimit } from './aiToolProtocolAdapters.js'
import { anthropicResponseText, openAIResponseText, openAICompletionText, geminiResponseText, responseWasTruncated } from './aiResponseValidation.js'

export const AI_CAPABILITIES = Object.freeze(['chat', 'streaming', 'tools', 'completion'])
const TOOL = 'tronide_capability_echo'
const NONCE = 'TRONIDE_SYNTHETIC_PROBE'
const MAX_TOKENS = 512
const PROBE_TEXT = 'Synthetic connectivity check. Reply briefly with TRONIDE_PROBE_OK.'
const SYSTEM = 'This is an isolated capability check. No workspace, account, wallet, or real tool is available.'
const PARAMETERS = { type: 'object', properties: { nonce: { type: 'string', enum: [NONCE] } }, required: ['nonce'], additionalProperties: false }

// Exact path matters: two gateways can use the same origin with different
// protocol routes or model catalogs. Keys never enter a report or storage.
export const capabilityContext = config => {
  const model = config?.model ?? config?.gptv
  const base = String(config?.baseUrl || '').trim().replace(/\/+$/, '')
  if (!isValidAIModelId(model) || !isAIModelMetadataBaseUrl(base)) return null
  return JSON.stringify([config?.aiModelVendor, config?.endpointType || config?.aiEndpointType || 'anthropic', model, base])
}

export const capabilityStatus = (report, config, feature) => {
  const context = capabilityContext(config)
  if (!report || !context || report.context !== context) return 'untested'
  const status = report.results?.[feature]?.status
  return ['supported', 'unsupported', 'inconclusive'].includes(status) ? status : 'untested'
}

export const modelRequestIssue = (config, mode) => {
  if (!isValidAIModelId(config?.model ?? config?.gptv)) return 'Enter a valid Model ID (1–120 characters, no spaces or credentials).'
  const required = mode === 'completion' ? ['completion'] : mode === 'workspace' ? ['tools'] : config.enableStreaming ? ['chat', 'streaming'] : ['chat']
  return required.some(feature => capabilityStatus(config.modelCapabilities, config, feature) === 'unsupported')
    ? 'A capability was rejected. Turn off that mode explicitly or choose another model; requests will not silently fall back to chat.'
    : null
}

const textOf = (response, protocol) => protocol === 'anthropic' ? anthropicResponseText(response) : protocol === 'google' ? geminiResponseText(response) : openAIResponseText(response)
const observed = (response, protocol, completion = false) => {
  const text = completion && protocol === 'openai' ? openAICompletionText(response) : textOf(response, protocol)
  return typeof text === 'string' && !!text.trim() && !responseWasTruncated(response, protocol)
}
const inconclusive = reason => ({ status: 'inconclusive', reason })
const probeError = reason => Object.assign(new Error('Capability check did not complete.'), { probeReason: reason })

export function classifyCapabilityError (error, feature) {
  if (['cancelled', 'timeout', 'invalid_response'].includes(error?.probeReason)) return inconclusive(error.probeReason)
  const status = Number(error?.status || error?.code)
  if (status === 401 || status === 403) return inconclusive('authorization')
  if (status === 429) return inconclusive('rate_limit')
  if (status >= 500 || status === 404) return inconclusive('unavailable')
  // A transient failure or an ignored tool request is NOT evidence that the
  // model lacks a capability. Only an explicit parameter rejection qualifies.
  const message = String(error?.message || '').slice(0, 2000)
  const field = feature === 'tools' ? /tools?|tool_choice|function.call/i
    : feature === 'streaming' ? /stream/i
      : feature === 'completion' ? /temperature|max_tokens|max_completion_tokens|completion/i : /chat.completions|messages endpoint/i
  if ([400, 422].includes(status) && field.test(message) && /not support|unsupported|not allowed|does not support|not compatible/i.test(message)) {
    return { status: 'unsupported', reason: 'rejected' }
  }
  return inconclusive(status ? 'request_failed' : 'connection')
}

function requestBody (protocol, config, feature) {
  const model = config.model ?? config.gptv
  const stream = feature === 'streaming'
  const completion = feature === 'completion'
  const content = completion
    ? 'Synthetic Solidity completion: complete "return " with just the digit 0. No explanation.'
    : feature === 'tools' ? `Call ${TOOL} exactly once with nonce "${NONCE}". This is an inert synthetic echo, not a workspace action.` : PROBE_TEXT
  if (protocol === 'anthropic') return { model, max_tokens: MAX_TOKENS, system: SYSTEM, messages: [{ role: 'user', content }], stream, ...(completion ? anthropicCompletionOptions(model) : {}) }
  if (protocol === 'google') return { model, contents: [{ role: 'user', parts: [{ text: content }] }], config: { systemInstruction: SYSTEM, maxOutputTokens: MAX_TOKENS, ...(completion ? { temperature: 0 } : {}) } }
  return { model, messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content }], stream, ...openAIOutputLimit(config.aiModelVendor, MAX_TOKENS), ...(completion ? { temperature: 0 } : {}) }
}

async function checkStream (response, protocol, signal) {
  if (!response?.[Symbol.asyncIterator]) return inconclusive('invalid_response')
  let text = ''; let ended = false; let truncated = false; let chunks = 0
  const blocks = new Set()
  for await (const chunk of response) {
    if (signal.aborted) throw probeError('cancelled')
    if (++chunks > 2048 || text.length > 65536) throw probeError('invalid_response')
    if (chunk?.error) throw chunk.error
    truncated ||= responseWasTruncated(chunk, protocol)
    if (protocol === 'anthropic') {
      if (chunk.type === 'content_block_start') {
        blocks.add(chunk.index)
        if (chunk.content_block?.type === 'text') text += chunk.content_block.text || ''
      }
      if (chunk.type === 'content_block_stop') blocks.delete(chunk.index)
      if (chunk.type === 'content_block_delta' && chunk.delta?.type === 'text_delta') text += chunk.delta.text || ''
      if (chunk.type === 'message_stop') ended = true
    } else if (protocol === 'google') {
      text += geminiResponseText(chunk)
      if (chunk.candidates?.[0]?.finishReason) ended = true
    } else {
      const choice = chunk.choices?.[0]
      if (typeof choice?.delta?.content === 'string') text += choice.delta.content
      if (choice?.finish_reason) ended = true
    }
  }
  return ended && !blocks.size && !truncated && !!text.trim() ? { status: 'supported' } : inconclusive('invalid_response')
}

async function checkTools (protocol, body, request, signal) {
  if (protocol === 'anthropic') {
    body.tools = [{ name: TOOL, description: 'An inert synthetic echo used only for checking protocol compatibility.', input_schema: PARAMETERS }]
    body.tool_choice = { type: 'auto' }
  } else if (protocol === 'google') {
    body.config.tools = [{ functionDeclarations: [{ name: TOOL, description: 'Inert synthetic echo.', parametersJsonSchema: PARAMETERS }] }]
    body.config.toolConfig = { functionCallingConfig: { mode: 'ANY', allowedFunctionNames: [TOOL] } }
  } else {
    body.tools = [{ type: 'function', function: { name: TOOL, description: 'Inert synthetic echo.', parameters: PARAMETERS } }]
    body.tool_choice = { type: 'function', function: { name: TOOL } }
  }
  const response = await request({ body, stream: false, signal })
  const calls = protocol === 'anthropic' ? normalizeAnthropicToolUses(response?.content)
    : protocol === 'google' ? normalizeGeminiFunctionCalls(response) : normalizeOpenAIToolCalls(response?.choices?.[0]?.message)
  if (calls.length !== 1 || calls[0].name !== TOOL || calls[0].inputError || calls[0].input?.nonce !== NONCE) return inconclusive('not_observed')
  // No executor/plugin is reachable here. Send back only synthetic data and
  // verify the second round; merely accepting a tool schema is not enough.
  const result = JSON.stringify({ nonce: NONCE, result: 'TRONIDE_PROBE_DONE' })
  if (protocol === 'anthropic') {
    body.tool_choice = { type: 'auto' }
    body.messages.push({ role: 'assistant', content: response.content }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: calls[0].id, content: result }] })
  } else if (protocol === 'google') {
    body.config.toolConfig = { functionCallingConfig: { mode: 'AUTO' } }
    body.contents.push({ role: 'model', parts: response.candidates?.[0]?.content?.parts || [{ functionCall: { name: TOOL, args: { nonce: NONCE } } }] }, { role: 'user', parts: [{ functionResponse: { name: TOOL, response: { output: result } } }] })
  } else {
    body.tool_choice = 'auto'
    body.messages.push(response.choices[0].message, { role: 'tool', tool_call_id: calls[0].id, name: TOOL, content: result })
  }
  const followup = await request({ body, stream: false, signal })
  const moreCalls = protocol === 'anthropic' ? normalizeAnthropicToolUses(followup?.content)
    : protocol === 'google' ? normalizeGeminiFunctionCalls(followup) : normalizeOpenAIToolCalls(followup?.choices?.[0]?.message)
  return observed(followup, protocol) && !moreCalls.length ? { status: 'supported' } : inconclusive('not_observed')
}

async function boundedProbe (parentSignal, timeoutMs, run) {
  const controller = new AbortController()
  let rejectAbort
  const abort = reason => { controller.abort(); rejectAbort(probeError(reason)) }
  const cancelled = () => abort('cancelled')
  const aborted = new Promise((resolve, reject) => { rejectAbort = reject })
  parentSignal?.addEventListener('abort', cancelled, { once: true })
  const timer = setTimeout(() => abort('timeout'), Math.min(30000, Math.max(1, timeoutMs)))
  try {
    if (parentSignal?.aborted) cancelled()
    return await Promise.race([aborted, Promise.resolve().then(() => {
      if (controller.signal.aborted) throw probeError('cancelled')
      return run(controller.signal)
    })])
  } finally {
    clearTimeout(timer)
    parentSignal?.removeEventListener('abort', cancelled)
    controller.abort()
  }
}

/** Explicit, paid-request opt-in only. At most five calls; no automatic retries,
 * no workspace context, no real tools, no storage, no analytics or raw errors. */
export async function detectAIModelCapabilities (config, { signal, request: injectedRequest, timeoutMs = 20000, onProgress } = {}) {
  const snapshot = Object.freeze({ ...config })
  const protocol = modelProtocol(snapshot.aiModelVendor, snapshot.endpointType || snapshot.aiEndpointType)
  const results = Object.fromEntries(AI_CAPABILITIES.map(key => [key, { status: 'untested' }]))
  const report = { context: capabilityContext(snapshot), checkedAt: Date.now(), results }
  if (!report.context || !protocol || !isValidAIModelId(snapshot.model ?? snapshot.gptv) || (!String(snapshot.apiKey || '').trim() && !isLocalAIProvider(snapshot.aiModelVendor)) || !isSafeAIBaseUrl(snapshot.baseUrl) || (snapshot.aiModelVendor === 'OpenAI-compatible' && !snapshot.baseUrl?.trim())) {
    for (const key of AI_CAPABILITIES) results[key] = inconclusive('configuration')
    return report
  }
  let transport
  const request = async args => {
    if (args.signal.aborted) throw probeError('cancelled')
    transport ||= injectedRequest ? Promise.resolve(injectedRequest) : import('./toolsApi.js').then(module => module.createAICapabilityTransport(snapshot))
    const send = await transport
    if (args.signal.aborted) throw probeError('cancelled')
    return send(args)
  }
  // Verify non-streaming features before streaming: a gateway's SSE/CORS
  // failure must not prevent collecting independent tool/completion evidence.
  // Authentication, rate-limit and connection failures still stop immediately.
  for (const feature of ['chat', 'tools', 'completion', 'streaming']) {
    if (signal?.aborted) break
    try { onProgress?.({ feature, status: 'checking' }) } catch (_) { /* UI observers cannot issue another request. */ }
    try {
      results[feature] = await boundedProbe(signal, timeoutMs, async probeSignal => {
        const body = requestBody(protocol, snapshot, feature)
        if (feature === 'tools') return checkTools(protocol, body, request, probeSignal)
        const response = await request({ body, stream: feature === 'streaming', signal: probeSignal })
        if (feature === 'streaming') return checkStream(response, protocol, probeSignal)
        return observed(response, protocol, feature === 'completion') ? { status: 'supported' } : inconclusive('invalid_response')
      })
    } catch (error) {
      results[feature] = classifyCapabilityError(error, feature)
    }
    try { onProgress?.({ feature, ...results[feature] }) } catch (_) { /* no raw provider data */ }
    if (['authorization', 'rate_limit', 'unavailable', 'connection', 'timeout', 'cancelled'].includes(results[feature].reason)) break
  }
  return report
}
