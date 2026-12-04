/*
 * Copyright 2026 [TronIDE]
 * Licensed under the Apache License, Version 2.0.
 */

'use strict'

/**
 * The explorer is not part of the verification algorithm.  A Solidity
 * compiler already gives us the runtime bytecode, and a TRON FullNode can
 * return the runtime bytecode that is stored at an address.  This module
 * contains the small, deterministic part of verification that can safely be
 * run in the browser: fetch the code from a node and compare it with the
 * selected compiler artifact.
 */

const TRON_NETWORKS = Object.freeze({
  mainnet: Object.freeze({
    id: 'mainnet',
    label: 'Mainnet',
    rpc: 'https://api.trongrid.io/jsonrpc'
  }),
  nile: Object.freeze({
    id: 'nile',
    label: 'Nile',
    rpc: 'https://nile.trongrid.io/jsonrpc'
  }),
  shasta: Object.freeze({
    id: 'shasta',
    label: 'Shasta',
    rpc: 'https://api.shasta.trongrid.io/jsonrpc'
  })
})

const NETWORK_ALIASES = Object.freeze({
  main: 'mainnet',
  mainnet: 'mainnet',
  nile: 'nile',
  shasta: 'shasta'
})

function publicTronGridApiKey () {
  try {
    // This is deliberately the public, origin-restricted build key. Never
    // accept or persist a server-side credential in the browser verifier.
    return (typeof process !== 'undefined' && process.env && process.env.TRON_PUBLIC_TRONGRID_API_KEY) || ''
  } catch (error) {
    return ''
  }
}

function normalizeNetwork (value) {
  const id = NETWORK_ALIASES[String(value || '').trim().toLowerCase()]
  return id && TRON_NETWORKS[id] ? id : ''
}

function normalizeHexBytecode (value, { allowPlaceholders = true } = {}) {
  if (value === undefined || value === null) return ''
  let text = String(value).trim().replace(/^0x/i, '')
  if (!text) return ''

  // solc emits unresolved library links as 40-character placeholders.  Treat
  // those bytes as dynamic values; compareBytecode masks them using the link
  // reference ranges below.  Keeping the replacement here also lets the
  // verifier report a useful mismatch instead of rejecting the artifact as
  // malformed before comparing it.
  if (allowPlaceholders) {
    text = text.replace(/__\$[0-9a-fA-F]{34}\$__/g, '0'.repeat(40))
  }
  if (!/^[0-9a-fA-F]+$/.test(text) || text.length % 2 !== 0) return ''
  return text.toLowerCase()
}

function extractBytecodeObject (value) {
  if (typeof value === 'string') return value
  if (value && typeof value.object === 'string') return value.object
  return ''
}

function extractRuntimeBytecode (contract) {
  return normalizeHexBytecode(
    contract?.evm?.deployedBytecode?.object ||
    contract?.deployedBytecode?.object ||
    contract?.deployedBytecode ||
    ''
  )
}

function extractCreationBytecode (contract) {
  return normalizeHexBytecode(
    contract?.evm?.bytecode?.object ||
    contract?.bytecode?.object ||
    contract?.bytecode ||
    ''
  )
}

function collectReferenceRanges (references) {
  const ranges = []
  const visit = (value) => {
    if (!value || typeof value !== 'object') return
    if (Array.isArray(value)) {
      for (const item of value) visit(item)
      return
    }
    if (Number.isInteger(value.start) && Number.isInteger(value.length) && value.start >= 0 && value.length > 0) {
      ranges.push({ start: value.start, length: value.length })
      return
    }
    for (const item of Object.values(value)) visit(item)
  }
  visit(references)
  return ranges.sort((left, right) => left.start - right.start || left.length - right.length)
}

