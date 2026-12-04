/* Copyright 2026 [TronIDE]. Licensed under the Apache License, Version 2.0. */

import { validateTronBoxTask } from './tronbox-task-runner.js'

export const TRONBOX_HELPER_PROTOCOL = 'tronide-tronbox-helper'
export const TRONBOX_HELPER_PROTOCOL_VERSION = 1
export const TRONBOX_HELPER_PATH = '/tronbox'
export const TRONBOX_HELPER_MAX_MESSAGE_CHARS = 256 * 1024

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1'])
const TOKEN = /^[A-Za-z0-9._~+/=-]{16,256}$/
const REQUEST_ID = /^[A-Za-z0-9_-]{8,120}$/
// eslint-disable-next-line no-control-regex -- Strip control characters from local-helper messages.
const bounded = (value, max = 512) => String(value == null ? '' : value).replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, max)

export function validateTronBoxHelperEndpoint (rawUrl) {
  let url
  try { url = new URL(String(rawUrl || '')) } catch (error) { return { ok: false, error: 'Helper URL is invalid.' } }
  if (!['ws:', 'wss:'].includes(url.protocol)) return { ok: false, error: 'TronBox helper must use ws:// or wss://.' }
  if (!LOOPBACK.has(url.hostname.toLowerCase())) return { ok: false, error: 'TronBox helper connections are restricted to loopback.' }
  if (url.username || url.password || url.search || url.hash || url.pathname !== TRONBOX_HELPER_PATH) return { ok: false, error: 'Helper URL must not contain credentials, query tokens, fragments, or an unexpected path.' }
  return { ok: true, url: url.toString() }
}

const parseMessage = (data) => {
  const raw = typeof data === 'string' ? data : (data && typeof data.toString === 'function' ? data.toString() : '')
  if (!raw || raw.length > TRONBOX_HELPER_MAX_MESSAGE_CHARS) throw new Error('TronBox helper message is invalid or too large.')
  let message
  try { message = JSON.parse(raw) } catch (error) { throw new Error('TronBox helper sent malformed JSON.') }
  if (!message || typeof message !== 'object' || Array.isArray(message) || typeof message.type !== 'string') throw new Error('TronBox helper message envelope is invalid.')
  return message
}

const abortError = () => Object.assign(new Error('TronBox helper task cancelled.'), { name: 'AbortError', code: 'TRONBOX_CANCELLED' })

export class TronBoxHelperChannel {
  constructor ({ url, token, generation = 0, WebSocketImpl = globalThis.WebSocket, now = () => Date.now(), onEvent } = {}) {
    const endpoint = validateTronBoxHelperEndpoint(url || `ws://127.0.0.1:65524${TRONBOX_HELPER_PATH}`)
    if (!endpoint.ok) throw new Error(endpoint.error)
    if (!TOKEN.test(String(token || ''))) throw new Error('A session token is required for the TronBox helper handshake.')
    if (typeof WebSocketImpl !== 'function') throw new Error('WebSocket is unavailable; the local TronBox helper remains disconnected.')
    this.url = endpoint.url
    this.token = String(token)
    this.generation = Number.isSafeInteger(generation) ? generation : 0
    this.WebSocketImpl = WebSocketImpl
    this.now = now
    this.onEvent = typeof onEvent === 'function' ? onEvent : () => {}
    this.socket = null
    this.state = 'idle'
    this.pending = new Map()
    this._connectPromise = null
  }

  _emit (event) {
    try { this.onEvent(Object.freeze({ at: this.now(), ...event })) } catch (error) {}
  }

  _send (message) {
    if (!this.socket || this.socket.readyState !== 1) throw new Error('TronBox helper is not connected.')
    const encoded = JSON.stringify(message)
    if (encoded.length > TRONBOX_HELPER_MAX_MESSAGE_CHARS) throw new Error('TronBox helper message is too large.')
    this.socket.send(encoded)
  }

