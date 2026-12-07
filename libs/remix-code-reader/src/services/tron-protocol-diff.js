/* Copyright 2026 [TronIDE]
 * Licensed under the Apache License, Version 2.0.
 */

// Deterministic protocol fixtures and knowledge-evaluation helpers.  The
// runner never treats a browser/VM result as node equivalence: a result is
// marked `verified` only when the caller supplies an explicit node identity.

export const PROTOCOL_DIFF_SCHEMA_VERSION = 1
export const PROTOCOL_DIFF_FIXTURES = Object.freeze([
  Object.freeze({ id: 'resource-cost', area: 'resources', description: 'Energy and bandwidth costs are added once.', input: { energyRequired: '100', bandwidthBytes: '20', energyPriceSun: '420', bandwidthPriceSun: '1000' }, expected: { estimatedTotalCostSun: '62000' } }),
  Object.freeze({ id: 'stake-delegation', area: 'stake', description: 'Delegated resources are reported separately from account-owned resources.', input: { owner: 'TOWNER', receiver: 'TRECEIVER', resource: 'ENERGY', amount: '1000' }, expected: { delegation: 'separate' } }),
  Object.freeze({ id: 'selfdestruct-policy', area: 'opcode', description: 'SELFDESTRUCT behaviour is identified as node-sensitive.', input: { opcode: 'SELFDESTRUCT' }, expected: { nodeSensitive: true } }),
  Object.freeze({ id: 'constant-call-path', area: 'execution', description: 'Constant-call and broadcast preparation use distinct paths.', input: { constantCall: true, broadcastPreparation: true }, expected: { paths: ['constant-call', 'broadcast-preparation'] } }),
  Object.freeze({ id: 'resource-limit', area: 'resources', description: 'An unknown resource price is not converted to zero.', input: { energyRequired: '100', bandwidthBytes: '20', energyPriceSun: null, bandwidthPriceSun: '1000' }, expected: { estimatedTotalCostSun: null } })
])

const canonical = (value) => {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') return Object.keys(value).sort().reduce((out, key) => { out[key] = canonical(value[key]); return out }, {})
  return value
}
const equal = (actual, expected) => JSON.stringify(canonical(actual)) === JSON.stringify(canonical(expected))
// eslint-disable-next-line no-control-regex -- Strip control characters from bounded diagnostic text.
const bounded = (value, max = 200) => String(value == null ? '' : value).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max)

const decimal = (value, label) => {
  if (value === null || value === undefined || value === '') return null
  const text = String(value)
  if (!/^\d+$/.test(text) || text.length > 78) throw new Error(`${label} must be a non-negative integer.`)
  return BigInt(text)
}

/**
 * Compute the deterministic part of the protocol fixtures without consulting
 * their expected output.  The expected values remain an independent oracle;
 * the product adapter must not turn them into a successful echo.
 */
export const calculateResourceCostSun = ({ energyRequired, bandwidthBytes, energyPriceSun, bandwidthPriceSun } = {}) => {
  const energy = decimal(energyRequired, 'energyRequired') || 0n
  const bandwidth = decimal(bandwidthBytes, 'bandwidthBytes') || 0n
  const energyPrice = decimal(energyPriceSun, 'energyPriceSun')
  const bandwidthPrice = decimal(bandwidthPriceSun, 'bandwidthPriceSun')
  if (energyPrice === null || bandwidthPrice === null) return null
  return (energy * energyPrice + bandwidth * bandwidthPrice).toString()
}

/**
 * Local protocol adapter used by the read-only tool.  It is deliberately
 * limited to deterministic math and policy classification; node/VM identity
 * is still required before a result can be marked verified.
 */
export const createProtocolLocalAdapter = () => async (input = {}) => {
  const area = String(input.area || '')
  if (Object.prototype.hasOwnProperty.call(input, 'energyRequired') || Object.prototype.hasOwnProperty.call(input, 'bandwidthBytes')) {
    return { estimatedTotalCostSun: calculateResourceCostSun(input) }
  }
  if (Object.prototype.hasOwnProperty.call(input, 'owner') || Object.prototype.hasOwnProperty.call(input, 'receiver')) {
    const owner = bounded(input.owner, 128)
    const receiver = bounded(input.receiver, 128)
    const amount = decimal(input.amount, 'amount')
    const resource = bounded(input.resource, 32).toUpperCase()
    if (!owner || !receiver || owner === receiver || amount === null || amount <= 0n || !['ENERGY', 'BANDWIDTH', 'TRON_POWER'].includes(resource)) return { delegation: 'invalid' }
    return { delegation: 'separate' }
  }
  if (Object.prototype.hasOwnProperty.call(input, 'opcode')) {
    return { nodeSensitive: bounded(input.opcode, 40).toUpperCase() === 'SELFDESTRUCT' }
  }
  if (Object.prototype.hasOwnProperty.call(input, 'constantCall') || Object.prototype.hasOwnProperty.call(input, 'broadcastPreparation')) {
    const paths = []
    if (input.constantCall === true) paths.push('constant-call')
    if (input.broadcastPreparation === true) paths.push('broadcast-preparation')
    return { paths }
  }
  if (area) return { status: 'unsupported', area }
  throw new Error('Unsupported local protocol fixture input.')
}

