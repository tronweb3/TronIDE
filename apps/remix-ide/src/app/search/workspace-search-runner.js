'use strict'

const { DEFAULT_LIMITS, runSearchJob } = require('./workspace-search')
const { uiError } = require('../../../../../libs/remix-ui/i18n/messages')
const WORKER_STARTUP_TIMEOUT_MS = 10000

function searchError (message, type, values) {
  const error = uiError(message, values)
  error.type = type
  if (type === 'aborted') error.name = 'AbortError'
  return error
}

// Only regex work needs isolation. Never fall back to executing an untrusted
// regex on the UI thread when Worker creation/load fails.
async function runWorkspaceSearch (files, options, { replacement, signal, workerFactory } = {}) {
  if (signal && signal.aborted) throw searchError('Search cancelled.', 'aborted')
  const job = { files, options, replacement }
  if (!options.useRegex) return runSearchJob(job)
  const budget = Math.max(1, Math.min(Number(options.limits && options.limits.maxDurationMs) || DEFAULT_LIMITS.maxDurationMs, DEFAULT_LIMITS.maxDurationMs))
  return new Promise((resolve, reject) => {
    let worker
    let timer
    let settled = false
    let started = false
    const finish = (error, result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (signal) signal.removeEventListener('abort', abort)
      if (worker) {
        worker.onmessage = null
        worker.onerror = null
        worker.terminate()
      }
      if (error) reject(error)
      else resolve(result)
    }
    const abort = () => finish(searchError('Search cancelled.', 'aborted'))
    try {
      worker = workerFactory ? workerFactory() : require('./workspace-search-worker-factory').createWorkspaceSearchWorker()
      worker.onmessage = ({ data }) => {
        if (settled || !data) return
        if (data.type === 'ready') {
          if (started) return
          started = true
          clearTimeout(timer)
          // Network/Worker initialization has its own deadline. The regex CPU
          // budget starts only after the worker can actually receive the job.
          timer = setTimeout(() => finish(searchError('Regular expression search exceeded {budget}ms. Narrow the expression or search fewer files.', 'timeout', { budget })), budget)
          try { worker.postMessage(job) } catch (error) { finish(searchError('Regular expression search could not start. Retry or turn off Regular Expression.', 'worker')) }
          return
        }
        if (!started) return
        if (data.error) finish(Object.assign(new Error(data.error), { type: 'worker' }))
        else finish(null, data.result)
      }
      worker.onerror = () => finish(searchError('Regular expression search could not start. Retry or turn off Regular Expression.', 'worker'))
      if (signal) signal.addEventListener('abort', abort, { once: true })
      timer = setTimeout(() => finish(searchError('Regular expression search could not load its worker within 10 seconds. Check your connection and retry, or turn off Regular Expression.', 'worker-startup')), WORKER_STARTUP_TIMEOUT_MS)
      if (signal && signal.aborted) abort()
    } catch (error) {
      finish(searchError('Regular expression search is unavailable. Retry or turn off Regular Expression.', 'worker'))
    }
  })
}

module.exports = { runWorkspaceSearch }
