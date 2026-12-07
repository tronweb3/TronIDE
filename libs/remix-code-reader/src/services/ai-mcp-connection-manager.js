/* Copyright 2026 [TronIDE]. Licensed under the Apache License, Version 2.0. */
import { hasCredentialLiteral } from './credential-content.js'

// Browser-side MCP connection metadata is intentionally much narrower than a
// general MCP client. TronIDE can discover read-only capabilities, but it does
// not turn an arbitrary remote server into a shell, file, wallet, or chain
// write bridge. Credentials are session-only and are never accepted by this
// persistence layer.

export const MCP_CONNECTION_SCHEMA_VERSION = 1
export const MCP_CONNECTION_STORAGE_KEY = 'tronide.ai.mcp.connections.v1'
export const MCP_CONNECTION_LIMIT = 16
export const MCP_CAPABILITY_LIMIT = 64
export const MCP_PROBE_TIMEOUT_MS = 5000
export const MCP_PROTOCOL_VERSION = '2025-06-18'
export const MCP_REQUEST_MAX_BYTES = 256 * 1024
export const MCP_ARGUMENT_MAX_BYTES = 8 * 1024
export const MCP_MODEL_RESULT_MAX_CHARS = 20000

const ID_PATTERN = /^[a-z0-9][a-z0-9-]{2,47}$/
const NAME_LIMIT = 120
const URL_LIMIT = 500
const SAFE_LOCAL_HOSTS = new Set(['localhost', '127.0.0.1'])

// The catalog is product policy, not a remote server response. A connection
// may only advertise tools in this allowlist; unknown or side-effecting MCP
// tools remain hidden even if a server returns them.
export const MCP_SERVICE_CATALOG = Object.freeze([
  Object.freeze({
    id: 'tron-docs',
    title: 'Official TRON documentation',
    purpose: 'Versioned TRON and TronWeb documentation retrieval.',
    defaultDataScope: 'public-documentation',
    allowedTools: Object.freeze(['search_tron_docs']),
    endpointHint: 'https://developers.tron.network/'
  }),
  Object.freeze({
    id: 'tron-node-readonly',
    title: 'TRON read-only node tools',
    purpose: 'Read-only network, account, transaction, and protocol diagnostics.',
    defaultDataScope: 'public-chain-state',
    allowedTools: Object.freeze(['get_environment', 'get_protocol_capabilities', 'list_accounts', 'get_balance', 'get_transaction_status']),
    endpointHint: 'https://api.trongrid.io/'
  })
])

const catalogById = (id) => MCP_SERVICE_CATALOG.find((service) => service.id === id) || null
const safeString = (value, max) => String(value == null ? '' : value).trim().slice(0, max)

const hasCredentialField = (value, path = '$', seen = new WeakSet(), depth = 0) => {
  if (depth > 8) return 'MCP input nesting exceeds the supported limit.'
  if (typeof value === 'string' && hasCredentialLiteral(value, { includeBareHex: false, sourcePath: 'mcp-arguments.txt' })) return 'MCP arguments contain credential-shaped values.'
  if (!value || typeof value !== 'object') return null
  if (seen.has(value)) return `${path} is cyclic.`
  seen.add(value)
  const names = /(?:api[-_ ]?key|access[-_ ]?token|refresh[-_ ]?token|authorization|password|secret|private[-_ ]?key|mnemonic|seed)/i
  for (const [key, child] of Object.entries(value)) {
    if (names.test(key)) return `${path}.${key} is a credential field and cannot be persisted.`
    const nested = hasCredentialField(child, `${path}.${key}`, seen, depth + 1)
    if (nested) return nested
  }
  return null
}

export const prepareMCPArguments = (value = {}) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('MCP arguments must be a JSON object.')
  const credentialError = hasCredentialField(value)
  if (credentialError) throw new Error(credentialError)
  const preview = JSON.stringify(value)
  const bytes = new TextEncoder().encode(preview).byteLength
  if (bytes > MCP_ARGUMENT_MAX_BYTES) throw new Error('MCP arguments exceed the 8 KiB limit. Narrow the request before approving it.')
  // Return a detached snapshot: only the exact preview approved by the user
  // may leave the page, even if the caller mutates its input during approval.
  return { arguments: JSON.parse(preview), preview, bytes }
}

