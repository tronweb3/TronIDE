/* Copyright © 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import React from 'react'
import Modal from 'antd/lib/modal'
import { I18nText } from '../../../../remix-ui/i18n/react'
import { registerMessages, uiMessage } from '../../../../remix-ui/i18n/runtime'
import { joinUiMessages } from '../../../../remix-ui/i18n/messages'
import { AI_TASK_STATUS } from '../../services/aiTaskProtocol'
import { formatAIPreflightMessage } from '../../../../../apps/remix-ide/src/app/udapp/ai-preflight-copy'
import cn from '../../locales/approvals/zh-CN.json'
import tw from '../../locales/approvals/zh-TW.json'

// Load both catalogs with the approval surface, not with chat or a language
// switch. No action may proceed if this feature fails to load.
registerMessages({ 'zh-CN': cn, 'zh-TW': tw })
const KEY_HANDOFF_MS = 500

function openAIApproval ({ title, riskLevel, approvalBody, approvalDigest, integrityLabel, okText, cancelText, ...options }) {
  return Modal.confirm({
    title: <I18nText message={riskLevel ? uiMessage('[{risk}] {title}', { risk: riskLevel, title }) : title} />,
    content: approvalBody ? (
    // Never clip an approval while applying the full payload: a hostile
    // tail could otherwise be hidden below an innocent prefix. The body
    // is fully rendered in a bounded, scrollable review surface; callers
    // reject oversized file changes before opening this modal.
      <><pre data-id="ai-tool-approval-body" data-approval-sha256={approvalDigest || undefined} style={{ maxHeight: 360, overflow: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontSize: 12 }}><I18nText message={approvalBody} /></pre>{integrityLabel ? <details><summary><I18nText message={'Verification details'} /></summary><small><I18nText message={integrityLabel} /></small></details> : null}</>
    ) : undefined,
    okText: <I18nText message={okText} />,
    cancelText: <I18nText message={cancelText} />,
    ...options
  })
}

// Keep the approval lifecycle in the same lazy feature as its preview. The
// caller captures its task context and pauses the timer before loading us.
export function confirmAIAction ({ title, body, preflightReport, payment, approvalDigest = null, okText = 'Approve', cancelText = 'Reject', width = 520, autoFocusButton = 'ok' }, toolContext, resumeExecutionTimer) {
  if (payment) body = joinUiMessages([body, formatAIMoneyLines(payment)], '')
  if (preflightReport) body = joinUiMessages([formatAIPreflightMessage(preflightReport), body], '\n')
  const riskLevel = toolContext?.policy?.riskLevel
  const sideEffect = toolContext?.policy?.sideEffect
  const riskLabel = riskLevel ? joinUiMessages([riskLevel, uiMessage(String(sideEffect || 'write')), ...(riskLevel === 'R3' ? [uiMessage('NO UNDO')] : [])], ' · ') : ''
  const writeContext = toolContext?.writeContext
  const safeLockPart = (value, fallback) => {
    if (value == null || value === '') return uiMessage(fallback)
    // eslint-disable-next-line no-control-regex -- Strip control characters from display-only lock labels.
    const text = String(value).replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 80)
    return text || uiMessage(fallback)
  }
  const writeLockLabel = writeContext
    ? joinUiMessages([uiMessage('Workspace/branch write lock: held by this task'), uiMessage('Workspace: {workspace}', { workspace: safeLockPart(writeContext.workspace, '(unknown)') }), uiMessage('Branch: {branch}', { branch: safeLockPart(writeContext.branch, '(no Git branch)') })], '\n')
    : ''
  const integrityLabel = approvalDigest ? uiMessage('Approval SHA-256: {digest}', { digest: approvalDigest }) : ''
  // Descriptors change only the presentation. Approval identity, payload,
  // promise, abort handler and execution timer remain the same across locales.
  const approvalBody = joinUiMessages([riskLabel ? uiMessage('Risk: {risk}', { risk: riskLabel }) : '', writeLockLabel, body || ''].filter(Boolean), '\n\n')
  if (toolContext?.taskId && toolContext?.stepId) {
    this._recordAiTaskEvent({ type: 'step.waiting_for_user', taskId: toolContext.taskId, stepId: toolContext.stepId, toolName: toolContext.toolName, status: AI_TASK_STATUS.WAITING_FOR_USER, riskLevel, sideEffect, at: Date.now() })
  }
  let removeAbortListener = () => {}
  // Consecutive approvals share the original trigger. An older closing modal
  // must not restore it while the next modal or its Reject button has focus.
  const focusOwner = { trigger: this._aiApprovalFocus?.trigger || globalThis.document?.activeElement }
  return new Promise((resolve) => {
    let settled = false
    let modal = null
    let wrapper
    const finish = (approved) => {
      if (settled) return
      settled = true
      resumeExecutionTimer?.(approved)
      if (!approved) this._toolApprovalRejected = true
      if (toolContext?.taskId && toolContext?.stepId) {
        this._recordAiTaskEvent({ type: 'step.approval', taskId: toolContext.taskId, stepId: toolContext.stepId, toolName: toolContext.toolName, status: AI_TASK_STATUS.RUNNING, riskLevel, sideEffect, approved, at: Date.now() })
      }
      resolve(approved)
    }
    // Only the next AI approval inherits a keyboard confirmation, not a prompt
    // submission or a pointer click. Leave Ant's native OK/cancel lifecycle intact.
    const openedAt = Date.now()
    const guardUntil = this._aiApprovalKeyUntil > openedAt ? openedAt + KEY_HANDOFF_MS : 0
    this._aiApprovalKeyUntil = 0
    const rememberActivation = event => {
      if (!settled) this._aiApprovalKeyUntil = event.detail === 0 ? Date.now() + KEY_HANDOFF_MS : 0
    }
    modal = openAIApproval({
      title,
      riskLevel,
      approvalBody,
      approvalDigest,
      integrityLabel,
      okText,
      cancelText,
      width,
      autoFocusButton,
      focusTriggerAfterClose: false,
      afterClose: () => {
        if (this._aiApprovalFocus !== focusOwner) return
        this._aiApprovalFocus = null
        // The last approval returns focus to its trigger (the chat input), as
        // Ant did before, even if the approved tool opened a file in the
        // editor meanwhile; typing must not continue into that file. Only a
        // newer dialog that holds focus keeps it.
        const active = globalThis.document?.activeElement
        if (active && !wrapper?.contains(active) && active.closest?.('[role="dialog"], .ant-modal-wrap, #modal-dialog')) return
        const target = focusOwner.trigger && focusOwner.trigger !== globalThis.document?.body && focusOwner.trigger.isConnected !== false && !focusOwner.trigger.disabled
          ? focusOwner.trigger
          : this._textAreaEl?.() || focusOwner.trigger
        target?.focus?.({ preventScroll: true })
      },
      wrapProps: {
        onFocusCapture: event => { wrapper = event.currentTarget },
        onKeyDownCapture: event => {
          // Ant's Escape onCancel runs after the exit motion. Latch rejection
          // now; let Ant handle dismissal, focus trapping and propagation.
          if (event.key === 'Escape' && !settled) {
            this._aiApprovalKeyUntil = Date.now() + KEY_HANDOFF_MS
            finish(false)
          }
        }
      },
      cancelButtonProps: { onClickCapture: rememberActivation },
      okButtonProps: {
        onClickCapture: rememberActivation,
        onKeyDown: event => {
          if ((event.key === 'Enter' || event.key === ' ') && (settled || event.repeat || Date.now() < guardUntil)) event.preventDefault()
        }
      },
      zIndex: 11000,
      onOk: () => finish(true),
      onCancel: () => finish(false)
    })
    this._aiApprovalFocus = focusOwner
    const signal = toolContext?.signal
    if (signal) {
      const onAbort = () => {
        try { modal?.destroy() } catch (e) {}
        if (!wrapper && this._aiApprovalFocus === focusOwner) this._aiApprovalFocus = null
        finish(false)
      }
      signal.addEventListener('abort', onAbort, { once: true })
      removeAbortListener = () => signal.removeEventListener('abort', onAbort)
      if (signal.aborted) onAbort()
    }
  }).finally(() => {
    removeAbortListener()
    setTimeout(() => { if (!this._aiApprovalFocus || this._aiApprovalFocus === focusOwner) this._toolConfirmOpen = false }, 0)
  })
}

export async function confirmMainnetChainWrite ({ preflight, action, batchCount = null }) {
  if (!preflight || preflight.environment?.network?.id !== 'main') return true
  const batchWarning = batchCount != null ? uiMessage('\nBatch size: {value0} transaction(s). Each transaction may spend funds and cannot be undone.', { value0: batchCount }) : ''
  return this._confirmToolAction({
    title: uiMessage('⚠ FINAL MAINNET CONFIRMATION'),
    body: uiMessage('You are about to {value0} on TRON MAINNET with real funds.\nAccount: {value1}\nValue: {value2} SUN\nFee limit: {value3} SUN{value4}\n\nThis chain write has NO UNDO. Reject if any field is unexpected.', { value0: action, value1: preflight.from || uiMessage('(unknown)'), value2: preflight.valueSun || '0', value3: preflight.feeLimitSun || uiMessage('(unavailable)'), value4: batchWarning }),
    okText: uiMessage('Confirm Mainnet write'),
    cancelText: uiMessage('Reject')
  })
}

// Value is SUN and TRC10 amounts remain raw units in the complete preview.
export function formatAIMoneyLines (input) {
  const out = []
  try {
    const v = input && input.value !== undefined && input.value !== null && String(input.value) !== '' ? BigInt(input.value) : BigInt(0)
    if (v > BigInt(0)) {
      const whole = v / BigInt(1000000)
      const frac = (v % BigInt(1000000)).toString().padStart(6, '0').replace(/0+$/, '')
      out.push(uiMessage('\nValue: {sun} SUN ({trx} TRX)', { sun: v.toString(), trx: whole.toString() + (frac ? '.' + frac : '') }))
    }
  } catch (e) { out.push(uiMessage('\nValue: {value} (unparsed — the tool will validate it)', { value: input.value })) }
  if (input && (input.token_id || input.token_value)) {
    out.push(uiMessage('\nTRC10 token {token}: amount {amount}', { token: input.token_id || '?', amount: input.token_value || '?' }))
  }
  return joinUiMessages(out, '')
}
