/*
 * Original work Copyright © 2018-2021 Remix Team
 * Licensed under the Apache License, Version 2.0.
 *
 * Modifications Copyright © 2022 TronIDE
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/* global ethereum */
'use strict'
import Web3 from 'web3'
import { rlp, keccak, bufferToHex } from 'ethereumjs-util'
import { Buffer } from 'buffer'
import * as tvmjsUtil from '@tvmjs/util'
import { vm as remixLibVm, execution } from '@remix-project/remix-lib'
import {
  snapshotMetadata,
  validateVMSnapshot,
  type VMSnapshot
} from './vm-snapshot'
const { VM } = require('@tvmjs/vm')
const { Common, Mainnet } = require('@tvmjs/common')
const { MerkleStateManager } = require('@tvmjs/statemanager')
type StorageDump = Record<string, unknown>

// These maps are append/replace-only once a transaction finishes. Copy their
// indexes at capture AND restore; deep-cloning VM block/result objects would
// lose their prototypes and byte representations.
const WEB3_SNAPSHOT_MAPS = ['vmTraces', 'txs', 'txsReceipt', 'storageCache', 'lastProcessedStorageTxHash', 'sha3Preimages', 'txsMapBlock', 'blocks']

export const VM_EXECUTION_PROFILES = Object.freeze({
  FAST: 'fast',
  NODE_CONSTRAINTS: 'node-constraints'
})

export function normalizeVMExecutionProfile (profile: unknown): string {
  return profile === VM_EXECUTION_PROFILES.NODE_CONSTRAINTS
    ? VM_EXECUTION_PROFILES.NODE_CONSTRAINTS
    : VM_EXECUTION_PROFILES.FAST
}

/*
  extend vm state manager and instanciate VM
*/

class StateManagerCommonStorageDump extends MerkleStateManager {
  keyHashes: { [key: string]: string }
  storageKeys: { [address: string]: { [hash: string]: string } }
  onAddress?: (address: unknown) => void
  constructor (onAddress?: (address: unknown) => void) {
    super()
    this.onAddress = onAddress
    this.keyHashes = {}
    this.storageKeys = {}
  }

  getAccount (address) {
    this.onAddress?.(address)
    return super.getAccount(address)
  }

  putAccount (address, account) {
    this.onAddress?.(address)
    return super.putAccount(address, account)
  }

  _addressKey (address) {
    if (!address) return ''
    if (address.bytes) return bufferToHex(Buffer.from(address.bytes)).toLowerCase()
    return String(address).toLowerCase()
  }

  _trackStorageKey (address, key) {
    const keyBuf = Buffer.isBuffer(key) ? key : Buffer.from(key as any)
    const hash = keccak(keyBuf).toString('hex')
    this.keyHashes[hash] = bufferToHex(keyBuf)
    const addressKey = this._addressKey(address)
    if (addressKey) {
      if (!this.storageKeys[addressKey]) this.storageKeys[addressKey] = {}
      this.storageKeys[addressKey][hash] = bufferToHex(keyBuf)
    }
  }

  putContractStorage (address, key, value) {
    this._trackStorageKey(address, key)
    return super.putStorage(address, key, value)
  }

  putStorage (address, key, value) {
    this._trackStorageKey(address, key)
    return super.putStorage(address, key, value)
  }

  async getStorage (address, key) {
    this._trackStorageKey(address, key)
    return super.getStorage(address, key)
  }

  async dumpStorage (address) {
    // Revert clears the trie cache. Resolve the committed account before
    // looking up its storage, otherwise the upstream lookup caches an empty root.
    await this.flush()
    const account = await this.getAccount(address)
    if (!account) return {}
    const trie = this._getStorageTrie(address, account)
    const storage = {}
    const valMap = await trie.getValueMap()
    for (const [hashedKey, val] of Object.entries(valMap.values || {})) {
      const hashedKeyNoPrefix = hashedKey.replace('0x', '')
      const valBuf = Buffer.from((val as string).replace('0x', ''), 'hex')
      storage[hashedKey] = {
        key: this.keyHashes[hashedKeyNoPrefix] || this.storageKeys[this._addressKey(address)]?.[hashedKeyNoPrefix],
        value: '0x' + rlp.decode(valBuf).toString('hex')
      }
    }
    return storage
  }

