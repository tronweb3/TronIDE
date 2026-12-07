/*
 * Copyright 2026 [TronIDE]
 * Licensed under the Apache License, Version 2.0.
 */

'use strict'

const { readHistoryArray, clearHistoryArray } = require('./verification-history-storage')

const STORAGE_KEY = 'tronide.contractVerification.tasks.v1'
const MAX_ENTRIES = 50
const VERIFICATION_STATUS = Object.freeze({
  PENDING: 'pending',
  SUBMITTED: 'submitted',
  VERIFIED: 'verified',
  FAILED: 'failed',
  METADATA: 'metadata-differs',
  UNKNOWN: 'unknown'
})

function storage () {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null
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
  const text = String(value).trim()
  return text ? text.slice(0, max) : null
}

function normalizeStatus (value) {
  const status = String(value || '').toLowerCase()
  return Object.values(VERIFICATION_STATUS).includes(status) ? status : VERIFICATION_STATUS.UNKNOWN
}

function verificationKey ({ network, address, sourceFingerprint, workspace } = {}) {
  const key = [network || 'unknown', address || 'unknown', sourceFingerprint || 'unknown'].join('|')
  return workspace ? `${key}|${encodeURIComponent(workspace)}` : key
}

/**
 * Store only local verification task metadata. Source contents, settings
 * packages, credentials, node responses and auth headers never enter this
 * journal.
 */
function createTronVerificationHistoryEntry (input = {}) {
  const network = boundedString(input.network, 32)?.toLowerCase() || 'unknown'
  const address = boundedString(input.address, 128)
  const sourceFingerprint = boundedString(input.sourceFingerprint, 128)
  const now = Number.isSafeInteger(input.updatedAt) ? input.updatedAt : Date.now()
  const status = normalizeStatus(input.status)
  const workspace = boundedString(input.workspace, 256)
  const key = verificationKey({ network, address, sourceFingerprint, workspace })
  return {
    id: boundedString(input.id, 512) || key,
    key,
    network,
    workspace,
    address,
    contractName: boundedString(input.contractName, 160),
    sourceFile: boundedString(input.sourceFile, 256),
    sourceFingerprint,
    compilerVersion: boundedString(input.compilerVersion, 64),
    optimizer: input.optimizer === true ? true : (input.optimizer === false ? false : null),
    status,
    statusMessage: boundedString(input.statusMessage, 512),
    verified: input.verified === true ? true : (input.verified === false ? false : null),
    found: input.found === true ? true : (input.found === false ? false : null),
    contractNameOnChain: boundedString(input.contractNameOnChain || input.contractNameOnExplorer, 160),
    nodeEndpoint: boundedString(input.nodeEndpoint, 256),
    verificationMode: boundedString(input.verificationMode, 64) || 'local-runtime-bytecode-match',
    createdAt: Number.isSafeInteger(input.createdAt) ? input.createdAt : now,
    updatedAt: now,
    lastCheckedAt: Number.isSafeInteger(input.lastCheckedAt) ? input.lastCheckedAt : null
  }
}

function upsertTronVerificationHistory (entry) {
  if (!entry || !entry.key) return false
  const normalized = createTronVerificationHistoryEntry(entry)
  let current
  try { current = readHistoryArray(STORAGE_KEY, { recover: true }) } catch (error) { return false }
  const previous = current.find(item => item && item.key === normalized.key)
  // Exporting a package is not a new check: preserve both outcome and time.
  if (previous && normalized.status === VERIFICATION_STATUS.PENDING) return true
  if (previous) normalized.createdAt = previous.createdAt
  const entries = current.filter((item) => item && item.key !== normalized.key)
  entries.unshift(normalized)
  return write(entries)
}

function listTronVerificationHistory ({ network, address, status, workspace, limit = 20 } = {}) {
  const max = Math.max(1, Math.min(MAX_ENTRIES, Number.isFinite(limit) ? Math.floor(limit) : 20))
  const wantedNetwork = network ? String(network).toLowerCase() : null
  const wantedAddress = address ? String(address).toLowerCase() : null
  const wantedStatus = status ? normalizeStatus(status) : null
  const entries = readHistoryArray(STORAGE_KEY)
  return entries.filter((entry) => {
    if (!entry || (wantedNetwork && String(entry.network || '').toLowerCase() !== wantedNetwork)) return false
    if (wantedAddress && String(entry.address || '').toLowerCase() !== wantedAddress) return false
    if (wantedStatus && entry.status !== wantedStatus) return false
    if (workspace !== undefined && entry.workspace !== workspace) return false
    return true
  }).slice(0, max)
}

function clearTronVerificationHistory () {
  const target = storage()
  if (!target) return false
  try {
    clearHistoryArray(STORAGE_KEY)
    return true
  } catch (error) {
    return false
  }
}

module.exports = {
  STORAGE_KEY,
  MAX_ENTRIES,
  VERIFICATION_STATUS,
  createTronVerificationHistoryEntry,
  verificationKey,
  upsertTronVerificationHistory,
  listTronVerificationHistory,
  clearTronVerificationHistory
}
