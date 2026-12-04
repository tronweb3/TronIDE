/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'

// These paths are affected by recent java-tron execution changes but cannot be
// proven by a static bytecode scan or by chain-parameter activation flags. Keep
// them explicit in every capability report so the UI/AI says "not verified"
// instead of silently treating the current node as compatible.
const TRON_EXECUTION_COMPATIBILITY_CASES = Object.freeze([
  Object.freeze({
    id: 'stake2-selfdestruct',
    label: 'Stake 2.0 / SELFDESTRUCT edge path',
    verification: 'not-verified',
    evidence: 'java-tron#6920',
    reason: 'Requires a node-backed regression fixture; activation flags and bytecode scanning are insufficient.'
  }),
  Object.freeze({
    id: 'constant-vs-transaction',
    label: 'Constant-call vs transaction execution path',
    verification: 'not-verified',
    evidence: 'java-tron#6943',
    reason: 'Requires the same fixture to run through both constant-call and broadcast preparation paths.'
  }),
  Object.freeze({
    id: 'nested-call-resource-path',
    label: 'Nested-call resource and revert propagation',
    verification: 'not-verified',
    evidence: 'tronide-regression-fixture',
    reason: 'The current capability probe does not execute nested calls or claim trace-level compatibility.'
  })
])

function safeEndpoint (value) {
  if (value === undefined || value === null || value === '') return null
  try {
    return new URL(String(value)).origin.slice(0, 200)
  } catch (error) {
    return null
  }
}

function createProtocolCapabilityDiagnostics ({ snapshot, artifactScan, generatedAt = Date.now() } = {}, API_CAPABILITY_DEFINITIONS, CAPABILITY_STATUS, TRON_DEPLOYMENT_RULES, createCheckingProtocolCapabilitySnapshot, normalizeNodeInfo, normalizeApiCapability, safeNodeText, safeCapabilityReason) {
  const current = snapshot || createCheckingProtocolCapabilitySnapshot()
  const network = current.network && typeof current.network === 'object'
    ? { name: safeNodeText(current.network.name), id: safeNodeText(current.network.id) }
    : null
  const endpoint = safeEndpoint(current.endpoint)
  return {
    schemaVersion: 1,
    generatedAt,
    environment: {
      provider: current.provider || null,
      network,
      endpoint,
      vmProfile: current.vmProfile || null,
      contextEpoch: Number.isSafeInteger(current.contextEpoch) ? current.contextEpoch : null
    },
    node: normalizeNodeInfo(current.node),
    apis: Object.fromEntries(Object.entries(API_CAPABILITY_DEFINITIONS).map(([id, definition]) => {
      const state = current.apis?.[id] || { status: CAPABILITY_STATUS.UNKNOWN, reason: 'The capability was not checked.' }
      return [id, normalizeApiCapability(id, state, { status: CAPABILITY_STATUS.UNKNOWN, value: null, reason: 'The capability was not checked.' })]
    })),
    protocol: {
      prague: current.prague || null,
      osaka: current.osaka || null,
      deployment: TRON_DEPLOYMENT_RULES,
      executionPaths: Array.isArray(current.executionPaths)
        ? current.executionPaths.map(({ id, label, verification, evidence, reason }) => ({ id, label, verification, evidence, reason: safeCapabilityReason(reason) }))
        : TRON_EXECUTION_COMPATIBILITY_CASES.map((item) => ({ ...item }))
    },
    artifact: {
      workLimitReached: Boolean(artifactScan?.workLimitReached),
      dependencies: Array.isArray(artifactScan?.dependencies)
        ? artifactScan.dependencies.map(({ id, label, upgrade, blocking, scopes, matches }) => ({
          id,
          label,
          upgrade,
          blocking,
          scopes: Array.isArray(scopes) ? scopes.slice() : [],
          matches: Array.isArray(matches) ? matches.map(({ scope, pc, opcode, target }) => ({ scope, pc, opcode, target: target || null })) : []
        }))
        : [],
      limitations: Array.isArray(artifactScan?.limitations) ? artifactScan.limitations.slice() : []
    }
  }
}

module.exports = createProtocolCapabilityDiagnostics
