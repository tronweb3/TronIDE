/*
 * Copyright © 2026 TronIDE
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 */

import { keccak, bufferToHex } from 'ethereumjs-util'
import { Buffer } from 'buffer'

export const VM_SNAPSHOT_KIND = 'tronide-vm-snapshot'
export const VM_SNAPSHOT_SCHEMA_VERSION = 1
export const VM_SNAPSHOT_MAX_ACCOUNTS = 256
export const VM_SNAPSHOT_MAX_STORAGE_SLOTS = 16384
export const VM_SNAPSHOT_MAX_CODE_BYTES = 8 * 1024 * 1024

export type VMSnapshotStorageSlot = {
  key: string
  value: string
}

export type VMSnapshotAccount = {
  address: string
  balance: string
  nonce: string
  code: string
  storage: VMSnapshotStorageSlot[]
  asset: Record<string, string>
}

export type VMSnapshot = {
  kind: typeof VM_SNAPSHOT_KIND
  schemaVersion: number
  id: string
  label: string
  createdAt: number
  execution: {
    fork: string
    profile: string
    engine: string
  }
  stateRoot: string
  blockContext: {
    latestBlockNumber: string
    blockCount: number
    transactionHashes: string[]
  }
  accounts: VMSnapshotAccount[]
  coverage: {
    mode: 'observed-state'
    observedAddresses: number
    observedStorageSlots: number
    omittedStorageSlots: number
    warning: string | null
  }
  contentHash: string
}

const HEX = /^0x[0-9a-fA-F]*$/
const ADDRESS = /^0x[0-9a-fA-F]{40}$/
const HASH = /^0x[0-9a-fA-F]{64}$/

