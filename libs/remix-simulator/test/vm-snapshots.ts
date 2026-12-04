/* global describe, it */
import Web3 from 'web3'
import * as assert from 'assert'
import { Provider, validateVMSnapshot, createVMSnapshotContentHash } from '../src/index'
import { bufferToHex, keccak } from 'ethereumjs-util'
import { Account, createAddressFromString } from '@tvmjs/util'

describe('portable Tron VM snapshots', () => {
  const abi: any = [
    { constant: false, inputs: [{ name: 'x', type: 'uint256' }], name: 'set', outputs: [], payable: false, stateMutability: 'nonpayable', type: 'function' },
    { constant: true, inputs: [], name: 'get', outputs: [{ name: 'retVal', type: 'uint256' }], payable: false, stateMutability: 'view', type: 'function' },
    { inputs: [{ name: 'initialValue', type: 'uint256' }], payable: false, stateMutability: 'nonpayable', type: 'constructor' }
  ]
  const code = '0x608060405234801561001057600080fd5b506040516020806102018339810180604052602081101561003057600080fd5b810190808051906020019092919050505080600081905550506101a9806100586000396000f3fe60806040526004361061005c576000357c0100000000000000000000000000000000000000000000000000000000900480632a1afcd91461006157806360fe47b11461008c5780636d4ce63c146100c7578063ce01e1ec146100f2575b600080fd5b34801561006d57600080fd5b5061007661012d565b6040518082815260200191505060405180910390f35b34801561009857600080fd5b506100c5600480360360208110156100af57600080fd5b8101908080359060200190929190505050610133565b005b3480156100d357600080fd5b506100dc61013d565b6040518082815260200191505060405180910390f35b3480156100fe57600080fd5b5061012b6004803603602081101561011557600080fd5b8101908080359060200190929190505050610146565b005b60005481565b8060008190555050565b60008054905090565b80600081905550807f63a242a632efe33c0e210e04e4173612a17efa4f16aa4890bc7e46caece80de060405160405180910390a25056fea165627a7a7230582063160eb16dc361092a85ced1a773eed0b63738b83bea1e1c51cf066fa90e135d0029'

  async function setup () {
    const provider = new Provider({ fork: 'tron', profile: 'node-constraints' })
    await provider.init()
    const web3: any = new Web3(provider as any)
    const accounts = await web3.eth.getAccounts()
    const contract = new web3.eth.Contract(abi)
    const instance = await contract.deploy({ data: code, arguments: [7] }).send({ from: accounts[0], gas: 400000 })
    return { provider, web3, accounts, instance }
  }

  function rpc (provider, method, params = []): Promise<any> {
    return new Promise((resolve, reject) => provider.sendAsync({ id: 1, jsonrpc: '2.0', method, params }, (error, result) => {
      if (error) return reject(error instanceof Error ? error : new Error(String(error)))
      resolve(result.result)
    }))
  }

  it('restores a same-process root including contract storage and execution profile', async function () {
    this.timeout(60000)
    const { provider, instance, accounts } = await setup()
    await instance.methods.set(42).send({ from: accounts[0], gas: 400000 })
    const snapshot: any = await provider.createSnapshot('before mutation')
    assert.equal(snapshot.execution.profile, 'node-constraints')
    assert.equal(snapshot.coverage.observedAddresses >= 2, true)
    assert.equal(validateVMSnapshot(snapshot).valid, true)

    await instance.methods.set(99).send({ from: accounts[0], gas: 400000 })
    assert.equal(String(await instance.methods.get().call({ from: accounts[0] })), '99')
    const restored = await provider.restoreSnapshot(snapshot.id)
    assert.equal(restored.mode, 'root')
    assert.equal(String(await instance.methods.get().call({ from: accounts[0] })), '42')
    await instance.methods.set(27182).send({ from: accounts[0], gas: 400000 })
    assert.equal(String(await instance.methods.get().call({ from: accounts[0] })), '27182')
    const latestBlock = await new Web3(provider as any).eth.getBlock('latest')
    assert.ok(Number(latestBlock.number) > Number(BigInt(snapshot.blockContext.latestBlockNumber)))
  })

  it('imports a snapshot into a fresh provider without importing wallet keys', async function () {
    this.timeout(60000)
    const { provider, instance, accounts } = await setup()
    await instance.methods.set(31415).send({ from: accounts[0], gas: 400000 })
    const snapshot: any = await provider.createSnapshot('portable')
    const imported = JSON.parse(JSON.stringify(snapshot))

    const fresh = new Provider({ fork: 'tron', profile: 'node-constraints' })
    await fresh.init()
    const web3: any = new Web3(fresh as any)
    const result = await fresh.importSnapshot(imported)
    assert.equal(result.mode, 'state')
    const restored = new web3.eth.Contract(abi, instance.options.address)
    // No read/getBlock warm-up may be required after importing the portable state.
    const receipt = await restored.methods.set(27182).send({ from: accounts[0], gas: 400000 })
    assert.equal(Number(receipt.blockNumber), Number(BigInt(imported.blockContext.latestBlockNumber)) + 1)
    const trace = await rpc(fresh, 'debug_traceTransaction', [receipt.transactionHash, {}])
    assert.ok(trace.structLogs.some((step) => step.op === 'SSTORE'))
    assert.equal(String(await restored.methods.get().call({ from: accounts[0] })), '27182')
    assert.equal((imported.accounts || []).some((entry) => Object.keys(entry).some((key) => /private|secret|mnemonic|keystore/i.test(key))), false)
  })

  it('rebuilds a deleted snapshot head before the first same-process imported write', async function () {
    this.timeout(60000)
    const { provider, instance, accounts, web3 } = await setup()
    await instance.methods.set(42).send({ from: accounts[0], gas: 400000 })
    const snapshot: any = JSON.parse(JSON.stringify(await provider.createSnapshot('delete and import')))
    await provider.deleteSnapshot(snapshot.id)
    await instance.methods.set(99).send({ from: accounts[0], gas: 400000 })
    const restored = await provider.importSnapshot(snapshot)
    assert.equal(restored.mode, 'root', 'the trie survives independently of its deleted runtime record')
    // Do not read first: a read execution used to conceal the missing head.
    const receipt = await instance.methods.set(7).send({ from: accounts[0], gas: 400000 })
    assert.equal(Number(receipt.blockNumber), Number(BigInt(snapshot.blockContext.latestBlockNumber)) + 1)
    assert.equal(String(await instance.methods.get().call({ from: accounts[0] })), '7')
    assert.ok(await web3.eth.getBlock('latest'))
  })

  it('round-trips real VM snapshots through project canonicalization and accepts legacy downloads', async function () {
    this.timeout(60000)
    const { provider } = await setup()
    const snapshot: any = await provider.createSnapshot('project round trip')
    const { createWorkspaceBundle } = await import('../../remix-code-reader/src/services/tron-workspace-bundle.js')
    const { createTronProjectBundle, createTronProjectBundleLayerFiles } = await import('../../remix-code-reader/src/services/tron-project-bundle.js')
    const workspace = createWorkspaceBundle({ files: { 'A.sol': 'contract A {}' } })
    const bundle = createTronProjectBundle({ workspace, vmSnapshot: snapshot })
    assert.equal(validateVMSnapshot(bundle.components.vmSnapshot).valid, true)
    const layers = createTronProjectBundleLayerFiles(bundle, { restoreLayers: true })
    const layer = Object.entries(layers.files).find(([name]) => name.endsWith('/components/vmSnapshot.json'))
    assert.ok(layer, 'the actual persisted snapshot layer must be tested')
    assert.equal(validateVMSnapshot(JSON.parse(layer[1] as string)).valid, true)
    const { contentHash: _contentHash, ...payload } = snapshot
    const legacy = { ...payload, contentHash: bufferToHex(keccak(Buffer.from(JSON.stringify(payload), 'utf8'))) }
    assert.equal(validateVMSnapshot(legacy).valid, true)
    assert.equal(validateVMSnapshot({ ...legacy, label: 'tampered' }).valid, false)
    assert.equal(validateVMSnapshot({ ...bundle.components.vmSnapshot, label: 'tampered' }).valid, false)
  })

  it('rewinds RPC receipts, blocks and traces on every restore without contaminating the saved timeline', async function () {
    this.timeout(60000)
    const { provider, web3, instance, accounts } = await setup()
    const before = await instance.methods.set(42).send({ from: accounts[0], gas: 400000 })
    const snapshot: any = await provider.createSnapshot('repeatable timeline')
    const head = Number(BigInt(snapshot.blockContext.latestBlockNumber))
    const discarded: string[] = []
    for (const value of [99, 27182]) {
      const future = await instance.methods.set(value).send({ from: accounts[0], gas: 400000 })
      discarded.push(future.transactionHash)
      assert.ok((await rpc(provider, 'debug_traceTransaction', [future.transactionHash, {}])).structLogs.length)
      await provider.restoreSnapshot(snapshot.id)
      for (const hash of discarded) {
        assert.equal(await web3.eth.getTransaction(hash), null)
        await assert.rejects(() => rpc(provider, 'eth_getTransactionReceipt', [hash]), /unable to retrieve txReceipt/)
        await assert.rejects(() => rpc(provider, 'debug_traceTransaction', [hash, {}]), /unable to retrieve traces/)
        assert.equal(await rpc(provider, 'eth_getExecutionResultFromSimulator', [hash]), undefined)
      }
      assert.equal(Number((await web3.eth.getTransactionReceipt(before.transactionHash)).blockNumber), head)
      assert.ok((await rpc(provider, 'debug_traceTransaction', [before.transactionHash, {}])).structLogs.length)
      // The first new operation is a write. A view call must not repair a bad head.
      const next = await instance.methods.set(value + 1).send({ from: accounts[0], gas: 400000 })
      assert.equal(Number(next.blockNumber), head + 1)
      assert.equal((await web3.eth.getTransactionReceipt(next.transactionHash)).transactionHash, next.transactionHash)
      assert.ok((await rpc(provider, 'debug_traceTransaction', [next.transactionHash, {}])).structLogs.some((step) => step.op === 'SSTORE'))
      assert.equal(String(await instance.methods.get().call({ from: accounts[0] })), String(value + 1))
      discarded.push(next.transactionHash)
    }
    await provider.restoreSnapshot(snapshot.id)
    assert.equal(String(await instance.methods.get().call({ from: accounts[0] })), '42')
  })

  it('rejects tampering and secret-shaped fields before state restore', async () => {
    const { provider } = await setup()
    const snapshot: any = await provider.createSnapshot('tamper test')
    const tampered = JSON.parse(JSON.stringify(snapshot))
    tampered.label = 'changed without rehash'
    assert.equal(validateVMSnapshot(tampered).valid, false)
    const secret = JSON.parse(JSON.stringify(snapshot))
    secret.accounts[0].privateKey = '0x' + '11'.repeat(32)
    assert.equal(validateVMSnapshot(secret).valid, false)
    const unsafeBlockNumber = JSON.parse(JSON.stringify(snapshot))
    unsafeBlockNumber.blockContext.latestBlockNumber = '0x20000000000000'
    assert.equal(validateVMSnapshot(unsafeBlockNumber).valid, false)
    await assert.rejects(async () => provider.importSnapshot(tampered), /content hash|Snapshot/)
  })

  it('rejects oversized and partial-byte storage before changing live state', async function () {
    this.timeout(60000)
    const { provider, web3, instance, accounts } = await setup()
    await instance.methods.set(42).send({ from: accounts[0], gas: 400000 })
    const snapshot: any = await provider.createSnapshot('valid storage')
    const current = await instance.methods.set(99).send({ from: accounts[0], gas: 400000 })
    const originalRoot = Buffer.from(await provider.vmContext.vm().stateManager.getStateRoot()).toString('hex')
    for (const value of ['0x' + '11'.repeat(33), '0x1']) {
      const invalid = JSON.parse(JSON.stringify(snapshot))
      invalid.stateRoot = '0x' + 'ab'.repeat(32)
      invalid.accounts.find(account => account.address === instance.options.address.toLowerCase()).storage[0].value = value
      invalid.contentHash = createVMSnapshotContentHash(invalid)
      assert.equal(validateVMSnapshot(invalid).valid, false)
      await assert.rejects(() => provider.importSnapshot(invalid), /storage slot/)
      assert.equal(Buffer.from(await provider.vmContext.vm().stateManager.getStateRoot()).toString('hex'), originalRoot)
      assert.equal(String(await instance.methods.get().call({ from: accounts[0] })), '99')
      assert.equal((await web3.eth.getTransactionReceipt(current.transactionHash)).transactionHash, current.transactionHash)
    }
    for (const value of ['0x', '0x' + 'ff'.repeat(32)]) {
      const valid = JSON.parse(JSON.stringify(snapshot))
      valid.accounts.find(account => account.address === instance.options.address.toLowerCase()).storage[0].value = value
      valid.contentHash = createVMSnapshotContentHash(valid)
      assert.equal(validateVMSnapshot(valid).valid, true)
    }
  })

  it('rolls back one failed portable write without retrying it or losing the current timeline', async function () {
    this.timeout(60000)
    const { provider, web3, instance, accounts } = await setup()
    await instance.methods.set(42).send({ from: accounts[0], gas: 400000 })
    const snapshot: any = JSON.parse(JSON.stringify(await provider.createSnapshot('portable failure')))
    snapshot.stateRoot = '0x' + 'ab'.repeat(32)
    snapshot.accounts.unshift({ address: '0x' + 'cd'.repeat(20), balance: '1', nonce: '0', code: '0x', storage: [], asset: { 1000001: '5' } })
    snapshot.contentHash = createVMSnapshotContentHash(snapshot)
    assert.equal(validateVMSnapshot(snapshot).valid, true)
    const current = await instance.methods.set(99).send({ from: accounts[0], gas: 400000 })
    const context: any = provider.vmContext
    const stateManager = context.vm().stateManager
    const previous = {
      root: Buffer.from(await stateManager.getStateRoot()).toString('hex'),
      knownAddresses: [...context.knownAddresses],
      keyHashes: JSON.stringify(stateManager.keyHashes),
      storageKeys: JSON.stringify(stateManager.storageKeys),
      tokenIds: [...stateManager._tokenIds],
      tokenIdsCache: [...stateManager._tokenIdsCache],
      blocks: context.blocks,
      txs: context.txs,
      results: context.exeResults,
      web3Blocks: context.web3().blocks,
      receipts: context.web3().txsReceipt,
      traces: context.web3().vmTraces,
      blockNumber: provider.Transactions.txRunnerVMInstance.blockNumber,
      revision: provider.snapshotRevision
    }
    const putStorage = stateManager.putStorage
    const clearCaches = stateManager.clearCaches
    const setStateRoot = stateManager.setStateRoot
    const rollbackSteps = []
    let writeFailed = false
    let calls = 0
    stateManager.putStorage = async function (...args) {
      calls++
      await putStorage.apply(this, args)
      writeFailed = true
      throw new Error('QA one-time storage write failure after mutation')
    }
    stateManager.clearCaches = function (...args) {
      if (writeFailed) rollbackSteps.push('discard pending cache')
      return clearCaches.apply(this, args)
    }
    stateManager.setStateRoot = async function (...args) {
      if (writeFailed) rollbackSteps.push('restore root')
      return setStateRoot.apply(this, args)
    }
    try {
      await assert.rejects(() => provider.importSnapshot(snapshot), /QA one-time storage write failure/)
    } finally {
      stateManager.putStorage = putStorage
      stateManager.clearCaches = clearCaches
      stateManager.setStateRoot = setStateRoot
    }
    assert.deepEqual(rollbackSteps.slice(0, 2), ['discard pending cache', 'restore root'], 'failed import cache must be discarded before root restore can flush it')
    assert.equal(calls, 1, 'an unsuccessful portable import must not be automatically attempted again')
    assert.equal(Buffer.from(await stateManager.getStateRoot()).toString('hex'), previous.root)
    assert.deepEqual([...context.knownAddresses], previous.knownAddresses)
    assert.equal(JSON.stringify(stateManager.keyHashes), previous.keyHashes)
    assert.equal(JSON.stringify(stateManager.storageKeys), previous.storageKeys)
    assert.deepEqual([...stateManager._tokenIds], previous.tokenIds)
    assert.deepEqual([...stateManager._tokenIdsCache], previous.tokenIdsCache)
    assert.strictEqual(context.blocks, previous.blocks)
    assert.strictEqual(context.txs, previous.txs)
    assert.strictEqual(context.exeResults, previous.results)
    assert.strictEqual(context.web3().blocks, previous.web3Blocks)
    assert.strictEqual(context.web3().txsReceipt, previous.receipts)
    assert.strictEqual(context.web3().vmTraces, previous.traces)
    assert.equal(provider.Transactions.txRunnerVMInstance.blockNumber, previous.blockNumber)
    assert.equal(provider.snapshotRevision, previous.revision)
    assert.equal((await web3.eth.getTransactionReceipt(current.transactionHash)).transactionHash, current.transactionHash)
    assert.ok((await rpc(provider, 'debug_traceTransaction', [current.transactionHash, {}])).structLogs.some(step => step.op === 'SSTORE'))
    assert.equal(String(await instance.methods.get().call({ from: accounts[0] })), '99')
    const next = await instance.methods.set(100).send({ from: accounts[0], gas: 400000 })
    assert.equal(Number(next.blockNumber), Number(current.blockNumber) + 1)
    assert.equal(String(await instance.methods.get().call({ from: accounts[0] })), '100')
    assert.equal((await provider.importSnapshot(snapshot)).mode, 'state')
    await instance.methods.set(43).send({ from: accounts[0], gas: 400000 })
    assert.equal(String(await instance.methods.get().call({ from: accounts[0] })), '43')
  })
})

