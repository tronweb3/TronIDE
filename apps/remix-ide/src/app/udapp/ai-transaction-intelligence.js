/*
 * Copyright 2026 [TronIDE]
 * Licensed under the Apache License, Version 2.0.
 */

import transactionStatus from '../ui/transaction-status.js'
import transactionHistory from '../lib/tron-transaction-history.js'
import { createTronResourceCostSummary } from '../lib/tron-resource-accounting.js'
import i18n from '../../../../../libs/remix-ui/i18n/runtime.js'
i18n.registerMessages({
  'zh-CN': {
    'Deployment stopped before signing — nothing was sent: {reason}': '部署在签名前已停止，未发送任何交易：{reason}',
    'Transaction stopped before signing — nothing was sent: {reason}': '交易在签名前已停止，未发送任何交易：{reason}',
    'The transaction context is not ready.': '交易上下文尚未就绪。'
  },
  'zh-TW': {
    'Deployment stopped before signing — nothing was sent: {reason}': '部署在簽名前已停止，未傳送任何交易：{reason}',
    'Transaction stopped before signing — nothing was sent: {reason}': '交易在簽名前已停止，未傳送任何交易：{reason}',
    'The transaction context is not ready.': '交易上下文尚未就緒。'
  }
})

// Only the authored wrapper is translated. The provider/user reason is data,
// sanitized for the tool boundary but never passed through the dictionary.
export function formatAIPreflightFailure (operation, error) {
  const reason = sanitizeAIErrorMessage(error) || i18n.t('The transaction context is not ready.')
  return i18n.t(operation === 'deploy'
    ? 'Deployment stopped before signing — nothing was sent: {reason}'
    : 'Transaction stopped before signing — nothing was sent: {reason}', { reason })
}

const TRON_EXPLORERS = Object.freeze({
  main: 'https://tronscan.org/#/transaction/',
  nile: 'https://nile.tronscan.org/#/transaction/',
  shasta: 'https://shasta.tronscan.org/#/transaction/'
})

const KNOWN_NETWORKS = Object.freeze({
  main: 'TRON Mainnet',
  nile: 'TRON Nile',
  shasta: 'TRON Shasta'
})

export function normalizeAIProviderSelection (value) {
  const provider = String(value || '').trim()
  if (!provider) return null
  return provider === 'vm' || provider.startsWith('vm-') ? 'vm' : provider
}

// The Deploy & Run selector updates before an asynchronous TronLink permission /
// provider switch has finished. An AI request submitted in that short window must
// wait for the selected provider to become active instead of reporting the old VM
// as if it were the user's final choice.
export async function waitForAIExecutionContext ({ getActiveProvider, getSelectedProvider, timeoutMs = 10000, pollIntervalMs = 50, wait } = {}) {
  const sleep = wait || ((delay) => new Promise((resolve) => setTimeout(resolve, delay)))
  const readActive = () => normalizeAIProviderSelection(typeof getActiveProvider === 'function' ? getActiveProvider() : null)
  const readSelected = () => normalizeAIProviderSelection(typeof getSelectedProvider === 'function' ? getSelectedProvider() : null)
  let activeProvider = readActive()
  let selectedProvider = readSelected()
  let waitedMs = 0

  while (selectedProvider && selectedProvider !== activeProvider && waitedMs < timeoutMs) {
    const delay = Math.min(pollIntervalMs, timeoutMs - waitedMs)
    await sleep(delay)
    waitedMs += delay
    activeProvider = readActive()
    selectedProvider = readSelected()
  }

  return {
    activeProvider,
    selectedProvider,
    settled: !selectedProvider || selectedProvider === activeProvider,
    waitedMs
  }
}

export function sanitizeAIEndpoint (endpoint) {
  if (!endpoint) return null
  try {
    const parsed = new URL(String(endpoint))
    if (!['http:', 'https:', 'ws:', 'wss:'].includes(parsed.protocol)) return null
    // Host/path credentials and API-key query parameters must never enter the
    // AI tool transcript. Origin is enough to identify the active provider.
    return `${parsed.protocol}//${parsed.host}`
  } catch (e) { return null }
}

export function sanitizeAIErrorMessage (error) {
  if (!error) return null
  const text = String(error.message || error)
    .replace(/\b(?:https?|wss?):\/\/[^\s)]+/gi, (url) => sanitizeAIEndpoint(url) || '[redacted endpoint]')
    .replace(/\b(api[_-]?key|token|secret|authorization)=([^\s&]+)/gi, '$1=[redacted]')
    .replace(/\bBearer\s+[^\s]+/gi, 'Bearer [redacted]')
    .replace(/\s+/g, ' ')
    .trim()
  return text.slice(0, 300) || null
}

