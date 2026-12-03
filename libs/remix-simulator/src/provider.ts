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

import { Blocks } from './methods/blocks'

import { info } from './utils/logs'
import lodash from 'lodash'

import { Accounts } from './methods/accounts'
import { Filters } from './methods/filters'
import { methods as miscMethods } from './methods/misc'
import { methods as netMethods } from './methods/net'
import { Transactions } from './methods/transactions'
import { Debug } from './methods/debug'
import { generateBlock } from './genesis'
import { VMContext } from './vm-context'

export class Provider {
  options: Record<string, unknown>
  vmContext
  Accounts
  Transactions
  methods
  connected: boolean
  initPromise: Promise<void> | null
  snapshotRevision: number

  constructor (options: Record<string, unknown> = {}) {
    this.options = options
    this.connected = true
    this.initPromise = null
    this.snapshotRevision = 0
    this.vmContext = new VMContext(options['fork'], options['profile'])

    this.Accounts = new Accounts(this.vmContext)
    this.Transactions = new Transactions(this.vmContext)

    this.methods = {}
    this.methods = lodash.merge(this.methods, this.Accounts.methods())
    this.methods = lodash.merge(this.methods, (new Blocks(this.vmContext, options)).methods())
    this.methods = lodash.merge(this.methods, miscMethods())
    this.methods = lodash.merge(this.methods, (new Filters(this.vmContext)).methods())
    this.methods = lodash.merge(this.methods, netMethods())
    this.methods = lodash.merge(this.methods, this.Transactions.methods())
    this.methods = lodash.merge(this.methods, (new Debug(this.vmContext)).methods())
    this.methods.tronide_createSnapshot = this.tronide_createSnapshot.bind(this)
    this.methods.tronide_listSnapshots = this.tronide_listSnapshots.bind(this)
    this.methods.tronide_getSnapshot = this.tronide_getSnapshot.bind(this)
    this.methods.tronide_restoreSnapshot = this.tronide_restoreSnapshot.bind(this)
    this.methods.tronide_deleteSnapshot = this.tronide_deleteSnapshot.bind(this)
    // EVM-compatible aliases make the simulator usable by existing snapshot
    // tooling while the TronIDE-specific methods return the portable manifest.
    this.methods.evm_snapshot = this.evm_snapshot.bind(this)
    this.methods.evm_revert = this.evm_revert.bind(this)
  }

  async init () {
    if (!this.initPromise) {
      this.initPromise = (async () => {
        if (this.vmContext.vm().initPromise) {
          await this.vmContext.vm().initPromise
        }
        await generateBlock(this.vmContext)
        await this.Accounts.resetAccounts()
        this.Transactions.init(this.Accounts.accounts)
      })()
    }
    return this.initPromise
  }

  sendAsync (payload, callback) {
    // log.info('payload method is ', payload.method) // commented because, this floods the IDE console
    let called = false
    const cbOnce = (err, res?) => {
      if (called) return
      called = true
      callback(err, res)
    }

    if (!this.connected) {
      return cbOnce(new Error('Simulator provider is disconnected'))
    }

    if (!this.initPromise) {
      this.initPromise = this.init()
    }

    this.initPromise.then(() => {
      if (!this.connected) {
        return cbOnce(new Error('Simulator provider is disconnected'))
      }
      const method = this.methods[payload.method]
      if (this.options.logDetails) {
        info(payload)
      }
      if (method) {
        return method.call(method, payload, (err, result) => {
          if (this.options.logDetails) {
            info(err)
            info(result)
          }
          setTimeout(() => {
            if (err) {
              return cbOnce(err)
            }
            const response = { id: payload.id, jsonrpc: '2.0', result: result }
            cbOnce(null, response)
          }, 0)
        })
      }
      setTimeout(() => {
        cbOnce(new Error('unknown method ' + payload.method))
      }, 0)
    }).catch((err) => {
      cbOnce(err)
    })
  }

  send (payload, callback) {
    this.sendAsync(payload, callback || function () {})
  }

  isConnected () {
    return this.connected
  }

