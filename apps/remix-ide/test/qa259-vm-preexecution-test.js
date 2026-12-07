'use strict'
const test = require('node:test'); const assert = require('node:assert/strict'); const path = require('node:path'); const { createRequire } = require('node:module')
const root = path.resolve(__dirname, '../../..'); const req = createRequire(path.join(root, 'package.json'))
process.env.TS_NODE_PROJECT = root + '/libs/remix-simulator/tsconfig.json'
req('ts-node/register'); createRequire(root + '/libs/remix-debug/package.json')('tsconfig-paths/register')
const { Provider } = req(root + '/libs/remix-simulator/src/index'); const { TxRunnerWeb3 } = req(root + '/libs/remix-lib/src/execution/txRunnerWeb3')
const { createAddressFromString } = req('@tvmjs/util'); const Web3 = req('web3')
const { createReplayOutcome } = req(root + '/apps/remix-ide/src/app/lib/replay-outcome')
for (const delta of [-1n, 0n, 1n]) {
  test('QA259 real VM balance at upfront cost ' + delta + ' preserves definite submission state', { timeout: 10000 }, async () => {
    const provider = new Provider({ fork: 'tron', profile: 'fast' }); await provider.init(); const web3 = new Web3(provider)
    const [from, to] = await web3.eth.getAccounts(); const manager = provider.vmContext.vm().stateManager; const address = createAddressFromString(from)
    const account = await manager.getAccount(address); const previousNonce = account.nonce
    // Independent expected value from this installed simulator contract:
    // estimateGas=80,000,000 and signed legacy gasPrice=7; value=0.
    const cost = 80000000n * 7n; account.balance = cost + delta; await manager.putAccount(address, account)
    const api = { isVM: () => true, personalMode: () => false, config: { getUnpersistedProperty: () => true }, detectNetwork: cb => cb(null, { name: 'VM' }) }
    const runner = new TxRunnerWeb3(api, () => web3, () => 100000000)
    const result = await new Promise(resolve => runner.execute({ from, to, data: '0x', value: '0', gasLimit: 100000000, timestamp: Date.now(), useCall: false }, (_network, _tx, _gas, proceed) => proceed(), (_error, proceed) => proceed(), (_ok, cancel) => cancel(), (error, txResult) => resolve({ error, txResult })))
    const outcome = createReplayOutcome(); outcome.record(0, {}, result.error, result.txResult)
    const current = await manager.getAccount(address)
    if (delta < 0n) {
      assert.ok(result.error); assert.equal(current.balance, cost + delta); assert.equal(current.nonce, previousNonce)
      assert.deepEqual(outcome.snapshot(), { transactions: [], priorTransactions: false, nothingSent: true, receiptPending: false })
    } else {
      assert.equal(result.error, null); assert.equal(current.nonce, previousNonce + 1n)
      assert.equal(outcome.snapshot().transactions.length, 1); assert.equal(outcome.snapshot().transactions[0].status, 'confirmed'); assert.match(outcome.snapshot().transactions[0].transactionHash, /^0x[a-f0-9]{64}$/)
    }
  })
}