// Network identity is security-sensitive: accept only the genesis-derived ID
// produced by ExecutionContext. Never infer mainnet/Nile/Shasta from a host,
// provider label, account, or a previous task.
export function normalizeAIEnvironment ({ provider, networkStatus, walletState, accounts = [], selectedAccount, endpoint, vmProfile } = {}) {
  const providerKind = String(provider || 'unknown')
  if (providerKind === 'vm') {
    return {
      provider: 'vm',
      network: { known: true, stale: false, id: 'vm', name: 'JavaScript VM (Tron)' },
      walletState: 'not_applicable',
      accounts,
      selectedAccount: selectedAccount || accounts[0] || null,
      endpoint: null,
      executionProfile: vmProfile || 'fast',
      error: null
    }
  }

  const raw = networkStatus && networkStatus.network ? networkStatus.network : networkStatus
  const rawId = raw && raw.id != null ? String(raw.id).toLowerCase() : ''
  const known = Object.prototype.hasOwnProperty.call(KNOWN_NETWORKS, rawId)
  return {
    provider: providerKind,
    network: {
      known,
      stale: !!(raw && raw.stale),
      id: known ? rawId : null,
      name: known ? KNOWN_NETWORKS[rawId] : ((raw && raw.name && String(raw.name)) || 'Unknown')
    },
    walletState: walletState || (accounts.length ? 'connected' : 'unknown'),
    accounts,
    selectedAccount: selectedAccount || accounts[0] || null,
    endpoint: sanitizeAIEndpoint(endpoint),
    executionProfile: null,
    error: sanitizeAIErrorMessage(networkStatus && networkStatus.error)
  }
}

// A transaction hash only has meaning on the provider/network where it was
// broadcast. Status polling must therefore keep a fixed, genesis-derived
// identity for its whole lifetime; otherwise a wallet switch can query the new
// node while still rendering the old network's metadata and explorer link.
export function createAITransactionEnvironmentFingerprint (environment = {}) {
  const provider = String(environment.provider || '').trim()
  const network = environment.network || {}
  const networkId = network.id == null ? '' : String(network.id).trim().toLowerCase()
  const endpoint = sanitizeAIEndpoint(environment.endpoint)
  const providerTransitionPending = environment.providerTransition?.pending === true
  const valid = Boolean(
    provider &&
    provider !== 'unknown' &&
    networkId &&
    networkId !== 'unknown' &&
    network.stale !== true &&
    network.known !== false &&
    !providerTransitionPending
  )
  return { provider, networkId, endpoint, valid }
}

export function compareAITransactionEnvironmentFingerprints (expected, current) {
  if (!expected?.valid || !current?.valid) {
    return { ok: false, reason: 'The active provider or network could not be verified.' }
  }
  if (expected.provider !== current.provider) {
    return { ok: false, reason: 'The active provider changed during transaction status lookup.' }
  }
  if (expected.networkId !== current.networkId) {
    return { ok: false, reason: 'The active network changed during transaction status lookup.' }
  }
  if (expected.endpoint !== current.endpoint) {
    return { ok: false, reason: 'The active node endpoint changed during transaction status lookup.' }
  }
  return { ok: true, reason: null }
}

export function tronScanTransactionUrl (networkId, txHash) {
  const id = networkId && String(networkId).toLowerCase()
  const hash = txHash && String(txHash).trim().replace(/^0x/, '')
  return id && hash && TRON_EXPLORERS[id] ? TRON_EXPLORERS[id] + hash : null
}

const normalizedTransactionHash = (value) => typeof value === 'string' ? value.trim().replace(/^0x/i, '').toLowerCase() : ''

const classifyReceipt = (receipt, transaction, txHash) => {
  if (transactionStatus.isSuccessfulReceipt(receipt)) return 'success'
  if (transactionStatus.isFailedReceipt(receipt)) return 'reverted'
  const nativeStatus = transactionStatus.classifyNativeTransfer(receipt, transaction, txHash)
  if (nativeStatus) return nativeStatus
  // FullNode can expose the transaction/block before receipt.result is
  // populated. Inclusion alone is not execution success: keep polling instead
  // of publishing a false final result or encouraging a duplicate submission.
  if (receipt.id || receipt.blockNumber != null || receipt.block_number != null || receipt.transactionHash) return 'pending'
  return 'unknown'
}

