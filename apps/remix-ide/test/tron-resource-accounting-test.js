/* Copyright 2026 [TronIDE]. Licensed under the Apache License, Version 2.0. */

'use strict'

const test = require('tape')
const {
  createTronResourceEstimate,
  normalizeTronResourceUsage,
  estimateCostRange,
  normalizeTronResourceSnapshot,
  reconcileTronResourceEstimate
} = require('../src/app/lib/tron-resource-accounting')

test('resource accounting keeps unknown prices unknown and applies account coverage', (t) => {
  const snapshot = normalizeTronResourceSnapshot({
    energy_limit: '1000',
    energy_used: '100',
    free_net_limit: '500',
    free_net_used: '50',
    net_limit: '200',
    net_used: '20',
    energy_price_sun: '420',
    bandwidth_price_sun: '1000',
    observedAt: 1000
  }, { observedAt: 1000, ttlMs: 30_000 })
  const estimate = createTronResourceEstimate({
    energyRequired: '1200',
    bandwidthBytes: '800',
    resourceSnapshot: snapshot,
    observedAt: 1000,
    contextFingerprint: { provider: 'injected', networkId: 'nile' }
  })
  t.equal(estimate.energyAvailable, '900', 'energy availability is limit minus used')
  t.equal(estimate.chargeableEnergy, '300', 'only energy above the account allowance is chargeable')
  t.equal(estimate.coveredEnergy, '900', 'covered energy is retained for audit')
  t.equal(estimate.bandwidthAvailable, '630', 'free and staked bandwidth are combined')
  t.equal(estimate.chargeableBandwidth, '170', 'bandwidth above the allowance is chargeable')
  t.equal(estimate.estimatedTotalCostSun, String(300n * 420n + 170n * 1000n), 'cost uses only chargeable resources')
  t.equal(estimate.energyAvailabilitySource, 'account-limit', 'account limit is preferred so delegated energy is not double counted')

  const delegatedOnly = normalizeTronResourceSnapshot({ DelegatedEnergy: '250', EnergyPriceSun: '420' }, { observedAt: 1000, ttlMs: 30_000 })
  const delegatedEstimate = createTronResourceEstimate({ energyRequired: '300', bandwidthBytes: '0', resourceSnapshot: delegatedOnly, observedAt: 1000 })
  t.equal(delegatedEstimate.energyAvailable, '250', 'delegated energy is used when an adapter omits total account limits')
  t.equal(delegatedEstimate.energyAvailabilitySource, 'delegated-fallback', 'delegated fallback is explicit in the audit result')

  const overLimit = createTronResourceEstimate({
    energyRequired: '10',
    resourceSnapshot: normalizeTronResourceSnapshot({ energyLimit: '100', energyUsed: '120', energyPriceSun: '420' }, { observedAt: 1000 })
  })
  t.equal(overLimit.energyAvailable, '0', 'usage above a reported limit is treated as exhausted, not as extra allowance')
  t.end()
})

test('resource accounting fails closed for unknown fields and stale/context-shifted estimates', (t) => {
  const unavailable = createTronResourceEstimate({ energyRequired: '100', bandwidthBytes: '20', energyPriceSun: null, bandwidthPriceSun: null })
  t.equal(unavailable.estimatedTotalCostSun, null, 'unknown prices do not become zero')
  t.equal(estimateCostRange({ energyRequired: '100', bandwidthBytes: '20', energyPriceSun: null, bandwidthPriceSun: '1000' }).status, 'unavailable', 'partial prices produce an unavailable range')

  const estimate = createTronResourceEstimate({ energyRequired: '100', bandwidthBytes: '20', energyPriceSun: '420', bandwidthPriceSun: '1000', observedAt: 1000, ttlMs: 10, contextFingerprint: { provider: 'injected', networkId: 'nile' } })
  const receipt = { result: 'SUCCESS', energy_usage_total: '120', net_usage: '25', fee: '50000' }
  const stale = reconcileTronResourceEstimate(estimate, receipt, { now: 1011, contextFingerprint: { provider: 'injected', networkId: 'nile' } })
  t.equal(stale.ok, false, 'expired estimates cannot be treated as approved')
  t.equal(stale.stale, true, 'expiry is explicit')
  const shifted = reconcileTronResourceEstimate(estimate, receipt, { now: 1001, contextFingerprint: { provider: 'injected', networkId: 'main' } })
  t.equal(shifted.contextMatches, false, 'provider/network changes invalidate the estimate')
  t.match(shifted.explanation, /provider, network, account|parameters/i, 'context mismatch has an actionable explanation')
  t.end()
})


test('successful TRON proto3 receipts distinguish omitted zero fees from unknown data', t => {
  const receipt = { id: 'ab'.repeat(32), blockNumber: 71757050, contractResult: [''], receipt: { result: 'SUCCESS', energy_usage: 64710, energy_usage_total: 64710, net_usage: 712 } }
  t.equal(normalizeTronResourceUsage(receipt).feeSun, '0', 'resource-covered successful receipt has zero SUN fee')
  t.equal(normalizeTronResourceUsage({ ...receipt, fee: 123 }).feeSun, '123', 'charged fee is not changed')
  for (const info of [{}, { receipt: { result: 'SUCCESS' } }, { ...receipt, id: '' }, { ...receipt, blockNumber: null }, { ...receipt, contractResult: [] }, { ...receipt, fee: null }, { ...receipt, fee: -1 }, { ...receipt, receipt: { result: 'FAILED' } }, { ...receipt, receipt: { result: 'SUCCESS', energy_fee: 50 } }]) {
    t.equal(normalizeTronResourceUsage(info).feeSun, null, 'missing, failed or inconsistent receipt stays unknown')
  }
  t.end()
})


test('FullNode omitted zero usage does not charge for available account energy', t => {
  const snapshot = normalizeTronResourceSnapshot({ EnergyLimit: 1000, freeNetLimit: 600 })
  const result = createTronResourceEstimate({ energyRequired: '100', energyPriceSun: '100', resourceSnapshot: snapshot })
  t.equal(result.energyAvailable, '1000')
  t.equal(result.estimatedEnergyCostSun, '0')
  const malformed = createTronResourceEstimate({ energyRequired: '100', energyPriceSun: '100', resourceSnapshot: normalizeTronResourceSnapshot({ EnergyLimit: 1000, EnergyUsed: 'invalid' }) })
  t.equal(malformed.energyAvailable, null, 'malformed is not the same as an omitted protobuf default')
  t.equal(normalizeTronResourceSnapshot(null).energyUsed, null, 'an unavailable response stays unknown')
  t.end()
})
