import assert from 'node:assert/strict'
import test from 'node:test'
import { assessConditionalCapabilities, getConditionalCapabilityDefinition, TRONIDE_CONDITIONAL_CAPABILITY_DEFINITIONS } from './src/services/tronide-conditional-capabilities.js'

test('conditional capability matrix is conservative by default', () => {
  const report = assessConditionalCapabilities({ generatedAt: '2026-09-14T02:50:00Z' })
  assert.equal(report.schemaVersion, 1)
  assert.equal(report.generatedAt, '2026-09-14T02:50:00.000Z')
  assert.equal(report.summary.total, 4)
  assert.equal(report.summary.available, 0)
  assert.equal(report.summary.notReady, 2)
  assert.equal(report.summary.cancelled, 2)
  assert.ok(report.capabilities.every((capability) => ['not-ready', 'cancelled'].includes(capability.status) && capability.verified === false))
  assert.match(report.summary.message, /2 retained.*2 cancelled/)
  assert.ok(report.capabilities.every((capability) => capability.fallback?.id))
})

test('a capability is available only with explicit verification and every prerequisite', () => {
  const definition = getConditionalCapabilityDefinition('cloud-sync')
  const prerequisites = Object.fromEntries(definition.requiredPrerequisites.map((requirement) => [requirement.id, true]))
  const report = assessConditionalCapabilities({ evidence: { 'cloud-sync': { available: true, verified: true, prerequisites } } })
  const capability = report.capabilities.find((item) => item.id === 'cloud-sync')
  assert.equal(capability.status, 'available')
  assert.equal(capability.verified, true)
  assert.deepEqual(capability.missingPrerequisites, [])
})

test('cancelled trace and fork cannot be reopened by complete or blocked evidence', () => {
  for (const id of ['chain-trace', 'chain-state-fork']) {
    const definition = getConditionalCapabilityDefinition(id)
    for (const blocked of [false, true]) {
      const report = assessConditionalCapabilities({ evidence: { [id]: {
        available: true, verified: true, blocked, status: 'available',
        prerequisites: Object.fromEntries(definition.requiredPrerequisites.map((item) => [item.id, true]))
      } } })
      const item = report.capabilities.find((item) => item.id === id)
      assert.equal(item.status, 'cancelled')
      assert.equal(item.available, false)
      assert.equal(item.verified, false)
      assert.deepEqual(item.missingPrerequisites, [])
      assert.deepEqual(item.prerequisites, [])
      assert.match(item.decisionReason, /Cancelled for v2.4.0/)
      assert.equal(report.summary.notReady, 2)
      assert.equal(report.summary.cancelled, 2)
      assert.equal(report.summary.available, 0)
    }
  }
})

test('local ZK research is not advertised as an integrated IDE or on-chain workflow', () => {
  const report = assessConditionalCapabilities()
  const zk = report.capabilities.find((item) => item.id === 'zk-verifier')
  assert.equal(zk.status, 'not-ready')
  assert.match(zk.fallback.delivery, /isolated educational package/)
  assert.match(zk.fallback.delivery, /build_zk_teaching_package/)
  assert.match(zk.fallback.delivery, /on-chain proof execution is not enabled/)
})

test('missing prerequisites prevent readiness and blocked evidence is visible', () => {
  const report = assessConditionalCapabilities({ evidence: {
    'cloud-sync': { available: true, verified: true, prerequisites: { 'identity-provider': true } },
    'zk-verifier': { available: true, verified: true, blocked: true }
  } })
  const sync = report.capabilities.find((item) => item.id === 'cloud-sync')
  const zk = report.capabilities.find((item) => item.id === 'zk-verifier')
  assert.equal(sync.status, 'not-ready')
  assert.ok(sync.missingPrerequisites.includes('encrypted-storage'))
  assert.equal(zk.status, 'blocked')
  assert.equal(zk.verified, false)
})

test('matrix output is bounded and does not echo arbitrary evidence', () => {
  const report = assessConditionalCapabilities({ evidence: {
    'chain-state-fork': {
      available: true,
      verified: true,
      endpoint: 'https://secret.example.invalid/?token=do-not-echo',
      prerequisites: Object.fromEntries(getConditionalCapabilityDefinition('chain-state-fork').requiredPrerequisites.map((requirement) => [requirement.id, true]))
    }
  } })
  const serialized = JSON.stringify(report)
  assert.doesNotMatch(serialized, /secret\.example|do-not-echo/)
  assert.equal(TRONIDE_CONDITIONAL_CAPABILITY_DEFINITIONS.length, 4)
  assert.equal(report.source, 'conditional-capability-matrix')
})