function maskRanges (bytecode, references) {
  const bytes = bytecode.split('')
  const ranges = collectReferenceRanges(references)
  for (const range of ranges) {
    const start = range.start * 2
    const end = Math.min(bytes.length, start + range.length * 2)
    for (let index = start; index < end; index++) bytes[index] = '0'
  }
  return { bytecode: bytes.join(''), ranges }
}

// Recognize the compiler's bounded, flat CBOR metadata map, not an arbitrary
// length suffix. Unknown/malformed trailers retain the strict mismatch result.
// This is diagnostic only: metadata-only NEVER means fully verified.
function executableWithoutMetadata (hex) {
  if (hex.length < 8) return null
  const length = parseInt(hex.slice(-4), 16)
  if (!length || length > 1024 || (length + 2) * 2 >= hex.length) return null
  const start = hex.length - (length + 2) * 2
  const data = Uint8Array.from(hex.slice(start, -4).match(/../g), value => parseInt(value, 16))
  let offset = 0
  const read = () => {
    if (offset >= data.length) throw new Error('Incomplete metadata')
    const tag = data[offset++]
    let size = tag & 31
    if (size === 24) size = data[offset++]
    else if (size === 25) size = (data[offset++] << 8) | data[offset++]
    else if (size > 25) throw new Error('Unsupported metadata')
    if (!Number.isInteger(size) || offset > data.length) throw new Error('Incomplete metadata')
    return { type: tag >> 5, size }
  }
  try {
    const map = read()
    if (map.type !== 5 || map.size < 1 || map.size > 6) return null
    const seen = new Set()
    let compilerMetadata = false
    for (let index = 0; index < map.size; index++) {
      const key = read()
      if (key.type !== 3 || key.size > 16 || offset + key.size > data.length) return null
      const name = String.fromCharCode(...data.slice(offset, offset + key.size))
      offset += key.size
      if (seen.has(name)) return null
      seen.add(name)
      const value = read()
      if (name === 'experimental') {
        if (value.type !== 7 || ![20, 21].includes(value.size)) return null
        continue
      }
      if (!['ipfs', 'bzzr0', 'bzzr1', 'tron', 'solc'].includes(name) || offset + value.size > data.length) return null
      if (name === 'solc') {
        if (!(value.type === 2 && value.size === 3) && !(value.type === 3 && value.size > 0 && value.size <= 128)) return null
      } else if (value.type !== 2 || ![32, 34].includes(value.size)) return null
      compilerMetadata = true
      offset += value.size
    }
    return compilerMetadata && offset === data.length ? hex.slice(0, start) : null
  } catch (_) { return null }
}

// Factories can contain child creation/runtime data with its own CBOR map.
// Recognize equal-position, equal-size compiler-shaped metadata regions only
// for a cautious diagnostic. These bytes may be data, not executable opcodes;
// this heuristic MUST NOT grant verified/executable-equality status.
function embeddedMetadataShape (hex) {
  const ranges = []
  const starts = /a[1-6](?:64(?:69706673|736f6c63|74726f6e)|65(?:627a7a7230|627a7a7231)|6c6578706572696d656e74616c)/g
  for (const match of hex.matchAll(starts)) {
    if (match.index % 2) continue
    for (let bytes = 3; bytes <= 1026 && match.index + bytes * 2 <= hex.length; bytes++) {
      const end = match.index + bytes * 2
      if (parseInt(hex.slice(end - 4, end), 16) !== bytes - 2) continue
      if (executableWithoutMetadata('00' + hex.slice(match.index, end)) !== '00') continue
      if (!ranges.length || match.index >= ranges[ranges.length - 1][1]) ranges.push([match.index, end])
      break
    }
  }
  let normalized = hex
  for (const [start, end] of ranges) normalized = normalized.slice(0, start) + '0'.repeat(end - start) + normalized.slice(end)
  return { normalized, ranges }
}