  async getStateRoot (force = false) {
    await super.flush()
    return this._trie.root()
  }

  /**
   * DEF-VM-1 fix. After a read-only call, the wrapper revert() in
   * txRunnerVM clears `_storageTries`. The next transaction's first
   * storage-trie access can land WITHOUT a resolved account (e.g. a
   * pre-state probe), so the upstream `_getStorageTrie` builds an
   * EMPTY-rooted trie and caches it by address. Every later access that
   * DOES carry the account then receives that stale empty trie instead of
   * one rooted at the account's real storageRoot — so the transaction
   * writes onto empty storage and silently drops all prior contract state.
   *
   * Fix: keep the cached storage trie coherent with the account. Whenever
   * the account is known and the cached trie's root disagrees with the
   * account's storageRoot, re-root it (the account is the source of truth
   * for committed storage; uncommitted writes live in the storage cache,
   * not the trie). No effect on the upstream package — this overrides only
   * the IDE's StateManager subclass.
   */
  _getStorageTrie (addressOrHash, rootAccount?) {
    const trie = super._getStorageTrie(addressOrHash, rootAccount)
    if (rootAccount && rootAccount.storageRoot) {
      const trieRoot = this._trie && trie.root ? Buffer.from(trie.root()) : null
      const acctRoot = Buffer.from(rootAccount.storageRoot)
      if (trieRoot && !trieRoot.equals(acctRoot)) {
        trie.root(rootAccount.storageRoot)
      }
    }
    return trie
  }

  async setStateRoot (stateRoot) {
    await super.flush()

    if (stateRoot === this._trie.EMPTY_TRIE_ROOT) {
      this._trie.root(stateRoot)
      this.clearCaches()
      this._storageTries = {}
      return
    }

    const hasRoot = await this._trie.checkRoot(stateRoot)
    if (!hasRoot) {
      throw new Error('State trie does not contain state root')
    }

    this._trie.root(stateRoot)
    this.clearCaches()
    this._storageTries = {}
  }
}

/*
  trigger contextChanged, web3EndpointChanged
*/
export class VMContext {
  currentFork: string
  currentProfile: string
  blockGasLimitDefault: number
  blockGasLimit: number
  customNetWorks
  blocks
  latestBlockNumber
  txs
  currentVm
  web3vm
  logsManager
  exeResults
  knownAddresses: Set<string>
  snapshots: Map<string, { snapshot: VMSnapshot; runtime: Record<string, unknown> }>
  snapshotSequence: number

  constructor (fork?, profile?) {
    this.blockGasLimitDefault = 4300000
    this.blockGasLimit = this.blockGasLimitDefault
    this.currentFork = fork || 'tron'
    this.currentProfile = normalizeVMExecutionProfile(profile)
    // this.currentFork = 'shanghai'
    this.knownAddresses = new Set()
    this.currentVm = this.createVm(this.currentFork, this.currentProfile)
    this.blocks = {}
    this.latestBlockNumber = 0
    this.txs = {}
    this.exeResults = {}
    this.logsManager = new execution.LogsManager()
    this.snapshots = new Map()
    this.snapshotSequence = 0
  }

  createVm (hardfork, profile = this.currentProfile) {
    const normalizedProfile = normalizeVMExecutionProfile(profile)
    // Observe the state boundary, not just top-level transaction recipients:
    // nested CREATE/CALL and balance transfers also touch portable VM state.
    const stateManager = new StateManagerCommonStorageDump((address) => this.trackAddress(address))
    const common = new Common({ chain: Mainnet, hardfork })
    const vm = new VM({
      common,
      activatePrecompiles: true,
      stateManager,
      // Fast mode matches the historical IDE behavior. Node-constraints mode
      // deliberately enables the TVM code-size guard so a local pass cannot
      // be mistaken for a FullNode deployment guarantee.
      allowUnlimitedContractSize: normalizedProfile === VM_EXECUTION_PROFILES.FAST
    })

    const web3vm = new remixLibVm.Web3VMProvider()
    web3vm.setVM(vm)

    // Asynchronously initialize TVM and attach it to the VM instance
    const { createVM } = require('@tvmjs/vm')
    vm.initPromise = createVM({
      common,
      stateManager,
      activatePrecompiles: true,
      allowUnlimitedContractSize: normalizedProfile === VM_EXECUTION_PROFILES.FAST
    }).then((initializedVm) => {
      vm.tvm = initializedVm.tvm
      vm.blockchain = initializedVm.blockchain
      vm._isInitialized = true
      // vm.tvm now exists — (re)bind the `step` listener to vm.tvm.events so the
      // debugger trace (structLogs) is captured under the current @tvmjs engine.
      web3vm.attachStepListener()
      return vm
    })

    return { vm, web3vm, stateManager, common }
  }

