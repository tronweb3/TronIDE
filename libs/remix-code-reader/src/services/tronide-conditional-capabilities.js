/* Copyright 2026 [TronIDE]. Licensed under the Apache License, Version 2.0. */

// Some roadmap items depend on infrastructure that is not part of the IDE
// bundle (identity, encrypted storage, archival nodes, proof services, etc.).
// Keep those items in an explicit capability matrix instead of inferring
// readiness from a URL, a node version, or a model response. This module is
// deliberately pure and returns bounded, non-secret diagnostics only.

export const CONDITIONAL_CAPABILITY_SCHEMA_VERSION = 1

export const TRONIDE_CONDITIONAL_CAPABILITY_DEFINITIONS = Object.freeze([
  Object.freeze({
    id: 'cloud-sync',
    label: 'Encrypted workspace cloud sync',
    roadmap: 'V240-C01',
    requiredPrerequisites: Object.freeze([
      Object.freeze({ id: 'identity-provider', label: 'authenticated identity provider' }),
      Object.freeze({ id: 'encrypted-storage', label: 'client- or server-side encrypted storage' }),
      Object.freeze({ id: 'quota-and-retention', label: 'quota and retention policy' }),
      Object.freeze({ id: 'conflict-protocol', label: 'versioned conflict-resolution protocol' })
    ]),
    fallback: Object.freeze({ id: 'portable-workspace-bundle', label: 'Portable workspace bundle', delivery: 'Available now: export/import a source-only, versioned JSON bundle.' })
  }),
  Object.freeze({
    id: 'chain-trace',
    label: 'Real-chain execution trace',
    roadmap: 'V240-C02',
    releaseDecision: 'cancelled',
    decisionReason: 'Cancelled for v2.4.0. Use receipt, resource and event diagnostics instead.',
    requiredPrerequisites: Object.freeze([
      Object.freeze({ id: 'trace-endpoint', label: 'bounded trace endpoint' }),
      Object.freeze({ id: 'supported-node', label: 'node/version support matrix' }),
      Object.freeze({ id: 'access-policy', label: 'read-only access policy' })
    ]),
    fallback: Object.freeze({ id: 'transaction-receipt-diagnostics', label: 'Transaction receipt diagnostics', delivery: 'Available now: inspect bounded transaction status, resource usage, and event history.' })
  }),
  Object.freeze({
    id: 'chain-state-fork',
    label: 'Historical chain-state fork',
    roadmap: 'V240-C02',
    releaseDecision: 'cancelled',
    decisionReason: 'Cancelled for v2.4.0. Local VM snapshots remain supported; they do not restore historical chain state.',
    requiredPrerequisites: Object.freeze([
      Object.freeze({ id: 'archive-state-endpoint', label: 'archival state endpoint' }),
      Object.freeze({ id: 'state-reconstruction', label: 'deterministic state reconstruction' }),
      Object.freeze({ id: 'access-policy', label: 'read-only access policy' })
    ]),
    fallback: Object.freeze({ id: 'vm-snapshot', label: 'JavaScript VM snapshot', delivery: 'Available now: save, restore, export, and import bounded VM snapshots.' })
  }),
  Object.freeze({
    id: 'zk-verifier',
    label: 'TVM/ZK proof verifier workflow',
    roadmap: 'V240-C03',
    requiredPrerequisites: Object.freeze([
      Object.freeze({ id: 'tvm-verifier-support', label: 'TVM verifier support' }),
      Object.freeze({ id: 'proof-format', label: 'supported proof format' }),
      Object.freeze({ id: 'resource-benchmark', label: 'resource and fee benchmark' }),
      Object.freeze({ id: 'trusted-setup-policy', label: 'trusted-setup policy' })
    ]),
    fallback: Object.freeze({ id: 'zk-compatibility-template', label: 'Local Groth16 educational package', delivery: 'An isolated educational package with fixed Groth16/BN254 hashes passed local proof and TVM checks. Use the read-only AI action build_zk_teaching_package to download it; the full Nile verifier simulation timed out, so on-chain proof execution is not enabled.' })
  })
])

const definitionById = (id) => TRONIDE_CONDITIONAL_CAPABILITY_DEFINITIONS.find((definition) => definition.id === id) || null
const isObject = (value) => value && typeof value === 'object' && !Array.isArray(value)

const normalizedTimestamp = (value) => {
  const parsed = value ? new Date(value) : new Date()
  return Number.isNaN(parsed.getTime()) ? new Date().toISOString() : parsed.toISOString()
}

const evidenceFor = (evidence, definition) => {
  const raw = isObject(evidence?.[definition.id]) ? evidence[definition.id] : {}
  // A product scope decision is authoritative. Caller-supplied evidence cannot
  // turn a cancelled feature back into a roadmap item or an available feature.
  if (definition.releaseDecision === 'cancelled') {
    return {
      status: 'cancelled',
      available: false,
      verified: false,
      evidenceProvided: Object.keys(raw).length > 0,
      decisionReason: definition.decisionReason,
      missingPrerequisites: [],
      prerequisites: [],
      fallback: definition.fallback
    }
  }
  const prerequisites = isObject(raw.prerequisites) ? raw.prerequisites : {}
  const missingPrerequisites = definition.requiredPrerequisites
    .filter((requirement) => prerequisites[requirement.id] !== true)
    .map((requirement) => requirement.id)
  const blocked = raw.blocked === true || raw.status === 'blocked'
  const explicitlyAvailable = raw.available === true
  const explicitlyVerified = raw.verified === true
  const status = blocked
    ? 'blocked'
    : explicitlyAvailable && explicitlyVerified && missingPrerequisites.length === 0
      ? 'available'
      : 'not-ready'
  return {
    status,
    available: status === 'available',
    verified: explicitlyVerified && status === 'available',
    evidenceProvided: Object.keys(raw).length > 0,
    missingPrerequisites,
    prerequisites: definition.requiredPrerequisites.map((requirement) => ({
      id: requirement.id,
      label: requirement.label,
      available: prerequisites[requirement.id] === true
    })),
    fallback: definition.fallback
  }
}

/**
 * Assess only explicitly supplied evidence. In particular, a remote endpoint,
 * node version, or AI answer can never make a conditional capability ready.
 */
export const assessConditionalCapabilities = ({ evidence = {}, generatedAt } = {}) => {
  const capabilities = TRONIDE_CONDITIONAL_CAPABILITY_DEFINITIONS.map((definition) => ({
    id: definition.id,
    label: definition.label,
    roadmap: definition.roadmap,
    ...evidenceFor(evidence, definition)
  }))
  const available = capabilities.filter((capability) => capability.status === 'available').length
  const blocked = capabilities.filter((capability) => capability.status === 'blocked').length
  const cancelled = capabilities.filter((capability) => capability.status === 'cancelled').length
  const retained = capabilities.length - cancelled
  return {
    schemaVersion: CONDITIONAL_CAPABILITY_SCHEMA_VERSION,
    source: 'conditional-capability-matrix',
    generatedAt: normalizedTimestamp(generatedAt),
    summary: {
      total: capabilities.length,
      available,
      blocked,
      cancelled,
      notReady: retained - available - blocked,
      message: `${retained - available} retained conditional capability(ies) require explicit infrastructure evidence; ${cancelled} cancelled item(s) are outside the v2.4.0 development scope.`
    },
    capabilities
  }
}

export const getConditionalCapabilityDefinition = (id) => {
  const definition = definitionById(id)
  return definition ? { ...definition, requiredPrerequisites: definition.requiredPrerequisites.map((item) => ({ ...item })), fallback: { ...definition.fallback } } : null
}
