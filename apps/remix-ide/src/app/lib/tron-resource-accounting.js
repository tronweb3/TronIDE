/*
 * Copyright 2026 [TronIDE]
 * Licensed under the Apache License, Version 2.0.
 */

'use strict'

// FullNode puts resource details under receipt while a few TronWeb wrappers
// copy fee to the top level. Read both shapes, keep decimal quantities as
// strings. Missing data stays unknown except the proto3 fee default on a
// complete successful node receipt (see defaultSuccessfulTronFee).
const decimal = (value) => {
  if (value === undefined || value === null || value === '') return null
  if (typeof value === 'number') return Number.isSafeInteger(value) && value >= 0 ? String(value) : null
  const text = String(value).trim()
  return /^\d+$/.test(text) ? text : null
}

const nonNegativeInteger = (value) => decimal(value)

const normalizeTimestamp = (value, fallback = Date.now()) => {
  const numeric = typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value) : Number(value)
  return Number.isSafeInteger(numeric) && numeric >= 0 ? numeric : fallback
}

const normalizeSource = (value) => {
  const source = String(value || '').trim().toLowerCase()
  return ['node', 'receipt', 'estimateenergy', 'client', 'unknown'].includes(source) ? source : 'unknown'
}

const firstDecimal = (...values) => {
  for (const value of values) {
    const normalized = decimal(value)
    if (normalized !== null) return normalized
  }
  return null
}

function defaultSuccessfulTronFee (info) {
  const receipt = info.receipt
  if (Object.prototype.hasOwnProperty.call(info, 'fee') ||
      !/^[a-f0-9]{64}$/i.test(info.id || '') ||
      !Number.isSafeInteger(info.blockNumber) || info.blockNumber <= 0 ||
      !Array.isArray(info.contractResult) || !info.contractResult.length ||
      receipt?.result !== 'SUCCESS' ||
      !['energy_fee', 'net_fee'].every(key => receipt[key] === undefined || receipt[key] === 0 || receipt[key] === '0')) return null
  // TRON TransactionInfo.fee is an int64 proto3 field; its zero value is omitted.
  return '0'
}

function normalizeTronResourceUsage (transactionInfo) {
  const info = transactionInfo && typeof transactionInfo === 'object' ? transactionInfo : {}
  const receipt = info.receipt && typeof info.receipt === 'object' ? info.receipt : {}
  return {
    energyUsageTotal: firstDecimal(receipt.energy_usage_total, info.energy_usage_total, info.energyUsageTotal),
    energyUsage: firstDecimal(receipt.energy_usage, info.energy_usage, info.energyUsage),
    originEnergyUsage: firstDecimal(receipt.origin_energy_usage, info.origin_energy_usage, info.originEnergyUsage),
    energyPenaltyTotal: firstDecimal(receipt.energy_penalty_total, info.energy_penalty_total, info.energyPenaltyTotal),
    energyFeeSun: firstDecimal(receipt.energy_fee, info.energy_fee, info.energyFeeSun),
    netUsage: firstDecimal(receipt.net_usage, info.net_usage, info.netUsage),
    netFeeSun: firstDecimal(receipt.net_fee, info.net_fee, info.netFeeSun),
    feeSun: firstDecimal(info.fee, receipt.fee, info.feeSun, info.actualFeeSun, defaultSuccessfulTronFee(info))
  }
}

/**
 * Normalize the account/contract resource snapshot returned by a FullNode.
 * Unknown values stay null. The observed/expiry timestamps allow callers to
 * reject stale prices and delegation information instead of using it as if it
 * were current.
 */