/**
 * Compare a compiler runtime artifact with code read from the chain.
 *
 * Exact equality is preferred.  If it fails, link and immutable reference
 * ranges are masked on both sides so a deployment with resolved library links
 * or constructor immutables can still be verified without weakening any
 * other byte. Metadata remains part of a verified match. A separate non-verified
 * diagnostic distinguishes matching executable code from differing compiler
 * metadata; it never certifies the exact source/settings.
 */
function compareBytecode (expectedValue, actualValue, { immutableReferences, linkReferences } = {}) {
  const expected = normalizeHexBytecode(expectedValue)
  const actual = normalizeHexBytecode(actualValue)
  if (!expected) return { matched: false, reason: 'missing-compiler-runtime', expected, actual, matchMode: 'unavailable' }
  if (!actual) return { matched: false, reason: 'missing-on-chain-runtime', expected, actual, matchMode: 'not-deployed' }
  if (expected === actual) return { matched: true, expected, actual, matchMode: 'exact', dynamicRanges: [] }

  const expectedMasked = maskRanges(expected, { immutableReferences, linkReferences })
  const actualMasked = maskRanges(actual, { immutableReferences, linkReferences })
  if (expectedMasked.bytecode === actualMasked.bytecode && expectedMasked.ranges.length) {
    return {
      matched: true,
      expected,
      actual,
      matchMode: 'masked-dynamic-values',
      dynamicRanges: expectedMasked.ranges
    }
  }
  const expectedCode = executableWithoutMetadata(expectedMasked.bytecode)
  const actualCode = executableWithoutMetadata(actualMasked.bytecode)
  const metadataOnly = expectedCode !== null && actualCode !== null && expectedCode === actualCode

  const embeddedExpected = !metadataOnly && expected.length === actual.length ? embeddedMetadataShape(expectedMasked.bytecode) : null
  const embeddedActual = embeddedExpected ? embeddedMetadataShape(actualMasked.bytecode) : null
  const embeddedMetadata = embeddedExpected?.ranges.length > 1 && JSON.stringify(embeddedExpected.ranges) === JSON.stringify(embeddedActual.ranges) && embeddedExpected.normalized === embeddedActual.normalized
  return {
    matched: false,
    expected,
    actual,
    reason: embeddedMetadata ? 'possible-embedded-metadata-difference' : metadataOnly ? 'runtime-metadata-mismatch' : (expected.length === actual.length ? 'runtime-bytecode-mismatch' : 'runtime-bytecode-length-mismatch'),
    matchMode: metadataOnly ? 'metadata-only' : (embeddedMetadata ? 'embedded-metadata' : 'mismatch'),
    expectedLength: expected.length / 2,
    actualLength: actual.length / 2,
    dynamicRanges: expectedMasked.ranges
  }
}

function addressToHex (address, converter) {
  const value = String(address || '').trim()
  if (/^41[0-9a-fA-F]{40}$/.test(value)) return `0x${value.slice(2).toLowerCase()}`
  if (/^0x[0-9a-fA-F]{40}$/.test(value)) return value.toLowerCase()
  if (typeof converter === 'function') {
    const converted = converter(value)
    if (/^41[0-9a-fA-F]{40}$/i.test(converted)) return `0x${converted.slice(2).toLowerCase()}`
    if (/^0x[0-9a-fA-F]{40}$/i.test(converted)) return converted.toLowerCase()
  }
  throw new Error('The TRON address could not be encoded for FullNode JSON-RPC.')
}

function extractRpcResult (response) {
  if (response && response.error) {
    const message = response.error.message || response.error.code || 'FullNode JSON-RPC request failed.'
    throw new Error(String(message))
  }
  if (response && Object.prototype.hasOwnProperty.call(response, 'result')) return response.result
  return response
}

/**
 * Read runtime bytecode using the official TRON FullNode JSON-RPC method.
 * `request` is injectable for tests and is normally `fullNode.request`.
 */