export function normalizeAITransactionStatus ({ txHash, networkId, transaction, receipt, error, transactionExpiration, now = Date.now() } = {}) {
  const hash = String(txHash || '').trim().replace(/^0x/, '')
  if (receipt && (receipt.id || receipt.transactionHash) && normalizedTransactionHash(receipt.id || receipt.transactionHash) !== normalizedTransactionHash(hash)) {
    receipt = null
    error = new Error('The node returned a receipt for a different transaction. Query this hash again without resubmitting.')
  }
  let status
  if (error) status = 'unknown'
  else if (receipt && Object.keys(receipt).length) status = classifyReceipt(receipt, transaction, hash)
  else if (transaction && Object.keys(transaction).length) status = 'pending'
  else status = 'not_found'
  const expiration = Number.isSafeInteger(transactionExpiration) && transactionExpiration > 0 ? transactionExpiration : null
  if (status === 'not_found' && expiration !== null && now >= expiration) status = 'expired'

  const resourceCost = createTronResourceCostSummary(receipt)
  const result = {
    ok: status !== 'unknown',
    txHash: hash,
    status,
    blockNumber: (receipt && (receipt.blockNumber ?? receipt.block_number)) ?? null,
    energyUsed: resourceCost.energyUsageTotal,
    feeSun: resourceCost.feeSun,
    resourceUsage: resourceCost,
    explorerUrl: tronScanTransactionUrl(networkId, hash),
    error: sanitizeAIErrorMessage(error)
  }
  if (['success', 'reverted'].includes(status) && receipt) {
    const evidence = {}
    if (Array.isArray(receipt.logs) || Array.isArray(receipt.log)) {
      evidence.logs = transactionHistory.normalizeLogs(receipt)
      if (!Array.isArray(receipt.logs)) {
        // Native FullNode logs use bare hex. Match the normal runner's EVM
        // evidence without mutating the provider response. Bound first, then
        // bound again after prefixing so neither work nor exported data grows.
        const hex = value => typeof value === 'string' && !/^0x/i.test(value) ? `0x${value}` : value
        evidence.logs = transactionHistory.normalizeLogs({
          logs: evidence.logs.map((log, index) => ({
            ...log,
            address: hex(log.address),
            data: hex(log.data || ''),
            topics: Array.isArray(receipt.log[index]?.topics) ? log.topics.map(hex) : ['0x']
          }))
        })
      }
      evidence.eventLogCount = (Array.isArray(receipt.logs) ? receipt.logs : receipt.log).length
      evidence.eventsTruncated = evidence.logs.length < evidence.eventLogCount
    }
    const address = receipt.contractAddress || receipt.contract_address
    if (typeof address === 'string' && address.length <= 128) evidence.contractAddress = address.replace(/^41(?=[a-f0-9]{40}$)/i, '0x')
    result.receiptEvidence = evidence
  }
  if (expiration !== null) result.transactionExpiration = expiration
  if (status === 'pending' || status === 'unknown') {
    result.userAction = 'Wait, then query this transaction hash again. Do not resubmit the transaction blindly.'
  } else if (status === 'not_found') {
    result.userAction = 'Verify the transaction hash and selected network before considering any resubmission.'
  } else if (status === 'expired') {
    result.userAction = 'The signed transaction has expired and this node did not find it. Confirm the original hash on the correct network and explorer before creating a new transaction; expiry does not rule out earlier inclusion.'
  }
  return result
}

// A broadcast can be visible through getTransaction a few seconds before its
// receipt is indexed. Resolve that short propagation window here so the first
// status check after deploy does not turn a successful transaction into a
// misleading final "PENDING" summary. This remains read-only and never retries
// or resubmits the transaction itself.
export async function waitForAITransactionFinality ({ lookup, maxAttempts = 6, pollIntervalMs = 2000, wait } = {}) {
  if (typeof lookup !== 'function') throw new Error('A transaction status lookup is required.')
  const attempts = Math.max(1, Math.min(6, Number.isFinite(maxAttempts) ? Math.floor(maxAttempts) : 6))
  const interval = Math.max(0, Math.min(5000, Number.isFinite(pollIntervalMs) ? Math.floor(pollIntervalMs) : 2000))
  const sleep = wait || ((delay) => new Promise((resolve) => setTimeout(resolve, delay)))
  let result

  for (let attempt = 1; attempt <= attempts; attempt++) {
    result = await lookup()
    if (!result || result.status !== 'pending' || attempt === attempts) {
      return { ...result, lookupAttempts: attempt }
    }
    await sleep(interval)
  }

  return { ...result, lookupAttempts: attempts }
}