function normalizeTronResourceSnapshot (snapshot, { source = 'node', observedAt, ttlMs = 30000 } = {}) {
  const value = snapshot && typeof snapshot === 'object' ? snapshot : {}
  const timestamp = normalizeTimestamp(observedAt || value.observedAt || value.timestamp)
  const ttl = Number.isSafeInteger(ttlMs) && ttlMs >= 0 ? Math.min(ttlMs, 24 * 60 * 60 * 1000) : 30000
  // FullNode protobuf JSON omits zero usage. Only supply that default for a
  // known limit and absent fields, never for malformed/null values or no reply.
  const used = (limit, ...values) => values.every(value => value === undefined) && limit !== null ? '0' : firstDecimal(...values)
  const energyLimit = firstDecimal(value.energyLimit, value.energy_limit, value.EnergyLimit)
  const netLimit = firstDecimal(value.netLimit, value.net_limit, value.NetLimit)
  const freeNetLimit = firstDecimal(value.freeNetLimit, value.free_net_limit, value.FreeNetLimit)
  return {
    schemaVersion: 1,
    source: normalizeSource(source || value.source),
    observedAt: timestamp,
    expiresAt: timestamp + ttl,
    // TronWeb's getAccountResources uses PascalCase for the account-owned
    // limits while custom gateways commonly normalise them to snake/camel
    // case.  Accept all documented shapes without coercing missing values.
    freeNetLimit,
    freeNetUsed: used(freeNetLimit, value.freeNetUsed, value.free_net_used, value.FreeNetUsed),
    netLimit,
    netUsed: used(netLimit, value.netUsed, value.net_used, value.NetUsed),
    energyLimit,
    energyUsed: used(energyLimit, value.energyUsed, value.energy_used, value.EnergyUsed),
    // Delegated/acquired fields are retained separately.  EnergyLimit already
    // includes them on a FullNode response when present, so callers must not
    // add them a second time to the account allowance.
    delegatedEnergy: firstDecimal(value.delegatedEnergy, value.delegated_energy, value.DelegatedEnergy, value.delegatedEnergyLimit, value.DelegatedEnergyLimit),
    acquiredEnergy: firstDecimal(value.acquiredEnergy, value.acquired_energy, value.AcquiredEnergy, value.acquiredEnergyLimit, value.AcquiredEnergyLimit),
    tronPower: firstDecimal(value.tronPower, value.tron_power, value.TronPower),
    balanceSun: firstDecimal(value.balanceSun, value.balance, value.balance_sun, value.Balance),
    energyPriceSun: firstDecimal(value.energyPriceSun, value.energy_price_sun, value.EnergyPriceSun),
    bandwidthPriceSun: firstDecimal(value.bandwidthPriceSun, value.bandwidth_price_sun, value.BandwidthPriceSun)
  }
}

const availableDecimal = (limit, used) => {
  if (!/^\d+$/.test(String(limit || '')) || !/^\d+$/.test(String(used || ''))) return null
  try {
    const allowance = BigInt(String(limit))
    const consumed = BigInt(String(used))
    // A node can briefly report a usage value above its limit while the
    // account snapshot is being refreshed. Treat that as exhausted rather
    // than taking an absolute difference and overstating free resources.
    return (allowance > consumed ? allowance - consumed : 0n).toString()
  } catch (error) {
    return null
  }
}

function resourceSnapshotIsFresh (snapshot, { now = Date.now() } = {}) {
  return Boolean(snapshot && Number.isSafeInteger(snapshot.expiresAt) && normalizeTimestamp(now) <= snapshot.expiresAt)
}

function multiplyDecimal (left, right) {
  if (!/^\d+$/.test(String(left || '')) || !/^\d+$/.test(String(right || ''))) return null
  try { return (BigInt(String(left)) * BigInt(String(right))).toString() } catch (error) { return null }
}

function subtractDecimal (left, right) {
  if (!/^\d+$/.test(String(left || '')) || !/^\d+$/.test(String(right || ''))) return null
  try {
    const value = BigInt(String(left)) - BigInt(String(right))
    return (value < 0n ? -value : value).toString()
  } catch (error) { return null }
}

function signedSubtractDecimal (left, right) {
  if (!/^\d+$/.test(String(left || '')) || !/^\d+$/.test(String(right || ''))) return null
  try { return (BigInt(String(left)) - BigInt(String(right))).toString() } catch (error) { return null }
}

function addDecimal (left, right) {
  if (!/^\d+$/.test(String(left || '')) || !/^\d+$/.test(String(right || ''))) return null
  try { return (BigInt(String(left)) + BigInt(String(right))).toString() } catch (error) { return null }
}

/**
 * Build an estimate that can safely be attached to an approval snapshot.
 * Component costs are only calculated when both the quantity and its price
 * are known; an unknown field is never silently treated as zero.
 */
