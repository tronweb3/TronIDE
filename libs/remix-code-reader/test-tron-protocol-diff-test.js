import assert from 'node:assert/strict'
import test from 'node:test'
import { PROTOCOL_DIFF_FIXTURES, buildProtocolTemplate, calculateResourceCostSun, createProtocolLocalAdapter, evaluateKnowledgeAnswer, runProtocolDiffFixture, runProtocolDiffSuite } from './src/services/tron-protocol-diff.js'

test('protocol diff runner separates local matches from node verification', async () => {
  const local = await runProtocolDiffSuite({ adapter: createProtocolLocalAdapter(), version: 'local-adapter-v1' })
  assert.equal(local.ok, true)
  assert.equal(local.status, 'not-verified')
  assert.equal(local.counts.passed, PROTOCOL_DIFF_FIXTURES.length)
  assert.equal(local.results.every((result) => result.status === 'local-only'), true)
  const verified = await runProtocolDiffFixture(PROTOCOL_DIFF_FIXTURES[0], { adapter: createProtocolLocalAdapter(), version: 'java-tron-4.8.2', nodeIdentity: { network: 'nile', nodeVersion: '4.8.2', block: '100' } })
  assert.equal(verified.status, 'verified')
  assert.equal(verified.nodeIdentity.nodeVersion, '4.8.2')
  const unavailable = await runProtocolDiffFixture(PROTOCOL_DIFF_FIXTURES[0])
  assert.equal(unavailable.code, 'ADAPTER_UNAVAILABLE')
  assert.equal(unavailable.status, 'not-verified')
})

test('the local adapter derives outputs and cannot pass an altered oracle by echoing it', async () => {
  assert.equal(calculateResourceCostSun({ energyRequired: '100', bandwidthBytes: '20', energyPriceSun: '420', bandwidthPriceSun: '1000' }), '62000')
  const altered = { ...PROTOCOL_DIFF_FIXTURES[0], expected: { estimatedTotalCostSun: '1' } }
  const result = await runProtocolDiffFixture(altered, { adapter: createProtocolLocalAdapter(), version: 'local-adapter-v1' })
  assert.equal(result.status, 'failed')
  assert.deepEqual(result.actual, { estimatedTotalCostSun: '62000' })
  assert.equal(result.code, 'MISMATCH')
})

test('protocol templates and knowledge evaluation are bounded and explicit', () => {
  const template = buildProtocolTemplate({ id: 'resource', title: 'Resources', description: 'A local fixture', environment: 'node-required', fixtures: ['resource-cost', 'missing'] })
  assert.deepEqual(template.fixtureIds, ['resource-cost'])
  assert.equal(template.environment, 'node-required')
  const evaluation = evaluateKnowledgeAnswer({ expected: ['energy', 'bandwidth'], required: ['not zero'], answer: 'Energy and bandwidth are accounted; unknown prices are not zero.' })
  assert.equal(evaluation.ok, true)
  assert.equal(evaluation.needsReview, false)
})
