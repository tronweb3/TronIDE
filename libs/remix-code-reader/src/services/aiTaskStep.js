/* Copyright 2026 [TronIDE]. Licensed under the Apache License, Version 2.0. */
// Loaded only when a tool is requested; AI settings and ordinary chat do not
// need the execution/approval timeout machinery. The caller retains all state.
import { AI_RISK_LEVEL, AI_TASK_STATUS, AI_TOOL_ERROR_CODE, createAITaskStep, createToolErrorResult, normalizeToolResult } from './aiTaskProtocol.js'

const makeAbortError = () => {
  const error = new Error('aborted')
  error.name = 'AbortError'
  return error
}

const safeErrorSummary = (error) => {
  if (!error) return 'Unknown tool error'
  if (typeof error === 'string') return error
  return error.message || String(error)
}

// Private, per-attempt correlation only: never publish tool arguments in events.
// Unsupported inputs fail conservatively instead of colliding after JSON coercion.
const recoveryInput = (value) => {
  if (value === null || ['string', 'boolean'].includes(typeof value) || Number.isFinite(value)) return value
  if (Array.isArray(value)) return Array.from(value, recoveryInput)
  if (value && [Object.prototype, null].includes(Object.getPrototypeOf(value))) return Object.fromEntries(Object.keys(value).sort().map(key => [key, recoveryInput(value[key])]))
  throw new TypeError('Non-JSON recovery input')
}