// Convert a decimal TRX balance to SUN without floating-point rounding. This
// is used only for a conservative affordability check in preflight.
export function trxBalanceToSun (balance) {
  const text = String(balance == null ? '' : balance).trim()
  if (!/^\d+(?:\.\d+)?$/.test(text)) return null
  const parts = text.split('.')
  const fraction = (parts[1] || '').padEnd(6, '0').slice(0, 6)
  try { return (BigInt(parts[0]) * BigInt(1000000) + BigInt(fraction || 0)).toString() } catch (e) { return null }
}

// Compare exact SUN values, never floating-point TRX or the fee-limit cap.
// A known energy-only estimate is a lower bound, not a fabricated total.
export function getAIAffordabilityIssue ({ balanceSun, valueSun, resourceEstimate, networkId } = {}) {
  const unsignedSun = value => {
    if (value == null || (typeof value === 'number' && !Number.isSafeInteger(value))) return null
    const text = String(value)
    return /^\d+$/.test(text) ? BigInt(text) : null
  }
  const balance = unsignedSun(balanceSun)
  const value = unsignedSun(valueSun)
  const estimate = resourceEstimate?.status === 'available' ? resourceEstimate : {}
  const total = unsignedSun(estimate.estimatedTotalCostSun)
  const minimum = total ?? unsignedSun(estimate.estimatedEnergyCostSun)
  if (balance != null && value != null && minimum != null && value + minimum > balance) {
    return {
      severity: networkId === 'main' ? 'blocker' : 'warning',
      code: 'INSUFFICIENT_TOTAL_BALANCE',
      balanceSun: balance.toString(),
      requiredSun: (value + minimum).toString(),
      partialEstimate: total == null,
      message: `The sender balance (${balance} SUN) is lower than the transaction value plus ${total == null ? 'known minimum resource burn' : 'estimated total burn'} (${value + minimum} SUN).${total == null ? ' The full transaction cost is still unknown.' : ''}`
    }
  }
  if (balance == null || value == null || total == null) {
    return {
      severity: 'warning',
      code: 'AFFORDABILITY_UNKNOWN',
      message: 'Transaction affordability cannot be confirmed: the balance or full resource burn estimate is unavailable. Check the wallet balance and fee allowance before signing.'
    }
  }
  return null
}

export function formatAIPreflightSummary (report = {}) {
  const env = report.environment || {}
  const network = env.network || {}
  const estimate = report.resourceEstimate || {}
  const issues = Array.isArray(report.issues) ? report.issues : []
  let feeLimit = 'unavailable'
  if (report.feeLimitSun != null) {
    const sun = String(report.feeLimitSun)
    try {
      const raw = BigInt(sun)
      const whole = raw / BigInt(1000000)
      const fraction = (raw % BigInt(1000000)).toString().padStart(6, '0').replace(/0+$/, '')
      feeLimit = `${sun} SUN (${whole.toString()}${fraction ? '.' + fraction : ''} TRX maximum)`
    } catch (e) {
      feeLimit = `${sun} SUN`
    }
  }
  const lines = [
    `Environment: ${network.name || 'Unknown'} (${env.provider || 'unknown'})`,
    `From: ${report.from || '(unavailable)'}`,
    `Value: ${report.valueSun || '0'} SUN`,
    `Balance: ${report.balanceTrx != null ? report.balanceTrx + ' TRX' : 'unavailable'}`,
    `Fee limit: ${feeLimit}`,
    `Energy estimate: ${estimate.status === 'available' ? estimate.energyRequired : 'unavailable'}`
  ]
  if (report.target?.sourceFile) lines.push(`Source file: ${report.target.sourceFile}`)
  if (estimate.estimatedEnergyCostSun != null) {
    lines.push(`Estimated energy cost: ${estimate.estimatedEnergyCostSun} SUN at ${estimate.energyPriceSun || 'unknown'} SUN/energy`)
    if (estimate.estimatedTotalCostSun == null) lines.push('Only energy cost is estimated. Bandwidth is not included; total transaction cost is unknown.')
  }
  if (estimate.estimatedBandwidthCostSun != null) {
    lines.push(`Estimated bandwidth cost: ${estimate.estimatedBandwidthCostSun} SUN at ${estimate.bandwidthPriceSun || 'unknown'} SUN/byte`)
  }
  if (estimate.estimatedTotalCostSun != null) lines.push(`Estimated total burn cost: ${estimate.estimatedTotalCostSun} SUN (resource-covered portions excluded)`)
  if (estimate.energyAvailable != null || estimate.bandwidthAvailable != null) {
    lines.push(`Account resources at estimate: energy available ${estimate.energyAvailable ?? 'unknown'}, bandwidth available ${estimate.bandwidthAvailable ?? 'unknown'}`)
  }
  if (estimate.expiresAt != null) lines.push(`Estimate validity: until ${new Date(estimate.expiresAt).toISOString()}`)
  if (issues.length) lines.push(`Issues: ${issues.map((item) => item.message).join('; ')}`)
  return lines.join('\n')
}

