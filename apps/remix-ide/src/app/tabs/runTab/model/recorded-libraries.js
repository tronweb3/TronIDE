/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
const { uiError } = require('../../../../../../../libs/remix-ui/i18n/messages')
const { registerMessages } = require('../../../../../../../libs/remix-ui/i18n/runtime')
const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object || {}, key)
const INVALID_ADDRESS = 'Invalid address for library "{library}". Use a 0x, 41-hex or Base58 TRON address.'
registerMessages({
  'zh-CN': {
    [INVALID_ADDRESS]: '程序库“{library}”的地址无效。请使用 0x、41 十六进制或 Base58 TRON 地址。',
    'Replay did not start. No transaction was sent. {reason}': '重放未开始，未发送任何交易。{reason}'
  },
  'zh-TW': {
    [INVALID_ADDRESS]: '程式庫「{library}」的位址無效。請使用 0x、41 十六進位或 Base58 TRON 位址。',
    'Replay did not start. No transaction was sent. {reason}': '重放未開始，未傳送任何交易。{reason}'
  }
})

// The caller supplies remix-lib's shared parser. Do not strip a TRON prefix
// directly: a Solidity link slot contains exactly 20 bytes, not 21.
function recordedLibraryAddress (value, library, addressToHex) {
  let address
  // All supported spellings fit in 42 characters. Bound Base58 decoding too.
  if (typeof value === 'string' && value.length <= 42) {
    try { address = addressToHex(value) } catch (_) {}
  }
  if (typeof address !== 'string' || !/^0x[\da-f]{40}$/i.test(address)) throw uiError(INVALID_ADDRESS, { library })
  return address.toLowerCase()
}

// Solidity link references are indexed by source unit AND library name.
function recordedLibraries (references = {}) {
  const libraries = []
  for (const file of Object.keys(references || {})) {
    for (const name of Object.keys(references[file])) {
      if (references[file][name].length) libraries.push({ file, name, key: file + ':' + name })
    }
  }
  return libraries
}

function resolveRecordedLibraries (records, supplied = {}, addressToHex) {
  const libraries = new Map()
  const byName = new Map()
  for (const { record } of records) {
    for (const library of recordedLibraries(record.linkReferences)) {
      libraries.set(library.key, library)
      if (!byName.has(library.name)) byName.set(library.name, new Set())
      byName.get(library.name).add(library.key)
    }
  }
  const resolved = Object.create(null)
  for (const library of libraries.values()) {
    let value
    if (hasOwn(supplied, library.key)) value = supplied[library.key]
    else if (hasOwn(supplied, library.name)) {
      // Check the entire scenario, not just this transaction: two different
      // contracts can each refer to a different source's same-named library.
      if (byName.get(library.name).size !== 1) {
        throw uiError('Library "{name}" is ambiguous in this recording. Use file:library entries or record the scenario again.', { name: library.name })
      }
      value = supplied[library.name]
    }
    if (typeof value !== 'string' || !value.trim() || value === '<address>') {
      throw uiError('Set the address for library "{library}" before replaying.', { library: library.key })
    }
    // Future deployments are resolved at their step. Every fixed binding in
    // the complete plan must be valid BEFORE the first transaction is sent.
    resolved[library.key] = /^created\{[^{}]+\}$/.test(value) ? value : recordedLibraryAddress(value, library.key, addressToHex)
  }
  return resolved
}

module.exports = { recordedLibraries, resolveRecordedLibraries, recordedLibraryAddress }
