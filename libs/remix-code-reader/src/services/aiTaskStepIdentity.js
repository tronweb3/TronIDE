/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */

// Event retention is bounded; durable steps are not. Count neither events nor
// steps: old records may contain gaps or non-numeric IDs. Keep decimal identity
// exact even beyond Number.MAX_SAFE_INTEGER, without persisting a BigInt.
export function createAITaskStepIdAllocator (taskId, pendingTask, events) {
  const prefix = `${taskId}-step-`
  let highest = 0n
  const include = value => {
    if (typeof value !== 'string' || !/^\d+$/.test(value) || value.length > 500) return
    const number = BigInt(value)
    if (number > highest) highest = number
  }
  include(pendingTask?.stepIdHighWater)
  for (const item of [...(Array.isArray(pendingTask?.steps) ? pendingTask.steps : []), ...(Array.isArray(events) ? events : [])]) {
    if (typeof item?.stepId === 'string' && item.stepId.startsWith(prefix)) include(item.stepId.slice(prefix.length))
  }
  const next = () => {
    const id = prefix + (highest + 1n).toString()
    // Storage clips step IDs at 500. Never create two IDs that clip together.
    if (typeof taskId !== 'string' || !taskId || id.length > 500) throw new Error('Task step identity limit reached; no tool was executed.')
    highest++
    return id
  }
  next.highWater = () => highest.toString()
  return next
}
