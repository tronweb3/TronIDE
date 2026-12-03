'use strict'
const { BigNumber } = require('ethers')
const { util } = require('@remix-project/remix-lib')

// Display only: never mutate the transaction, ABI values or raw event logs.
function decodedValue (value, type = '') {
  if (BigNumber.isBigNumber(value) || (value && value.type === 'BigNumber' && typeof value.hex === 'string')) {
    return BigNumber.from(value.hex || value).toString()
  }
  if (typeof value === 'bigint') return value.toString()
  if (Array.isArray(value)) return value.map(item => decodedValue(item, type.replace(/\[[0-9]*\]$/, '')))
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, decodedValue(child, key.split(' ')[0])]))
  }
  if (type === 'address' && typeof value === 'string') return util.addressToBase58(value)
  return value
}

function displayEvent (log) {
  if (!log.event || !Array.isArray(log.inputs)) return log
  const args = Object.fromEntries(log.inputs.map((input, index) => [
    `${input.name || index} (${input.type})`, decodedValue(log.args[index], input.type)
  ]))
  return { event: log.event, from: util.addressToBase58(log.from), args }
}
module.exports = { decodedValue, displayEvent }