export async function runAITaskStep ({ taskId, stepId, toolName, input = {}, policy, expectedNetwork = null, signal }) {
  if (!policy || !policy.riskLevel) throw new TypeError(`A policy is required for ${toolName}`)
  let step = createAITaskStep({
    taskId,
    stepId,
    toolName,
    riskLevel: policy.riskLevel,
    inputSummary: input && input.path ? String(input.path) : '',
    now: this.now()
  })
  let recoveryKey
  try { recoveryKey = JSON.stringify(recoveryInput([taskId, toolName, expectedNetwork, input])) } catch (_) { /* no recovery for non-JSON inputs */ }
  // Snapshot before execution: an older concurrent call cannot resolve a wait
  // which only finished after that call began. Every retry still runs approval.
  const recovering = this.waitingSteps.filter(wait => recoveryKey && wait.key === recoveryKey)
  this._emit({
    type: 'step.planned',
    taskId: step.taskId,
    stepId: step.stepId,
    toolName: step.toolName,
    status: step.status,
    riskLevel: step.riskLevel,
    sideEffect: step.sideEffect,
    at: step.createdAt
  })

  if (signal?.aborted) {
    step = this._transition(step, AI_TASK_STATUS.CANCELLED)
    throw makeAbortError()
  }

  step = this._transition(step, AI_TASK_STATUS.RUNNING)
  if (policy.riskLevel === AI_RISK_LEVEL.CHAIN_WRITE && this.chainWriteUncertain) {
    const result = createToolErrorResult({
      code: AI_TOOL_ERROR_CODE.TX_UNKNOWN,
      summary: `${toolName} was blocked before approval because an earlier chain write in this task is still uncertain.`,
      retryable: false,
      userAction: 'Resolve the original wallet or transaction state first. Start a new task only after reviewing the chain evidence and approving a new attempt.',
      uncertainty: 'No additional chain write was started.'
    })
    step = this._transition(step, AI_TASK_STATUS.UNCERTAIN, result)
    return Object.freeze({ step, result, timedOut: false, blocked: true })
  }
  const executionController = new AbortController()
  let awaitingApproval = false
  let approvalGranted = false
  let cancelledBeforeApproval = false
  const forwardAbort = () => {
    cancelledBeforeApproval = awaitingApproval && !approvalGranted
    executionController.abort()
  }
  if (signal) signal.addEventListener('abort', forwardAbort, { once: true })
  let timedOut = false
  let timer
  let settled = false
  let remainingMs = policy.timeoutMs
  let timerStartedAt = this.now()
  let resolveTimeout
  const timeout = new Promise((resolve) => { resolveTimeout = resolve })
  const startTimer = () => {
    timerStartedAt = this.now()
    timer = this.setTimer(() => resolveTimeout({ type: 'timeout' }), remainingMs)
  }
  // Human review is not tool execution. Keep the execution deadline, but
  // pause it while the complete payload is awaiting explicit approval.
  const pauseForApproval = () => {
    if (settled || awaitingApproval) return () => {}
    awaitingApproval = true
    remainingMs = Math.max(0, remainingMs - Math.max(0, this.now() - timerStartedAt))
    this.clearTimer(timer)
    let resumed = false
    return (approved) => {
      if (resumed) return
      resumed = true
      awaitingApproval = false
      approvalGranted ||= approved === true
      if (!settled && !executionController.signal.aborted) startTimer()
    }
  }
  startTimer()
  const execution = Promise.resolve()
    .then(() => this.executeTool(toolName, input, { signal: executionController.signal, policy, taskId, stepId, expectedNetwork, pauseForApproval }))
    .then((result) => ({ type: 'result', result }))
    .catch((error) => ({ type: 'error', error }))

  let removeAbortListener = () => {}
  const aborted = new Promise((resolve) => {
    if (!signal) return
    const onAbort = () => resolve({ type: 'aborted' })
    signal.addEventListener('abort', onAbort, { once: true })
    removeAbortListener = () => signal.removeEventListener('abort', onAbort)
  })

  const outcome = await Promise.race([execution, timeout, aborted])
  settled = true
  this.clearTimer(timer)
  removeAbortListener()
  if (signal) signal.removeEventListener('abort', forwardAbort)

  if (outcome.type === 'timeout') {
    timedOut = true
    executionController.abort()
    const result = this._timeoutResult(policy, toolName)
    const status = policy.riskLevel === AI_RISK_LEVEL.READ_ONLY ? AI_TASK_STATUS.FAILED : AI_TASK_STATUS.UNCERTAIN
    if (policy.riskLevel === AI_RISK_LEVEL.CHAIN_WRITE) this.chainWriteUncertain = true
    step = this._transition(step, status, result)
    execution.then((late) => {
      let lateEvent
      if (late.type === 'result') {
        try { lateEvent = { result: normalizeToolResult(late.result) } } catch (error) { lateEvent = { error: safeErrorSummary(error) } }
      } else {
        lateEvent = { error: safeErrorSummary(late.error) }
      }
      this._emit({
        type: 'step.late_result',
        taskId,
        stepId,
        toolName,
        at: this.now(),
        outcome: late.type,
        ...lateEvent
      })
    }).catch(() => {})
    return Object.freeze({ step, result, timedOut })
  }

  if (outcome.type === 'aborted') {
    const status = policy.riskLevel === AI_RISK_LEVEL.READ_ONLY || cancelledBeforeApproval ? AI_TASK_STATUS.CANCELLED : AI_TASK_STATUS.UNCERTAIN
    if (policy.riskLevel === AI_RISK_LEVEL.CHAIN_WRITE && status === AI_TASK_STATUS.UNCERTAIN) this.chainWriteUncertain = true
    step = this._transition(step, status)
    throw makeAbortError()
  }

  if (outcome.type === 'error') {
    if (outcome.error?.name === 'AbortError' || signal?.aborted) {
      const status = policy.riskLevel === AI_RISK_LEVEL.READ_ONLY || cancelledBeforeApproval ? AI_TASK_STATUS.CANCELLED : AI_TASK_STATUS.UNCERTAIN
      if (policy.riskLevel === AI_RISK_LEVEL.CHAIN_WRITE && status === AI_TASK_STATUS.UNCERTAIN) this.chainWriteUncertain = true
      step = this._transition(step, status)
      throw makeAbortError()
    }
    const hasSideEffect = policy.riskLevel !== AI_RISK_LEVEL.READ_ONLY
    const errorCode = policy.riskLevel === AI_RISK_LEVEL.CHAIN_WRITE
      ? AI_TOOL_ERROR_CODE.TX_UNKNOWN
      : AI_TOOL_ERROR_CODE.INTERNAL_ERROR
    const result = createToolErrorResult({
      code: errorCode,
      summary: `Tool failed: ${safeErrorSummary(outcome.error)}`,
      retryable: !hasSideEffect && policy.retryable === true,
      userAction: hasSideEffect
        ? 'Inspect the target state before deciding whether to retry.'
        : 'Review the error and current IDE state before retrying.',
      ...(hasSideEffect ? { uncertainty: 'The runtime cannot prove that the side effect did not occur.' } : {})
    })
    if (policy.riskLevel === AI_RISK_LEVEL.CHAIN_WRITE) this.chainWriteUncertain = true
    step = this._transition(step, hasSideEffect ? AI_TASK_STATUS.UNCERTAIN : AI_TASK_STATUS.FAILED, result)
    return Object.freeze({ step, result, timedOut })
  }

  let result
  try {
    result = normalizeToolResult(outcome.result)
  } catch (error) {
    const hasSideEffect = policy.riskLevel !== AI_RISK_LEVEL.READ_ONLY
    result = createToolErrorResult({
      code: AI_TOOL_ERROR_CODE.INTERNAL_ERROR,
      summary: `Tool returned a non-canonical result: ${safeErrorSummary(error)}`,
      retryable: false,
      userAction: hasSideEffect
        ? 'Inspect the target state before deciding whether to retry.'
        : 'Retry only after the tool executor returns structured success or failure evidence.',
      ...(hasSideEffect ? { uncertainty: 'The runtime cannot infer whether an unstructured side effect completed.' } : {})
    })
    if (policy.riskLevel === AI_RISK_LEVEL.CHAIN_WRITE) this.chainWriteUncertain = true
    step = this._transition(step, hasSideEffect ? AI_TASK_STATUS.UNCERTAIN : AI_TASK_STATUS.FAILED, result)
    return Object.freeze({ step, result, timedOut })
  }
  const waitingCodes = new Set([
    AI_TOOL_ERROR_CODE.NOT_READY,
    AI_TOOL_ERROR_CODE.NETWORK_UNAVAILABLE,
    AI_TOOL_ERROR_CODE.WALLET_LOCKED
  ])
  const status = result.ok
    ? AI_TASK_STATUS.SUCCEEDED
    : (result.code === AI_TOOL_ERROR_CODE.TX_UNKNOWN || result.uncertainty
      ? AI_TASK_STATUS.UNCERTAIN
      : (result.code === AI_TOOL_ERROR_CODE.USER_REJECTED
        ? AI_TASK_STATUS.CANCELLED
        : (waitingCodes.has(result.code) ? AI_TASK_STATUS.WAITING_FOR_USER : AI_TASK_STATUS.FAILED)))
  if (policy.riskLevel === AI_RISK_LEVEL.CHAIN_WRITE && status === AI_TASK_STATUS.UNCERTAIN) this.chainWriteUncertain = true
  if (status === AI_TASK_STATUS.WAITING_FOR_USER && recoveryKey) this.waitingSteps.push({ key: recoveryKey, stepId })
  if (status === AI_TASK_STATUS.SUCCEEDED && recovering.length) {
    step = { ...step, recoveredSteps: Object.freeze(recovering.map(wait => wait.stepId)) }
    this.waitingSteps = this.waitingSteps.filter(wait => !recovering.includes(wait))
  }
  step = this._transition(step, status, result)
  return Object.freeze({ step, result, timedOut })
}