describe('QA221 snapshot producer capacity', function () {
  this.timeout(60000)

  async function baseline () {
    const provider = new Provider({ fork: 'tron' })
    await provider.init()
    // Fill the existing history: a rejected capture must not evict its oldest entry.
    for (let index = 0; index < 8; index++) await provider.createSnapshot(`retained-${index}`)
    return provider
  }

  async function preserveOnFailure (provider, message: RegExp) {
    const context = provider.vmContext
    const before = Array.from(context.snapshots.entries())
    const root = Buffer.from(await context.vm().stateManager.getStateRoot()).toString('hex')
    const addresses = [...context.knownAddresses]
    const blocks = context.blocks
    const transactions = context.txs
    await assert.rejects(() => provider.createSnapshot('must not be retained'), message)
    assert.deepStrictEqual(Array.from(context.snapshots.entries()), before)
    assert.equal(Buffer.from(await context.vm().stateManager.getStateRoot()).toString('hex'), root)
    assert.deepStrictEqual([...context.knownAddresses], addresses)
    assert.strictEqual(context.blocks, blocks)
    assert.strictEqual(context.txs, transactions)
    assert.equal(context.listSnapshots().length, 8)
  }

  for (const count of [255, 256, 257]) {
    it(`validates ${count} actual VM accounts before retaining a snapshot`, async () => {
      const provider = await baseline()
      const context = provider.vmContext
      const manager = context.vm().stateManager
      const original = context.listSnapshots()[0]
      const initialCount = (await provider.getSnapshot(original.id)).accounts.length
      for (let index = initialCount; index < count; index++) {
        const address = createAddressFromString('0x' + (0x10000 + index).toString(16).padStart(40, '0'))
        const account = new Account()
        account.balance = BigInt(index + 1)
        await manager.putAccount(address, account)
      }
      if (count > 256) {
        await preserveOnFailure(provider, /Snapshot contains more than 256 accounts/)
        await provider.restoreSnapshot(original.id)
        const retry = await provider.createSnapshot('valid after rejected capture')
        assert.equal(retry.accounts.length, initialCount)
        assert.equal(validateVMSnapshot(retry).valid, true)
      } else {
        const root = Buffer.from(await manager.getStateRoot()).toString('hex')
        const snapshot = await provider.createSnapshot(`${count} accounts`)
        assert.equal(snapshot.accounts.length, count)
        assert.equal(validateVMSnapshot(snapshot).valid, true)
        assert.equal(Buffer.from(await manager.getStateRoot()).toString('hex'), root)
        assert.equal((await provider.restoreSnapshot(snapshot.id)).mode, 'root')
        const last = await manager.getAccount(createAddressFromString('0x' + (0x10000 + count - 1).toString(16).padStart(40, '0')))
        assert.equal(String(last.balance), String(count))
      }
    })
  }

  // Huge state is supplied at the state-manager read boundary. The producer,
  // account serialization, hash, validation, history and errors are all real.
  // Existing portable tests above independently prove real trie round trips.
  for (const [kind, limit, message] of [
    ['storage', 16384, /Snapshot contains more than 16384 storage slots/],
    ['code', 8388608, /Snapshot code exceeds 8388608 bytes/]
  ] as const) {
    for (const count of [limit - 1, limit, limit + 1]) {
      it(`validates ${count} total ${kind} across accounts before retaining a snapshot`, async () => {
        const provider = await baseline()
        const context = provider.vmContext
        const manager = context.vm().stateManager
        const addresses = [createAddressFromString('0x' + 'cd'.repeat(20)), createAddressFromString('0x' + 'ef'.repeat(20))]
        for (const address of addresses) {
          await manager.putAccount(address, new Account())
          await manager.putCode(address, Buffer.from('00', 'hex'))
        }
        const sizes = [Math.floor(count / 2), Math.ceil(count / 2)]
        const codes = sizes.map(size => Buffer.alloc(kind === 'code' ? size : 1))
        const dumps = sizes.map(size => Object.fromEntries(Array.from({ length: kind === 'storage' ? size : 0 }, (_, index) => {
          const key = '0x' + index.toString(16).padStart(64, '0')
          return [key, { key, value: '0x01' }]
        })))
        const getCode = manager.getCode
        const dumpStorage = manager.dumpStorage
        manager.getCode = async function (address) {
          const index = addresses.findIndex(candidate => candidate.toString() === address.toString())
          return index < 0 ? getCode.call(this, address) : codes[index]
        }
        manager.dumpStorage = async function (address) {
          const index = addresses.findIndex(candidate => candidate.toString() === address.toString())
          return index < 0 ? dumpStorage.call(this, address) : dumps[index]
        }
        try {
          if (count > limit) {
            await preserveOnFailure(provider, message)
          } else {
            const snapshot = await provider.createSnapshot(`${count} ${kind}`)
            const total = snapshot.accounts.reduce((sum, account) => sum + (kind === 'code' ? (account.code.length - 2) / 2 : account.storage.length), 0)
            assert.equal(total, count)
            assert.equal(validateVMSnapshot(snapshot).valid, true)
            assert.strictEqual(context.getSnapshot(snapshot.id), snapshot)
          }
        } finally {
          manager.getCode = getCode
          manager.dumpStorage = dumpStorage
        }
        const retry = await provider.createSnapshot('ordinary state remains usable')
        assert.equal(validateVMSnapshot(retry).valid, true)
      })
    }
  }
})
