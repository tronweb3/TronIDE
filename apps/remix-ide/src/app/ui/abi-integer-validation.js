// Scalar ABI integer validation; complex values keep the existing ABI encoder.
'use strict'

function integerArgumentError (type, value) {
  const match = /^(u?int)([0-9]*)$/.exec(type || '')
  if (!match) return null
  const bits = Number(match[2] || 256)
  if (!bits || bits > 256 || bits % 8) return null
  const unsigned = match[1] === 'uint'
  const text = String(value == null ? '' : value).trim()
  const invalid = unsigned ? 'Enter a non-negative integer for {type}.' : 'Enter an integer for {type}.'
  if (!/^-?(?:[0-9]+|0[xX][0-9a-fA-F]+)$/.test(text)) return invalid
  let number
  try { number = text[0] === '-' ? -BigInt(text.slice(1)) : BigInt(text) } catch (_) { return invalid }
  if (unsigned && number < 0n) return invalid
  const boundary = 1n << BigInt(unsigned ? bits : bits - 1)
  if (number < (unsigned ? 0n : -boundary) || number >= boundary) return 'Value is outside the {type} range.'
  return null
}

module.exports = { integerArgumentError }