export const getProtocolDiffFixture = (id) => PROTOCOL_DIFF_FIXTURES.find((fixture) => fixture.id === bounded(id, 80)) || null

export async function runProtocolDiffFixture (fixture, { adapter, version = 'unknown', nodeIdentity = null } = {}) {
  const selected = typeof fixture === 'string' ? getProtocolDiffFixture(fixture) : fixture
  if (!selected || !selected.id || !selected.expected) return { ok: false, status: 'invalid', code: 'FIXTURE_INVALID', summary: 'Protocol fixture is missing or invalid.' }
  if (typeof adapter !== 'function') return { ok: false, status: 'not-verified', code: 'ADAPTER_UNAVAILABLE', fixtureId: selected.id, version: bounded(version), summary: 'No protocol adapter is configured; the fixture was not marked as passed.' }
  try {
    const actual = await adapter({ ...selected.input }, selected)
    const matched = equal(actual, selected.expected)
    const verified = matched && Boolean(nodeIdentity && typeof nodeIdentity === 'object' && nodeIdentity.network && nodeIdentity.nodeVersion)
    return { ok: matched, status: verified ? 'verified' : (matched ? 'local-only' : 'failed'), code: matched ? 'MATCH' : 'MISMATCH', fixtureId: selected.id, area: selected.area, version: bounded(version), nodeIdentity: verified ? { network: bounded(nodeIdentity.network, 64), nodeVersion: bounded(nodeIdentity.nodeVersion, 120), block: bounded(nodeIdentity.block, 80) || null } : null, expected: selected.expected, actual: actual && typeof actual === 'object' ? actual : { value: actual }, summary: matched ? (verified ? 'Fixture matched with an identified node.' : 'Fixture matched locally; node equivalence is not verified.') : 'Fixture output differs from the expected result.' }
  } catch (error) {
    return { ok: false, status: 'failed', code: 'ADAPTER_ERROR', fixtureId: selected.id, version: bounded(version), summary: 'Protocol adapter failed without exposing provider details.' }
  }
}

export async function runProtocolDiffSuite ({ adapter, fixtures = PROTOCOL_DIFF_FIXTURES, version = 'unknown', nodeIdentity = null } = {}) {
  const results = []
  for (const fixture of Array.isArray(fixtures) ? fixtures.slice(0, 64) : []) results.push(await runProtocolDiffFixture(fixture, { adapter, version, nodeIdentity }))
  const failed = results.filter((result) => result.status === 'failed' || result.status === 'invalid')
  const verified = results.filter((result) => result.status === 'verified')
  return { schemaVersion: PROTOCOL_DIFF_SCHEMA_VERSION, ok: failed.length === 0 && results.length > 0, status: failed.length ? 'failed' : (verified.length === results.length ? 'verified' : 'not-verified'), version: bounded(version), nodeIdentity: nodeIdentity ? { network: bounded(nodeIdentity.network, 64), nodeVersion: bounded(nodeIdentity.nodeVersion, 120) } : null, counts: { total: results.length, passed: results.filter((result) => result.ok).length, failed: failed.length, verified: verified.length }, results }
}

export const buildProtocolTemplate = ({ id, title, description, environment = 'local-only', fixtures = [] } = {}) => ({
  schemaVersion: PROTOCOL_DIFF_SCHEMA_VERSION,
  id: bounded(id, 80),
  title: bounded(title, 160),
  description: bounded(description, 500),
  environment: ['local-only', 'node-required', 'not-verified'].includes(environment) ? environment : 'not-verified',
  fixtureIds: (Array.isArray(fixtures) ? fixtures : []).map((fixture) => typeof fixture === 'string' ? fixture : fixture?.id).filter((fixtureId) => getProtocolDiffFixture(fixtureId)).slice(0, 32)
})

export const evaluateKnowledgeAnswer = ({ expected = [], answer = '', required = [] } = {}) => {
  const text = String(answer || '').toLowerCase()
  const expectedTerms = (Array.isArray(expected) ? expected : [expected]).map((term) => String(term || '').toLowerCase()).filter(Boolean)
  const requiredTerms = (Array.isArray(required) ? required : [required]).map((term) => String(term || '').toLowerCase()).filter(Boolean)
  const matched = expectedTerms.filter((term) => text.includes(term))
  const missing = requiredTerms.filter((term) => !text.includes(term))
  return { ok: matched.length === expectedTerms.length && missing.length === 0, score: expectedTerms.length ? matched.length / expectedTerms.length : 0, matched, missing, needsReview: missing.length > 0 || matched.length < expectedTerms.length }
}
