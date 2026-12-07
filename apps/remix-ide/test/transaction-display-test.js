'use strict'
const assert = require('assert')
const { BigNumber } = require('ethers')
const { decodedValue, displayEvent } = require('../src/app/ui/transaction-display')
const hex = '0xd9145CCE52D386f254917e481eB44e9943F39138'
const base58 = 'TVm22VuHmhxAuxN9f1LfpmrJTWS8aAYG9R'
describe('readable transaction data', () => {
  it('renders decimal uint256 without losing precision, including zero and negatives', () => {
    const max = BigNumber.from(2).pow(256).sub(1)
    assert.equal(decodedValue(max), max.toString())
    assert.equal(decodedValue({ type: 'BigNumber', hex: '0x2a' }), '42')
    assert.equal(decodedValue(BigNumber.from(0)), '0')
    assert.equal(decodedValue(BigNumber.from(-1)), '-1')
  })
  it('converts typed addresses and address arrays but never bytes20', () => {
    assert.equal(decodedValue(hex, 'address'), base58)
    assert.deepEqual(decodedValue([[hex]], 'address[][1]'), [[base58]])
    assert.equal(decodedValue(hex, 'bytes20'), hex)
    assert.deepEqual(decodedValue({ 'uint256 num': BigNumber.from(42), 'address who': hex }), { 'uint256 num': '42', 'address who': base58 })
  })
  it('deduplicates ABI event arguments while keeping unnamed fields and raw data intact', () => {
    const args = Object.assign([hex, BigNumber.from(42)], { who: hex, num: BigNumber.from(42) })
    const event = { event: 'Stored', from: hex, args, inputs: [{ name: 'who', type: 'address' }, { name: '', type: 'uint256' }] }
    const before = JSON.stringify(event)
    assert.deepEqual(displayEvent(event), { event: 'Stored', from: base58, args: { 'who (address)': base58, '1 (uint256)': '42' } })
    assert.equal(JSON.stringify(event), before)
  })
  it('preserves undecoded event evidence', () => {
    const raw = { address: hex, data: '0xff', topics: ['0x1234'] }
    assert.deepEqual(displayEvent(raw), raw)
  })
})
