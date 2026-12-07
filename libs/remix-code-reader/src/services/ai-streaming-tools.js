/* Copyright 2026 [TronIDE]. Licensed under the Apache License, Version 2.0. */

// Provider-neutral streaming tool loop. The SDK-specific request function is
// injected by the caller so this module can be tested with deterministic
// fixtures and never needs to guess a vendor protocol.
import { createUnavailableToolResult } from './aiTaskProtocol.js'
import { createAIResponseError } from './aiResponseErrors.js'

export const STREAMING_TOOL_MAX_ITERATIONS = 12
export const STREAMING_TOOL_MAX_ARGUMENT_BYTES = 128 * 1024

const abortError = () => Object.assign(new Error('aborted'), { name: 'AbortError' })
const safeText = (value) => String(value == null ? '' : value)
const boundedJson = (value) => {
  const text = safeText(value)
  const bytes = typeof TextEncoder === 'function' ? new TextEncoder().encode(text).byteLength : text.length
  if (bytes > STREAMING_TOOL_MAX_ARGUMENT_BYTES) throw new Error('Streaming tool arguments exceeded the size limit.')
  return JSON.parse(text || '{}')
}

const ensureTool = (name, allowedTools) => {
  if (!name || !allowedTools || !allowedTools.has(name)) throw new Error(`Tool ${name || '(unknown)'} is not enabled for this model.`)
}

/** Parse a single provider chunk into text and tool-call deltas. */
export const normalizeStreamingChunk = (provider, chunk) => {
  const value = chunk && typeof chunk === 'object' ? chunk : {}
  const normalized = { text: '', toolDeltas: [], done: false, truncated: false, usage: value.usage || value.usageMetadata || null }
  if (provider === 'anthropic') {
    if (value.type === 'content_block_start' && value.content_block?.type === 'tool_use') normalized.toolDeltas.push({ index: Number.isInteger(value.index) ? value.index : 0, id: value.content_block.id, name: value.content_block.name, argumentsDelta: '' })
    if (value.type === 'content_block_delta') {
      if (value.delta?.type === 'text_delta') normalized.text = safeText(value.delta.text)
      if (value.delta?.type === 'input_json_delta') normalized.toolDeltas.push({ index: Number.isInteger(value.index) ? value.index : 0, argumentsDelta: safeText(value.delta.partial_json) })
    }
    normalized.done = value.type === 'message_stop'
    normalized.truncated = value.delta?.stop_reason === 'max_tokens'
    return normalized
  }
  // OpenAI-compatible SSE chunks (including DeepSeek/Qwen/xAI gateways).
  const delta = value.choices?.[0]?.delta || value.delta || {}
  normalized.text = safeText(delta.content || value.text || '')
  const calls = Array.isArray(delta.tool_calls) ? delta.tool_calls : Array.isArray(value.tool_calls) ? value.tool_calls : []
  calls.forEach((call, index) => normalized.toolDeltas.push({ index: Number.isInteger(call.index) ? call.index : index, id: call.id, name: call.function?.name || call.name, argumentsDelta: call.function?.arguments || call.arguments || '' }))
  normalized.done = ['stop', 'tool_calls', 'length'].includes(value.choices?.[0]?.finish_reason) || value.done === true
  normalized.truncated = value.choices?.[0]?.finish_reason === 'length'
  return normalized
}

const mergeToolDelta = (calls, delta) => {
  const index = Number.isInteger(delta.index) ? delta.index : calls.length
  const current = calls[index] || { index, id: null, name: '', argumentsText: '' }
  if (delta.id) current.id = delta.id
  if (delta.name) current.name += String(delta.name)
  current.argumentsText += safeText(delta.argumentsDelta)
  calls[index] = current
}

/**
 * Run a complete streaming tool conversation. `request(messages, signal)`
 * returns an async iterable of provider chunks. Tool calls are executed in
 * stream order only after their complete JSON arguments have arrived.
 */