const boundedModelResult = result => {
  const text = JSON.stringify(result)
  if (text.length <= MCP_MODEL_RESULT_MAX_CHARS) return result
  const bounded = { isError: result.isError === true, truncated: true, originalChars: text.length, content: [{ type: 'text', text: '\n[MCP result truncated; narrow the query for more detail.]' }] }
  let remaining = MCP_MODEL_RESULT_MAX_CHARS - JSON.stringify(bounded).length
  let end = 0
  // Count the second JSON escaping plus the complete truncation envelope.
  // Code-point iteration also avoids cutting an astral character in half.
  for (const character of text) {
    const chars = JSON.stringify(character).length - 2
    if (chars > remaining) break
    remaining -= chars
    end += character.length
  }
  bounded.content[0].text = text.slice(0, end) + bounded.content[0].text
  return bounded
}

export const isSafeMCPUrl = (value) => {
  const raw = safeString(value, URL_LIMIT)
  if (!raw) return false
  try {
    const url = new URL(raw)
    if (url.username || url.password || url.search || url.hash) return false
    if (url.protocol === 'https:') return true
    return url.protocol === 'http:' && SAFE_LOCAL_HOSTS.has(url.hostname)
  } catch (_) { return false }
}

const normalizeUrl = (value) => {
  const url = new URL(safeString(value, URL_LIMIT))
  return `${url.origin}${url.pathname.replace(/\/+$/, '') || '/'}`
}

const uniqueStrings = (values, max = MCP_CAPABILITY_LIMIT) => [...new Set((Array.isArray(values) ? values : []).map((value) => safeString(value, 120)).filter(Boolean))].slice(0, max)

const catalogAllowedTools = (serviceId) => new Set(catalogById(serviceId)?.allowedTools || [])

export const validateMCPConnectionConfig = (config = {}) => {
  const errors = []
  if (!config || typeof config !== 'object' || Array.isArray(config)) return { ok: false, errors: ['MCP connection must be an object.'] }
  const credentialError = hasCredentialField(config)
  if (credentialError) errors.push(credentialError)
  const id = safeString(config.id, 48)
  if (!ID_PATTERN.test(id)) errors.push('id must be 3-48 lowercase letters, numbers, or hyphens.')
  const name = safeString(config.name || config.title, NAME_LIMIT)
  if (!name) errors.push('name is required.')
  const url = safeString(config.url || config.endpoint, URL_LIMIT)
  if (!isSafeMCPUrl(url)) errors.push('url must be HTTPS without credentials/query data, or HTTP on localhost.')
  const service = catalogById(config.serviceId || config.service)
  if (!service) errors.push('serviceId must refer to a supported read-only TRON MCP service.')
  const requestedTools = uniqueStrings(config.allowedTools || config.tools)
  const allowed = catalogAllowedTools(service?.id)
  const unknown = requestedTools.filter((tool) => !allowed.has(tool))
  if (unknown.length) errors.push(`requested tools are outside the service policy: ${unknown.join(', ')}.`)
  return { ok: errors.length === 0, errors, normalized: errors.length ? null : { id, name, url: normalizeUrl(url), serviceId: service.id, allowedTools: requestedTools.length ? requestedTools : service.allowedTools.slice(), enabled: config.enabled !== false, transport: 'streamable-http', credentialMode: 'session-only' } }
}

export const sanitizeMCPConnectionConfig = (config = {}) => {
  const result = validateMCPConnectionConfig(config)
  if (!result.ok) {
    const error = new Error(result.errors.join(' '))
    error.name = 'InvalidMCPConnectionError'
    error.code = 'MCP_INVALID_CONNECTION'
    throw error
  }
  return Object.freeze({ schemaVersion: MCP_CONNECTION_SCHEMA_VERSION, ...result.normalized })
}

