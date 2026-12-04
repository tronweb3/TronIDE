/*
 * Copyright 2026 [TronIDE]
 * Licensed under the Apache License, Version 2.0.
 */

'use strict'

const { createTronResourceCostSummary, normalizeTronResourceUsage, reconcileTronResourceEstimate } = require('./tron-resource-accounting')

const STORAGE_KEY = 'tronide.tron.transaction-history.v1'
const MAX_ENTRIES = 200
const MAX_EVENTS_PER_ENTRY = 64

// `status` remains compatible with the older UI filters (success/failed/
// pending/unknown/call).  `lifecycleStatus` records the finer-grained evidence
// needed to resume a lookup after a refresh without confusing a broadcast with
// a mined or solidified transaction.
const TRANSACTION_LIFECYCLE = Object.freeze({
  CREATED: 'created',
  AWAITING_SIGNATURE: 'awaiting_signature',
  BROADCAST: 'broadcast',
  PENDING: 'pending',
  PACKED: 'packed',
  SOLIDIFIED: 'solidified',
  SUCCESS: 'success',
  FAILED: 'failed',
  CANCELLED: 'cancelled',
  UNKNOWN: 'unknown',
  CALL: 'call'
})

function storage () {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null
  } catch (error) {
    return null
  }
}

function read () {
  const target = storage()
  if (!target) return null
  try {
    const parsed = JSON.parse(target.getItem(STORAGE_KEY) || '[]')
    // Older VM attempts were incorrectly left at awaiting_signature. There
    // never was a wallet prompt, and no hash proves which receipt they belong
    // to. Preserve them as unknown rather than inventing a success/failure.
    return Array.isArray(parsed) ? parsed.map((entry) => entry?.provider === 'vm' && !entry.hash && entry.lifecycleStatus === 'awaiting_signature'
      ? { ...entry, status: 'unknown', lifecycleStatus: 'unknown' }
      : entry) : null
  } catch (error) {
    return null
  }
}

function write (entries) {
  const target = storage()
  if (!target) return false
  try {
    target.setItem(STORAGE_KEY, JSON.stringify(entries.slice(0, MAX_ENTRIES)))
    return true
  } catch (error) {
    return false
  }
}

function boundedString (value, max = 256) {
  if (value === undefined || value === null) return null
  const text = String(value)
  return text.length > max ? text.slice(0, max) : text
}

function decimalAmount (value) {
  if (value == null || (typeof value === 'number' && !Number.isSafeInteger(value))) return null
  const text = String(value).trim()
  // Keep the journal bounded without truncating a monetary quantity. TRON's
  // decimal and 0x-prefixed runner fields must export the same exact value.
  if (text.length > 80 || !/^(?:\d+|0x[\da-f]+)$/i.test(text)) return null
  try {
    const decimal = BigInt(text).toString(10)
    return decimal.length <= 80 ? decimal : null
  } catch (_) { return null }
}

function normalizeHash (value) {
  const text = String(value || '').trim()
  if (!text) return null
  return text.replace(/^0x/i, '').toLowerCase()
}

function normalizeStatus (receipt, isCall = false) {
  if (isCall) return 'call'
  const value = receipt && (receipt.result || receipt.status)
  if (value === false || value === '0x0' || String(value).toUpperCase() === 'FAILED') return 'failed'
  if (value === true || value === '0x1' || String(value).toUpperCase() === 'SUCCESS' || String(value).toUpperCase() === 'SUCCEEDED') return 'success'
  return 'unknown'
}

function normalizeLifecycleStatus (value, fallback = TRANSACTION_LIFECYCLE.UNKNOWN) {
  const text = String(value || '').trim().toLowerCase()
  return Object.values(TRANSACTION_LIFECYCLE).includes(text) ? text : fallback
}

function lifecycleFromReceipt (receipt, status, explicit) {
  if (explicit) return normalizeLifecycleStatus(explicit)
  if (status === 'call') return TRANSACTION_LIFECYCLE.CALL
  if (status === 'failed') return TRANSACTION_LIFECYCLE.FAILED
  if (status === 'success') {
    const solid = receipt?.solidified === true || receipt?.solid === true || receipt?.confirmed === true
    return solid ? TRANSACTION_LIFECYCLE.SOLIDIFIED : TRANSACTION_LIFECYCLE.SUCCESS
  }
  if (receipt?.blockNumber != null || receipt?.block_number != null) return TRANSACTION_LIFECYCLE.PACKED
  if (receipt?.id || receipt?.transactionHash || receipt?.txID) return TRANSACTION_LIFECYCLE.PENDING
  return TRANSACTION_LIFECYCLE.UNKNOWN
}

