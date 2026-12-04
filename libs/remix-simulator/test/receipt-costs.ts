/* global describe, before, it */
import Web3 from 'web3'
import { Provider } from '../src/index'
import { Transactions } from '../src/methods/transactions'
import * as assert from 'assert'

describe('VM receipt consumption', () => {
  let provider: any
  const web3 = new Web3()
  let from: string
  const rpc = (method, params) => new Promise<any>((resolve, reject) => {
    provider.sendAsync({ id: 1, jsonrpc: '2.0', method, params }, (err, res) => err ? reject(err) : resolve(res.result))
  })
  before(async () => {
    provider = new Provider({ fork: 'tron' })
    await provider.init()
    web3.setProvider(provider)
    from = (await web3.eth.getAccounts())[0]
  })
  for (const runtime of ['00', '60006000fd']) {
    it(`reports measured consumption, not the limit, for runtime ${runtime}`, async () => {
      const size = (runtime.length / 2).toString(16).padStart(2, '0')
      const deployment = await web3.eth.sendTransaction({ from, gas: 800000, data: `0x60${size}600c60003960${size}6000f3${runtime}` })
      const hash = await rpc('eth_sendTransaction', [{ from, to: deployment.contractAddress, gas: '0xc3500', data: '0x' }])
      const receipt = await rpc('eth_getTransactionReceipt', [hash])
      const trace = await rpc('debug_traceTransaction', [hash, {}])
      assert.strictEqual(BigInt(receipt.gasUsed), BigInt(trace.gas))
      assert.ok(BigInt(receipt.gasUsed) > BigInt(0))
      assert.ok(BigInt(receipt.gasUsed) < BigInt(800000))
      assert.strictEqual(receipt.cumulativeGasUsed, receipt.gasUsed)
    })
  }
  it('does not invent measured consumption from a limit when unavailable', (done) => {
    const txs = new Transactions({
      web3: () => ({ eth: { getTransactionReceipt: (_hash, cb) => cb(null, { transactionHash: 'tx', gas: 800000 }) } }),
      txs: { tx: { hash: () => Buffer.from('01', 'hex'), header: { number: BigInt(1) } } }
    })
    txs.eth_getTransactionReceipt({ params: ['tx'] }, (error, receipt) => {
      assert.ifError(error)
      assert.strictEqual(receipt.gasUsed, undefined)
      done()
    })
  })
})
