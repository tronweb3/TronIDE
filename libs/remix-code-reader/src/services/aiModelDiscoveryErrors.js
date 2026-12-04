/* Copyright 2026 [TronIDE]. Licensed under the Apache License, Version 2.0. */
import { uiMessage } from '../../../remix-ui/i18n/runtime.js'

export const MODEL_DISCOVERY_MESSAGES = Object.freeze({
  configuration: 'Enter an API key and a valid request URL for the selected provider before refreshing models.',
  connection: 'Could not reach the model-list endpoint. Check the URL, connection or browser CORS policy; existing choices are unchanged.',
  timeout: 'Model-list refresh timed out. Existing choices are unchanged.',
  invalid: 'The endpoint returned an invalid model list. Existing choices are unchanged.',
  empty: 'The endpoint returned no usable model IDs. Existing choices are unchanged.',
  unavailable: 'This endpoint does not provide a supported model-list API. Keep using presets or a custom Model ID.',
  authorization: 'The model-list request was denied. Check this endpoint’s API key and permissions.',
  http: 'Unable to refresh models (HTTP {status}). Existing choices are unchanged.'
})

const displayErrors = new WeakMap()
const withDisplayMessage = (error, message, values = {}) => {
  displayErrors.set(error, uiMessage(message, values))
  return Object.assign(error, { displayMessage: { message, values } })
}
export const modelDiscoveryDisplayMessage = error => displayErrors.get(error)
export class ModelDiscoveryError extends Error {}
export const fail = (reason, values = {}) => Object.assign(withDisplayMessage(new ModelDiscoveryError(MODEL_DISCOVERY_MESSAGES[reason]), MODEL_DISCOVERY_MESSAGES[reason], values), { name: 'ModelDiscoveryError', reason })
export const cancelled = () => Object.assign(new Error('Model-list refresh cancelled.'), { name: 'AbortError' })

export const modelDiscoveryError = (message, values = {}) => withDisplayMessage(
  new Error(message.replace(/\{(\w+)\}/g, (match, key) => Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : match)),
  message, values
)