function networkExplorer (networkId, hash) {
  const base = {
    main: 'https://tronscan.org/#/transaction/',
    nile: 'https://nile.tronscan.org/#/transaction/',
    shasta: 'https://shasta.tronscan.org/#/transaction/'
  }[networkId]
  return base && hash ? base + hash : null
}

function historyScope ({ provider, networkId, from } = {}) {
  return [provider || 'unknown', networkId || 'unknown', String(from || '').toLowerCase() || 'unknown'].join('|')
}

function transactionIdentity (provider, networkId, hash, sessionId) {
  return [provider, networkId || 'unknown', ...(provider === 'vm' && sessionId ? [sessionId] : []), hash].join('|')
}

function normalizeLogs (receipt) {
  const logs = Array.isArray(receipt?.logs) ? receipt.logs : (Array.isArray(receipt?.log) ? receipt.log : [])
  return logs.slice(0, MAX_EVENTS_PER_ENTRY).map((log, index) => ({
    index,
    address: boundedString(log?.address || log?.address_hex || null, 64),
    topics: Array.isArray(log?.topics) ? log.topics.slice(0, 8).map((topic) => boundedString(topic, 128)) : [],
    data: boundedString(log?.data || null, 2048),
    eventName: boundedString(log?.eventName || log?.event_name || log?.name || null, 160),
    truncated: log?.truncated === true || (Array.isArray(log?.topics) && log.topics.length > 8) || String(log?.data || '').length > 2048
  }))
}

const normalizeEvidence = (evidence = {}) => ({
  source: boundedString(evidence.source || 'node', 64),
  observedAt: Number.isSafeInteger(evidence.observedAt) ? evidence.observedAt : Date.now(),
  blockNumber: boundedString(evidence.blockNumber ?? evidence.block_number ?? null, 64),
  blockHash: boundedString(evidence.blockHash || evidence.blockID || evidence.block_id || null, 128),
  receiptResult: boundedString(evidence.receiptResult || evidence.result || null, 64),
  rpcEndpoint: boundedString(evidence.rpcEndpoint || null, 160)
})

/**
 * Normalize a resolved tx listener event into a durable, network-scoped
 * journal entry. It intentionally stores no calldata beyond a short bounded
 * copy and never stores private keys, signed payloads or provider headers.
 */
function createTronTransactionHistoryEntry (tx = {}, receipt = {}, context = {}) {
  const hash = normalizeHash(tx.hash || tx.transactionHash || receipt.transactionHash || receipt.txID || receipt.txid)
  if (!hash) return null
  const provider = boundedString(context.provider || tx.envMode || 'unknown', 32)
  const networkId = boundedString(context.networkId || (provider === 'vm' ? 'vm' : null), 32)
  const networkName = boundedString(context.networkName || null, 64)
  const from = boundedString(tx.from || context.from || null, 128)
  const to = boundedString(tx.to || receipt.to || null, 128)
  const resourceUsage = {
    ...normalizeTronResourceUsage(receipt),
    ...(receipt.resourceUsage && typeof receipt.resourceUsage === 'object' ? receipt.resourceUsage : {})
  }
  const resourceCost = createTronResourceCostSummary(receipt)
  const resourceEstimate = tx.resourceEstimate || context.resourceEstimate || null
  const resourceReconciliation = resourceEstimate
    ? reconcileTronResourceEstimate(resourceEstimate, receipt, { contextFingerprint: tx.environmentFingerprint || context.environmentFingerprint || null })
    : null
  const status = normalizeStatus(receipt, tx.isCall === true || tx.useCall === true)
  const lifecycleStatus = lifecycleFromReceipt(receipt, status, context.lifecycleStatus || tx.lifecycleStatus)
  const logs = normalizeLogs(receipt)
  const entry = {
    id: transactionIdentity(provider, networkId, hash, context.sessionId),
    sessionId: provider === 'vm' ? boundedString(context.sessionId, 128) : null,
    workspace: boundedString(context.workspace, 160),
    hash,
    status,
    lifecycleStatus,
    provider,
    networkId,
    networkName,
    scope: historyScope({ provider, networkId, from }),
    from,
    to,
    contractAddress: status === 'success' && (!to || to === '0x0')
      ? boundedString(receipt.contractAddress || receipt.contract_address || null, 128) : null,
    contractName: boundedString(tx.contractName || tx.funAbi?.contractName || null, 160),
    functionName: boundedString(tx.funAbi?.name || tx.functionName || null, 160),
    blockNumber: boundedString(receipt.blockNumber ?? receipt.block_number ?? tx.blockNumber ?? null, 64),
    transactionIndex: boundedString(receipt.transactionIndex ?? tx.transactionIndex ?? null, 64),
    arguments: Array.isArray(tx.funArgs) ? boundedString(JSON.stringify(tx.funArgs), 2048) : null,
    argumentsTruncated: Array.isArray(tx.funArgs) ? JSON.stringify(tx.funArgs).length > 2048 : null,
    valueSun: boundedString(tx.value ?? tx.callValue ?? null, 80),
    tokenId: decimalAmount(tx.tokenId),
    tokenValue: decimalAmount(tx.tokenValue),
    feeLimitSun: decimalAmount(tx.feeLimit ?? tx.gasLimit),
    input: boundedString(tx.input || tx.data || null, 2048),
    resourceUsage,
    estimatedEnergyRequired: resourceCost.estimatedEnergyRequired,
    actualFeeSun: resourceCost.actualFeeSun,
    resourceEstimate,
    resourceReconciliation,
    eventCount: logs.length,
    eventLogCount: Array.isArray(receipt?.logs) ? receipt.logs.length : (Array.isArray(receipt?.log) ? receipt.log.length : 0),
    logs,
    eventsTruncated: logs.length < (Array.isArray(receipt?.logs) ? receipt.logs.length : (Array.isArray(receipt?.log) ? receipt.log.length : 0)),
    evidence: normalizeEvidence({ ...context.evidence, ...receipt, rpcEndpoint: context.endpoint }),
    explorerUrl: networkExplorer(networkId, hash),
    error: boundedString(receipt.result || receipt.resMessage || receipt.res_message || null, 512),
    createdAt: Number.isSafeInteger(context.timestamp) ? context.timestamp : Date.now(),
    updatedAt: Number.isSafeInteger(context.timestamp) ? context.timestamp : Date.now()
  }
  return entry
}

