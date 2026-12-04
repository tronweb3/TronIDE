/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const { uiMessage } = require('../../../../../libs/remix-ui/i18n/runtime')
// These lookup-only messages load with the consumer, not cold startup.
require('../../../../../libs/remix-ui/i18n/runtime').registerMessages({
  'zh-CN': {
    'Transaction not found on this node. Verify the original hash and network; do not resubmit blindly.': '此节点未找到该交易。请核对原交易哈希和网络，勿盲目重新发送。',
    'The signed transaction has expired and was not found on this node. Check the original hash on the correct network and explorer before creating a new transaction; it may have been included before expiry.': '已签名交易已过期，此节点未找到该交易。创建新交易前，请在正确网络和区块浏览器中核查原哈希；它可能已在过期前上链。',
    'No final receipt was confirmed. Do not resubmit; check this transaction again later.': '尚未确认最终回执。请勿重新发送，稍后再次查询这笔交易。'
  },
  'zh-TW': {
    'Transaction not found on this node. Verify the original hash and network; do not resubmit blindly.': '此節點未找到該交易。請核對原交易雜湊和網路，勿盲目重新傳送。',
    'The signed transaction has expired and was not found on this node. Check the original hash on the correct network and explorer before creating a new transaction; it may have been included before expiry.': '已簽名交易已過期，此節點未找到該交易。建立新交易前，請在正確網路和區塊瀏覽器中核查原雜湊；它可能已在過期前上鏈。',
    'No final receipt was confirmed. Do not resubmit; check this transaction again later.': '尚未確認最終回執。請勿重新傳送，稍後再次查詢這筆交易。'
  }
})
function historyStatusMessage (status) {
  return status === 'success' ? 'Confirmed on-chain success.'
    : status === 'reverted' ? 'Confirmed on-chain failure.'
      : status === 'not_found' ? 'Transaction not found on this node. Verify the original hash and network; do not resubmit blindly.'
        : 'No final receipt was confirmed. Do not resubmit; check this transaction again later.'
}
async function checkAttemptStatus (attempt, button, hash) {
  const current = () => this.statusLookup.capture?.() === attempt.lookupContext
  if (!current()) {
    this._appendEvent(attempt, uiMessage('Select the original transaction network before checking its status.'), 'unknown')
    return
  }
  try {
    const txResult = attempt.context.txResult || attempt.context.transactionResult || {}
    const result = await this.statusLookup.query(hash, { transactionExpiration: txResult.transactionExpiration })
    if (!current()) return
    if (result?.ok && ['success', 'reverted'].includes(result.status) && String(result.txHash).replace(/^0x/i, '').toLowerCase() === hash.toLowerCase()) {
      const success = result.status === 'success'
      this._setStatus(attempt, success ? 'success' : 'error', success ? 'Succeeded' : 'Failed')
      this._appendEvent(attempt, uiMessage(success ? 'Confirmed on-chain success.' : 'Confirmed on-chain failure.'), success ? 'success' : 'error')
      button.remove()
    } else if (result?.ok && String(result.txHash).replace(/^0x/i, '').toLowerCase() === hash.toLowerCase() && result.status === 'not_found') {
      this._appendEvent(attempt, uiMessage('Transaction not found on this node. Verify the original hash and network; do not resubmit blindly.'), 'unknown')
    } else if (result?.ok && String(result.txHash).replace(/^0x/i, '').toLowerCase() === hash.toLowerCase() && result.status === 'expired') {
      this._appendEvent(attempt, uiMessage('The signed transaction has expired and was not found on this node. Check the original hash on the correct network and explorer before creating a new transaction; it may have been included before expiry.'), 'unknown')
    } else this._appendEvent(attempt, uiMessage('No final receipt was confirmed. Do not resubmit; check this transaction again later.'), 'unknown')
  } catch (_) {
    if (current()) this._appendEvent(attempt, uiMessage('Transaction status lookup failed. No transaction was sent.'), 'unknown')
  }
}
module.exports = { checkAttemptStatus, historyStatusMessage }
