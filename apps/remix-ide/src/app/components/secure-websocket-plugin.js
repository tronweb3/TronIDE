/*
 * Local WebSocket plugin connector with a bounded activation handshake.
 *
 * @remixproject/engine-web's WebsocketPlugin starts the socket from connect()
 * but returns no promise. PluginConnector therefore marks the plugin active
 * before the socket is open or the handshake has completed. Keep the upstream
 * authentication flow, but own cancellable, bounded reconnection and require
 * a fresh session token whenever a local service reconnects.
 */

'use strict'

import { WebsocketPlugin } from '@remixproject/engine-web'

const PLUGIN_CONNECT_TIMEOUT_MS = 20000
const MAX_RECONNECT_ATTEMPTS = 3

function remainingConnectTime (deadline) {
  const remaining = deadline - Date.now()
  if (remaining <= 0) throw new Error('Local plugin did not finish loading before the connection deadline.')
  return remaining
}

/**
 * Add a daemon-issued session token to a local remixd websocket URL.
 *
 * Only the built-in localhost services use this helper. Remote websocket
 * plugins must keep their original URL and authentication flow.
 */
export async function requestLocalSessionUrl (url, timeoutMs = PLUGIN_CONNECT_TIMEOUT_MS, signal) {
  const target = new URL(url, window.location.origin)
  if (!['ws:', 'wss:'].includes(target.protocol) || !['127.0.0.1', 'localhost'].includes(target.hostname)) {
    throw new Error('Local remixd websocket URL is required.')
  }
  if (signal?.aborted) throw new Error('Local plugin connection canceled.')
  const endpointProtocol = target.protocol === 'wss:' ? 'https:' : 'http:'
  const endpoint = `${endpointProtocol}//${target.host}/remixd-token`
  const controller = new window.AbortController()
  let timer
  let onAbort
  const canceled = new Promise((resolve, reject) => {
    onAbort = () => {
      reject(new Error('Local plugin connection canceled.'))
      controller.abort()
    }
    if (signal?.aborted) onAbort()
    else signal?.addEventListener('abort', onAbort, { once: true })
  })
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error('Remixd token request timed out. Check that the local daemon is running.'))
      controller.abort()
    }, timeoutMs)
  })
  let response
  let payload
  try {
    response = await Promise.race([
      window.fetch(endpoint, {
        method: 'GET',
        cache: 'no-store',
        credentials: 'omit',
        signal: controller.signal
      }),
      timeout, canceled
    ])
    if (!response.ok) throw new Error(`Remixd token endpoint returned HTTP ${response.status}.`)
    payload = await Promise.race([response.json(), timeout, canceled])
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
  if (!payload || typeof payload.token !== 'string' || !/^[0-9a-f]{32}$/i.test(payload.token)) {
    throw new Error('Remixd returned an invalid session token.')
  }
  target.searchParams.set('remixdToken', payload.token)
  return target.toString()
}

export class SecureWebsocketPlugin extends WebsocketPlugin {
  constructor (profile, options) {
    super(profile, options)
    this._manualDisconnect = false
    this._socketHandlers = null
    this._cancelConnection = null
    this._tokenController = null
    this._reconnectTimer = null
    this._reconnectAttempts = 0
    this._localServiceUrl = null
    this._connectTimeout = PLUGIN_CONNECT_TIMEOUT_MS
  }

  callPluginMethod (key, args) {
    // Check before the engine allocates a pending request: send() throwing
    // after allocation otherwise leaves an orphaned rejection on teardown.
    if (this._manualDisconnect || !this.socket || this.socket.readyState !== this.socket.OPEN) {
      throw new Error('Local plugin WebSocket is not connected.')
    }
    return super.callPluginMethod(key, args)
  }

  _closeSocket (error) {
    const handlers = this._socketHandlers
    this._socketHandlers = null
    this.loaded = false
    if (handlers) {
      const { socket, onOpen, onError, onClose, onMessage } = handlers
      socket.removeEventListener('open', onOpen)
      socket.removeEventListener('error', onError)
      socket.removeEventListener('close', onClose)
      socket.removeEventListener('message', onMessage)
      try { socket.close() } catch (e) {}
    }
    // Pending RPCs belong to this transport, including the plugin handshake.
    // Do not let a dead connection keep callers or workspace leases waiting.
    const pending = this.pendingRequest || {}
    for (const id of Object.keys(pending)) {
      const callback = pending[id]
      delete pending[id]
      callback(undefined, error)
    }
  }