function createTronTransactionAttempt ({ provider, networkId, from, operation, sessionId, workspace, lifecycleStatus = TRANSACTION_LIFECYCLE.AWAITING_SIGNATURE, timestamp } = {}) {
  const createdAt = Number.isSafeInteger(timestamp) ? timestamp : Date.now()
  const safeProvider = boundedString(provider || 'unknown', 32)
  const safeNetwork = boundedString(networkId || 'unknown', 32)
  const attemptId = `${safeProvider}|${safeNetwork}|attempt-${createdAt}-${Math.random().toString(36).slice(2, 10)}`
  return {
    id: attemptId,
    attemptId,
    hash: null,
    status: lifecycleStatus === TRANSACTION_LIFECYCLE.FAILED ? 'failed' : 'pending',
    lifecycleStatus: normalizeLifecycleStatus(lifecycleStatus, TRANSACTION_LIFECYCLE.AWAITING_SIGNATURE),
    provider: safeProvider,
    sessionId: safeProvider === 'vm' ? boundedString(sessionId, 128) : null,
    workspace: boundedString(workspace, 160),
    networkId: safeNetwork,
    scope: historyScope({ provider: safeProvider, networkId: safeNetwork, from }),
    from: boundedString(from || null, 128),
    operation: boundedString(operation || null, 160),
    events: [{ type: 'attempt', status: lifecycleStatus, at: createdAt }],
    createdAt,
    updatedAt: createdAt
  }
}

function transitionTronTransactionHistoryEntry (entry, lifecycleStatus, evidence = {}) {
  if (!entry || typeof entry !== 'object') return null
  const next = normalizeLifecycleStatus(lifecycleStatus)
  const previous = normalizeLifecycleStatus(entry.lifecycleStatus, entry.status === 'success' ? TRANSACTION_LIFECYCLE.SUCCESS : entry.status)
  const terminal = new Set([TRANSACTION_LIFECYCLE.SUCCESS, TRANSACTION_LIFECYCLE.SOLIDIFIED, TRANSACTION_LIFECYCLE.FAILED, TRANSACTION_LIFECYCLE.CANCELLED])
  // Never let a late pending response regress a terminal result.
  const effective = terminal.has(previous) && !terminal.has(next) ? previous : next
  const status = effective === TRANSACTION_LIFECYCLE.CANCELLED ? 'cancelled' : effective === TRANSACTION_LIFECYCLE.CALL ? 'call' : effective === TRANSACTION_LIFECYCLE.FAILED ? 'failed' : (effective === TRANSACTION_LIFECYCLE.SUCCESS || effective === TRANSACTION_LIFECYCLE.SOLIDIFIED ? 'success' : effective === TRANSACTION_LIFECYCLE.UNKNOWN ? 'unknown' : 'pending')
  const observedAt = Number.isSafeInteger(evidence.observedAt) ? evidence.observedAt : Date.now()
  const events = Array.isArray(entry.events) ? entry.events.slice(-MAX_EVENTS_PER_ENTRY + 1) : []
  events.push({ type: 'status', from: previous, status: effective, at: observedAt, evidence: normalizeEvidence(evidence) })
  return {
    ...entry,
    status,
    lifecycleStatus: effective,
    blockNumber: boundedString(evidence.blockNumber || evidence.block_number || entry.blockNumber || null, 64),
    evidence: { ...(entry.evidence || {}), ...normalizeEvidence(evidence) },
    events,
    updatedAt: observedAt
  }
}

