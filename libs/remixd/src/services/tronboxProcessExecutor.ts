/*
 * Copyright 2026 [TronIDE]
 * Licensed under the Apache License, Version 2.0.
 */

import { spawn, ChildProcess } from 'child_process'
import * as fs from 'fs'
import * as path from 'path'

const MAX_OUTPUT_BYTES = 128 * 1024
const MAX_TIMEOUT_MS = 10 * 60 * 1000
const SAFE_RELATIVE_PATH = /^(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+$/
const ALLOWED_ARGS = new Set(['--compile-all', '--reset', '--skip-migrations'])
const SUPPORTED_NETWORKS = new Set(['mainnet', 'nile', 'shasta', 'development'])
const SECRET_ENV = /(?:PRIVATE|SECRET|MNEMONIC|SEED|TOKEN|PASSWORD|API[_-]?KEY|AUTHORIZATION)/i

type Task = {
  type: 'compile' | 'test' | 'deploy'
  projectPath: string
  network: string | null
  args: string[]
}

type ExecutorOptions = {
  projectRoot: string
  tronboxBinary: string
  timeoutMs?: number
  maxOutputBytes?: number
  spawnImpl?: typeof spawn
}

type ExecuteContext = {
  signal: any
  report?: (event: { phase: string, message?: string }) => void
}

function bounded (value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max)}\n… output truncated …` : value
}

function safeRelative (value: string): boolean {
  return value === '.' || (SAFE_RELATIVE_PATH.test(value) && !value.split('/').some((part) => part === '.' || part === '..'))
}

async function realpathWithin (root: string, relative: string): Promise<string> {
  if (!safeRelative(relative)) throw new Error('TronBox project path must stay within the selected project root.')
  const rootReal = await fs.promises.realpath(root)
  const target = await fs.promises.realpath(path.resolve(rootReal, relative))
  if (target !== rootReal && !target.startsWith(rootReal + path.sep)) throw new Error('TronBox project path escapes the selected project root.')
  return target
}

function cleanEnvironment (root: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH || '', HOME: root, TMPDIR: process.env.TMPDIR || '/tmp' }
  // A helper must not forward wallet/API credentials from the IDE process.
  for (const [key, value] of Object.entries(process.env)) {
    if (!SECRET_ENV.test(key) && (key === 'LANG' || key === 'LC_ALL')) env[key] = value
  }
  return env
}

export function createTronBoxProcessExecutor (options: ExecutorOptions) {
  if (!options || typeof options.projectRoot !== 'string' || !path.isAbsolute(options.projectRoot)) throw new Error('A real absolute TronBox project root is required.')
  if (typeof options.tronboxBinary !== 'string' || !path.isAbsolute(options.tronboxBinary)) throw new Error('A pinned absolute TronBox binary is required.')
  const timeoutMs = Math.max(1000, Math.min(Number(options.timeoutMs) || 10 * 60 * 1000, MAX_TIMEOUT_MS))
  const maxOutputBytes = Math.max(4096, Math.min(Number(options.maxOutputBytes) || MAX_OUTPUT_BYTES, MAX_OUTPUT_BYTES))
  const spawnProcess = options.spawnImpl || spawn

  return async function execute (task: Task, context: ExecuteContext): Promise<any> {
    if (!task || !['compile', 'test', 'deploy'].includes(task.type)) throw new Error('Unsupported TronBox task type.')
    if (!safeRelative(task.projectPath || '.')) throw new Error('Unsafe TronBox project path.')
    if (!Array.isArray(task.args) || task.args.some((arg) => !ALLOWED_ARGS.has(arg))) throw new Error('TronBox task arguments are not approved.')
    if (task.type === 'deploy' && !SUPPORTED_NETWORKS.has(task.network || '')) throw new Error('Deploy requires an explicit supported network.')
    if (task.type !== 'deploy' && task.network) throw new Error('Compile and test tasks must not carry a network.')
    const cwd = await realpathWithin(options.projectRoot, task.projectPath || '.')
    const binary = await fs.promises.realpath(options.tronboxBinary)
    const rootReal = await fs.promises.realpath(options.projectRoot)
    if (binary === rootReal || binary.startsWith(rootReal + path.sep)) throw new Error('TronBox binary must not be supplied from inside the project root.')
    const argv: string[] = [task.type]
    if (task.type === 'deploy') argv.push('--network', task.network as string)
    argv.push(...task.args)
    context.report?.({ phase: 'spawn', message: `Running fixed TronBox ${task.type} command.` })
    return new Promise((resolve, reject) => {
      let child: ChildProcess
      try {
        child = spawnProcess(binary, argv, { cwd, shell: false, windowsHide: true, env: cleanEnvironment(rootReal) })
      } catch (error) { reject(error); return }
      let stdout = ''
      let stderr = ''
      let timedOut = false
      let finished = false
      let forceKillTimer: ReturnType<typeof setTimeout> | null = null
      const append = (current: string, chunk: any) => bounded(current + String(chunk || ''), maxOutputBytes)
      const clearForceKillTimer = () => {
        if (forceKillTimer) {
          clearTimeout(forceKillTimer)
          forceKillTimer = null
        }
      }
      const finish = (error?: Error) => {
        if (finished) return
        finished = true
        clearTimeout(timer)
        context.signal?.removeEventListener?.('abort', onAbort)
        if (error) { reject(error); return }
        const code = child.exitCode == null ? (timedOut ? 124 : 1) : child.exitCode
        resolve({ ok: code === 0 && !timedOut, exitCode: code, output: stdout, errors: stderr })
      }
      const kill = () => {
        try { child.kill('SIGTERM') } catch (error) {}
        // `finish` rejects immediately for cancellation/timeouts, so do not
        // use `finished` as the escalation guard. A child can ignore SIGTERM;
        // keep the escalation timer alive until the process emits `close`.
        if (!forceKillTimer) {
          forceKillTimer = setTimeout(() => {
            forceKillTimer = null
            if (child.exitCode == null) {
              try { child.kill('SIGKILL') } catch (error) {}
            }
          }, 2000)
        }
      }
      const onAbort = () => { if (finished) return; kill(); finish(Object.assign(new Error('TronBox process cancelled.'), { name: 'AbortError', code: 'TRONBOX_CANCELLED' })) }
      const timer = setTimeout(() => { timedOut = true; kill(); finish(new Error('TronBox process timed out.')) }, timeoutMs)
      child.stdout?.on('data', (chunk) => { stdout = append(stdout, chunk); context.report?.({ phase: 'stdout', message: String(chunk).slice(0, 1000) }) })
      child.stderr?.on('data', (chunk) => { stderr = append(stderr, chunk); context.report?.({ phase: 'stderr', message: String(chunk).slice(0, 1000) }) })
      child.once('error', (error) => finish(error))
      child.once('close', () => { clearForceKillTimer(); finish() })
      if (context.signal?.aborted) onAbort()
      else context.signal?.addEventListener?.('abort', onAbort, { once: true })
    })
  }
}
