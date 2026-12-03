/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import { Buffer } from 'buffer'
import { bufferToHex } from 'ethereumjs-util'
import * as tvmjsUtil from '@tvmjs/util'
import type { VMContext } from './vm-context'
import { VM_SNAPSHOT_KIND, VM_SNAPSHOT_SCHEMA_VERSION, createVMSnapshotContentHash, validateVMSnapshot, type VMSnapshot, type VMSnapshotAccount } from './vm-snapshot'

async function snapshotAccount (context: VMContext, address): Promise<{ account: VMSnapshotAccount; omittedStorageSlots: number } | null> {
  const addressObject = address.bytes ? address : (tvmjsUtil as any).createAddressFromString(address)
  const stateManager = context.vm().stateManager
  const account = await stateManager.getAccount(addressObject)
  if (!account) return null
  const code = await context.vm().stateManager.getCode(addressObject)
  const storage: Array<{ key: string; value: string }> = []
  let omittedStorageSlots = 0
  if (account.isContract && account.isContract()) {
    try {
      const dump = await stateManager.dumpStorage(addressObject)
      for (const entry of Object.values(dump || {}) as any[]) {
        if (!entry || !/^0x[0-9a-fA-F]{64}$/.test(String(entry.key || '')) || typeof entry.value !== 'string' || !/^0x[0-9a-fA-F]*$/.test(entry.value)) {
          omittedStorageSlots += 1
          continue
        }
        storage.push({ key: String(entry.key).toLowerCase(), value: String(entry.value).toLowerCase() })
      }
      // Check observed slots against live committed values, not just the dump's
      // own count. Read-only and reverted writes can legitimately observe zero.
      const captured = new Map(storage.map(slot => [slot.key, slot.value.slice(2).padStart(64, '0')]))
      for (const key of Object.values(stateManager.storageKeys[addressObject.toString().toLowerCase()] || {}) as string[]) {
        const value = Buffer.from(await stateManager.getStorage(addressObject, Buffer.from(key.slice(2), 'hex'))).toString('hex').padStart(64, '0')
        if ((captured.get(key.toLowerCase()) || '0'.repeat(64)) !== value) throw new Error('Incomplete storage')
      }
    } catch (error) {
      throw Object.assign(new Error('VM snapshot storage could not be captured completely. Nothing was saved; try saving again.'), { code: 'VM_SNAPSHOT_INCOMPLETE_STORAGE' })
    }
  }
  const asset: Record<string, string> = {}
  try {
    for (const [tokenId, value] of Object.entries(account.asset || {})) asset[tokenId] = String(value)
  } catch (error) {}
  return {
    account: {
      address: addressObject.toString().toLowerCase(),
      balance: String(account.balance),
      nonce: String(account.nonce),
      code: bufferToHex(Buffer.from(code || new Uint8Array(0))).toLowerCase(),
      storage,
      asset
    },
    omittedStorageSlots
  }
}

export async function captureSnapshot (context: VMContext, label: string, web3SnapshotMaps: string[]): Promise<VMSnapshot> {
  const stateRoot = bufferToHex(Buffer.from(await context.vm().stateManager.getStateRoot())).toLowerCase()
  const accounts: VMSnapshotAccount[] = []
  const sortedAddresses = Array.from(context.knownAddresses).sort()
  let omittedStorageSlots = 0
  for (const address of sortedAddresses) {
    const result = await snapshotAccount(context, address)
    if (result) {
      accounts.push(result.account)
      omittedStorageSlots += result.omittedStorageSlots
    }
  }
  const snapshot: VMSnapshot = {
    kind: VM_SNAPSHOT_KIND,
    schemaVersion: VM_SNAPSHOT_SCHEMA_VERSION,
    id: context._snapshotId(),
    label: String(label || 'VM snapshot').trim().slice(0, 120) || 'VM snapshot',
    createdAt: Date.now(),
    execution: {
      fork: context.currentFork,
      profile: context.currentProfile,
      engine: '@tvmjs/vm 1.x / TRON simulator'
    },
    stateRoot,
    blockContext: context._snapshotBlockContext(),
    accounts,
    coverage: {
      mode: 'observed-state',
      observedAddresses: accounts.length,
      observedStorageSlots: accounts.reduce((total, account) => total + account.storage.length, 0),
      omittedStorageSlots,
      warning: omittedStorageSlots > 0 ? 'Some storage slots could not be serialized because their original keys were not observed.' : null
    },
    contentHash: ''
  }
  snapshot.contentHash = createVMSnapshotContentHash(snapshot)
  const validation = validateVMSnapshot(snapshot)
  if (!validation.valid) throw new Error(validation.errors.join(' '))
  context.snapshots.set(snapshot.id, {
    snapshot,
    runtime: {
      blocks: { ...context.blocks },
      txs: { ...context.txs },
      exeResults: { ...context.exeResults },
      web3: Object.fromEntries(web3SnapshotMaps.map((key) => [key, { ...context.web3()[key] }])),
      knownAddresses: Array.from(context.knownAddresses)
    }
  })
  // Keep the in-memory history bounded. The DB itself retains trie nodes so
  // a recent root can still be restored without retaining every UI object.
  while (context.snapshots.size > 8) context.snapshots.delete(context.snapshots.keys().next().value)
  return snapshot
}