const canonicalize = (value) => {
  if (typeof value === 'bigint') return value.toString()
  if (Array.isArray(value)) return value.map(canonicalize)
  if (!value || typeof value !== 'object') return value
  return Object.keys(value).sort().reduce((out, key) => {
    if (value[key] !== undefined) out[key] = canonicalize(value[key])
    return out
  }, {})
}

// Keep the preflight estimate in the approval envelope so the final context
// check can skip a duplicate estimateenergy RPC without losing the numbers
// needed by the transaction journal.  Do not copy the provider's raw snapshot
// or arbitrary fields into an approval record.
const approvalResourceEstimate = (estimate) => {
  if (!estimate || typeof estimate !== 'object' || Array.isArray(estimate)) return null
  const value = (field, max = 80) => estimate[field] == null ? null : String(estimate[field]).slice(0, max)
  const number = (field) => Number.isSafeInteger(estimate[field]) ? estimate[field] : null
  return {
    status: estimate.status === 'available' ? 'available' : 'unavailable',
    reason: value('reason', 300),
    source: value('source', 64),
    energyRequired: value('energyRequired'),
    bandwidthBytes: value('bandwidthBytes'),
    energyPriceSun: value('energyPriceSun'),
    bandwidthPriceSun: value('bandwidthPriceSun'),
    estimatedEnergyCostSun: value('estimatedEnergyCostSun'),
    estimatedBandwidthCostSun: value('estimatedBandwidthCostSun'),
    estimatedTotalCostSun: value('estimatedTotalCostSun'),
    energyAvailable: value('energyAvailable'),
    bandwidthAvailable: value('bandwidthAvailable'),
    chargeableEnergy: value('chargeableEnergy'),
    chargeableBandwidth: value('chargeableBandwidth'),
    coveredEnergy: value('coveredEnergy'),
    coveredBandwidth: value('coveredBandwidth'),
    observedAt: number('observedAt'),
    expiresAt: number('expiresAt'),
    contextFingerprint: value('contextFingerprint', 500)
  }
}

export function createAIApprovalSnapshot ({ environment, operation, target, from, valueSun, tokenId, tokenValue, feeLimitSun, reviewContext, resourceEstimate } = {}) {
  const network = environment && environment.network ? environment.network : {}
  return canonicalize({
    schemaVersion: 1,
    operation: operation || null,
    reviewContext: reviewContext || null,
    provider: (environment && environment.provider) || 'unknown',
    networkId: network.id || null,
    networkKnown: network.known === true,
    networkStale: network.stale === true,
    account: from || null,
    target: target || null,
    valueSun: valueSun == null ? '0' : String(valueSun),
    tokenId: tokenId == null ? null : String(tokenId),
    tokenValue: tokenValue == null ? null : String(tokenValue),
    feeLimitSun: feeLimitSun == null ? null : String(feeLimitSun),
    resourceEstimate: approvalResourceEstimate(resourceEstimate)
  })
}

export function compareAIApprovalSnapshots (approved, current) {
  if (!approved || !current || approved.schemaVersion !== 1 || current.schemaVersion !== 1) {
    return { ok: false, reason: 'The approval snapshot is missing or unsupported.' }
  }
  const approvedText = JSON.stringify(canonicalize(approved))
  const currentText = JSON.stringify(canonicalize(current))
  return approvedText === currentText
    ? { ok: true, reason: null }
    : { ok: false, reason: 'The workspace, Review mode, network, account, transaction parameters, fee limit, or compiled artifact changed after approval.' }
}
