'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { createRequire } = require('node:module')
process.env.TS_NODE_PROJECT = path.resolve(__dirname, '../../../libs/remix-simulator/tsconfig.json')
require('ts-node/register')
createRequire(path.resolve(__dirname, '../../../libs/remix-debug/package.json'))('tsconfig-paths/register')
const { Provider } = require('../../../libs/remix-simulator/src/index')
const { createAddressFromString } = require('@tvmjs/util')
const Web3 = require('web3')
const target = '0x' + 'cd'.repeat(20)
async function setup () {
  const provider = new Provider({ fork: 'tron', profile: 'fast' }); await provider.init()
  const manager = provider.vmContext.vm().stateManager
  return { provider, manager, address: createAddressFromString(target), web3: new Web3(provider) }
}
test('QA250 #248 absent storage is empty without materializing an account or portable state', async () => {
  const { provider, manager, address } = await setup()
  assert.equal(await manager.getAccount(address), undefined)
  assert.deepEqual(await manager.dumpStorage(address), {})
  assert.equal(await manager.getAccount(address), undefined)
  assert.equal((await provider.createSnapshot('absent is not state')).accounts.some(account => account.address === target), false)
})
for (const operation of ['call', 'transfer']) {
  test('QA250 #248 absent account ' + operation + ' preserves real VM result without storage error noise', async () => {
    const { provider, manager, address, web3 } = await setup()
    const [from] = await web3.eth.getAccounts(); const errors = []; const log = console.error; const normalLog = console.log
    console.error = console.log = (...values) => errors.push(values.map(String).join(' '))
    try {
      assert.equal(await manager.getAccount(address), undefined)
      if (operation === 'call') {
        assert.equal(await web3.eth.call({ from, to: target, data: '0x', gas: 100000 }), '0x0')
        assert.equal(await manager.getAccount(address), undefined)
      } else {
        const receipt = await web3.eth.sendTransaction({ from, to: target, value: '1', data: '0x', gas: 100000 })
        assert.equal(receipt.status, true)
        assert.equal(await web3.eth.getBalance(target), '1')
        const snapshot = await provider.createSnapshot('funded recipient')
        const account = snapshot.accounts.find(account => account.address === target)
        assert.equal(account.balance, '1'); assert.deepEqual(account.storage, [])
      }
      assert.deepEqual(errors.filter(message => message.includes('Storage account is unavailable')), [])
    } finally { console.error = log; console.log = normalLog }
  })
}
for (const boundary of ['flush', 'getAccount']) {
  test('QA250 #248 actual ' + boundary + ' failure is not hidden as empty storage', async () => {
    const { manager, address } = await setup(); const original = manager[boundary]
    const error = new Error('synthetic ' + boundary + ' failure')
    manager[boundary] = async () => { throw error }
    try { await assert.rejects(manager.dumpStorage(address), value => value === error) } finally { manager[boundary] = original }
  })
}
