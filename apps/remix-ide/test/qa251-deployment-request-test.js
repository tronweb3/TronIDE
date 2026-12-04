'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { captureDeploymentRequest } = require('../src/blockchain/deployment-operation-context')

for (const change of ['none', 'account', 'nested metadata']) {
  test('QA251 #55 captured request rejects async entry drift: ' + change, async () => {
    let account = 'account-a'
    const provider = {}
    const chain = {
      web3: () => provider,
      transactionContextAPI: { getDeploymentCompatibilityContext: () => 'vm:' + account },
      _bindReviewCancellation: value => value
    }
    const selected = { name: 'Fixture', object: { abi: [] }, getConstructorInterface: () => ({ type: 'constructor', inputs: [] }) }
    const metadata = { resourceEstimate: { limit: '100000' } }
    const captured = captureDeploymentRequest(chain, selected, [], {}, metadata)
    const initial = captured.snapshot
    assert.doesNotThrow(() => captured.assertCurrent())
    await Promise.resolve() // The lazy import can settle after a context change.
    if (change === 'account') account = 'account-b'
    if (change === 'nested metadata') metadata.resourceEstimate.limit = '200000'
    if (change === 'none') assert.doesNotThrow(() => captured.assertCurrent())
    else assert.throws(() => captured.assertCurrent(), /context changed|cancelled/)
    assert.equal(captured.snapshot, initial, 'checking liveness cannot rewrite the approved source snapshot')
  })
}