const safeStoredConnections = (value) => {
  if (!Array.isArray(value)) return []
  const seen = new Set()
  const output = []
  for (const item of value) {
    try {
      const normalized = sanitizeMCPConnectionConfig(item)
      if (seen.has(normalized.id)) continue
      seen.add(normalized.id)
      output.push(normalized)
      if (output.length >= MCP_CONNECTION_LIMIT) break
    } catch (_) { /* corrupted or stale entries are dropped */ }
  }
  return output
}

const readJson = (storage) => {
  try {
    const value = storage?.getItem(MCP_CONNECTION_STORAGE_KEY)
    return value ? JSON.parse(value) : []
  } catch (_) { return [] }
}

const writeJson = (storage, connections) => {
  try { storage?.setItem(MCP_CONNECTION_STORAGE_KEY, JSON.stringify(connections)) } catch (_) {}
}

// The marker is local and never a remote value.
const RESPONSE_TOO_LARGE = Symbol('MCP_RESPONSE_TOO_LARGE')
const responseSizeError = () => Object.assign(new Error('MCP response exceeds the 256 KiB limit.'), { code: 'MCP_RESPONSE_TOO_LARGE' })
const cancelResponseBody = body => {
  // Initiate cancellation without making the local refusal wait for a remote
  // transport (or an injected reader) to finish its cleanup promise.
  try { body?.cancel?.()?.catch?.(() => {}) } catch (_) {}
}
const responseText = async (response, maxBytes) => {
  const contentLength = Number(response.headers?.get?.('content-length') || response.headers?.['content-length'])
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    cancelResponseBody(response.body)
    return RESPONSE_TOO_LARGE
  }
  if (typeof response.body?.getReader === 'function') {
    const reader = response.body.getReader()
    // One bounded buffer also avoids per-chunk overhead on fragmented streams.
    const bytes = new Uint8Array(maxBytes)
    let size = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (!(value instanceof Uint8Array)) throw new TypeError('MCP response stream must contain bytes.')
        if (size + value.byteLength > maxBytes) { cancelResponseBody(reader); return RESPONSE_TOO_LARGE }
        bytes.set(value, size)
        size += value.byteLength
      }
      return new TextDecoder().decode(bytes.subarray(0, size))
    } finally { reader.releaseLock() }
  }
  // Lightweight injected transports may expose only text/json. Browser fetch
  // responses use the bounded stream above; these values still get checked.
  const text = typeof response.text === 'function' ? await response.text() : typeof response.json === 'function' ? JSON.stringify(await response.json()) : ''
  return new TextEncoder().encode(text).byteLength > maxBytes ? RESPONSE_TOO_LARGE : text
}

const responseJson = async (response, maxBytes = MCP_REQUEST_MAX_BYTES) => {
  if (!response) return null
  try {
    const text = await responseText(response, maxBytes)
    return text === RESPONSE_TOO_LARGE ? text : JSON.parse(text)
  } catch (error) {
    if (error?.name === 'AbortError') throw error
    return null
  }
}

const responsePayload = async (response, requestId, maxBytes = MCP_REQUEST_MAX_BYTES) => {
  if (!response) return null
  const contentType = String(response.headers?.get?.('content-type') || response.headers?.['content-type'] || '').toLowerCase()
  if (contentType.includes('application/json')) return responseJson(response, maxBytes)
  try {
    const text = await responseText(response, maxBytes)
    if (text === RESPONSE_TOO_LARGE) return text
    try { return JSON.parse(text) } catch (_) {
      // SSE joins an event's data fields with newlines and dispatches only
      // at a blank line. A notification is not this request's response.
      const lines = text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/)
      let data = []
      // The last split item has no line ending, so cannot dispatch an event.
      for (let index = 0; index < lines.length - 1; index++) {
        const line = lines[index]
        if (!line) {
          try {
            const payload = JSON.parse(data.join('\n'))
            if (payload && !Object.hasOwn(payload, 'method') && payload.id === requestId) return payload
          } catch (_) {}
          data = []
        } else if (line === 'data' || line.startsWith('data:')) {
          data.push(line.slice(5).replace(/^ /, ''))
        }
      }
      return null
    }
  } catch (error) {
    if (error?.name === 'AbortError') throw error
    return null
  }
}