function upsertTronTransactionHistory (entry, { statusOnly = false, receiptEvidence = null } = {}) {
  if (!entry || !entry.id) return false
  if (statusOnly) {
    const fields = ['id', 'hash', 'provider', 'networkId', 'networkName', 'sessionId', 'status', 'lifecycleStatus', 'blockNumber', 'actualFeeSun', 'resourceUsage', 'evidence', 'explorerUrl', 'createdAt', 'updatedAt']
    if (Array.isArray(receiptEvidence?.logs)) fields.push('logs', 'eventCount', 'eventLogCount', 'eventsTruncated')
    if (receiptEvidence?.contractAddress && entry.status === 'success') fields.push('contractAddress')
    entry = Object.fromEntries(fields.filter(key => entry[key] != null).map(key => [key, entry[key]]))
  }
  const entries = read()
  // Never replace unreadable history with an apparently empty list.
  if (!entries) return false
  const matches = (item) => item && (item.id === entry.id || (
    item.provider === entry.provider && item.networkId === entry.networkId &&
    (entry.provider !== 'vm' || (item.sessionId || null) === (entry.sessionId || null)) && (
      (entry.hash && normalizeHash(item.hash) === normalizeHash(entry.hash)) ||
      (entry.attemptId && item.id === entry.attemptId)
    )
  ))
  const previous = entries.filter(matches)
  let merged = entry
  for (const current of previous) {
    const terminal = ['success', 'solidified', 'failed', 'cancelled'].includes(current.lifecycleStatus)
    const incomingTerminal = ['success', 'solidified', 'failed', 'cancelled'].includes(merged.lifecycleStatus)
    const incoming = Object.fromEntries(Object.entries(merged).filter(([, value]) => value != null))
    if (statusOnly && current.to && current.to !== '0x0') delete incoming.contractAddress
    if (statusOnly) for (const key of ['resourceUsage', 'evidence']) incoming[key] = { ...current[key], ...Object.fromEntries(Object.entries(incoming[key] || {}).filter(([, value]) => value != null)) }
    merged = terminal && !incomingTerminal
      ? { ...incoming, ...current, id: entry.id }
      : { ...current, ...incoming }
  }
  merged.events = [...previous.flatMap((item) => item.events || []), ...(entry.events || [])].slice(-MAX_EVENTS_PER_ENTRY)
  if (previous.length) merged.createdAt = Math.min(entry.createdAt, ...previous.map((item) => item.createdAt))
  return write([merged, ...entries.filter((item) => item && !matches(item))])
}

function appendTronTransactionHistoryEvent (id, lifecycleStatus, evidence = {}) {
  const entries = read()
  if (!entries) return false
  const current = entries.find((item) => item && item.id === id)
  if (!current) return false
  const next = transitionTronTransactionHistoryEntry(current, lifecycleStatus, evidence)
  return upsertTronTransactionHistory(next)
}

// Bind a durable pre-sign attempt to the hash returned by the wallet/provider.
// Keep the attempt id as metadata but use the canonical hash identity, so
// later receipt lookups update the same row rather than leaving a stale prompt.
function bindTronTransactionAttempt (attemptId, hash, lifecycleStatus = TRANSACTION_LIFECYCLE.BROADCAST, evidence = {}) {
  const entries = read()
  if (!entries) return false
  const current = entries.find((item) => item && (item.id === attemptId || item.attemptId === attemptId))
  const normalized = normalizeHash(hash)
  if (!current || !normalized) return false
  const next = transitionTronTransactionHistoryEntry(current, lifecycleStatus, evidence)
  if (!next) return false
  next.hash = normalized
  next.transactionId = transactionIdentity(current.provider || 'unknown', current.networkId, normalized, current.sessionId)
  next.id = next.transactionId
  next.attemptId = current.attemptId || attemptId
  next.explorerUrl = networkExplorer(current.networkId, normalized)
  return upsertTronTransactionHistory(next)
}

