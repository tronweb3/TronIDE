'use strict'

// The engine starts a method timer before its permission prompt. Suspend that
// execution budget while a human reviews the request, on BOTH the target and
// the nested manager call. Approval still has a bounded lifetime and a late
// response can never execute after cancellation or under a different caller.
const APPROVAL_TIMEOUT_MS = 5 * 60 * 1000
const waiting = new WeakMap()

async function withPermissionBudget (plugin, action, approvalTimeout = APPROVAL_TIMEOUT_MS) {
  const request = plugin.currentRequest
  const item = request && Array.isArray(plugin.queue) && plugin.queue.find(q => q.request === request && q.running && !q.finished && !q.canceled && !q.timedout)
  if (!item) return action()
  let state = waiting.get(item)
  if (!state) {
    const expire = (kind) => {
      if (item.finished || item.canceled || item.timedout) return
      item.timedout = true
      item.reject(`[TIMEOUT] ${kind} for call ${item.method} from ${item.request.from}`)
      item.letContinue()
    }
    clearTimeout(item.timer)
    state = { depth: 0, expire }
    waiting.set(item, state)
    item.timer = setTimeout(() => expire('Permission approval expired'), approvalTimeout)
  }
  state.depth++
  try {
    const result = await action()
    if (item.canceled || item.timedout || plugin.currentRequest !== request) throw new Error(`Permission request expired ${item.method}`)
    return result
  } finally {
    if (--state.depth === 0) {
      waiting.delete(item)
      clearTimeout(item.timer)
      if (!item.finished && !item.canceled && !item.timedout && plugin.currentRequest === request) {
        item.timer = setTimeout(() => state.expire('Execution timed out'), item.options.queueTimeout || 10000)
      }
    }
  }
}

module.exports = { withPermissionBudget, APPROVAL_TIMEOUT_MS }