const extractTools = (payload) => {
  const list = payload?.tools || payload?.result?.tools || payload?.capabilities?.tools || payload?.result?.capabilities?.tools
  if (!Array.isArray(list)) return []
  return uniqueStrings(list.map((tool) => typeof tool === 'string' ? tool : tool?.name))
}

export class MCPConnectionManager {
  constructor ({ storage = globalThis.localStorage, fetchFn = globalThis.fetch?.bind(globalThis), now = () => Date.now(), timeoutMs = MCP_PROBE_TIMEOUT_MS } = {}) {
    this.storage = storage
    this.fetchFn = fetchFn
    this.now = now
    this.timeoutMs = Math.max(250, Math.min(Number(timeoutMs) || MCP_PROBE_TIMEOUT_MS, 30000))
    this.connections = safeStoredConnections(readJson(storage))
    this.sessions = new Map()
    this.callLog = []
  }

  prepareArguments (value) {
    return prepareMCPArguments(value)
  }

  listConnections () {
    return this.connections.map((connection) => ({ ...connection, credentialMode: 'session-only' }))
  }

  listServiceCatalog () {
    return MCP_SERVICE_CATALOG.map((service) => ({ ...service, allowedTools: service.allowedTools.slice() }))
  }

  saveConnection (config) {
    const connection = sanitizeMCPConnectionConfig(config)
    const next = this.connections.filter((item) => item.id !== connection.id)
    if (!this.getConnection(connection.id) && next.length >= MCP_CONNECTION_LIMIT) {
      const error = new Error(`At most ${MCP_CONNECTION_LIMIT} MCP connections can be registered.`)
      error.name = 'MCPConnectionLimitError'
      error.code = 'MCP_CONNECTION_LIMIT'
      throw error
    }
    this.sessions.delete(connection.id)
    this.connections = [connection, ...next]
    writeJson(this.storage, this.connections)
    return { ...connection }
  }

  removeConnection (id) {
    const normalizedId = safeString(id, 48)
    const before = this.connections.length
    this.sessions.delete(normalizedId)
    this.connections = this.connections.filter((connection) => connection.id !== normalizedId)
    if (this.connections.length !== before) writeJson(this.storage, this.connections)
    return { removed: before !== this.connections.length, id: normalizedId }
  }

  getConnection (id) {
    return this.connections.find((connection) => connection.id === safeString(id, 48)) || null
  }

  _logCall (event) {
    this.callLog.push({ at: this.now(), ...event })
    if (this.callLog.length > 100) this.callLog.splice(0, this.callLog.length - 100)
  }

  listCallLog (id) {
    const wanted = id ? safeString(id, 48) : null
    return this.callLog.filter((item) => !wanted || item.id === wanted).map((item) => ({ ...item }))
  }

  revokeSession (id) {
    const normalizedId = safeString(id, 48)
    const existed = this.sessions.delete(normalizedId)
    this._logCall({ id: normalizedId, method: 'session/revoke', ok: existed })
    return { ok: existed, id: normalizedId }
  }

  _assertCurrentConnection (connection) {
    // A reused ID does not make a pending response belong to its replacement.
    if (this.getConnection(connection.id) !== connection) throw Object.assign(new Error('MCP connection changed. Retry with the current connection.'), { code: 'MCP_CONNECTION_CHANGED' })
  }