function createTronResourceEstimate ({
  energyRequired,
  bandwidthBytes,
  energyPriceSun,
  bandwidthPriceSun,
  resourceSnapshot,
  source = 'estimateenergy',
  observedAt,
  ttlMs = 30000,
  contextFingerprint = null
} = {}) {
  const energy = nonNegativeInteger(energyRequired)
  const bandwidth = nonNegativeInteger(bandwidthBytes)
  const energyPrice = nonNegativeInteger(energyPriceSun ?? resourceSnapshot?.energyPriceSun)
  const bandwidthPrice = nonNegativeInteger(bandwidthPriceSun ?? resourceSnapshot?.bandwidthPriceSun)
  const snapshot = resourceSnapshot
    ? normalizeTronResourceSnapshot(resourceSnapshot, { source: resourceSnapshot.source || 'node', observedAt: resourceSnapshot.observedAt, ttlMs })
    : null
  const timestamp = normalizeTimestamp(observedAt || snapshot?.observedAt)
  const ttl = Number.isSafeInteger(ttlMs) && ttlMs >= 0 ? Math.min(ttlMs, 24 * 60 * 60 * 1000) : 30000
  const accountEnergyAvailable = availableDecimal(snapshot?.energyLimit, snapshot?.energyUsed)
  // A few node adapters expose only delegated/acquired energy.  Use that as a
  // clearly labelled fallback, but never add it to EnergyLimit when the total
  // account allowance is available (which would double count delegation).
  const delegatedEnergyAvailable = snapshot?.delegatedEnergy || snapshot?.acquiredEnergy || null
  const energyAvailable = accountEnergyAvailable !== null ? accountEnergyAvailable : delegatedEnergyAvailable
  const energyAvailabilitySource = accountEnergyAvailable !== null
    ? 'account-limit'
    : delegatedEnergyAvailable !== null ? 'delegated-fallback' : null
  const bandwidthAvailable = availableDecimal(
    snapshot && snapshot.freeNetLimit !== null && snapshot.netLimit !== null
      ? addDecimal(snapshot.freeNetLimit, snapshot.netLimit)
      : null,
    snapshot && snapshot.freeNetUsed !== null && snapshot.netUsed !== null
      ? addDecimal(snapshot.freeNetUsed, snapshot.netUsed)
      : null
  )
  const chargeableEnergy = energy !== null && energyAvailable !== null
    ? (BigInt(energy) > BigInt(energyAvailable) ? (BigInt(energy) - BigInt(energyAvailable)).toString() : '0')
    : energy
  const chargeableBandwidth = bandwidth !== null && bandwidthAvailable !== null
    ? (BigInt(bandwidth) > BigInt(bandwidthAvailable) ? (BigInt(bandwidth) - BigInt(bandwidthAvailable)).toString() : '0')
    : bandwidth
  const coveredEnergy = energy !== null && chargeableEnergy !== null ? subtractDecimal(energy, chargeableEnergy) : null
  const coveredBandwidth = bandwidth !== null && chargeableBandwidth !== null ? subtractDecimal(bandwidth, chargeableBandwidth) : null
  const chargeableEnergyCost = multiplyDecimal(chargeableEnergy, energyPrice)
  const bandwidthCost = multiplyDecimal(chargeableBandwidth, bandwidthPrice)
  const energyCostForTotal = chargeableEnergyCost
  const totalCost = energyCostForTotal !== null && bandwidthCost !== null ? addDecimal(energyCostForTotal, bandwidthCost) : null
  const fingerprint = contextFingerprint && typeof contextFingerprint === 'object'
    ? JSON.stringify(contextFingerprint)
    : (contextFingerprint || null)
  return Object.freeze({
    schemaVersion: 1,
    status: energy !== null || bandwidth !== null ? 'available' : 'unavailable',
    source: normalizeSource(source),
    observedAt: timestamp,
    expiresAt: timestamp + ttl,
    contextFingerprint: fingerprint,
    energyRequired: energy,
    bandwidthBytes: bandwidth,
    energyPriceSun: energyPrice,
    bandwidthPriceSun: bandwidthPrice,
    estimatedEnergyCostSun: chargeableEnergyCost,
    estimatedBandwidthCostSun: bandwidthCost,
    estimatedTotalCostSun: totalCost,
    priceSource: energyPrice !== null || bandwidthPrice !== null ? (snapshot?.source || normalizeSource(source)) : null,
    accountResources: snapshot,
    energyAvailable,
    energyAvailabilitySource,
    bandwidthAvailable,
    chargeableEnergy,
    chargeableBandwidth,
    coveredEnergy,
    coveredBandwidth
  })
}