  getCurrentFork () {
    return this.currentFork
  }

  getCurrentProfile () {
    return this.currentProfile
  }

  web3 () {
    return this.currentVm.web3vm
  }

  blankWeb3 () {
    return new Web3()
  }

  vm () {
    return this.currentVm.vm
  }

  vmObject () {
    return this.currentVm
  }

  addBlock (block) {
    let blockNumber = '0x' + (typeof block.header.number === 'bigint' ? block.header.number.toString(16) : block.header.number.toString('hex'))
    if (blockNumber === '0x') {
      blockNumber = '0x0'
    }

    this.blocks[bufferToHex(block.hash())] = block
    this.blocks[blockNumber] = block
    this.latestBlockNumber = blockNumber

    this.logsManager.checkBlock(blockNumber, block, this.web3())
  }

  trackTx (tx, block) {
    this.txs[tx] = block
  }

  trackExecResult (tx, execReult) {
    this.exeResults[tx] = execReult
  }

  trackAddress (address) {
    if (!address) return
    const value = address.bytes ? bufferToHex(Buffer.from(address.bytes)) : String(address)
    if (/^0x[0-9a-fA-F]{40}$/.test(value)) this.knownAddresses.add(value.toLowerCase())
  }

  _snapshotId () {
    this.snapshotSequence += 1
    return `vm-${Date.now().toString(36)}-${this.snapshotSequence.toString(36)}`
  }

  _snapshotBlockContext () {
    return {
      latestBlockNumber: typeof this.latestBlockNumber === 'string' ? this.latestBlockNumber : String(this.latestBlockNumber || '0x0'),
      blockCount: Object.keys(this.blocks || {}).length,
      transactionHashes: Object.keys(this.txs || {}).filter((hash) => /^0x[0-9a-fA-F]{64}$/.test(hash)).slice(0, 4096)
    }
  }

  async createSnapshot (label = 'VM snapshot'): Promise<VMSnapshot> {
    let capture
    try { capture = await import(/* webpackChunkName: "vm-snapshot-capture" */ './vm-snapshot-capture') } catch (error) {
      throw Object.assign(new Error('VM snapshot tools could not be loaded. Check your connection and try saving again.'), { code: 'VM_SNAPSHOT_CAPTURE_UNAVAILABLE' })
    }
    return capture.captureSnapshot(this, label, WEB3_SNAPSHOT_MAPS)
  }

  listSnapshots () {
    return Array.from(this.snapshots.values()).map(({ snapshot }) => snapshotMetadata(snapshot))
  }

  getSnapshot (id) {
    const record = this.snapshots.get(String(id || ''))
    return record ? record.snapshot : null
  }

  deleteSnapshot (id) {
    return this.snapshots.delete(String(id || ''))
  }

  async _importSnapshotState (snapshot: VMSnapshot): Promise<void> {
    const stateManager: any = this.vm().stateManager
    await stateManager.setStateRoot(stateManager._trie.EMPTY_TRIE_ROOT)
    for (const entry of snapshot.accounts) {
      const address = (tvmjsUtil as any).createAddressFromString(entry.address)
      const account = new (tvmjsUtil as any).Account()
      account.balance = BigInt(entry.balance)
      account.nonce = BigInt(entry.nonce)
      account.asset = Object.fromEntries(Object.entries(entry.asset || {}).map(([tokenId, value]) => [tokenId, BigInt(value)]))
      await stateManager.putAccount(address, account)
      this.trackAddress(entry.address)
      const code = Buffer.from(entry.code.slice(2), 'hex')
      if (code.length) await stateManager.putCode(address, code)
      for (const slot of entry.storage) {
        await stateManager.putStorage(address, Buffer.from(slot.key.slice(2), 'hex'), Buffer.from(slot.value.slice(2), 'hex'))
      }
    }
    await stateManager.flush()
  }

