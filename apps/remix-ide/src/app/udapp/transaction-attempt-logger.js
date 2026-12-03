/*
 * Copyright 2026 [TronIDE]
 * Licensed under the Apache License, Version 2.0.
 */

'use strict'

const { html: yo, i18nText } = require('../../../../../libs/remix-ui/i18n/dom')
const { uiMessage, isUiMessage } = require('../../../../../libs/remix-ui/i18n/runtime')
const { isFailedReceipt, isWalletRejectedBeforeBroadcast, isPreflightRejectedBeforeBroadcast } = require('../ui/transaction-status')
const css = require('../tabs/styles/run-tab-styles')

const RETRY_SAFE_WALLET_ERROR = /transaction signature (?:timed out|was rejected)|signature (?:timed out|was rejected)|stopped before signing/i

function transactionMessage (message, context = {}) {
  const text = String(message && message.message ? message.message : message || '').trim()
  const explicitPhase = context && context.phase
  const explicitOperation = context && context.operation
  if (explicitPhase && explicitOperation) {
    return { text, phase: explicitPhase, operation: explicitOperation }
  }

  let match = text.match(/^(.*?)\s+pending\s*\.{3}\s*$/i)
  if (match) return { text, phase: 'pending', operation: match[1].trim() }
  match = text.match(/^(.*?)\s+errored:\s*(.*)$/i)
  if (match) return { text, phase: 'error', operation: match[1].trim(), detail: match[2].trim() }
  match = text.match(/^(.*?)\s+succeeded\.?\s*$/i)
  if (match) return { text, phase: 'success', operation: match[1].trim() }
  match = text.match(/^(.*?)\s+canceled by user\.?\s*$/i)
  if (match) return { text, phase: 'canceled', operation: match[1].trim() }
  return null
}

function operationLabel (operation) {
  const match = operation.match(/^(creation of|transact to|call to) (.+)$/)
  return match ? uiMessage(match[1] + ' {target}', { target: match[2] }) : operation
}

function transactionHash (context) {
  const result = context && (context.txResult || context.transactionResult)
  const receipt = result && (result.receipt || result)
  return (result && (result.transactionHash || result.txID || result.txid)) ||
    (receipt && (receipt.transactionHash || receipt.txID || receipt.txid)) || ''
}

class TransactionAttemptLogger {
  constructor (appendHtml, onUpdate = () => {}, statusLookup = {}) {
    this.statusLookup = statusLookup
    this.appendHtml = appendHtml
    this.onUpdate = onUpdate
    this.attempts = []
    this.sequence = 0
    this.retrySource = null
  }

  log (message, context = {}) {
    // An estimate is read-only advice, not an attempt or a terminal failure.
    const parsed = context.phase === 'estimate' ? null : transactionMessage(message, context)
    if (!parsed) {
      this.appendHtml(yo`<pre>${isUiMessage(message) ? i18nText(message) : String(message && message.message ? message.message : message || '')}</pre>`)
      return null
    }

    let attempt = context.attemptId
      ? this.attempts.find(item => item.context.attemptId === context.attemptId && item.operation === parsed.operation)
      : parsed.phase === 'pending' ? null : this._latestWaitingAttempt(parsed.operation)

    if (!attempt) attempt = this._startAttempt(parsed.operation, context, parsed.phase)
    attempt.context = Object.assign({}, attempt.context, context)
    const result = attempt.context.txResult || {}
    const receipt = result.receipt || {}
    attempt.root.setAttribute('data-transaction-search', JSON.stringify([
      transactionHash(attempt.context), result.tx?.from, result.tx?.to,
      receipt.from, receipt.to, receipt.contractAddress, attempt.context.to
    ]))

    if (parsed.phase === 'pending') {
      this._appendEvent(attempt, context.walletRequest ? uiMessage('Waiting for TronLink approval.') : uiMessage('{operation} pending...', { operation: operationLabel(parsed.operation) }), 'pending')
      return attempt
    }

    if (parsed.phase === 'success') {
      const hash = transactionHash(context)
      this._appendEvent(attempt, hash ? uiMessage('Succeeded · {hash}', { hash }) : uiMessage('Succeeded.'), 'success')
      this._setStatus(attempt, 'success', 'Succeeded')
      return attempt
    }

    if (parsed.phase === 'canceled') {
      this._appendEvent(attempt, uiMessage('Canceled by user.'), 'canceled')
      this._setStatus(attempt, 'canceled', 'Canceled')
      return attempt
    }

    const detail = parsed.detail || parsed.text
    if (result.broadcastUncertain === true || result.receiptPending === true) {
      if (result.receiptPending) this._appendEvent(attempt, detail, 'unknown')
      this._appendEvent(attempt, uiMessage('Submission outcome is unknown. Do not resubmit until you check the transaction status.'), 'unknown')
      const hash = transactionHash(attempt.context)
      if (hash) this._appendEvent(attempt, uiMessage('Transaction ID: {hash}', { hash }), 'unknown')
      this._setStatus(attempt, 'unknown', 'Unknown')
      this._renderStatusLookup(attempt)
      return attempt
    }
    this._appendEvent(attempt, isUiMessage(message) ? message : detail, 'error')
    this._setStatus(attempt, 'error', /timed out/i.test(detail) ? 'Timed out' : 'Failed')
    const knownFailure = Boolean(transactionHash(attempt.context)) && isFailedReceipt(result.receipt || result)
    if (typeof attempt.context.retry === 'function' && (isWalletRejectedBeforeBroadcast(result) || isPreflightRejectedBeforeBroadcast(result) || knownFailure || RETRY_SAFE_WALLET_ERROR.test(detail))) {
      this._renderRetry(attempt)
    }
    return attempt
  }