function estimateCostRange ({ energyRequired, bandwidthBytes, energyPriceSun, bandwidthPriceSun, feeLimitSun, uncertaintyBps = 0 } = {}) {
  const estimate = createTronResourceEstimate({ energyRequired, bandwidthBytes, energyPriceSun, bandwidthPriceSun })
  const uncertainty = Number.isSafeInteger(uncertaintyBps) && uncertaintyBps >= 0 ? Math.min(uncertaintyBps, 10000) : 0
  if (estimate.estimatedTotalCostSun === null) {
    return {
      status: 'unavailable',
      minSun: null,
      maxSun: null,
      feeLimitSun: nonNegativeInteger(feeLimitSun),
      reason: 'A complete energy and bandwidth price/usage set was not available.'
    }
  }
  const raw = BigInt(estimate.estimatedTotalCostSun)
  const spread = raw * BigInt(uncertainty) / 10000n
  return {
    status: 'available',
    minSun: (raw > spread ? raw - spread : 0n).toString(),
    maxSun: (raw + spread).toString(),
    feeLimitSun: nonNegativeInteger(feeLimitSun),
    reason: null
  }
}

/**
 * Reconcile a pre-sign estimate with a receipt. A mismatched context or
 * expired estimate is reported explicitly and never folded into a false zero.
 */
function reconcileTronResourceEstimate (estimate, transactionInfo, { contextFingerprint = null, now = Date.now() } = {}) {
  const summary = createTronResourceCostSummary(transactionInfo)
  const normalized = estimate && typeof estimate === 'object' ? estimate : null
  const currentFingerprint = contextFingerprint && typeof contextFingerprint === 'object'
    ? JSON.stringify(contextFingerprint)
    : (contextFingerprint || null)
  const contextMatches = !normalized?.contextFingerprint || !currentFingerprint || normalized.contextFingerprint === currentFingerprint
  const fresh = resourceSnapshotIsFresh(normalized, { now })
  return {
    ok: Boolean(normalized && contextMatches && fresh),
    stale: normalized ? !fresh : true,
    contextMatches,
    estimate: normalized,
    actual: summary,
    energyDelta: signedSubtractDecimal(summary.energyUsageTotal, normalized?.energyRequired),
    energyDeltaAbsolute: subtractDecimal(summary.energyUsageTotal, normalized?.energyRequired),
    feeDeltaSun: signedSubtractDecimal(summary.actualFeeSun, normalized?.estimatedTotalCostSun),
    explanation: !normalized
      ? 'No pre-sign estimate was recorded.'
      : !contextMatches
        ? 'The provider, network, account, or transaction parameters changed after estimation.'
        : !fresh
          ? 'The resource estimate expired before the receipt was received.'
          : null
  }
}

/**
 * Produce an auditable cost record. `feeSun` is the actual total fee from the
 * receipt; it is intentionally separate from an estimate and from fee_limit.
 */
function createTronResourceCostSummary (transactionInfo, { estimatedEnergyRequired, energyPriceSun, bandwidthPriceSun } = {}) {
  const resources = normalizeTronResourceUsage(transactionInfo)
  const estimated = decimal(estimatedEnergyRequired)
  const energyPrice = decimal(energyPriceSun)
  const bandwidthPrice = decimal(bandwidthPriceSun)
  const estimatedEnergyCostSun = multiplyDecimal(estimated, energyPrice)
  const estimatedBandwidthCostSun = multiplyDecimal(resources.netUsage, bandwidthPrice)
  const estimatedTotalCostSun = estimatedEnergyCostSun !== null && estimatedBandwidthCostSun !== null
    ? addDecimal(estimatedEnergyCostSun, estimatedBandwidthCostSun)
    : null
  return {
    ...resources,
    estimatedEnergyRequired: estimated,
    energyPriceSun: energyPrice,
    bandwidthPriceSun: bandwidthPrice,
    estimatedEnergyCostSun,
    estimatedBandwidthCostSun,
    estimatedTotalCostSun,
    energyEstimateDelta: subtractDecimal(resources.energyUsageTotal, estimated),
    energyEstimateDeltaSigned: signedSubtractDecimal(resources.energyUsageTotal, estimated),
    actualFeeSun: resources.feeSun
  }
}

module.exports = {
  addDecimal,
  createTronResourceCostSummary,
  createTronResourceEstimate,
  estimateCostRange,
  normalizeTronResourceSnapshot,
  normalizeTronResourceUsage,
  reconcileTronResourceEstimate,
  resourceSnapshotIsFresh,
  signedSubtractDecimal
}