async function fetchRuntimeBytecode ({ request, address, addressToHex: converter, timeoutMs = 12000, fetchFn, rpc } = {}) {
  if (typeof request !== 'function' && typeof fetchFn !== 'function') throw new Error('A TRON FullNode request function is required.')
  const encodedAddress = addressToHex(address, converter)
  const payload = { jsonrpc: '2.0', id: Date.now(), method: 'eth_getCode', params: [encodedAddress, 'latest'] }

  let response
  if (typeof request === 'function') {
    let timer
    try {
      const requestPromise = Promise.resolve().then(() => request('jsonrpc', payload, 'post'))
      const timeout = new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`FullNode request timed out after ${timeoutMs}ms`)), timeoutMs)
      })
      response = await Promise.race([requestPromise, timeout])
    } finally {
      if (timer) clearTimeout(timer)
    }
  } else {
    const controller = typeof AbortController === 'function' ? new AbortController() : null
    let timer
    try {
      const endpoint = rpc || TRON_NETWORKS.mainnet.rpc
      let isTronGrid = false
      try { isTronGrid = new URL(endpoint).hostname.endsWith('.trongrid.io') } catch (error) { /* malformed endpoint is reported by fetch */ }
      const apiKey = isTronGrid ? publicTronGridApiKey() : ''
      const requestPromise = (async () => {
        const response = await fetchFn(endpoint, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(apiKey ? { 'TRON-PRO-API-KEY': apiKey } : {})
          },
          body: JSON.stringify(payload),
          ...(controller ? { signal: controller.signal } : {})
        })
        if (!response || response.ok === false) throw new Error(`FullNode endpoint returned ${response ? response.status : 'no response'}.`)
        if (typeof response.json !== 'function') throw new Error('FullNode endpoint returned a response without a JSON body.')
        return response.json()
      })()
      const timeout = new Promise((resolve, reject) => {
        timer = setTimeout(() => {
          if (controller) controller.abort()
          reject(new Error(`FullNode request timed out after ${timeoutMs}ms`))
        }, timeoutMs)
      })
      response = await Promise.race([requestPromise, timeout])
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  const result = extractRpcResult(response)
  const rawResult = result === undefined || result === null ? '' : String(result).trim()
  const bytecode = normalizeHexBytecode(rawResult)
  if (rawResult && !/^0x$/i.test(rawResult) && !bytecode) throw new Error('FullNode returned malformed runtime bytecode.')
  return { bytecode, address: encodedAddress, response }
}

function verifyRuntimeBytecode ({ contract, onChainBytecode, network, address } = {}) {
  const normalizedNetwork = normalizeNetwork(network)
  const expected = extractRuntimeBytecode(contract)
  const comparison = compareBytecode(expected, onChainBytecode, {
    immutableReferences: contract?.evm?.deployedBytecode?.immutableReferences,
    linkReferences: contract?.evm?.deployedBytecode?.linkReferences
  })
  const found = !!comparison.actual
  return {
    ok: true,
    verified: comparison.matched,
    found,
    network: normalizedNetwork ? TRON_NETWORKS[normalizedNetwork].label : network || 'Unknown',
    networkId: normalizedNetwork || null,
    address: address || null,
    matchMode: comparison.matchMode,
    reason: comparison.reason || null,
    expectedLength: comparison.expectedLength || (comparison.expected ? comparison.expected.length / 2 : 0),
    actualLength: comparison.actualLength || (comparison.actual ? comparison.actual.length / 2 : 0),
    dynamicRanges: comparison.dynamicRanges || [],
    expectedBytecode: comparison.expected,
    onChainBytecode: comparison.actual
  }
}

module.exports = {
  TRON_NETWORKS,
  normalizeNetwork,
  normalizeHexBytecode,
  extractBytecodeObject,
  extractRuntimeBytecode,
  extractCreationBytecode,
  collectReferenceRanges,
  compareBytecode,
  addressToHex,
  fetchRuntimeBytecode,
  verifyRuntimeBytecode
}
