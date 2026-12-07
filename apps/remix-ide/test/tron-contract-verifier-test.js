const assert = require('assert')
const verifier = require('../src/app/lib/tron-contract-verifier')

describe('TRON local contract verifier', () => {
  it('normalizes network names and compiler bytecode', () => {
    assert.equal(verifier.normalizeNetwork('main'), 'mainnet')
    assert.equal(verifier.normalizeNetwork('NILE'), 'nile')
    assert.equal(verifier.normalizeHexBytecode('0x6000'), '6000')
    assert.equal(verifier.normalizeHexBytecode('__$1234567890123456789012345678901234$__'), '0'.repeat(40))
    assert.equal(verifier.normalizeHexBytecode('0x123'), '')
  })

  it('matches exact runtime bytecode and rejects a different build', () => {
    assert.equal(verifier.compareBytecode('0x6000', '0x6000').matched, true)
    const mismatch = verifier.compareBytecode('0x6000', '0x6001')
    assert.equal(mismatch.matched, false)
    assert.equal(mismatch.reason, 'runtime-bytecode-mismatch')
  })

  it('masks only compiler-declared dynamic link/immutable ranges', () => {
    const result = verifier.compareBytecode('0x60000000', '0x60001100', {
      immutableReferences: { 'A.sol': { A: [{ start: 1, length: 2 }] } }
    })
    assert.equal(result.matched, true)
    assert.equal(result.matchMode, 'masked-dynamic-values')

    const changedOutsideRange = verifier.compareBytecode('0x60000000', '0x60001101', {
      immutableReferences: { 'A.sol': { A: [{ start: 1, length: 2 }] } }
    })
    assert.equal(changedOutsideRange.matched, false)
  })

  it('reads eth_getCode through an injected FullNode request', async () => {
    let call
    const result = await verifier.fetchRuntimeBytecode({
      address: '41' + '11'.repeat(20),
      addressToHex: (value) => value,
      request: async (...args) => {
        call = args
        return { jsonrpc: '2.0', id: 1, result: '0x6000' }
      }
    })
    assert.equal(result.bytecode, '6000')
    assert.equal(call[0], 'jsonrpc')
    assert.equal(call[1].method, 'eth_getCode')
    assert.equal(call[1].params[0], '0x1111111111111111111111111111111111111111')
  })

  it('bounds a stalled injected FullNode request', async () => {
    await assert.rejects(() => verifier.fetchRuntimeBytecode({
      address: '41' + '33'.repeat(20),
      addressToHex: (value) => value,
      timeoutMs: 5,
      request: async () => new Promise(() => {})
    }), /timed out after 5ms/)
  })

  it('uses the selected official endpoint and bounds a stalled response body', async () => {
    let url
    let options
    const result = await verifier.fetchRuntimeBytecode({
      rpc: verifier.TRON_NETWORKS.nile.rpc,
      address: '41' + '22'.repeat(20),
      addressToHex: (value) => value,
      fetchFn: async (target, request) => {
        url = target
        options = request
        return { ok: true, status: 200, json: async () => ({ result: '0x6000' }) }
      }
    })
    assert.equal(url, verifier.TRON_NETWORKS.nile.rpc)
    assert.equal(JSON.parse(options.body).method, 'eth_getCode')
    assert.equal(result.bytecode, '6000')

    await assert.rejects(() => verifier.fetchRuntimeBytecode({
      rpc: verifier.TRON_NETWORKS.nile.rpc,
      address: '41' + '22'.repeat(20),
      addressToHex: (value) => value,
      timeoutMs: 5,
      fetchFn: async () => ({ ok: true, status: 200, json: async () => new Promise(() => {}) })
    }), /timed out after 5ms/)
  })

  it('distinguishes an empty account from a verified runtime', () => {
    const missing = verifier.verifyRuntimeBytecode({
      contract: { evm: { deployedBytecode: { object: '0x6000' } } },
      onChainBytecode: '0x',
      network: 'nile',
      address: 'TAddress'
    })
    assert.equal(missing.found, false)
    assert.equal(missing.verified, false)

    const match = verifier.verifyRuntimeBytecode({
      contract: { evm: { deployedBytecode: { object: '0x6000' } } },
      onChainBytecode: '0x6000',
      network: 'nile',
      address: 'TAddress'
    })
    assert.equal(match.found, true)
    assert.equal(match.verified, true)
  })
})