  async restoreSnapshot (input: unknown): Promise<{ id: string; mode: 'root' | 'state'; snapshot: VMSnapshot }> {
    const candidate = typeof input === 'string' ? this.getSnapshot(input) : input
    const validation = validateVMSnapshot(candidate)
    if (!validation.valid || !validation.snapshot) throw new Error(validation.errors.join(' '))
    const snapshot = validation.snapshot
    if (snapshot.execution.fork !== this.currentFork) throw new Error(`Snapshot fork ${snapshot.execution.fork} does not match the active VM fork ${this.currentFork}.`)
    if (snapshot.execution.profile !== this.currentProfile) throw new Error(`Snapshot profile ${snapshot.execution.profile} does not match the active VM profile ${this.currentProfile}.`)

    const stateManager: any = this.vm().stateManager
    // Portable imports rebuild the trie from empty. Keep its committed root
    // and observation indexes until every account/code/storage write succeeds.
    const previous = {
      root: await stateManager.getStateRoot(),
      knownAddresses: new Set(this.knownAddresses),
      keyHashes: { ...stateManager.keyHashes },
      storageKeys: Object.fromEntries(Object.entries(stateManager.storageKeys).map(([address, keys]) => [address, { ...keys as object }])),
      tokenIds: new Map(stateManager._tokenIds),
      tokenIdsCache: new Map(stateManager._tokenIdsCache)
    }
    let mode: 'root' | 'state' = 'state'
    try {
      const root = Buffer.from(snapshot.stateRoot.slice(2), 'hex')
      if (await stateManager.hasStateRoot(root)) {
        await stateManager.setStateRoot(root)
        mode = 'root'
      } else {
        await this._importSnapshotState(snapshot)
      }
    } catch (error) {
      try {
        // Discard pending import cache entries before restoring the old root;
        // setStateRoot itself flushes, so a failed write must not be replayed.
        stateManager.clearCaches()
        await stateManager.setStateRoot(previous.root)
      } catch (rollbackError) {
        throw new Error(`Snapshot restore failed: ${error.message}. Previous VM state could not be restored: ${rollbackError.message}`)
      } finally {
        this.knownAddresses = previous.knownAddresses
        stateManager.keyHashes = previous.keyHashes
        stateManager.storageKeys = previous.storageKeys
        stateManager._tokenIds = previous.tokenIds
        stateManager._tokenIdsCache = previous.tokenIdsCache
      }
      throw error
    }

    const record = this.snapshots.get(snapshot.id)
    if (mode === 'root' && record) {
      this.blocks = { ...record.runtime.blocks as object }
      this.txs = { ...record.runtime.txs as object }
      this.exeResults = { ...record.runtime.exeResults as object }
      this.knownAddresses = new Set(record.runtime.knownAddresses as string[])
    } else {
      this.blocks = {}
      this.txs = {}
      this.exeResults = {}
      this.knownAddresses = new Set(snapshot.accounts.map((account) => account.address.toLowerCase()))
    }
    // The debugger and receipt RPCs use a separate cache from VMContext. They
    // must rewind too, otherwise discarded transactions remain debuggable as
    // if they still belonged to the restored chain.
    const web3Runtime = mode === 'root' && record ? record.runtime.web3 : null
    for (const key of WEB3_SNAPSHOT_MAPS) this.web3()[key] = { ...(web3Runtime && web3Runtime[key]) }
    this.web3().processingHash = null
    this.web3().processingAddress = null
    this.web3().processingIndex = null
    this.web3().previousDepth = 0
    this.latestBlockNumber = snapshot.blockContext.latestBlockNumber
    if (this.logsManager && typeof this.logsManager.clear === 'function') this.logsManager.clear()
    return { id: snapshot.id, mode, snapshot }
  }

  async importSnapshot (input: unknown): Promise<{ id: string; mode: 'root' | 'state'; snapshot: VMSnapshot }> {
    const validation = validateVMSnapshot(input)
    if (!validation.valid || !validation.snapshot) throw new Error(validation.errors.join(' '))
    return this.restoreSnapshot(validation.snapshot)
  }
}
