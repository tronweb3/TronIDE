/*
 * Copyright 2026 [TronIDE]
 * Licensed under the Apache License, Version 2.0.
 */

import * as http from 'http'
import * as crypto from 'crypto'
import * as WS from 'ws'

const PROTOCOL = 'tronide-tronbox-helper'
const PROTOCOL_VERSION = 1
const PATH = '/tronbox'
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])
const SUPPORTED_NETWORKS = new Set(['mainnet', 'nile', 'shasta', 'development'])
const SAFE_PATH = /^(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+$/
const SHELL_META = /[;&|`$<>\n\r]/

export type TronBoxHelperTask = {
  schemaVersion: number
  type: 'compile' | 'test' | 'deploy'
  projectPath: string
  network: string | null
  args: string[]
  approved: boolean
}

type ExecuteContext = {
  signal: any
  report: (event: { phase: string, message?: string }) => void
}

type Options = {
  port?: number
  origin: string
  token?: string
  execute: (task: TronBoxHelperTask, context: ExecuteContext) => Promise<any> | any
}

function safeTokenEqual (left: string, right: string): boolean {
  const a = Buffer.from(left, 'utf8')
  const b = Buffer.from(right, 'utf8')
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

function safeTask (value: any): { ok: boolean, task?: TronBoxHelperTask, error?: string } {
  if (!value || typeof value !== 'object' || value.schemaVersion !== 1) return { ok: false, error: 'Invalid TronBox task schema.' }
  if (!['compile', 'test', 'deploy'].includes(value.type)) return { ok: false, error: 'Unsupported TronBox task type.' }
  if (typeof value.projectPath !== 'string' || !SAFE_PATH.test(value.projectPath) || (value.projectPath !== '.' && value.projectPath.split('/').some((part) => part === '.' || part === '..'))) return { ok: false, error: 'Unsafe project path.' }
  if (!Array.isArray(value.args) || value.args.length > 16 || value.args.some((arg: any) => typeof arg !== 'string' || arg.length > 256 || SHELL_META.test(arg))) return { ok: false, error: 'Unsafe fixed task arguments.' }
  if (value.type === 'deploy' && (!SUPPORTED_NETWORKS.has(value.network) || value.approved !== true)) return { ok: false, error: 'Deploy requires an explicit supported network and approval.' }
  if (value.type !== 'deploy' && value.network != null && value.network !== '') return { ok: false, error: 'Compile and test tasks must not carry a network.' }
  if (value.type !== 'deploy' && value.approved !== false) return { ok: false, error: 'Non-deploy tasks must not carry deploy approval.' }
  return { ok: true, task: { schemaVersion: 1, type: value.type, projectPath: value.projectPath, network: value.network || null, args: value.args.slice(), approved: value.type === 'deploy' } }
}

function loopbackRequest (request: http.IncomingMessage): boolean {
  const address = request.socket && request.socket.remoteAddress
  return Boolean(address && LOOPBACK.has(address.replace(/^::ffff:/, '::ffff:')))
}

export class TronBoxHelperServer {
  private readonly port: number
  private readonly origin: string
  private readonly token: string
  private readonly execute: Options['execute']
  private readonly wsServer: WS.Server
  private server: http.Server | null = null
  private readonly active = new Map<string, any>()

  constructor (options: Options) {
    if (!options || typeof options.origin !== 'string' || !options.origin) throw new Error('A precise IDE origin is required for the TronBox helper.')
    if (typeof options.execute !== 'function') throw new Error('A fixed TronBox executor is required.')
    this.port = Number.isSafeInteger(options.port) ? options.port as number : 65524
    this.origin = options.origin.replace(/\/$/, '')
    this.token = options.token || crypto.randomBytes(24).toString('hex')
    if (!/^[A-Za-z0-9._~+/=-]{16,256}$/.test(this.token)) throw new Error('The helper session token is invalid.')
    this.execute = options.execute
    this.wsServer = new WS.Server({ noServer: true, maxPayload: 256 * 1024 })
  }

  getSessionToken (): string { return this.token }

  start (): Promise<{ url: string, token: string }> {
    if (this.server) return Promise.resolve({ url: `ws://127.0.0.1:${this.port}${PATH}`, token: this.token })
    this.server = http.createServer((_request, response) => { response.writeHead(404); response.end() })
    this.server.on('upgrade', (request, socket, head) => {
      let parsed: URL
      try { parsed = new URL(request.url || '', `ws://127.0.0.1:${this.port}`) } catch (error) { socket.destroy(); return }
      const origin = typeof request.headers.origin === 'string' ? request.headers.origin.replace(/\/$/, '') : ''
      if (parsed.pathname !== PATH || parsed.search || origin !== this.origin || !loopbackRequest(request)) { socket.destroy(); return }
      this.wsServer.handleUpgrade(request, socket as any, head, (client) => this.handleConnection(client))
    })
    return new Promise((resolve, reject) => {
      this.server!.once('error', reject)
      this.server!.listen(this.port, '127.0.0.1', () => resolve({ url: `ws://127.0.0.1:${this.port}${PATH}`, token: this.token }))
    })
  }

  private handleConnection (socket: WS): void {
    let ready = false
    let generation: number | null = null
    socket.once('message', (raw) => {
      let hello: any
      try { hello = JSON.parse(raw.toString()) } catch (error) { socket.close(1008, 'invalid handshake'); return }
      if (hello.type !== 'hello' || hello.protocol !== PROTOCOL || hello.protocolVersion !== PROTOCOL_VERSION || !Number.isSafeInteger(hello.generation) || typeof hello.token !== 'string' || !safeTokenEqual(hello.token, this.token)) { socket.close(1008, 'handshake rejected'); return }
      ready = true
      generation = hello.generation
      socket.send(JSON.stringify({ type: 'hello-ack', protocol: PROTOCOL, protocolVersion: PROTOCOL_VERSION, generation, sessionId: crypto.randomBytes(12).toString('hex') }))
      socket.on('message', (message) => this.handleMessage(socket, generation as number, message.toString()))
      socket.on('close', () => {
        for (const [requestId, active] of this.active) {
          if (active.socket === socket) { active.controller.abort(); this.active.delete(requestId) }
        }
      })
    })
    setTimeout(() => { if (!ready) socket.close(1008, 'handshake timeout') }, 5000)
  }

  private handleMessage (socket: WS, generation: number, raw: string): void {
    if (raw.length > 256 * 1024) { socket.close(1009, 'message too large'); return }
    let message: any
    try { message = JSON.parse(raw) } catch (error) { socket.close(1008, 'invalid message'); return }
    if (!message || message.protocol !== PROTOCOL || message.protocolVersion !== PROTOCOL_VERSION || message.generation !== generation) { socket.close(1008, 'stale generation'); return }
    const requestId = typeof message.requestId === 'string' ? message.requestId : ''
    if (!/^[A-Za-z0-9_-]{8,120}$/.test(requestId)) { socket.send(JSON.stringify({ type: 'error', requestId, generation, message: 'Invalid task request id.' })); return }
    if (message.type === 'cancel') {
      const active = this.active.get(requestId)
      if (active && active.socket === socket) active.controller.abort()
      return
    }
    if (message.type !== 'run' || this.active.has(requestId)) { socket.send(JSON.stringify({ type: 'error', requestId, generation, message: 'Task is invalid or already running.' })); return }
    const checked = safeTask(message.task)
    if (!checked.ok) { socket.send(JSON.stringify({ type: 'error', requestId, generation, message: checked.error })); return }
    const controller = new AbortController()
    this.active.set(requestId, { socket, controller })
    Promise.resolve().then(() => this.execute(checked.task as TronBoxHelperTask, {
      signal: controller.signal,
      report: (event) => {
        if (socket.readyState === WS.OPEN && !controller.signal.aborted) socket.send(JSON.stringify({ type: 'progress', requestId, generation, phase: String(event.phase || '').slice(0, 80), message: String(event.message || '').slice(0, 1000) }))
      }
    })).then((result) => {
      if (socket.readyState === WS.OPEN && !controller.signal.aborted) socket.send(JSON.stringify({ type: 'result', requestId, generation, taskId: requestId, result: result && typeof result === 'object' ? result : { ok: true, output: String(result || '') } }))
    }, () => {
      if (socket.readyState === WS.OPEN) socket.send(JSON.stringify({ type: 'error', requestId, generation, message: controller.signal.aborted ? 'TronBox helper task cancelled.' : 'TronBox helper task failed.' }))
    }).finally(() => this.active.delete(requestId))
  }

  close (): Promise<void> {
    for (const active of this.active.values()) active.controller.abort()
    this.active.clear()
    return new Promise((resolve) => {
      if (!this.server) { resolve(); return }
      this.wsServer.close()
      this.server.close(() => { this.server = null; resolve() })
    })
  }
}
