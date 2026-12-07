/*
 * Copyright 2026 [TronIDE]
 * Licensed under the Apache License, Version 2.0.
 */

import {
  AI_RISK_LEVEL,
  AI_TASK_STATUS,
  AI_TOOL_ERROR_CODE,
  createAITaskStep,
  createToolErrorResult,
  transitionTaskStatus
} from './aiTaskProtocol.js'

export const deriveAITaskStatusFromEvents = (events = [], fallbackStatus = AI_TASK_STATUS.SUCCEEDED, { requireToolStep = false, unresolvedChainWrite = false } = {}) => {
  if (unresolvedChainWrite) return AI_TASK_STATUS.UNCERTAIN
  const finished = (Array.isArray(events) ? events : []).filter((event) => event?.type === 'step.finished')
  if (!finished.length) return requireToolStep ? AI_TASK_STATUS.FAILED : fallbackStatus
  if (finished.some((event) => event.status === AI_TASK_STATUS.UNCERTAIN || event.result?.uncertainty || event.result?.code === AI_TOOL_ERROR_CODE.TX_UNKNOWN)) return AI_TASK_STATUS.UNCERTAIN
  if (finished.some((event) => event.status === AI_TASK_STATUS.FAILED || (event.result?.ok === false && ![AI_TOOL_ERROR_CODE.NOT_READY, AI_TOOL_ERROR_CODE.NETWORK_UNAVAILABLE, AI_TOOL_ERROR_CODE.WALLET_LOCKED, AI_TOOL_ERROR_CODE.USER_REJECTED].includes(event.result?.code)))) return AI_TASK_STATUS.FAILED
  if (finished.some((event, index) => event.status === AI_TASK_STATUS.WAITING_FOR_USER && !finished.slice(index + 1).some(later => later.status === AI_TASK_STATUS.SUCCEEDED && later.result?.ok === true && later.taskId === event.taskId && later.recoveredSteps?.includes(event.stepId)))) return AI_TASK_STATUS.WAITING_FOR_USER
  if (finished.some((event) => event.status === AI_TASK_STATUS.CANCELLED)) return AI_TASK_STATUS.CANCELLED
  return AI_TASK_STATUS.SUCCEEDED
}

export const hasUnresolvedChainWrite = (steps = []) => (Array.isArray(steps) ? steps : []).some((step) =>
  step?.riskLevel === AI_RISK_LEVEL.CHAIN_WRITE &&
  (step?.status === AI_TASK_STATUS.UNCERTAIN || step?.result?.code === AI_TOOL_ERROR_CODE.TX_UNKNOWN || Boolean(step?.result?.uncertainty))
)

export class AITaskRuntime {
  constructor ({ executeTool, onEvent, now = () => Date.now(), setTimer = setTimeout, clearTimer = clearTimeout, initialChainWriteUncertain = false }) {
    if (typeof executeTool !== 'function') throw new TypeError('executeTool must be a function')
    this.executeTool = executeTool
    this.onEvent = typeof onEvent === 'function' ? onEvent : () => {}
    this.now = now
    // Browser timer functions are Web-IDL methods in some engines. Storing one
    // directly and later invoking `this.setTimer(...)` changes its receiver and
    // can throw "Illegal invocation" after a side-effect tool has already
    // opened its approval modal. Keep the original functions in lexical scope
    // so both native and injected timers are always called as plain functions.
    this.setTimer = (...args) => setTimer(...args)
    this.clearTimer = (...args) => clearTimer(...args)
    // One uncertain chain write poisons the remainder of this task attempt. The
    // seed carries that latch across Continue/refresh so a new Runtime instance
    // cannot turn an unresolved transaction into a duplicate R3 submission.
    this.chainWriteUncertain = initialChainWriteUncertain === true
    this.waitingSteps = []
  }

  _emit (event) {
    try { this.onEvent(Object.freeze(event)) } catch (_) { /* UI/event consumers cannot break tool execution */ }
  }

  _transition (step, status, result) {
    const next = transitionTaskStatus(step, status, this.now())
    const completed = Object.freeze({
      ...next,
      ...(result ? { result } : {}),
      durationMs: Math.max(0, next.updatedAt - next.createdAt)
    })
    this._emit({
      type: status === AI_TASK_STATUS.RUNNING ? 'step.started' : 'step.finished',
      taskId: completed.taskId,
      stepId: completed.stepId,
      toolName: completed.toolName,
      status,
      at: completed.updatedAt,
      ...(completed.recoveredSteps ? { recoveredSteps: completed.recoveredSteps } : {}),
      ...(result ? { result } : {})
    })
    return completed
  }

  _timeoutResult (policy, toolName) {
    if (policy.riskLevel === AI_RISK_LEVEL.CHAIN_WRITE) {
      return createToolErrorResult({
        code: AI_TOOL_ERROR_CODE.TX_UNKNOWN,
        summary: `${toolName} timed out; a transaction may already have been broadcast.`,
        retryable: false,
        userAction: 'Query the transaction or contract state before deciding whether to try again.',
        uncertainty: 'The runtime cannot prove whether the chain write completed.'
      })
    }
    const hasSideEffect = policy.riskLevel !== AI_RISK_LEVEL.READ_ONLY
    return createToolErrorResult({
      code: AI_TOOL_ERROR_CODE.TIMEOUT,
      summary: `${toolName} timed out${hasSideEffect ? '; it may still have changed external state.' : '.'}`,
      retryable: policy.retryable === true && !hasSideEffect,
      userAction: hasSideEffect
        ? 'Inspect the target state before retrying.'
        : 'Retry the read-only step when the dependency is available.',
      ...(hasSideEffect ? { uncertainty: 'The timed-out side effect may have completed after the deadline.' } : {})
    })
  }

  async runStep (options) {
    let runAITaskStep
    const { signal } = options
    let removeAbort = () => {}
    const aborted = new Promise((resolve, reject) => {
      if (!signal) return
      const cancel = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
      if (signal.aborted) cancel()
      else {
        signal.addEventListener('abort', cancel, { once: true })
        removeAbort = () => signal.removeEventListener('abort', cancel)
      }
    })
    try { ({ runAITaskStep } = await Promise.race([import(/* webpackChunkName: "ai-tool-step" */ './aiTaskStep.js'), aborted])) } catch (_) {
      // A cold chunk failure happened before any executor, approval or timer.
      // Record it here: vendor loops can catch throws and later reply normally.
      const { taskId, stepId, toolName, policy } = options
      let step = createAITaskStep({ taskId, stepId, toolName, riskLevel: policy.riskLevel, now: this.now() })
      this._emit({ type: 'step.planned', taskId, stepId, toolName, status: step.status, riskLevel: step.riskLevel, sideEffect: step.sideEffect, at: step.createdAt })
      if (signal?.aborted) {
        this._transition(step, AI_TASK_STATUS.CANCELLED)
        throw Object.assign(new Error('aborted'), { name: 'AbortError' })
      }
      step = this._transition(step, AI_TASK_STATUS.RUNNING)
      const result = createToolErrorResult({ code: AI_TOOL_ERROR_CODE.INTERNAL_ERROR, summary: 'AI tool runtime could not be loaded. No tool was executed.', retryable: false, userAction: 'Reload the IDE, then explicitly retry the task.' })
      step = this._transition(step, AI_TASK_STATUS.FAILED, result)
      return Object.freeze({ step, result, timedOut: false })
    } finally { removeAbort() }
    return runAITaskStep.call(this, options)
  }
}