  connect () {
    if (this.state === 'ready') return Promise.resolve({ ok: true, generation: this.generation })
    if (this._connectPromise) return this._connectPromise
    this.state = 'connecting'
    this._connectPromise = new Promise((resolve, reject) => {
      let settled = false
      const finish = (error, value) => {
        if (settled) return
        settled = true
        if (error) { this.state = 'failed'; reject(error) } else { this.state = 'ready'; resolve(value) }
      }
      let socket
      try { socket = new this.WebSocketImpl(this.url) } catch (error) { finish(new Error('TronBox helper connection could not start.')); return }
      this.socket = socket
      socket.onopen = () => {
        try {
          this._send({ protocol: TRONBOX_HELPER_PROTOCOL, protocolVersion: TRONBOX_HELPER_PROTOCOL_VERSION, type: 'hello', token: this.token, generation: this.generation })
        } catch (error) { finish(new Error('TronBox helper handshake could not be sent.')) }
      }
      socket.onmessage = (event) => {
        let message
        try { message = parseMessage(event?.data) } catch (error) { finish(error); this.close(); return }
        if (this.state === 'connecting') {
          if (message.type !== 'hello-ack' || message.protocol !== TRONBOX_HELPER_PROTOCOL || message.protocolVersion !== TRONBOX_HELPER_PROTOCOL_VERSION || message.generation !== this.generation) {
            finish(new Error('TronBox helper handshake was rejected.'))
            this.close()
            return
          }
          finish(null, { ok: true, generation: this.generation, sessionId: bounded(message.sessionId, 120) || null })
          this._emit({ type: 'connected', generation: this.generation })
          return
        }
        this._handleMessage(message)
      }
      socket.onerror = () => { finish(new Error('TronBox helper connection failed.')) }
      socket.onclose = () => {
        if (!settled) finish(new Error('TronBox helper closed before handshake.'))
        this.state = 'closed'
        for (const pending of this.pending.values()) pending.reject(new Error('TronBox helper disconnected; the task result is unknown.'))
        this.pending.clear()
        this._emit({ type: 'disconnected' })
      }
    }).finally(() => { this._connectPromise = null })
    return this._connectPromise
  }

  _handleMessage (message) {
    if (message.generation !== this.generation) {
      this.close()
      return
    }
    const requestId = String(message.requestId || '')
    if (!REQUEST_ID.test(requestId)) return
    const pending = this.pending.get(requestId)
    if (!pending) return
    if (message.type === 'progress') {
      try { pending.report({ phase: bounded(message.phase, 80), message: bounded(message.message, 1000) }) } catch (error) {}
      return
    }
    if (message.type === 'result') {
      this.pending.delete(requestId)
      pending.resolve({ ...message.result, taskId: bounded(message.taskId, 120) || undefined })
    } else if (message.type === 'error') {
      this.pending.delete(requestId)
      pending.reject(new Error(bounded(message.message, 1000) || 'TronBox helper task failed.'))
    }
  }

  async execute (rawTask, { signal, report } = {}) {
    const checked = validateTronBoxTask(rawTask)
    if (!checked.ok) return { ok: false, code: 'TRONBOX_INVALID_TASK', errors: checked.errors }
    await this.connect()
    if (signal?.aborted) throw abortError()
    const requestId = `${this.now()}-${Math.random().toString(36).slice(2, 10)}`
    const task = checked.task
    let abortHandler = null
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        this.pending.delete(requestId)
        try { this._send({ protocol: TRONBOX_HELPER_PROTOCOL, protocolVersion: TRONBOX_HELPER_PROTOCOL_VERSION, type: 'cancel', requestId, generation: this.generation }) } catch (error) {}
        reject(abortError())
      }
      abortHandler = onAbort
      this.pending.set(requestId, { resolve, reject, report: typeof report === 'function' ? report : () => {}, onAbort })
      signal?.addEventListener('abort', onAbort, { once: true })
      try {
        this._send({ protocol: TRONBOX_HELPER_PROTOCOL, protocolVersion: TRONBOX_HELPER_PROTOCOL_VERSION, type: 'run', requestId, generation: this.generation, task })
      } catch (error) {
        this.pending.delete(requestId)
        signal?.removeEventListener('abort', onAbort)
        reject(error)
      }
    }).finally(() => {
      if (abortHandler) signal?.removeEventListener('abort', abortHandler)
      this.pending.delete(requestId)
    })
  }

  cancel (requestId) {
    const pending = this.pending.get(String(requestId || ''))
    if (!pending) return { ok: false, message: 'No matching TronBox helper task is running.' }
    pending.onAbort()
    return { ok: true, requestId }
  }

  close () {
    this.state = 'closed'
    try { this.socket?.close() } catch (error) {}
    this.socket = null
    return { ok: true }
  }
}

export const createTronBoxHelperChannel = (options) => new TronBoxHelperChannel(options)
