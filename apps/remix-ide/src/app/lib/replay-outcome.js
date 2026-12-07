/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const { isSuccessfulReceipt, isFailedReceipt, isWalletRejectedBeforeBroadcast, isCompatibilityRejectedBeforeBroadcast, isPreflightRejectedBeforeBroadcast } = require('../ui/transaction-status')
const { isUiError, uiError, uiErrorMessage } = require('../../../../../libs/remix-ui/i18n/messages')
const { uiMessage, registerMessages } = require('../../../../../libs/remix-ui/i18n/runtime')

registerMessages({
  'zh-CN': {
    'Earlier replay steps may already have sent {count} transaction(s). Inspect their receipts before replaying again. {reason}': '此前的重放步骤可能已发送 {count} 笔交易。再次重放前请先检查这些交易的回执。{reason}',
    'Deployment cancelled.': '部署已取消。',
    'Deployment context changed or the request was cancelled.': '部署上下文已更改或请求已取消。',
    'Transaction approval or resource estimate expired. Run preflight again.': '交易授权或资源估算已过期，请重新预检。'
  },
  'zh-TW': {
    'Earlier replay steps may already have sent {count} transaction(s). Inspect their receipts before replaying again. {reason}': '先前的重放步驟可能已傳送 {count} 筆交易。再次重放前請先檢查這些交易的回執。{reason}',
    'Deployment cancelled.': '部署已取消。',
    'Deployment context changed or the request was cancelled.': '部署上下文已變更或請求已取消。',
    'Transaction approval or resource estimate expired. Run preflight again.': '交易授權或資源估算已過期，請重新預檢。'
  }
})

// Formatting evidence is deliberately separate from deployment consent. It
// cannot acknowledge a warning or bypass any compatibility/context check.
const failureContexts = new WeakMap()
const registerReplayFailureContext = (data, format) => failureContexts.set(data, format)
const takeReplayFailureContext = data => {
  const format = failureContexts.get(data)
  failureContexts.delete(data)
  return format
}
const shortReasons = new Map([
  ['Deployment cancelled. Nothing was sent.', 'Deployment cancelled.'],
  ['Deployment context changed or the request was cancelled. Nothing was sent.', 'Deployment context changed or the request was cancelled.'],
  ['Transaction approval or resource estimate expired. Run preflight again. Nothing was sent.', 'Transaction approval or resource estimate expired. Run preflight again.']
])
function createReplayOutcome () {
  const transactions = new Map()
  function record (index, input, error, result) {
    if (transactions.has(index)) return
    const rawHash = result?.transactionHash || result?.txHash || result?.txID || result?.txid
    if (error && !rawHash && (isWalletRejectedBeforeBroadcast(result) || isCompatibilityRejectedBeforeBroadcast(result) || isPreflightRejectedBeforeBroadcast(result))) return
    let transactionHash
    try { transactionHash = typeof rawHash === 'string' ? rawHash : rawHash?.toString('hex') } catch (error) { /* Missing identity is not proof of no submission. */ }
    const status = isSuccessfulReceipt(result?.receipt) ? 'confirmed' : isFailedReceipt(result?.receipt) ? 'reverted' : 'unknown'
    transactions.set(index, {
      step: index + 1,
      contractName: typeof input.contractName === 'string' ? input.contractName : null,
      status,
      ...(/^(?:0x)?[a-f0-9]{64}$/i.test(transactionHash || '') ? { transactionHash } : {})
    })
  }
  function snapshot () {
    const entries = [...transactions.values()].map(item => ({ ...item }))
    return { transactions: entries, priorTransactions: entries.length > 0, nothingSent: entries.length === 0, receiptPending: entries.some(item => item.status === 'unknown') }
  }
  function formatFailure (error, display) {
    if (!error || !transactions.size) return error
    const reason = isUiError(error) && shortReasons.has(error.message) ? uiMessage(shortReasons.get(error.message)) : display || uiErrorMessage(error)
    return uiError('Earlier replay steps may already have sent {count} transaction(s). Inspect their receipts before replaying again. {reason}', { count: transactions.size, reason })
  }
  return { record, snapshot, formatFailure }
}
module.exports = { createReplayOutcome, registerReplayFailureContext, takeReplayFailureContext }
