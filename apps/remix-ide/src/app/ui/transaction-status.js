/*
 * Copyright 2026 [TronIDE]
 * Licensed under the Apache License, Version 2.0 (the "License");
 */

'use strict'

const { TRON_FAILURE_RESULTS, receiptStatus, isSuccessfulReceipt, isFailedReceipt } = require('../../../../../libs/remix-lib/src/execution/receipt-status')

// Explicit non-TVM system contracts; never treat an unknown/new contract type
// or a TVM deploy/call as successful just because gettransactionbyid has ret.
const NATIVE_TRANSFER_TYPES = new Set([
  'TransferContract', 'TransferAssetContract', 'VoteWitnessContract',
  'FreezeBalanceContract', 'UnfreezeBalanceContract', 'WithdrawBalanceContract',
  'FreezeBalanceV2Contract', 'UnfreezeBalanceV2Contract', 'WithdrawExpireUnfreezeContract',
  'DelegateResourceContract', 'UnDelegateResourceContract', 'CancelAllUnfreezeV2Contract'
])
const normalizedTransactionHash = (value) => typeof value === 'string' ? value.trim().replace(/^0x/i, '').toLowerCase() : ''

function classifyNativeTransfer (receipt, transaction, txHash) {
  // Native transfers, staking and voting can omit receipt.result after inclusion.
  // Only use their explicit contractRet when both node responses describe the
  // requested, included transfer. TVM calls/deployments still require a receipt
  // outcome; neither a transaction ID nor a broadcast response proves success.
  const contracts = transaction?.raw_data?.contract
  const results = transaction?.ret
  if (!Array.isArray(contracts) || contracts.length !== 1 || !NATIVE_TRANSFER_TYPES.has(contracts[0]?.type)) return null
  if (!Array.isArray(results) || results.length !== 1 || typeof results[0]?.contractRet !== 'string') return null
  const hash = normalizedTransactionHash(txHash)
  if (!/^[a-f0-9]{64}$/.test(hash) || normalizedTransactionHash(transaction.txID) !== hash || normalizedTransactionHash(receipt.id) !== hash) return null
  const blockNumber = receipt.blockNumber ?? receipt.block_number
  if (!Number.isSafeInteger(blockNumber) || blockNumber < 0 || receiptStatus(receipt) != null) return null
  const outcome = results[0].contractRet.trim().toUpperCase()
  if (outcome === 'SUCCESS') return 'success'
  if (isFailedReceipt(outcome)) return 'reverted'
  return null
}

// Only the runner can prove that a wallet refusal happened before broadcast.
// A hash/receipt or uncertainty marker always wins over cancellation metadata.
function hasNoBroadcastEvidence (result) {
  return result?.broadcastStarted === false && result.nothingSent === true &&
    !result.priorTransactions && !result.broadcastUncertain && !result.receiptPending && !result.transactionHash && !result.txID && !result.txHash &&
    !result.txid && !result.receipt && !result.tx
}

function isPreflightRejectedBeforeBroadcast (result) {
  return result?.preflightRejected === true && hasNoBroadcastEvidence(result)
}

function isWalletRejectedBeforeBroadcast (result) {
  return result?.walletRejected === true && hasNoBroadcastEvidence(result)
}

function isCompatibilityRejectedBeforeBroadcast (result) {
  return result?.compatibilityRejected === true && hasNoBroadcastEvidence(result)
}

module.exports = {
  isPreflightRejectedBeforeBroadcast,
  isCompatibilityRejectedBeforeBroadcast,
  isWalletRejectedBeforeBroadcast,
  classifyNativeTransfer,
  TRON_FAILURE_RESULTS,
  receiptStatus,
  isSuccessfulReceipt,
  isFailedReceipt
}