  async _protocolRequest (connection, payload, { sessionId = null, protocolVersion = null, signal } = {}) {
    this._assertCurrentConnection(connection)
    if (!this.fetchFn) throw Object.assign(new Error('The browser fetch transport is unavailable.'), { code: 'MCP_FETCH_UNAVAILABLE' })
    const body = JSON.stringify(payload)
    const bodyBytes = typeof TextEncoder === 'function' ? new TextEncoder().encode(body).byteLength : body.length
    if (bodyBytes > MCP_REQUEST_MAX_BYTES) throw Object.assign(new Error('MCP protocol request exceeded the size limit.'), { code: 'MCP_REQUEST_TOO_LARGE' })
    const controller = new AbortController()
    const onAbort = () => controller.abort()
    if (signal) signal.addEventListener('abort', onAbort, { once: true })
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    const headers = { Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json' }
    if (sessionId) headers['Mcp-Session-Id'] = sessionId
    // The Streamable HTTP transport requires the negotiated protocol version
    // on every request after initialize.  Keeping it session-bound prevents a
    // stale response from silently being interpreted under a newer protocol.
    if (protocolVersion) headers['MCP-Protocol-Version'] = protocolVersion
    try {
      const response = await this.fetchFn(connection.url, { method: 'POST', headers, body, credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer', signal: controller.signal })
      if (response?.redirected) throw Object.assign(new Error('MCP server redirected the protocol request.'), { code: 'MCP_REDIRECT' })
      // Streamable HTTP notifications are acknowledged with an empty 202.
      const result = payload.id === undefined && response?.status === 202 ? { result: {} } : await responsePayload(response, payload.id)
      this._assertCurrentConnection(connection)
      if (!response || response.ok === false || Number(response.status || 200) >= 400) throw Object.assign(new Error(`MCP server returned HTTP ${response?.status || 'error'}.`), { code: 'MCP_HTTP_ERROR', status: Number(response?.status) || null })
      if (result === RESPONSE_TOO_LARGE) throw responseSizeError()
      if (!result || typeof result !== 'object' || Array.isArray(result) || (payload.id !== undefined && (result.jsonrpc !== '2.0' || result.id !== payload.id || Object.hasOwn(result, 'result') === Object.hasOwn(result, 'error')))) throw Object.assign(new Error('MCP server returned an invalid JSON-RPC response.'), { code: 'MCP_INVALID_RESPONSE' })
      if (Object.hasOwn(result, 'error') && (!Number.isInteger(result.error?.code) || typeof result.error?.message !== 'string')) throw Object.assign(new Error('MCP server returned an invalid JSON-RPC error.'), { code: 'MCP_INVALID_RESPONSE' })
      if (result.error) throw Object.assign(new Error(String(result.error.message || 'MCP request failed.')), { code: `MCP_RPC_${result.error.code ?? 'ERROR'}`, rpcError: result.error })
      return { result: result.result || {}, sessionId: response.headers?.get?.('mcp-session-id') || response.headers?.get?.('Mcp-Session-Id') || sessionId }
    } catch (error) {
      if (error?.name === 'AbortError' || controller.signal.aborted) {
        const cancelled = signal?.aborted
        throw Object.assign(new Error(cancelled ? 'MCP protocol request was cancelled.' : 'MCP protocol request timed out.'), { code: cancelled ? 'MCP_CANCELLED' : 'MCP_TIMEOUT', name: 'AbortError' })
      }
      throw error
    } finally {
      clearTimeout(timer)
      if (signal) signal.removeEventListener('abort', onAbort)
    }
  }

  _protocolSession (id) {
    const session = this.sessions.get(id)
    return session && { ...session }
  }

  async initializeConnection (id, { signal } = {}) {
    const connection = this.getConnection(id)
    if (!connection) return { ok: false, code: 'MCP_NOT_FOUND', summary: 'The MCP connection is not registered.' }
    const requestId = `${this.now()}-${Math.random().toString(36).slice(2, 8)}`
    try {
      const response = await this._protocolRequest(connection, { jsonrpc: '2.0', id: requestId, method: 'initialize', params: { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'TronIDE', version: '2.4.0' } } }, { signal })
      const sessionId = response.sessionId || null
      const protocolVersion = response.result?.protocolVersion || MCP_PROTOCOL_VERSION
      await this._protocolRequest(connection, { jsonrpc: '2.0', method: 'notifications/initialized' }, { sessionId, protocolVersion, signal })
      this._assertCurrentConnection(connection)
      const session = { id: connection.id, sessionId, protocolVersion, initializedAt: this.now(), lastRequestId: requestId, tools: null }
      this.sessions.set(connection.id, session)
      this._logCall({ id: connection.id, method: 'initialize', ok: true, protocolVersion })
      return { ok: true, connection: { ...connection }, session: { ...session } }
    } catch (error) {
      this._logCall({ id: connection.id, method: 'initialize', ok: false, code: error.code || 'MCP_PROTOCOL_ERROR' })
      return { ok: false, code: error.code || 'MCP_PROTOCOL_ERROR', summary: error.message || 'MCP initialization failed.', connection: { ...connection } }
    }
  }

  async listTools (id, { signal, forceInitialize = false } = {}) {
    const connection = this.getConnection(id)
    if (!connection) return { ok: false, code: 'MCP_NOT_FOUND', summary: 'The MCP connection is not registered.', tools: [] }
    let session = this._protocolSession(connection.id)
    if (!session || forceInitialize) {
      const initialized = await this.initializeConnection(connection.id, { signal })
      if (!initialized.ok) return { ...initialized, tools: [] }
      session = initialized.session
    }
    try {
      const rows = []
      const cursors = new Set()
      let cursor
      let requestId
      let response
      do {
        requestId = `${this.now()}-${Math.random().toString(36).slice(2, 8)}`
        response = await this._protocolRequest(connection, { jsonrpc: '2.0', id: requestId, method: 'tools/list', params: cursor ? { cursor } : {} }, { sessionId: session.sessionId, protocolVersion: session.protocolVersion, signal })
        rows.push(...(Array.isArray(response.result?.tools) ? response.result.tools : []))
        cursor = response.result?.nextCursor
        if (cursor != null && (typeof cursor !== 'string' || !cursor || cursors.has(cursor) || cursors.size >= MCP_CAPABILITY_LIMIT - 1)) throw Object.assign(new Error('MCP tool pagination did not complete.'), { code: 'MCP_PAGINATION_ERROR' })
        if (cursor) cursors.add(cursor)
      } while (cursor)
      const policy = new Set(connection.allowedTools)
      const safeTools = rows.filter((tool) => tool && policy.has(String(tool.name || ''))).slice(0, MCP_CAPABILITY_LIMIT).map((tool) => ({ name: safeString(tool.name, 120), description: safeString(tool.description, 300), inputSchema: tool.inputSchema && typeof tool.inputSchema === 'object' ? tool.inputSchema : null }))
      const blockedTools = rows.filter((tool) => tool && !policy.has(String(tool.name || ''))).slice(0, MCP_CAPABILITY_LIMIT).map((tool) => safeString(tool.name, 120)).filter(Boolean)
      this._logCall({ id: connection.id, method: 'tools/list', ok: true, safeTools: safeTools.map((tool) => tool.name), blockedTools })
      this.sessions.set(connection.id, { ...session, sessionId: response.sessionId || session.sessionId, lastRequestId: requestId, tools: safeTools.map((tool) => tool.name) })
      return { ok: true, connection: { ...connection }, session: this._protocolSession(connection.id), tools: safeTools, blockedTools, dataSource: 'remote-untrusted' }
    } catch (error) {
      if (this.getConnection(connection.id) === connection && (['MCP_HTTP_ERROR', 'MCP_RPC_-32001', 'MCP_RPC_-32002'].includes(error.code) || Number(error.status) === 404 || Number(error.status) === 410)) this.sessions.delete(connection.id)
      this._logCall({ id: connection.id, method: 'tools/list', ok: false, code: error.code || 'MCP_PROTOCOL_ERROR' })
      return { ok: false, code: error.code || 'MCP_PROTOCOL_ERROR', summary: error.message || 'MCP tools/list failed.', tools: [] }
    }
  }

  async callReadonlyTool (id, name, argumentsValue = {}, { signal } = {}) {
    const connection = this.getConnection(id)
    const toolName = safeString(name, 120)
    if (!connection) return { ok: false, code: 'MCP_NOT_FOUND', summary: 'The MCP connection is not registered.' }
    if (!connection.enabled) return { ok: false, code: 'MCP_DISABLED', summary: 'The MCP connection is disabled.' }
    if (!connection.allowedTools.includes(toolName)) return { ok: false, code: 'MCP_TOOL_BLOCKED', summary: 'The requested MCP tool is outside the read-only service policy.' }
    let prepared
    try { prepared = prepareMCPArguments(argumentsValue) } catch (error) { return { ok: false, code: 'MCP_INPUT_REJECTED', summary: error.message } }
    let session = this._protocolSession(connection.id)
    // A tools/call is valid only after this client has completed the same
    // initialize → tools/list handshake.  A catalog allowlist alone is not
    // evidence that the remote server actually exposes the requested tool.
    if (!session || !Array.isArray(session.tools)) {
      const listed = await this.listTools(connection.id, { signal })
      if (!listed.ok) return listed
      session = listed.session
    }
    if (!Array.isArray(session?.tools) || !session.tools.includes(toolName)) return { ok: false, code: 'MCP_TOOL_NOT_FOUND', summary: 'The MCP server did not advertise this read-only tool in tools/list.' }
    const requestId = `${this.now()}-${Math.random().toString(36).slice(2, 8)}`
    try {
      const response = await this._protocolRequest(connection, { jsonrpc: '2.0', id: requestId, method: 'tools/call', params: { name: toolName, arguments: prepared.arguments } }, { sessionId: session.sessionId, protocolVersion: session.protocolVersion, signal })
      const result = response.result || {}
      const ok = result.isError !== true
      this._logCall({ id: connection.id, method: 'tools/call', tool: toolName, ok, responseBytes: JSON.stringify(result).length })
      return { ok, ...(ok ? {} : { code: 'MCP_TOOL_ERROR', summary: 'The MCP tool reported an execution error.' }), connection: { id: connection.id, serviceId: connection.serviceId }, tool: toolName, result: boundedModelResult(result), dataSource: 'remote-untrusted' }
    } catch (error) {
      if (this.getConnection(connection.id) === connection && (['MCP_HTTP_ERROR', 'MCP_RPC_-32001', 'MCP_RPC_-32002'].includes(error.code) || Number(error.status) === 404 || Number(error.status) === 410)) this.sessions.delete(connection.id)
      this._logCall({ id: connection.id, method: 'tools/call', tool: toolName, ok: false, code: error.code || 'MCP_PROTOCOL_ERROR' })
      return { ok: false, code: error.code || 'MCP_PROTOCOL_ERROR', summary: error.message || 'MCP tool call failed.', tool: toolName }
    }
  }

  async probeConnection (id, { signal } = {}) {
    const connection = this.getConnection(id)
    if (!connection) return { ok: false, code: 'MCP_NOT_FOUND', summary: 'The MCP connection is not registered.', connection: null }
    if (!this.fetchFn) return { ok: false, code: 'MCP_FETCH_UNAVAILABLE', summary: 'The browser fetch transport is unavailable.', connection: { ...connection } }
    const controller = new AbortController()
    const onAbort = () => controller.abort()
    if (signal) signal.addEventListener('abort', onAbort, { once: true })
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    const startedAt = this.now()
    try {
      // No Authorization or cookie header is added. A future authenticated
      // session must be explicitly brokered and must not enter this manager.
      const session = this._protocolSession(connection.id)
      const headers = { Accept: 'application/json, text/event-stream' }
      if (session?.sessionId) headers['Mcp-Session-Id'] = session.sessionId
      if (session?.protocolVersion) headers['MCP-Protocol-Version'] = session.protocolVersion
      const response = await this.fetchFn(connection.url, { method: 'GET', headers, credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer', signal: controller.signal })
      // Gateways may reject the optional GET method, route, or negotiation.
      // These statuses are not proof of health: verify the POST protocol.
      if ([400, 404, 405, 406].includes(response.status) || String(response.headers?.get?.('content-type') || '').includes('text/event-stream')) {
        cancelResponseBody(response.body)
        const listed = await this.listTools(id, { signal: controller.signal })
        const safeTools = (listed.tools || []).map(tool => tool.name)
        return { ok: listed.ok, code: listed.ok ? 'MCP_REACHABLE' : listed.code, summary: listed.ok ? `MCP POST protocol reachable; optional GET stream returned HTTP ${response.status}.` : listed.summary, connection: { ...connection }, health: { status: listed.ok ? 'reachable' : 'unavailable', httpStatus: response.status, latencyMs: Math.max(0, this.now() - startedAt), safeTools, blockedTools: listed.blockedTools || [], dataSource: 'remote-untrusted' } }
      }
      const payload = await responseJson(response)
      const reachable = response.ok !== false && Number(response.status || 200) >= 200 && Number(response.status || 200) < 400
      if (reachable && payload === RESPONSE_TOO_LARGE) throw responseSizeError()
      const discovered = extractTools(payload)
      const policy = new Set(connection.allowedTools)
      const safeTools = discovered.filter((tool) => policy.has(tool))
      const blockedTools = discovered.filter((tool) => !policy.has(tool)).slice(0, MCP_CAPABILITY_LIMIT)
      return {
        ok: reachable,
        code: reachable ? (safeTools.length ? 'MCP_REACHABLE' : 'MCP_REACHABLE_NO_ALLOWED_TOOLS') : 'MCP_HTTP_ERROR',
        summary: reachable ? `MCP endpoint reachable; ${safeTools.length} catalog-approved read-only capability(ies) discovered.` : `MCP endpoint returned HTTP ${response.status || 'error'}.`,
        connection: { ...connection },
        health: { status: reachable ? 'reachable' : 'unavailable', httpStatus: Number(response.status) || null, latencyMs: Math.max(0, this.now() - startedAt), safeTools, blockedTools, dataSource: 'remote-untrusted' }
      }
    } catch (error) {
      const timedOut = error?.name === 'AbortError'
      const tooLarge = error?.code === 'MCP_RESPONSE_TOO_LARGE'
      return { ok: false, code: tooLarge ? 'MCP_RESPONSE_TOO_LARGE' : timedOut ? 'MCP_TIMEOUT' : 'MCP_NETWORK_ERROR', summary: tooLarge ? responseSizeError().message : timedOut ? 'MCP health check timed out.' : 'MCP health check failed without exposing remote error details.', connection: { ...connection }, health: { status: 'unavailable', latencyMs: Math.max(0, this.now() - startedAt), safeTools: [], blockedTools: [], dataSource: 'remote-untrusted' } }
    } finally {
      clearTimeout(timer)
      if (signal) signal.removeEventListener('abort', onAbort)
    }
  }

  async inspectConnection (id, options = {}) {
    const connection = this.getConnection(id)
    if (!connection) return { ok: false, code: 'MCP_NOT_FOUND', summary: 'The MCP connection is not registered.', connection: null, catalog: this.listServiceCatalog() }
    const probe = options.probe === false ? null : await this.probeConnection(id, options)
    return { ok: probe ? probe.ok : true, code: probe?.code || 'MCP_CONFIGURED', summary: probe?.summary || 'MCP connection configuration is valid; health was not probed.', connection: { ...connection }, service: catalogById(connection.serviceId), health: probe?.health || { status: 'not-probed', safeTools: [], blockedTools: [], dataSource: 'local-config' } }
  }
}

export const createMCPConnectionManager = (options) => new MCPConnectionManager(options)