  disconnect () {
    if (!this.connected) return true
    this.connected = false
    if (this.vmContext && this.vmContext.logsManager && typeof this.vmContext.logsManager.clear === 'function') {
      this.vmContext.logsManager.clear()
    }
    return true
  };

  supportsSubscriptions () {
    return true
  };

  on (type, cb) {
    this.vmContext.logsManager.addListener(type, cb)
  }

  async createSnapshot (label = 'VM snapshot') {
    await this.init()
    return this.vmContext.createSnapshot(label)
  }

  async listSnapshots () {
    await this.init()
    return this.vmContext.listSnapshots()
  }

  async getSnapshot (id) {
    await this.init()
    return this.vmContext.getSnapshot(id)
  }

  async restoreSnapshot (snapshotOrId) {
    await this.init()
    const restored = await this.vmContext.restoreSnapshot(snapshotOrId)
    const blockNumber = Number(BigInt(restored.snapshot.blockContext.latestBlockNumber))
    if (!Number.isSafeInteger(blockNumber)) throw new Error('Snapshot latest block number exceeds the supported local VM range.')

    // A portable snapshot carries state and the latest block number, not the
    // in-memory block objects/receipts. Restore a readable head block so RPC
    // calls for "latest" do not fail with `block not found` after a remount.
    // A deleted snapshot can still restore its trie root while no longer
    // having a saved runtime/blocks record. It needs the same readable head
    // as a fresh-provider import, before the first write asks for latest.
    const headKey = '0x' + blockNumber.toString(16)
    if (restored.mode === 'state' || !this.vmContext.blocks[headKey]) await generateBlock(this.vmContext, blockNumber)

    // TxRunnerVM is created at provider initialization, before a portable
    // snapshot is restored. Continue from the restored head rather than
    // restarting its block counter at zero (same-process reverts also rewind).
    this.Transactions.txRunnerVMInstance.blockNumber = blockNumber + 1
    this.Transactions.tags = {}
    this.snapshotRevision += 1
    return restored
  }

  async importSnapshot (snapshot) {
    return this.restoreSnapshot(snapshot)
  }

  deleteSnapshot (id) {
    return this.vmContext.deleteSnapshot(id)
  }

  tronide_createSnapshot (payload, cb) {
    this.createSnapshot(payload?.params?.[0] || 'VM snapshot').then((snapshot) => cb(null, snapshot)).catch((error) => cb(error))
  }

  tronide_listSnapshots (_payload, cb) {
    this.listSnapshots().then((snapshots) => cb(null, snapshots)).catch((error) => cb(error))
  }

  tronide_getSnapshot (payload, cb) {
    this.getSnapshot(payload?.params?.[0]).then((snapshot) => cb(null, snapshot)).catch((error) => cb(error))
  }

  tronide_restoreSnapshot (payload, cb) {
    this.restoreSnapshot(payload?.params?.[0]).then((result) => cb(null, result)).catch((error) => cb(error))
  }

  tronide_deleteSnapshot (payload, cb) {
    cb(null, this.deleteSnapshot(payload?.params?.[0]))
  }

  evm_snapshot (_payload, cb) {
    this.createSnapshot('EVM-compatible VM snapshot').then((snapshot) => cb(null, snapshot.id)).catch((error) => cb(error))
  }

  evm_revert (payload, cb) {
    this.restoreSnapshot(payload?.params?.[0]).then(() => cb(null, true)).catch(() => cb(null, false))
  }
}

export function extend (web3) {
  if (!web3.extend) {
    return
  }
  // DEBUG
  const methods = []
  if (!(web3.eth && web3.eth.getExecutionResultFromSimulator)) {
    methods.push(new web3.extend.Method({
      name: 'getExecutionResultFromSimulator',
      call: 'eth_getExecutionResultFromSimulator',
      inputFormatter: [null],
      params: 1
    }))
  }

  if (!(web3.eth && web3.eth.getHashFromTagBySimulator)) {
    methods.push(new web3.extend.Method({
      name: 'getHashFromTagBySimulator',
      call: 'eth_getHashFromTagBySimulator',
      inputFormatter: [null],
      params: 1
    }))
  }

  if (methods.length > 0) {
    web3.extend({
      property: 'eth',
      methods: methods,
      properties: []
    })
  }
}
