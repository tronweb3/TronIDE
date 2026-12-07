/* Copyright 2026 [TronIDE]. Licensed under the Apache License, Version 2.0. */

import { normalizeTronFullNodeEndpoint } from './tron-fullnode-endpoint.js'

// The browser never evaluates a TronBox config/migration or concatenates a
// shell command. This module is the narrow contract between the IDE and a
// trusted local helper: callers validate a task first, then provide a fixed
// executor implementation (for example, the authenticated loopback helper).

export const TRONBOX_TASK_TYPES = Object.freeze(['compile', 'test', 'deploy'])
export const FULLNODE_WIZARD_STEPS = Object.freeze(['endpoint', 'identity', 'health', 'ready'])
export const TRONBOX_TASK_SCHEMA_VERSION = 1
export const TRONBOX_TASK_TIMEOUT_MS = 10 * 60 * 1000
export const TRONBOX_OUTPUT_LIMIT = 128 * 1024

const SAFE_RELATIVE_PATH = /^(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+$/
const SHELL_META = /[;&|`$<>\n\r]/
const SECRET = /(private[_ -]?key|mnemonic|seed(?: phrase)?|api[_ -]?key|authorization|bearer)\s*[:=]\s*[^\s,;}'\"]+/ig

// eslint-disable-next-line no-control-regex -- Strip control characters from task arguments and diagnostic text.
const bounded = (value, max = 256) => String(value == null ? '' : value).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max)
const normalizedEndpoint = (value) => normalizeTronFullNodeEndpoint(value) || ''
const safePath = (value) => {
  const raw = bounded(value, 300)
  // Absolute paths (including Windows drive/UNC paths) are never accepted;
  // the trusted helper resolves the remaining path beneath its workspace.
  if (!raw || raw.startsWith('/') || /^[A-Za-z]:[\\/]/.test(raw) || raw.startsWith('\\\\')) return null
  const path = raw.replace(/\\/g, '/')
  if (path === '.') return '.'
  return SAFE_RELATIVE_PATH.test(path) && !path.split('/').some((segment) => segment === '.' || segment === '..') ? path : null
}

export const redactTronBoxOutput = (value, max = TRONBOX_OUTPUT_LIMIT) => {
  const text = String(value == null ? '' : value)
    // Cover both shell-style assignments and JSON-ish output while keeping
    // the key name (useful for diagnosis) and discarding the value.
    .replace(SECRET, '$1=[redacted]')
    .replace(/(["']?)(private[_ -]?key|api[_ -]?key|authorization|bearer|mnemonic|seed(?: phrase)?|secret)\1\s*:\s*(["']?)([^\s,"'}\]]+)\3/ig, '$1$2$1: [redacted]')
  return text.length > max ? `${text.slice(0, max)}\n… output truncated …` : text
}

export const validateTronBoxTask = (task = {}) => {
  const errors = []
  if (!task || typeof task !== 'object' || Array.isArray(task)) return { ok: false, errors: ['Task must be an object.'] }
  const type = bounded(task.type, 32).toLowerCase()
  if (!TRONBOX_TASK_TYPES.includes(type)) errors.push(`type must be one of: ${TRONBOX_TASK_TYPES.join(', ')}.`)
  const projectPath = safePath(task.projectPath || task.project || '.')
  if (task.projectPath || task.project) {
    if (!projectPath) errors.push('projectPath must be a safe workspace-relative path.')
  }
  const network = task.network == null ? null : bounded(task.network, 32).toLowerCase()
  if (network && !['mainnet', 'nile', 'shasta', 'development'].includes(network)) errors.push('network must be mainnet, nile, shasta, or development.')
  const args = task.args == null ? [] : task.args
  if (!Array.isArray(args) || args.length > 16) errors.push('args must be an array of at most 16 fixed arguments.')
  if (Array.isArray(args)) args.forEach((arg, index) => { if (typeof arg !== 'string' || arg.length > 256 || SHELL_META.test(arg)) errors.push(`args[${index}] contains shell syntax or is too long.`) })
  if (type === 'deploy' && !network) errors.push('deploy tasks require an explicit network.')
  if (type === 'deploy' && task.approved !== true) errors.push('deploy tasks require an explicit user approval marker.')
  if (task.token || task.privateKey || task.apiKey || task.env) errors.push('credentials and environment overrides are not accepted by the browser task contract.')
  return {
    ok: errors.length === 0,
    errors,
    task: errors.length ? null : Object.freeze({
      schemaVersion: TRONBOX_TASK_SCHEMA_VERSION,
      type,
      projectPath: projectPath || '.',
      network,
      args: args.slice(),
      approved: type === 'deploy'
    })
  }
}

const abortError = (message = 'TronBox task cancelled.') => Object.assign(new Error(message), { name: 'AbortError', code: 'TRONBOX_CANCELLED' })

export class TronBoxTaskRunner {
  constructor ({ execute, now = () => Date.now(), timeoutMs = TRONBOX_TASK_TIMEOUT_MS, onEvent } = {}) {
    if (typeof execute !== 'function') throw new TypeError('execute must be a function supplied by a trusted local helper.')
    this.execute = execute
    this.now = now
    this.timeoutMs = Math.max(1000, Math.min(Number(timeoutMs) || TRONBOX_TASK_TIMEOUT_MS, TRONBOX_TASK_TIMEOUT_MS))
    this.onEvent = typeof onEvent === 'function' ? onEvent : () => {}
    this.active = null
  }

  _emit (event) {
    try { this.onEvent(Object.freeze({ at: this.now(), ...event })) } catch (_) {}
  }

  cancel () {
    if (!this.active) return { ok: false, message: 'No TronBox task is running.' }
    this.active.controller.abort()
    return { ok: true, taskId: this.active.taskId }
  }

  async run (rawTask, { signal } = {}) {
    const checked = validateTronBoxTask(rawTask)
    if (!checked.ok) return { ok: false, code: 'TRONBOX_INVALID_TASK', errors: checked.errors }
    if (this.active) return { ok: false, code: 'TRONBOX_BUSY', message: 'Another TronBox task is already running.' }
    const task = checked.task
    const taskId = `${this.now()}-${Math.random().toString(36).slice(2, 10)}`
    const controller = new AbortController()
    const forwardAbort = () => controller.abort()
    if (signal) signal.addEventListener('abort', forwardAbort, { once: true })
    this.active = { taskId, controller }
    this._emit({ taskId, type: 'started', task })
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    try {
      if (controller.signal.aborted) throw abortError()
      const executePromise = Promise.resolve().then(() => this.execute(task, {
        signal: controller.signal,
        report: (event) => this._emit({ taskId, type: 'progress', ...event }),
        // Native helpers receive no shell string; they get the already
        // validated task object and must map `type` to a fixed command.
        command: task.type
      }))
      let rejectAbort
      const aborted = new Promise((resolve, reject) => { rejectAbort = reject })
      const onControllerAbort = () => rejectAbort(abortError())
      controller.signal.addEventListener('abort', onControllerAbort, { once: true })
      let result
      try {
        result = await Promise.race([executePromise, aborted])
      } finally {
        controller.signal.removeEventListener('abort', onControllerAbort)
      }
      if (controller.signal.aborted) throw abortError()
      const output = redactTronBoxOutput(result?.output || result?.stdout || '')
      const errors = redactTronBoxOutput(result?.error || result?.stderr || '')
      const exitCode = Number.isSafeInteger(result?.exitCode) ? result.exitCode : (result?.ok === false ? 1 : 0)
      const ok = result?.ok !== false && exitCode === 0
      const response = { ok, code: ok ? 'TRONBOX_OK' : 'TRONBOX_FAILED', taskId, type: task.type, network: task.network, projectPath: task.projectPath, exitCode, output, errors, artifactPaths: Array.isArray(result?.artifactPaths) ? result.artifactPaths.map(safePath).filter(Boolean).slice(0, 128) : [] }
      this._emit({ taskId, type: 'finished', ok, exitCode })
      return response
    } catch (error) {
      const cancelled = error?.name === 'AbortError' || controller.signal.aborted
      const response = { ok: false, code: cancelled ? 'TRONBOX_CANCELLED' : 'TRONBOX_FAILED', taskId, type: task.type, projectPath: task.projectPath, message: redactTronBoxOutput(error?.message || error, 1000), userAction: cancelled ? 'The local task was stopped; inspect the workspace and chain before retrying a deploy.' : 'Inspect the redacted output and fix the project before retrying.' }
      this._emit({ taskId, type: 'finished', ok: false, cancelled })
      return response
    } finally {
      clearTimeout(timer)
      if (signal) signal.removeEventListener('abort', forwardAbort)
      this.active = null
    }
  }
}

export const createTronBoxTaskRunner = (options) => new TronBoxTaskRunner(options)

export const createFullNodeWizardState = ({ endpoint = '', network = null } = {}) => ({
  step: 'endpoint',
  endpoint: normalizedEndpoint(endpoint),
  network: bounded(network, 32) || null,
  status: 'idle',
  message: 'Enter a FullNode endpoint and run a read-only diagnostic.',
  identity: null,
  health: null,
  destination: 'read-only-node-diagnostic',
  generation: 0
})

export const advanceFullNodeWizard = (state = {}, patch = {}) => {
  const current = { ...createFullNodeWizardState(), ...(state || {}) }
  current.endpoint = normalizedEndpoint(current.endpoint)
  const next = { ...current, ...patch, generation: (Number(current.generation) || 0) + 1, destination: 'read-only-node-diagnostic' }
  if (Object.prototype.hasOwnProperty.call(patch, 'endpoint')) next.endpoint = normalizedEndpoint(patch.endpoint)
  if (patch.identity) next.step = 'identity'
  if (patch.health) next.step = patch.health.ok === true ? 'ready' : 'health'
  return next
}

export const diagnoseFullNode = async ({ tronWeb, timeoutMs = 8000, signal } = {}) => {
  if (!tronWeb?.fullNode && !tronWeb?.trx) return { ok: false, code: 'FULLNODE_UNAVAILABLE', message: 'No FullNode provider is active.' }
  const controller = new AbortController()
  const onAbort = () => controller.abort()
  signal?.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => controller.abort(), Math.max(250, Math.min(Number(timeoutMs) || 8000, 30000)))
  try {
    const call = (name, fallback) => typeof tronWeb?.trx?.[name] === 'function' ? tronWeb.trx[name]() : typeof tronWeb?.fullNode?.request === 'function' ? tronWeb.fullNode.request(fallback, {}, 'post') : null
    const abortPromise = new Promise((resolve, reject) => { controller.signal.addEventListener('abort', () => reject(abortError('FullNode diagnostics timed out.')), { once: true }) })
    const request = Promise.all([Promise.resolve(call('getNodeInfo', 'wallet/getnodeinfo')), Promise.resolve(call('getChainParameters', 'wallet/getchainparameters'))])
    const [nodeInfo, chainParameters] = await Promise.race([request, abortPromise])
    // `wallet/getnodeinfo` returns version fields under `configNodeInfo` and
    // `machineInfo` on java-tron.  A few wrappers flatten those fields, so
    // accept both shapes while keeping the response to an allowlisted,
    // bounded identity snapshot.  Without this normalization a healthy live
    // node was shown as "identity unavailable" in the wizard.
    const info = nodeInfo && typeof nodeInfo === 'object' ? nodeInfo : {}
    const config = info.configNodeInfo && typeof info.configNodeInfo === 'object' ? info.configNodeInfo : {}
    const machine = info.machineInfo && typeof info.machineInfo === 'object' ? info.machineInfo : {}
    const nodeIdentity = {
      codeVersion: bounded(config.codeVersion || info.codeVersion, 80),
      p2pVersion: bounded(config.p2pVersion || info.p2pVersion, 80),
      javaVersion: bounded(machine.javaVersion || info.javaVersion, 80),
      block: bounded(info.block, 120),
      solidityBlock: bounded(info.solidityBlock, 120)
    }
    return { ok: true, endpoint: normalizeTronFullNodeEndpoint(tronWeb.fullNode?.host || tronWeb.fullNode?.url), nodeInfo: nodeIdentity, chainParameterCount: Array.isArray(chainParameters) ? chainParameters.length : Number(chainParameters?.chainParameter?.length) || 0 }
  } catch (error) {
    return { ok: false, code: controller.signal.aborted ? 'FULLNODE_TIMEOUT' : 'FULLNODE_ERROR', message: controller.signal.aborted ? 'FullNode diagnostics timed out.' : 'FullNode diagnostics failed without exposing remote details.' }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}
