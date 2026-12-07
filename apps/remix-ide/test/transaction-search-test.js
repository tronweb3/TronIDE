'use strict'
const assert = require('assert')
const { find } = require('../src/lib/helper')
const base58 = 'TVm22VuHmhxAuxN9f1LfpmrJTWS8aAYG9R'
const hex = '0xd9145CCE52D386f254917e481eB44e9943F39138'
describe('transaction searches', () => {
  it('matches Base58, TRON hex and EVM hex without mutating transaction data', () => {
    for (const value of [base58, hex, hex.replace('0x', '41')]) {
      const tx = Object.freeze({ to: value })
      for (const query of [base58, hex, hex.toLowerCase().replace('0x', '41')]) assert.equal(find([tx], query), true)
      assert.equal(tx.to, value)
    }
  })
  it('matches hashes case-insensitively but keeps Base58 case-sensitive', () => {
    const hash = '0x' + 'ab'.repeat(32)
    assert.equal(find([{ hash }], hash.toUpperCase().replace('0X', '0x')), true)
    assert.equal(find([{ to: base58 }], base58.toLowerCase()), false)
    assert.equal(find([{ hash }], '0x' + 'ff'.repeat(32)), false)
  })
  it('finds metadata for attempt cards including failed transactions', () => {
    const hash = '0x' + 'cd'.repeat(32)
    const searchable = ['Attempt 2 Failed', JSON.stringify([hash, hex])]
    assert.equal(find(searchable, base58), true)
    assert.equal(find(searchable, hash), true)
    assert.equal(find(searchable, '0x' + 'ff'.repeat(32)), false)
  })
})