  _openSocket (timeoutMs = PLUGIN_CONNECT_TIMEOUT_MS) {
    const socket = new WebSocket(this.url)
    this.socket = socket
    let settled = false
    let connectionReady = false
    let timer
    let resolveConnect
    let rejectConnect
    const current = () => !this._manualDisconnect && this._socketHandlers?.socket === socket
    const finish = (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      this._cancelConnection = null
      if (error) {
        this._closeSocket(error)
        rejectConnect(error)
      } else resolveConnect()
    }
    const onMessage = event => {
      if (current()) this.listeners.message[1](event)
    }
    const onOpen = async () => {
      if (!current()) return
      try {
        socket.addEventListener('message', onMessage)
        await this.handshake()
        if (!current()) return
        this._reconnectAttempts = 0
        connectionReady = true
        finish()
      } catch (error) { finish(error) }
    }
    const onError = () => finish(new Error(`${this.name} plugin WebSocket connection failed.`))
    const onClose = (event) => {
      const error = new Error(`${this.name} plugin WebSocket connection closed.`)
      if (!settled) finish(error)
      else if (current() && connectionReady) {
        this._closeSocket(error)
        this.onclose(event)
      }
    }
    socket.addEventListener('open', onOpen)
    socket.addEventListener('error', onError)
    socket.addEventListener('close', onClose)
    this._socketHandlers = { socket, onOpen, onError, onClose, onMessage }
    this._cancelConnection = finish
    return new Promise((resolve, reject) => {
      resolveConnect = resolve
      rejectConnect = reject
      timer = setTimeout(() => finish(new Error(`${this.name} plugin did not finish loading. Check the local WebSocket URL and daemon.`)), timeoutMs)
    })
  }

  _connectWithTimeout (url, timeoutMs) {
    this.url = url
    return this._openSocket(timeoutMs)
  }

  _prepareConnection (localUrl, timeoutMs) {
    // disconnect's teardown is synchronous, including HTTP/RPC cancellation.
    this.disconnect()
    this._manualDisconnect = false
    this._localServiceUrl = localUrl
    this._connectTimeout = timeoutMs
    this._reconnectAttempts = 0
    this._tokenController = new window.AbortController()
  }

  connect (url) {
    this._prepareConnection(null, PLUGIN_CONNECT_TIMEOUT_MS)
    return this._connectWithTimeout(url, PLUGIN_CONNECT_TIMEOUT_MS)
  }

  connectToLocalService (url, timeoutMs = PLUGIN_CONNECT_TIMEOUT_MS) {
    this._prepareConnection(url, timeoutMs)
    return this._connectLocal()
  }

  async _connectLocal () {
    const signal = this._tokenController.signal
    const deadline = Date.now() + this._connectTimeout
    const sessionUrl = await requestLocalSessionUrl(this._localServiceUrl, remainingConnectTime(deadline), signal)
    if (signal.aborted) throw new Error('Local plugin connection canceled.')
    return this._connectWithTimeout(sessionUrl, remainingConnectTime(deadline))
  }

  onclose (event) {
    if (this._manualDisconnect) return
    // A filesystem owner must not silently resume against a daemon that may
    // now share a different folder. It owns explicit disconnect/recovery UI.
    if (this._localServiceUrl && this.onLocalConnectionLost) {
      this.onLocalConnectionLost()
      return
    }
    if (event.code !== 1000) this._scheduleReconnect()
  }

  _scheduleReconnect () {
    if (this._manualDisconnect || this._reconnectTimer || this._reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) return
    this._reconnectAttempts++
    this._reconnectTimer = setTimeout(() => {
      this._reconnectTimer = null
      if (!this._manualDisconnect) Promise.resolve().then(() => this.open()).catch(() => this._scheduleReconnect())
    }, this.options.reconnectDelay)
  }

  open () {
    if (this._manualDisconnect) return Promise.reject(new Error('Local plugin connection canceled.'))
    return this._localServiceUrl ? this._connectLocal() : this._connectWithTimeout(this.url, this._connectTimeout)
  }

  async disconnect () {
    this._manualDisconnect = true
    clearTimeout(this._reconnectTimer)
    this._reconnectTimer = null
    this._tokenController?.abort()
    const error = new Error('Local plugin connection canceled.')
    this._cancelConnection?.(error)
    this._closeSocket(error)
  }
}