function isPlainObject (value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function isNonNegativeIntegerString (value: unknown): value is string {
  return typeof value === 'string' && /^\d+$/.test(value)
}

function canonicalPayload (snapshot: VMSnapshot, sorted = true): string {
  const { contentHash: _contentHash, ...payload } = snapshot
  return JSON.stringify(payload, sorted ? (_key, value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
  } : undefined)
}

export function createVMSnapshotContentHash (snapshot: VMSnapshot): string {
  return bufferToHex(keccak(Buffer.from(canonicalPayload(snapshot), 'utf8')))
}

function addError (errors: string[], message: string): void {
  if (!errors.includes(message)) errors.push(message)
}

/**
 * Validate an imported VM snapshot before it can touch the state manager.
 * The validator intentionally rejects private-key-shaped fields as a second
 * line of defence: VM snapshots are state/repro artifacts, not wallet backups.
 */
export function validateVMSnapshot (input: unknown): { valid: boolean; errors: string[]; snapshot?: VMSnapshot } {
  const errors: string[] = []
  if (!isPlainObject(input)) return { valid: false, errors: ['Snapshot must be a JSON object.'] }

  const candidate = input as Partial<VMSnapshot> & Record<string, unknown>
  if (candidate.kind !== VM_SNAPSHOT_KIND) addError(errors, `Unsupported snapshot kind: ${String(candidate.kind || 'missing')}.`)
  if (candidate.schemaVersion !== VM_SNAPSHOT_SCHEMA_VERSION) addError(errors, `Unsupported snapshot schema version: ${String(candidate.schemaVersion || 'missing')}.`)
  if (typeof candidate.id !== 'string' || candidate.id.length < 1 || candidate.id.length > 128) addError(errors, 'Snapshot id is invalid.')
  if (typeof candidate.label !== 'string' || candidate.label.length < 1 || candidate.label.length > 120) addError(errors, 'Snapshot label is invalid.')
  if (!Number.isSafeInteger(candidate.createdAt) || Number(candidate.createdAt) <= 0) addError(errors, 'Snapshot creation time is invalid.')

  if (!isPlainObject(candidate.execution)) {
    addError(errors, 'Snapshot execution metadata is missing.')
  } else {
    if (typeof candidate.execution.fork !== 'string' || candidate.execution.fork.length > 64) addError(errors, 'Snapshot fork is invalid.')
    if (typeof candidate.execution.profile !== 'string' || candidate.execution.profile.length > 64) addError(errors, 'Snapshot execution profile is invalid.')
    if (typeof candidate.execution.engine !== 'string' || candidate.execution.engine.length > 128) addError(errors, 'Snapshot engine is invalid.')
  }

  if (typeof candidate.stateRoot !== 'string' || !HASH.test(candidate.stateRoot)) addError(errors, 'Snapshot state root is invalid.')
  if (!isPlainObject(candidate.blockContext)) {
    addError(errors, 'Snapshot block context is missing.')
  } else {
    if (typeof candidate.blockContext.latestBlockNumber !== 'string' || !/^0x[0-9a-fA-F]+$/.test(candidate.blockContext.latestBlockNumber)) {
      addError(errors, 'Snapshot latest block number is invalid.')
    } else if (BigInt(candidate.blockContext.latestBlockNumber) >= BigInt(Number.MAX_SAFE_INTEGER)) {
      addError(errors, 'Snapshot latest block number exceeds the supported local VM range.')
    }
    if (!Number.isSafeInteger(candidate.blockContext.blockCount) || Number(candidate.blockContext.blockCount) < 0) addError(errors, 'Snapshot block count is invalid.')
    if (!Array.isArray(candidate.blockContext.transactionHashes) || candidate.blockContext.transactionHashes.length > 4096 || candidate.blockContext.transactionHashes.some((hash) => typeof hash !== 'string' || !HASH.test(hash))) addError(errors, 'Snapshot transaction hash index is invalid.')
  }

  if (!Array.isArray(candidate.accounts)) {
    addError(errors, 'Snapshot accounts are missing.')
  } else if (candidate.accounts.length > VM_SNAPSHOT_MAX_ACCOUNTS) {
    addError(errors, `Snapshot contains more than ${VM_SNAPSHOT_MAX_ACCOUNTS} accounts.`)
  } else {
    let totalCodeBytes = 0
    let totalStorageSlots = 0
    candidate.accounts.forEach((rawAccount, index) => {
      if (!isPlainObject(rawAccount)) {
        addError(errors, `Snapshot account ${index} is invalid.`)
        return
      }
      const account = rawAccount as Partial<VMSnapshotAccount> & Record<string, unknown>
      if (typeof account.address !== 'string' || !ADDRESS.test(account.address)) addError(errors, `Snapshot account ${index} address is invalid.`)
      if (!isNonNegativeIntegerString(account.balance)) addError(errors, `Snapshot account ${index} balance is invalid.`)
      if (!isNonNegativeIntegerString(account.nonce)) addError(errors, `Snapshot account ${index} nonce is invalid.`)
      if (typeof account.code !== 'string' || !HEX.test(account.code)) addError(errors, `Snapshot account ${index} code is invalid.`)
      else {
        totalCodeBytes += Math.max(0, (account.code.length - 2) / 2)
        if (totalCodeBytes > VM_SNAPSHOT_MAX_CODE_BYTES) addError(errors, `Snapshot code exceeds ${VM_SNAPSHOT_MAX_CODE_BYTES} bytes.`)
      }
      if (!Array.isArray(account.storage) || account.storage.length > VM_SNAPSHOT_MAX_STORAGE_SLOTS) addError(errors, `Snapshot account ${index} storage is invalid.`)
      else {
        totalStorageSlots += account.storage.length
        account.storage.forEach((rawSlot, slotIndex) => {
          if (!isPlainObject(rawSlot) || typeof rawSlot.key !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(rawSlot.key) || typeof rawSlot.value !== 'string' || !/^0x(?:[0-9a-fA-F]{2}){0,32}$/.test(rawSlot.value)) addError(errors, `Snapshot account ${index} storage slot ${slotIndex} is invalid.`)
        })
      }
      if (!isPlainObject(account.asset) || Object.entries(account.asset).some(([key, value]) => !/^\d+$/.test(key) || !isNonNegativeIntegerString(value))) addError(errors, `Snapshot account ${index} assets are invalid.`)

      // Never accept secret material even if a future producer accidentally
      // serializes it under a different casing.
      for (const key of Object.keys(account)) {
        if (/private|secret|mnemonic|keystore|passphrase/i.test(key)) addError(errors, 'Snapshots must not contain wallet secrets.')
      }
    })
    if (totalStorageSlots > VM_SNAPSHOT_MAX_STORAGE_SLOTS) addError(errors, `Snapshot contains more than ${VM_SNAPSHOT_MAX_STORAGE_SLOTS} storage slots.`)
  }

  if (typeof candidate.contentHash !== 'string' || !HASH.test(candidate.contentHash)) addError(errors, 'Snapshot content hash is invalid.')

  if (errors.length) return { valid: false, errors }
  const snapshot = candidate as VMSnapshot
  if (createVMSnapshotContentHash(snapshot).toLowerCase() !== snapshot.contentHash.toLowerCase()) {
    // Existing schema-v1 downloads used insertion order. Keep accepting those
    // exact bytes, while new snapshots survive canonical project/layer JSON.
    const legacyHash = bufferToHex(keccak(Buffer.from(canonicalPayload(snapshot, false), 'utf8')))
    if (legacyHash.toLowerCase() !== snapshot.contentHash.toLowerCase()) return { valid: false, errors: ['Snapshot content hash does not match its contents.'] }
  }
  return { valid: true, errors: [], snapshot }
}

export function snapshotMetadata (snapshot: VMSnapshot): Omit<VMSnapshot, 'accounts'> {
  const { accounts: _accounts, ...metadata } = snapshot
  return metadata
}
