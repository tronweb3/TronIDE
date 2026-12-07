/* Copyright 2026 [TronIDE]. Licensed under the Apache License, Version 2.0. */

// Only errors constructed here receive display metadata. An upstream error
// with matching text/code must remain raw technical data, not authored UI copy.
const ownedErrors = new WeakMap()
const messages = Object.freeze({
  invalidAssistantMessage: 'The provider returned no valid assistant message.',
  invalidResponse: 'The provider returned no valid response.',
  incompleteResponse: 'The response ended before it was complete. Partial output was kept. Please try again.',
  noResponse: 'No response from server',
  missingAssistantMessage: 'The gateway returned no assistant message.',
  aiSessionBudget: 'The local AI session budget was reached. No new request was sent. Review the budget or reset session usage in Advanced settings before retrying.',
  aiQuota: 'The AI provider or gateway reported insufficient quota or budget. Check the key/team budget and upstream balance before trying again.',
  aiAuthentication: 'AI authentication failed. Check that your API key is valid for the selected provider and gateway.',
  aiPermission: 'AI access was denied. Check the key’s model permissions and the gateway access policy.',
  aiContextLimit: 'The AI request exceeds the model’s context limit. Reduce the selected context or start a new conversation.',
  aiModelUnavailable: 'The AI model or API endpoint was not found. Check the model name, access permissions and request URL.',
  aiRateLimit: 'AI request rate limit reached. Try again later and reduce concurrent requests if this continues.',
  aiUnavailable: 'The AI service is temporarily unavailable. Try again later or contact the gateway administrator if this continues.',
  aiTimeout: 'The AI request timed out. Try again later or reduce the selected context.',
  aiConnection: 'Unable to connect to the AI service. Check your network and gateway URL. Gateway CORS errors can hide the real cause; this does not confirm quota exhaustion.'
})

export const aiResponseErrorMessage = id => Object.prototype.hasOwnProperty.call(messages, id) ? messages[id] : undefined
export const aiResponseErrorId = error => ownedErrors.get(error)

export const createAIResponseError = id => {
  const message = aiResponseErrorMessage(id)
  if (!message) throw new TypeError('Unknown AI response error')
  const error = new Error(message)
  ownedErrors.set(error, id)
  return error
}

// Sanitizers/vendor wrappers create new, bounded Error objects. Transfer only
// this allowlisted identifier, never SDK request fields or arbitrary metadata.
export const inheritAIResponseError = (source, target) => {
  const id = ownedErrors.get(source)
  if (id) ownedErrors.set(target, id)
  return target
}