export const streamAIWithTools = async ({ provider = 'openai', request, executeTool, allowedTools = new Set(), messages = [], onProgress, onToolEvent, onUsage, onResponseNotice, onResponseComplete, beforeRequest, signal, maxIterations = STREAMING_TOOL_MAX_ITERATIONS } = {}) => {
  if (typeof request !== 'function') throw new TypeError('request must be a function returning an async iterable')
  if (typeof executeTool !== 'function') throw new TypeError('executeTool must be a function')
  const transcript = Array.isArray(messages) ? messages.slice() : []
  let output = ''
  const report = () => { try { onProgress?.(output) } catch (_) {} }
  for (let iteration = 0; iteration < Math.max(1, Math.min(maxIterations, STREAMING_TOOL_MAX_ITERATIONS)); iteration++) {
    if (signal?.aborted) throw abortError()
    await beforeRequest?.({ iteration, signal })
    if (signal?.aborted) throw abortError()
    const stream = await request(transcript, signal)
    const calls = []
    let assistantText = ''
    let terminal = false
    let truncated = false
    try {
      if (!stream || typeof stream[Symbol.asyncIterator] !== 'function') throw createAIResponseError('invalidResponse')
      for await (const chunk of stream) {
        if (signal?.aborted) throw abortError()
        const normalized = normalizeStreamingChunk(provider, chunk)
        if (normalized.usage) onUsage?.(normalized.usage)
        if (normalized.text) { assistantText += normalized.text; output += normalized.text; report() }
        normalized.toolDeltas.forEach((delta) => mergeToolDelta(calls, delta))
        terminal ||= normalized.done
        truncated ||= normalized.truncated
        // Consume the usage tail, but never equate transport EOF with a
        // complete model turn or execute length-truncated tool arguments.
      }
      if (signal?.aborted) throw abortError()
      if (!terminal) throw createAIResponseError('incompleteResponse')
      if (!truncated && !assistantText.trim() && !calls.some(call => call?.name)) throw createAIResponseError('invalidAssistantMessage')
      onResponseComplete?.({ status: 'succeeded' })
    } catch (error) {
      onResponseComplete?.({ status: signal?.aborted || error?.name === 'AbortError' ? 'cancelled' : 'failed', error })
      throw error
    }
    if (truncated) {
      onResponseNotice?.('tokenLimit')
      return { ok: false, output, messages: transcript, iterations: iteration + 1, truncated: true }
    }
    const usableCalls = calls.filter((call) => call.name)
    if (!usableCalls.length) {
      if (assistantText) transcript.push({ role: 'assistant', content: assistantText })
      return { ok: true, output, messages: transcript, iterations: iteration + 1 }
    }
    const assistantMessage = { role: 'assistant', content: assistantText || null, tool_calls: usableCalls.map((call) => ({ id: call.id || `stream-${call.index}`, type: 'function', function: { name: call.name, arguments: call.argumentsText || '{}' } })) }
    transcript.push(assistantMessage)
    // Delivery deduplication is scoped to this model turn, not workspace
    // history: a later identical write may intentionally restore old content.
    const executedCalls = new Map()
    for (const call of usableCalls) {
      let input
      try { ensureTool(call.name, allowedTools); input = boundedJson(call.argumentsText) } catch (error) {
        const result = allowedTools.has(call.name) ? { ok: false, code: 'INVALID_INPUT', summary: error.message, retryable: false } : createUnavailableToolResult()
        transcript.push({ role: 'tool', tool_call_id: call.id || `stream-${call.index}`, content: JSON.stringify(result) })
        onToolEvent?.({ name: call.name, input: null, result })
        output += `\n\n> ${call.name} — ${result.summary}\n`
        report()
        continue
      }
      onToolEvent?.({ name: call.name, input, phase: 'started' })
      const callKey = `${call.id || `stream-${call.index}`}:${call.name}:${JSON.stringify(input)}`
      let result
      if (executedCalls.has(callKey)) {
        result = executedCalls.get(callKey)
        onToolEvent?.({ name: call.name, input, result, phase: 'deduplicated' })
      } else {
        result = await executeTool(call.name, input, { signal })
        executedCalls.set(callKey, result)
      }
      onToolEvent?.({ name: call.name, input, result, phase: 'finished' })
      transcript.push({ role: 'tool', tool_call_id: call.id || `stream-${call.index}`, content: JSON.stringify(result) })
      // Full tool evidence belongs to this in-memory exchange, not the reply
      // bubble that is persisted and exported as conversation history.
      output += `\n\n> ${call.name} — ${String(result?.summary || (result?.ok ? 'completed' : 'failed')).slice(0, 160)}\n`
      report()
    }
  }
  onResponseNotice?.('toolTurnLimit')
  return { ok: false, output, messages: transcript, iterations: Math.max(1, Math.min(maxIterations, STREAMING_TOOL_MAX_ITERATIONS)), truncated: true }
}
