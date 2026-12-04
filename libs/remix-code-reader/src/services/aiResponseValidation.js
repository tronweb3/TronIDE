/* Copyright 2026 [TronIDE]. Licensed under the Apache License, Version 2.0. */

// Non-streaming responses may contain several text blocks, interleaved with
// thinking/tool blocks. Only explicit text blocks belong in the visible answer.
// Completion callers use an empty separator to preserve generated code bytes.
// Recover only the known streaming envelope persisted by older builds. Leave
// other history values untouched rather than destroying unfamiliar user data.
export const restoreStreamingReplyText = value => value && typeof value === 'object' && typeof value.ok === 'boolean' && typeof value.output === 'string' && Array.isArray(value.messages)
  ? value.output : value

export const anthropicResponseText = (response, separator = '\n') =>
  (Array.isArray(response?.content) ? response.content : [])
    .filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text).join(separator)

export const openAIResponseText = response => {
  const message = response?.choices?.[0]?.message
  return typeof message?.content === 'string' && message.content ? message.content
    : (typeof message?.refusal === 'string' ? message.refusal : '')
}

// Chat may display a refusal, but editor/FIM callers must never insert it (or
// partial content accompanying a refusal) into the user's source document.
export const openAICompletionText = response => {
  const message = response?.choices?.[0]?.message
  if (typeof message?.refusal === 'string' && message.refusal.trim()) return ''
  return typeof message?.content === 'string' ? message.content : ''
}

export const geminiResponseText = response => {
  const parts = response?.candidates?.[0]?.content?.parts
  if (!Array.isArray(parts)) return typeof response?.text === 'string' ? response.text : ''
  return parts.filter(part => !part?.thought && typeof part?.text === 'string').map(part => part.text).join('')
}

const hasText = text => typeof text === 'string' && text.trim().length > 0

export const responseWasTruncated = (response, protocol) => protocol === 'anthropic'
  ? (response?.stop_reason || response?.delta?.stop_reason) === 'max_tokens'
  : protocol === 'google' ? response?.candidates?.[0]?.finishReason === 'MAX_TOKENS'
    : response?.choices?.[0]?.finish_reason === 'length'

// Completion is a separate concern from HTTP success. Never retry a tool turn
// automatically, or execute potentially incomplete tool arguments.
export const reportResponseTruncation = (response, protocol, onNotice) => {
  if (!responseWasTruncated(response, protocol)) return false
  try { if (onNotice) onNotice('tokenLimit') } catch (_) { /* UI observers cannot break execution */ }
  return true
}

// A valid tool-only turn is useful even without prose. Leave tool argument
// validation to the existing protocol adapters; do not suppress their recovery.
export const hasAssistantResponse = (response, protocol, allowTools = false) => {
  if (!response || response.error) return false
  if (protocol === 'anthropic') {
    return hasText(anthropicResponseText(response)) ||
    (allowTools && Array.isArray(response.content) && response.content.some(block => block?.type === 'tool_use'))
  }
  if (protocol === 'openai') {
    return hasText(openAIResponseText(response)) ||
    (allowTools && Array.isArray(response.choices?.[0]?.message?.tool_calls) && response.choices[0].message.tool_calls.length > 0)
  }
  if (protocol === 'google') {
    return hasText(geminiResponseText(response)) ||
    (allowTools && ((Array.isArray(response.functionCalls) && response.functionCalls.length > 0) ||
      (Array.isArray(response.candidates?.[0]?.content?.parts) && response.candidates[0].content.parts.some(part => part?.functionCall))))
  }
  return false
}