  _startAttempt (operation, context, initialPhase = 'pending') {
    const number = ++this.sequence
    const retryOf = this.attempts.find(item => item.number === context.retryOf)
    const statusText = initialPhase === 'pending' ? 'Waiting' : 'Started'
    const root = yo`
      <section class=${css.transactionAttempt} data-id="transactionAttemptGroup" data-attempt="${number}" data-status="${initialPhase}">
        <div class=${css.transactionAttemptHeader}>
          <strong>${i18nText('Attempt {number}', { number })}</strong>
          <span class=${css.transactionAttemptOperation}>${i18nText(operationLabel(operation))}</span>
          <span class=${css.transactionAttemptStatus} data-id="transactionAttemptStatus">${i18nText(statusText)}</span>
        </div>
        <ol class=${css.transactionAttemptEvents} data-id="transactionAttemptEvents"></ol>
        <div class=${css.transactionAttemptActions} data-id="transactionAttemptActions"></div>
      </section>
    `
    const attempt = { number, operation, context, root, status: initialPhase, lookupContext: this.statusLookup.capture?.(), retryContext: this.statusLookup.captureRetry?.() }
    this.attempts.push(attempt)
    this.appendHtml(root)
    if (retryOf) {
      this._appendEvent(retryOf, uiMessage('Retry continued as Attempt {number}.', { number }), 'retry')
      this._appendEvent(attempt, uiMessage('Retry of Attempt {number}.', { number: retryOf.number }), 'retry')
      this.retrySource = null
    }
    return attempt
  }

  _latestWaitingAttempt (operation) {
    for (let index = this.attempts.length - 1; index >= 0; index--) {
      const attempt = this.attempts[index]
      if (!attempt.context.attemptId && attempt.operation === operation && (attempt.status === 'pending' || attempt.status === 'waiting')) return attempt
    }
    return null
  }

  _appendEvent (attempt, text, phase) {
    const list = attempt.root.querySelector('[data-id="transactionAttemptEvents"]')
    if (!list) return
    const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    list.appendChild(yo`<li data-phase="${phase}"><time>${time}</time><span>${isUiMessage(text) ? i18nText(text) : text}</span></li>`)
    this.onUpdate()
  }

  _setStatus (attempt, status, label) {
    attempt.status = status
    attempt.root.setAttribute('data-status', status)
    const badge = attempt.root.querySelector('[data-id="transactionAttemptStatus"]')
    if (badge) badge.replaceChildren(i18nText(label))
  }

  _renderStatusLookup (attempt) {
    const hash = String(transactionHash(attempt.context)).replace(/^0x/i, '')
    const actions = attempt.root.querySelector('[data-id="transactionAttemptActions"]')
    if (!actions || !/^[a-f0-9]{64}$/i.test(hash) || !this.statusLookup.query || !attempt.lookupContext || actions.querySelector('[data-id="transactionAttemptCheckStatus"]')) return
    const button = yo`<button type="button" data-id="transactionAttemptCheckStatus">${i18nText('Check status')}</button>`
    button.onclick = async () => {
      if (button.disabled) return
      button.disabled = true
      button.replaceChildren(i18nText('Checking...'))
      try {
        const { checkAttemptStatus } = await import(/* webpackChunkName: "transaction-attempt-status" */ './transaction-attempt-status.js')
        await checkAttemptStatus.call(this, attempt, button, hash)
      } catch (_) {
        this._appendEvent(attempt, uiMessage('Transaction status lookup failed. No transaction was sent.'), 'unknown')
      } finally {
        button.disabled = false
        button.replaceChildren(i18nText('Check status'))
        this.onUpdate()
      }
    }
    actions.appendChild(button)
  }

  _renderRetry (attempt) {
    const actions = attempt.root.querySelector('[data-id="transactionAttemptActions"]')
    if (!actions || actions.querySelector('[data-id="transactionAttemptRetry"]')) return
    const retry = yo`<button type="button" data-id="transactionAttemptRetry">${i18nText('Retry this attempt')}</button>`
    retry.addEventListener('click', () => {
      retry.disabled = true
      retry.replaceChildren(i18nText('Retrying…'))
      this._appendEvent(attempt, uiMessage('Retry requested. A new attempt will be logged separately.'), 'retry')
      try {
        if (this.statusLookup.captureRetry && !attempt.retryContext?.()) throw require('../../../../../libs/remix-ui/i18n/messages').uiError('Wallet or workspace context changed. Start a new transaction after reviewing the current network and account.')
        Promise.resolve(attempt.context.retry({ retryOf: attempt.number })).catch((error) => {
          this.retrySource = null
          this._appendEvent(attempt, uiMessage('Retry could not start: {error}', { error: require('../../../../../libs/remix-ui/i18n/messages').uiErrorMessage(error) }), 'error')
          retry.disabled = false
          retry.replaceChildren(i18nText('Retry this attempt'))
        })
      } catch (error) {
        this.retrySource = null
        this._appendEvent(attempt, uiMessage('Retry could not start: {error}', { error: require('../../../../../libs/remix-ui/i18n/messages').uiErrorMessage(error) }), 'error')
        retry.disabled = false
        retry.replaceChildren(i18nText('Retry this attempt'))
      }
    })
    actions.appendChild(retry)
  }
}

module.exports = { TransactionAttemptLogger, transactionMessage, RETRY_SAFE_WALLET_ERROR }