// Called with the original operation at transactionExecuted, not the freshly
// fetched transaction object emitted by TxListener. Never correlate by time,
// account, FIFO position or the currently selected network.
function completeTronTransactionAttempt (attemptId, tx = {}, result = {}, context = {}, error = null) {
  const entries = read()
  if (!entries) return false
  const attempt = entries.find((item) => item && (item.id === attemptId || item.attemptId === attemptId))
  if (!attempt || attempt.provider !== context.provider || attempt.networkId !== context.networkId) return false
  const receipt = result?.receipt || (result?.result && typeof result.result === 'object' ? result.result : {})
  const hash = normalizeHash(result?.transactionHash || result?.tx?.hash || result?.tx?.txID || receipt.transactionHash || receipt.txID || attempt.hash)
  if (!hash) {
    // Only our explicit pre-broadcast cancellation proves nothing was sent.
    // A timeout or an error after obtaining a hash must remain unknown.
    if (String(error?.message || error || '').startsWith('Transaction cancelled:')) {
      return upsertTronTransactionHistory({ ...transitionTronTransactionHistoryEntry(attempt, 'cancelled', { source: 'wallet' }), error: boundedString(error?.message || error, 512) })
    }
    // A definite node rejection ends this submission attempt, not an on-chain
    // execution. Trust the runner's structured proof, never display text, and
    // keep only its canonical code rather than arbitrary provider details.
    if (result?.broadcastRejected === true && !result.broadcastUncertain && !result.receiptPending) {
      const code = boundedString(result.code, 64)
      return upsertTronTransactionHistory({ ...transitionTronTransactionHistoryEntry(attempt, 'failed', { source: 'broadcast-rejected', receiptResult: code }), error: code })
    }
    // A rejected/cancelled/timeout callback without a definitive receipt is
    // not proof of an on-chain failure and must never be retried implicitly.
    return upsertTronTransactionHistory(transitionTronTransactionHistoryEntry(attempt, 'unknown', { source: 'execution-ended-without-receipt' }))
  }
  const entry = createTronTransactionHistoryEntry({ ...tx, hash }, receipt, context)
  if (!entry) return false
  if (!bindTronTransactionAttempt(attemptId, hash, entry.lifecycleStatus, entry.evidence)) return false
  return upsertTronTransactionHistory({ ...entry, attemptId })
}

function exportTronTransactionHistory (filters = {}, { format = 'json' } = {}) {
  const entries = listTronTransactionHistory(filters)
  if (format === 'json') return JSON.stringify(entries, null, 2)
  if (format !== 'csv') throw new Error('History export format must be json or csv.')
  const columns = ['id', 'hash', 'status', 'lifecycleStatus', 'provider', 'networkId', 'from', 'to', 'contractAddress', 'blockNumber', 'actualFeeSun', 'eventCount', 'createdAt', 'updatedAt']
  const quote = (value) => {
    const text = String(value == null ? '' : value)
    const safe = /^[=+\-@\t\r]/.test(text) ? "'" + text : text
    return `"${safe.replace(/"/g, '""')}"`
  }
  return [columns.join(','), ...entries.map((entry) => columns.map((column) => quote(entry[column])).join(','))].join('\n')
}

function listTronTransactionHistory ({ scope, provider, networkId, status, lifecycleStatus, limit = 50 } = {}) {
  const max = Math.max(1, Math.min(200, Number.isFinite(limit) ? Math.floor(limit) : 50))
  const entries = read()
  if (!entries) throw new Error('Local transaction history is unavailable. Refresh to try again.')
  return entries.filter((entry) => {
    if (scope && entry.scope !== scope) return false
    if (provider && entry.provider !== provider) return false
    if (networkId && entry.networkId !== networkId) return false
    if (status && entry.status !== status) return false
    if (lifecycleStatus && entry.lifecycleStatus !== normalizeLifecycleStatus(lifecycleStatus)) return false
    return true
  }).slice(0, max)
}

function clearTronTransactionHistory () {
  const target = storage()
  if (!target) return false
  try {
    target.removeItem(STORAGE_KEY)
    return true
  } catch (error) {
    return false
  }
}

module.exports = {
  TRANSACTION_LIFECYCLE,
  STORAGE_KEY,
  MAX_ENTRIES,
  createTronTransactionHistoryEntry,
  createTronTransactionAttempt,
  transitionTronTransactionHistoryEntry,
  historyScope,
  listTronTransactionHistory,
  upsertTronTransactionHistory,
  appendTronTransactionHistoryEvent,
  bindTronTransactionAttempt,
  completeTronTransactionAttempt,
  exportTronTransactionHistory,
  normalizeLogs,
  clearTronTransactionHistory
}
