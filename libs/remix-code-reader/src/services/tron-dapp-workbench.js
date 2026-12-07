/*
 * Copyright 2026 [TronIDE]
 * Licensed under the Apache License, Version 2.0.
 */

import { isAddress } from 'tronweb/utils'
import { hasCredentialLiteral, hasAmbiguousCredentialExpression } from './credential-content.js'
import { FILE_REVIEW_WARNING } from './fileReviewCopy.js'

const SCHEMA_VERSION = 1
const MAX_ABI_ENTRIES = 256
const MAX_FILES = 32
const MAX_FILE_CHARS = 300000
const SAFE_PATH = /^(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+$/
const NETWORKS = Object.freeze({
  mainnet: { label: 'TRON Mainnet', hosts: ['api.trongrid.io', 'api.tronstack.io'] },
  nile: { label: 'TRON Nile', hosts: ['nile.trongrid.io', 'nile.tronstack.io'] },
  shasta: { label: 'TRON Shasta', hosts: ['api.shasta.trongrid.io', 'shasta.trongrid.io'] }
})

const NETWORK_ALIASES = Object.freeze({ main: 'mainnet', tron: 'mainnet', mainnet: 'mainnet', nile: 'nile', shasta: 'shasta' })

const contentDigest = (value) => {
  // A deterministic, dependency-free digest is sufficient for delivery
  // provenance (the deployment/verification fingerprints remain the
  // cryptographic source of truth). It is deliberately not used as a security
  // hash or for signing.
  let hash = 2166136261
  for (const character of String(value == null ? '' : value)) {
    hash ^= character.charCodeAt(0)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

function text (value, max = 256) {
  // eslint-disable-next-line no-control-regex -- Intentionally replace C0 controls and DEL in display text.
  return String(value == null ? '' : value).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max)
}

function safePath (value) {
  const path = text(value, 300).replace(/^\/+/, '').replace(/\\/g, '/')
  if (!path || !SAFE_PATH.test(path) || path.split('/').some((segment) => segment === '.' || segment === '..')) return null
  return path
}

function normalizeNetwork (value) {
  const key = text(value, 32).toLowerCase()
  return NETWORK_ALIASES[key] || null
}

function normalizeAddress (value) {
  if (typeof value !== 'string') return null
  const address = value.trim().replace(/^0x/i, '')
  if (!isAddress(address)) return null
  if (/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(address)) return address
  if (/^41[0-9a-fA-F]{40}$/.test(address)) return address.toUpperCase()
  return null
}

function sanitizeAbiParameter (parameter, depth = 0) {
  if (depth > 6) throw new Error('ABI tuple nesting exceeds the 6-level limit. Use a smaller ABI.')
  if (!parameter || typeof parameter !== 'object') throw new Error('Invalid ABI parameter. Use the original compiler ABI.')
  const type = text(parameter.type, 128)
  if (typeof parameter.type !== 'string' || parameter.type !== type || !type || !/^[A-Za-z0-9_()[\],. ]+$/.test(type)) throw new Error('Invalid ABI parameter type. Use the original compiler ABI.')
  const base = type.replace(/(?:\[[0-9]*\])+$/, '')
  const suffix = type.slice(base.length)
  const integer = /^(?:u?int)([0-9]*)$/.exec(base)
  const bytes = /^bytes([0-9]+)$/.exec(base)
  const fixed = /^(?:u?fixed)(?:([0-9]+)x([0-9]+))?$/.exec(base)
  const canonicalNumber = digits => digits === String(Number(digits))
  const bitsValid = bits => !bits || (canonicalNumber(bits) && Number(bits) >= 8 && Number(bits) <= 256 && Number(bits) % 8 === 0)
  const validBase = ['address', 'bool', 'string', 'bytes', 'tuple', 'function', 'trcToken'].includes(base) ||
    (integer && bitsValid(integer[1])) || (bytes && canonicalNumber(bytes[1]) && Number(bytes[1]) >= 1 && Number(bytes[1]) <= 32) ||
    (fixed && bitsValid(fixed[1]) && (!fixed[2] || (canonicalNumber(fixed[2]) && Number(fixed[2]) >= 1 && Number(fixed[2]) <= 80)))
  if (!validBase || !/^(?:\[(?:[1-9][0-9]*)?\])*$/.test(suffix)) throw new Error('Invalid ABI parameter type. Use the original compiler ABI.')
  if (base === 'function') throw new Error('The DApp generator does not support function-type ABI parameters. Use an interface without function parameters.')
  const name = parameter.name == null ? '' : parameter.name
  // Parameter names are labels, not function/event signature identifiers.
  // Preserve imported labels verbatim; rendering already escapes them as data.
  if (typeof name !== 'string') throw new Error('Invalid ABI parameter name. Use the original compiler ABI.')
  const output = { name, type }
  if (parameter.indexed !== undefined) {
    if (typeof parameter.indexed !== 'boolean') throw new Error('Invalid ABI indexed flag. Use the original compiler ABI.')
    output.indexed = parameter.indexed
  }
  if (parameter.internalType) {
    if (typeof parameter.internalType !== 'string') throw new Error('Invalid ABI internal type. Use the original compiler ABI.')
    output.internalType = parameter.internalType
  }
  if (Array.isArray(parameter.components)) {
    output.components = sanitizeAbiParameters(parameter.components, depth + 1)
  }
  if (type.startsWith('tuple') && !Array.isArray(parameter.components)) throw new Error('ABI tuple components are required.')
  return output
}

function sanitizeAbiParameters (parameters, depth = 0) {
  if (parameters.length > 64) throw new Error('ABI parameter list exceeds the 64-parameter limit. Use a smaller ABI.')
  return parameters.map(parameter => sanitizeAbiParameter(parameter, depth))
}

function sanitizeAbi (abi) {
  if (!Array.isArray(abi)) return []
  if (abi.length > MAX_ABI_ENTRIES) throw new Error(`ABI exceeds the ${MAX_ABI_ENTRIES}-entry limit. Use a smaller ABI.`)
  const signatures = new Set()
  return abi.map((entry) => {
    if (!entry || typeof entry !== 'object') return null
    const type = text(entry.type, 32)
    if (!['function', 'constructor', 'event', 'error', 'fallback', 'receive'].includes(type)) return null
    const out = { type }
    if (['function', 'error', 'event'].includes(type)) {
      // ABI identifiers are protocol identity, not display copy. Truncating an
      // event changes its topic; truncating tuple fields breaks object input.
      if (typeof entry.name !== 'string' || !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(entry.name)) throw new Error(`Invalid ABI ${type} name. Use a Solidity identifier.`)
      out.name = entry.name
    } else if (entry.name) out.name = text(entry.name, 128)
    if (entry.stateMutability !== undefined) {
      if (!['view', 'pure', 'payable', 'nonpayable'].includes(entry.stateMutability)) throw new Error('Invalid ABI state mutability. Use the original compiler ABI.')
      out.stateMutability = entry.stateMutability
    }
    for (const flag of ['constant', 'payable', 'anonymous']) {
      if (entry[flag] === undefined) continue
      if (typeof entry[flag] !== 'boolean') throw new Error('ABI flags must be true or false, not text. Use the original compiler ABI.')
      out[flag] = entry[flag]
    }
    if (entry.stateMutability && ((entry.constant !== undefined && entry.constant !== ['view', 'pure'].includes(entry.stateMutability)) ||
      (entry.payable !== undefined && entry.payable !== (entry.stateMutability === 'payable')))) throw new Error('Conflicting ABI flags. Use the original compiler ABI.')
    if ((entry.inputs !== undefined && !Array.isArray(entry.inputs)) || (entry.outputs !== undefined && !Array.isArray(entry.outputs))) throw new Error('ABI inputs and outputs must be arrays. Use the original compiler ABI.')
    out.inputs = Array.isArray(entry.inputs) ? sanitizeAbiParameters(entry.inputs) : []
    if (Array.isArray(entry.outputs)) out.outputs = sanitizeAbiParameters(entry.outputs)
    if (type === 'function') {
      const signature = functionSignature(out)
      if (signatures.has(signature)) throw new Error('The ABI contains duplicate function signatures. Use the original compiler ABI.')
      signatures.add(signature)
    }
    return out
  }).filter(Boolean)
}

function functionSignature (entry) {
  const parameterType = (input) => input.type.startsWith('tuple')
    ? `(${(input.components || []).map(parameterType).join(',')})${input.type.slice(5)}`
    : input.type.replace(/^(u?int)(?=\[|$)/, '$1256')
  return `${entry.name || entry.type}(${(entry.inputs || []).map(parameterType).join(',')})`
}

function dappFunctions (abi) {
  return sanitizeAbi(abi).filter((entry) => entry.type === 'function' && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(entry.name || ''))
}

function json (value) {
  return JSON.stringify(value, null, 2).replace(/</g, '\\u003c')
}

// Generated pages contain a copy of the manifest so they can be served without
// a runtime fetch. A metadata-only edit must not silently change the inspected
// target while the executable still calls the previous contract.
function bindingIdentity (manifest) {
  const canonical = value => Array.isArray(value) ? value.map(canonical)
    : value && typeof value === 'object'
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value
  return JSON.stringify(canonical({ contract: manifest?.contract, defaults: manifest?.defaults }))
}

function checkGeneratedBinding (source, manifest, path, errors) {
  const match = String(source || '').match(/\nconst MANIFEST = ([\s\S]*?)\nconst FUNCTION_SIGNATURES = /)
  // Arbitrary user-authored code is not proven safe by static inspection.
  // This check is only an integrity check for the recognizable generated copy.
  if (!match) return
  try {
    if (bindingIdentity(JSON.parse(match[1])) === bindingIdentity(manifest)) return
  } catch (_) { /* Invalid generated JSON is also an inconsistent binding. */ }
  errors.push(`${path} settings do not match dapp-manifest.json. Regenerate the project before previewing or downloading.`)
}

function htmlEscape (value) {
  return text(value, 2000).replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character])
}

function buildManifest ({ address, network, contractName, abi, txHash = null, source = 'tronide-deployment', generatedAt = new Date().toISOString() } = {}) {
  const normalizedAddress = normalizeAddress(address)
  const normalizedNetwork = normalizeNetwork(network)
  if (!normalizedAddress) throw new Error('A valid TRON contract address is required.')
  if (!normalizedNetwork) throw new Error('A supported TRON network is required: mainnet, nile, or shasta.')
  const functions = dappFunctions(abi)
  if (!functions.length) throw new Error('The ABI contains no callable functions.')
  const manifest = {
    schemaVersion: SCHEMA_VERSION,
    generatedBy: 'TronIDE 2.4.0',
    generatedAt: text(generatedAt, 64),
    source: text(source, 128) || 'tronide-deployment',
    contract: {
      name: text(contractName, 128) || 'TRON Contract',
      address: normalizedAddress,
      network: normalizedNetwork,
      abi: sanitizeAbi(abi)
    },
    deployment: txHash && /^[0-9a-fA-F]{64}$/.test(String(txHash).replace(/^0x/i, ''))
      ? { txHash: String(txHash).replace(/^0x/i, ''), explorerUrl: normalizedNetwork === 'mainnet' ? `https://tronscan.org/#/transaction/${String(txHash).replace(/^0x/i, '')}` : `https://${normalizedNetwork}.tronscan.org/#/transaction/${String(txHash).replace(/^0x/i, '')}` }
      : { txHash: null, explorerUrl: null },
    defaults: { feeLimitSun: '100000000' },
    preview: { file: 'preview.html', writesDisabled: true }
  }
  return manifest
}

function buildAppJs (manifest) {
  const manifestLiteral = json(manifest)
  return `/* Generated by TronIDE. No private key or API credential is embedded. */
const MANIFEST = ${manifestLiteral}
const FUNCTION_SIGNATURES = ${json(manifest.contract.abi.map(functionSignature))}
const PREVIEW_ONLY = new URLSearchParams(window.location.search).get('preview') === '1' || window.self !== window.top
const NETWORK = ${json(NETWORKS)}
const state = { tronWeb: null, account: null, host: null, networkOk: false, generation: 0, requestId: 0, connecting: false }

const byId = (id) => document.getElementById(id)
const escapeHtml = (value) => String(value == null ? '' : value).replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character])
const isRead = (item) => item.stateMutability === 'view' || item.stateMutability === 'pure' || item.constant === true
const isPayable = (item) => item.stateMutability === 'payable' || (!item.stateMutability && item.payable === true)
const PREVIEW_MESSAGE = 'Preview only: contract calls and wallet connection are disabled. Open index.html from a local server to interact.'
const parseCallValue = (value) => {
  const trx = value.trim() || '0'
  if (!/^\\d+(?:\\.\\d{1,6})?$/.test(trx)) throw new Error('Value (TRX): enter a non-negative amount with at most 6 decimal places.')
  const [whole, fraction = ''] = trx.split('.')
  const sun = BigInt(whole) * 1000000n + BigInt(fraction.padEnd(6, '0'))
  const amount = Number(sun)
  if (!Number.isSafeInteger(amount)) throw new Error('Value (TRX): amount is too large to send safely.')
  return amount
}
const display = (value) => { try { return JSON.stringify(value, (_, item) => typeof item === 'bigint' ? item.toString() : item, 2) } catch (e) { return String(value) } }
const networkFromHost = (host) => {
  let value
  try { value = new URL(host).hostname.toLowerCase() } catch (_) { return null }
  for (const [id, item] of Object.entries(NETWORK)) if (item.hosts.includes(value)) return id
  return null
}
const parseArgument = (input, parameter) => {
  const label = parameter.name || input.dataset.name
  const fail = (detail) => { throw new Error(label + ': ' + detail) }
  const structured = parameter.type.endsWith(']') || parameter.type === 'tuple'
  let value = input.value
  if (structured) {
    // Reject unsafe bare JSON numbers BEFORE JSON.parse rounds them. Quoted
    // large integers remain strings all the way to TronWeb's ABI encoder.
    const tokens = value.replace(/"(?:[^"\\\\]|\\\\.)*"/g, '""').match(/-?\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?/g) || []
    if (tokens.some(token => !Number.isSafeInteger(Number(token)))) fail('Use quoted decimal strings for large integers; fractional values are not supported.')
    try { value = JSON.parse(value) } catch (_) { fail('Enter valid JSON for ' + parameter.type + '.') }
  }
  const parse = (item, abi) => {
    const array = abi.type.match(/^(.*)\\[([0-9]*)\\]$/)
    if (array) {
      if (!Array.isArray(item) || (array[2] && item.length !== Number(array[2]))) fail('Expected ' + abi.type + '.')
      return item.map(child => parse(child, { ...abi, type: array[1] }))
    }
    if (abi.type === 'tuple') {
      const components = abi.components || []
      let values = item
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        if (!components.every(component => component.name && Object.prototype.hasOwnProperty.call(item, component.name))) fail('Tuple fields do not match the ABI.')
        values = components.map(component => item[component.name])
      }
      if (!Array.isArray(values) || values.length !== components.length) fail('Expected a tuple with ' + components.length + ' values.')
      return values.map((child, index) => parse(child, components[index]))
    }
    if (abi.type === 'bool') {
      const boolean = String(item).trim().toLowerCase()
      if (boolean === 'true' || boolean === '1') return true
      if (boolean === 'false' || boolean === '0') return false
      fail('Use true or false.')
    }
    if (/^u?int(?:[0-9]+)?$/.test(abi.type)) {
      if (typeof item === 'number' && !Number.isSafeInteger(item)) fail('Use a quoted decimal string for large integers.')
      const integer = String(item).trim()
      if (!/^-?[0-9]+$/.test(integer) && !/^0x[0-9a-f]+$/i.test(integer)) fail('Enter an integer.')
      return integer
    }
    return item
  }
  return parse(value, parameter)
}
const setStatus = (message, kind = '') => {
  const node = byId('status')
  node.textContent = message
  node.className = 'status ' + kind
}
const refreshNetwork = () => {
  bindWalletEvents()
  const wallet = (window.tron && window.tron.tronWeb) || window.tronWeb || null
  const account = wallet && wallet.defaultAddress && wallet.defaultAddress.base58
  const host = wallet && wallet.fullNode && (wallet.fullNode.host || wallet.fullNode.url)
  if (wallet !== state.tronWeb || account !== state.account || host !== state.host) {
    state.generation++
    document.querySelectorAll('.function-card pre').forEach(node => { node.textContent = '' })
    document.querySelectorAll('.action').forEach(button => {
      const busy = button.dataset.busy === 'true'
      if (busy) button.closest('.function-card').querySelector('pre').textContent = 'Error: Wallet changed. Check TronLink before trying again.'
      // Do not allow a second write while a wallet send may already be pending.
      if (busy && button.dataset.write === 'true') return
      delete button.dataset.busy
      delete button.dataset.request
      button.textContent = button.dataset.write === 'true' ? 'Write via TronLink' : 'Read'
    })
  }
  state.tronWeb = wallet
  state.account = account
  state.host = host
  const actual = networkFromHost(host)
  state.networkOk = actual === MANIFEST.contract.network
  if (PREVIEW_ONLY) setStatus(PREVIEW_MESSAGE, 'warning')
  else if (!state.tronWeb) setStatus('Connect TronLink to interact with this contract.', 'warning')
  else if (!state.account) setStatus('Unlock TronLink and connect an account to interact with this contract.', 'warning')
  else if (!actual) setStatus('The wallet network could not be verified; contract calls are disabled.', 'warning')
  else if (!state.networkOk) setStatus('Network mismatch: expected ' + NETWORK[MANIFEST.contract.network].label + ', got ' + (NETWORK[actual] ? NETWORK[actual].label : actual) + '. Contract calls are disabled.', 'error')
  else setStatus('Connected: ' + state.account + ' · ' + NETWORK[actual].label, 'ok')
  byId('connect').disabled = PREVIEW_ONLY || state.connecting
  byId('connect').textContent = state.connecting ? 'Connecting…' : 'Connect TronLink'
  document.querySelectorAll('.action').forEach((button) => {
    button.disabled = PREVIEW_ONLY || button.dataset.busy === 'true' || !state.tronWeb || !state.account || !state.networkOk
    button.closest('.function-card').querySelectorAll('input').forEach(input => { input.disabled = button.dataset.busy === 'true' })
  })
}
let watchedProvider
const bindWalletEvents = () => {
  const provider = window.tron
  if (!provider || provider === watchedProvider || typeof provider.on !== 'function') return
  if (watchedProvider && typeof watchedProvider.removeListener === 'function') {
    for (const event of ['chainChanged', 'accountsChanged', 'connect', 'disconnect']) watchedProvider.removeListener(event, refreshNetwork)
  }
  watchedProvider = provider
  for (const event of ['chainChanged', 'accountsChanged', 'connect', 'disconnect']) provider.on(event, refreshNetwork)
}
const connect = async () => {
  if (PREVIEW_ONLY || state.connecting) return
  state.connecting = true
  refreshNetwork()
  setStatus('Confirm the connection request in TronLink.', 'warning')
  try {
    if (window.tron && typeof window.tron.request === 'function') {
      const accounts = await window.tron.request({ method: 'eth_requestAccounts' })
      if (!Array.isArray(accounts) || !accounts.length) throw new Error('No account was authorized. Unlock TronLink and connect an account.')
    } else if (window.tronLink && typeof window.tronLink.request === 'function') {
      const response = await window.tronLink.request({ method: 'tron_requestAccounts' })
      if (response && response.code === 4001) throw new Error('User rejected the connection request.')
      if (response && response.code === 4000) throw new Error('A connection request is pending in TronLink. Complete it before trying again.')
      if (!response || response.code !== 200) throw new Error('Unlock TronLink and connect an account.')
    }
    refreshNetwork()
    if (!state.tronWeb) throw new Error('TronLink did not expose window.tronWeb.')
    if (!state.account) throw new Error('No account was authorized. Unlock TronLink and connect an account.')
  } catch (error) {
    refreshNetwork()
    setStatus('Wallet connection failed: ' + (error.message || error), 'error')
  } finally {
    state.connecting = false
    byId('connect').disabled = PREVIEW_ONLY
    byId('connect').textContent = 'Connect TronLink'
  }
}
const callFunction = async (item, button) => {
  if (button.dataset.busy === 'true') return
  refreshNetwork()
  const generation = state.generation
  const request = String(++state.requestId)
  const result = byId('result-' + item.signature)
  const read = isRead(item)
  button.dataset.busy = 'true'
  button.dataset.request = request
  button.textContent = read ? 'Reading…' : 'Waiting for TronLink…'
  result.textContent = read ? 'Reading…' : 'Waiting for TronLink…'
  const checkContext = () => {
    if (PREVIEW_ONLY) throw new Error(PREVIEW_MESSAGE)
    if (!state.tronWeb || !state.account) throw new Error('Connect TronLink first.')
    if (!state.networkOk) throw new Error('Switch TronLink to ' + NETWORK[MANIFEST.contract.network].label + ' before calling this contract.')
  }
  try {
    refreshNetwork()
    checkContext()
    const wallet = state.tronWeb
    const args = Array.from(document.querySelectorAll('[data-for="' + item.signature + '"]')).map((input, index) => parseArgument(input, item.inputs[index]))
    const sendOptions = { feeLimit: Number(MANIFEST.defaults.feeLimitSun) }
    if (!read && isPayable(item)) sendOptions.callValue = parseCallValue(button.closest('.function-card').querySelector('[data-call-value]').value)
    const contract = await wallet.contract(MANIFEST.contract.abi, MANIFEST.contract.address)
    refreshNetwork()
    if (generation !== state.generation) return
    checkContext()
    const invocation = contract[item.signature](...args)
    const value = read ? await invocation.call() : await invocation.send(sendOptions)
    refreshNetwork()
    if (read && generation !== state.generation) return
    result.textContent = display(value)
    const hash = !read && typeof value === 'string' ? value.replace(/^0x/i, '') : ''
    if (/^[a-f0-9]{64}$/i.test(hash)) {
      result.textContent = 'Transaction submitted on ' + NETWORK[MANIFEST.contract.network].label + ': ' + hash + '\\n'
      const link = document.createElement('a')
      link.textContent = 'Check confirmation on TronScan'
      link.href = (MANIFEST.contract.network === 'mainnet' ? 'https://tronscan.org' : 'https://' + MANIFEST.contract.network + '.tronscan.org') + '/#/transaction/' + hash
      link.target = '_blank'
      link.rel = 'noopener noreferrer'
      result.appendChild(link)
    }
  } catch (error) {
    refreshNetwork()
    if (generation === state.generation) result.textContent = 'Error: ' + (error.message || error)
  } finally {
    if (button.dataset.request === request) {
      delete button.dataset.busy
      delete button.dataset.request
      button.textContent = read ? 'Read' : 'Write via TronLink'
    }
    refreshNetwork()
  }
}
const parameterExample = (parameter, budget = { left: 32 }) => {
  if (--budget.left < 0) throw new Error('Example too large')
  const array = parameter.type.match(/^(.*)\\[([0-9]*)\\]$/)
  if (array) {
    const length = Number(array[2]) || 1
    if (length > 8) throw new Error('Example too large')
    return Array.from({ length }, () => parameterExample({ ...parameter, type: array[1] }, budget))
  }
  if (parameter.type === 'tuple') return (parameter.components || []).map(part => parameterExample(part, budget))
  if (parameter.type === 'bool') return true
  if (parameter.type === 'address') return 'T…'
  if (/^u?int/.test(parameter.type)) return '0'
  if (/^bytes/.test(parameter.type)) return '0x'
  return 'text'
}
const parameterHint = (parameter) => {
  if (parameter.type !== 'tuple' && !parameter.type.endsWith(']')) return ''
  const dimension = parameter.type.match(/\\[([0-9]+)\\]$/)
  if (dimension && Number(dimension[1]) > 8) return '<small class="input-hint">JSON array with ' + escapeHtml(dimension[1]) + ' items</small>'
  const names = (parameter.components || []).map((part, index) => part.name || ('arg' + index)).join(', ')
  let example
  try { example = JSON.stringify(parameterExample(parameter)) } catch (_error) { return '<small class="input-hint">JSON array matching the ABI structure</small>' }
  return '<small class="input-hint">JSON array' + (names ? ' (' + escapeHtml(names) + ')' : '') + ': <code>' + escapeHtml(example) + '</code></small>'
}
const render = () => {
  byId('contract').textContent = MANIFEST.contract.name + ' · ' + MANIFEST.contract.address
  byId('network').textContent = NETWORK[MANIFEST.contract.network].label
  const root = byId('functions')
  for (const [index, item] of MANIFEST.contract.abi.entries()) {
    if (item.type !== 'function' || !item.name) continue
    const signature = FUNCTION_SIGNATURES[index]
    item.signature = signature
    const inputs = item.inputs.map((input, index) => '<label>' + escapeHtml(input.name || ('arg' + index)) + ' <small>' + escapeHtml(input.type) + '</small><input data-for="' + escapeHtml(signature) + '" data-name="' + escapeHtml(input.name || ('arg' + index)) + '" data-type="' + escapeHtml(input.type) + '" placeholder="' + escapeHtml(input.type) + '">' + parameterHint(input) + '</label>').join('')
    const read = isRead(item)
    const callValue = !read && isPayable(item) ? '<label>Value (TRX) <small>optional</small><input data-call-value type="text" inputmode="decimal" value="0" placeholder="0" aria-label="Value (TRX)"></label>' : ''
    const card = document.createElement('article')
    card.className = 'function-card'
    card.dataset.signature = signature.toLowerCase()
    card.innerHTML = '<h3>' + escapeHtml(item.name) + ' <small>' + (read ? 'read' : 'write') + '</small></h3><p class="signature">' + escapeHtml(signature) + '</p><div class="inputs">' + inputs + callValue + '</div>' + (!read ? '<p class="muted fee-limit">Fee limit: ' + (Number(MANIFEST.defaults.feeLimitSun) / 1000000) + ' TRX (not the actual fee).</p>' : '') + '<button class="action" data-write="' + (!read) + '">' + (read ? 'Read' : 'Write via TronLink') + '</button><pre id="result-' + escapeHtml(signature) + '"></pre>'
    const button = card.querySelector('button')
    button.onclick = () => callFunction(item, button)
    root.appendChild(card)
  }
  const filter = byId('function-filter')
  filter.hidden = root.children.length < 8
  filter.oninput = () => {
    const query = filter.value.trim().toLowerCase()
    let count = 0
    for (const card of root.children) { card.hidden = !card.dataset.signature.includes(query); if (!card.hidden) count++ }
    byId('function-empty').hidden = count > 0
  }
}
window.tronideDapp = { manifest: MANIFEST, previewOnly: PREVIEW_ONLY, refreshNetwork }
byId('connect').onclick = connect
render()
refreshNetwork()
window.addEventListener('load', refreshNetwork)
window.addEventListener('message', (event) => {
  const data = event.data
  if (data && (data.type === 'tronide-refresh' || ['setNode', 'setAccount', 'connectWeb', 'disconnectWeb', 'acceptWeb'].includes(data.message && data.message.action))) refreshNetwork()
})
`
}

function buildHtml (manifest) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${htmlEscape(manifest.contract.name)} · TronIDE DApp</title><link rel="stylesheet" href="./styles.css"></head>
<body><main><header><div><p class="eyebrow">TRON DApp Workbench</p><h1 id="contract">${htmlEscape(manifest.contract.name)}</h1><p id="network" class="muted"></p></div><button id="connect" class="primary">Connect TronLink</button></header><div id="status" class="status" role="status"></div><input id="function-filter" type="search" aria-label="Filter functions" placeholder="Filter functions" hidden><p id="function-empty" hidden>No matching functions.</p><section id="functions" aria-live="polite"></section><footer>Generated by TronIDE 2.4.0 · <a href="./preview.html">Open isolated preview</a></footer></main><script src="./app.js"></script></body></html>`
}

function buildStyles () {
  return ':root{color-scheme:dark;font-family:Inter,system-ui,sans-serif;background:#10141d;color:#ecf2ff}*{box-sizing:border-box}body{margin:0;background:linear-gradient(135deg,#10141d,#182338);min-height:100vh}main{max-width:1080px;margin:0 auto;padding:32px 20px}header{display:flex;gap:20px;justify-content:space-between;align-items:flex-start;margin-bottom:24px}header>div{min-width:0}header .primary{flex-shrink:0}h1{overflow-wrap:anywhere}h1,h2,h3,p{margin-top:0}.signature,.input-hint{overflow-wrap:anywhere}.fee-limit,.input-hint{font-size:12px}.input-hint{display:block;margin-top:6px}#function-filter{width:100%;padding:10px;border:1px solid #41506d;border-radius:6px;background:#0f1522;color:#fff}@media(max-width:600px){header{flex-direction:column}.inputs{grid-template-columns:minmax(0,1fr)}}.eyebrow{color:#79a9ff;letter-spacing:.12em;text-transform:uppercase;font-size:12px;font-weight:700}.muted,.signature{color:#9baac4}.primary,.action{border:0;border-radius:8px;padding:10px 14px;background:#3478f6;color:#fff;cursor:pointer;font-weight:600}.action{background:#263a5f}.action:disabled,.primary:disabled{opacity:.45;cursor:not-allowed}.status{border:1px solid #40506b;border-radius:8px;padding:12px 14px;margin-bottom:20px;background:#182338}.status.ok{border-color:#2d8a66}.status.warning{border-color:#b98230}.status.error{border-color:#b74d5a}.function-card{background:#172033;border:1px solid #2d3a53;border-radius:12px;padding:18px;margin:12px 0}.function-card h3 small{font-size:11px;color:#9baac4;text-transform:uppercase;margin-left:8px}.inputs{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(190px,100%),1fr));gap:10px;margin:14px 0}.inputs label{font-size:12px;color:#bac7dc}.inputs input{display:block;width:100%;margin-top:5px;padding:9px;border:1px solid #41506d;border-radius:6px;background:#0f1522;color:#fff}.function-card pre{white-space:pre-wrap;word-break:break-word;background:#0d111a;padding:12px;border-radius:6px;min-height:20px;margin:14px 0 0}.function-card pre:empty{display:none}footer{color:#8797b1;margin:28px 0;font-size:12px}a{color:#79a9ff}'
}

function buildPreview (manifest, indexHtml, appJs, styles) {
  // Callback replacements preserve literal dollar tokens in generated metadata.
  const previewSource = indexHtml.replace('<link rel="stylesheet" href="./styles.css">', () => `<style>${styles}</style>`).replace('<script src="./app.js"></script>', () => `<script>${appJs}</script>`)
  // Escape HTML-sensitive opening brackets in the JavaScript string literal.
  // Otherwise the embedded app's closing script tag terminates this bootstrap
  // script before its srcdoc assignment runs, leaving a blank preview.
  return buildPreviewShell(manifest, previewSource)
}

function buildPreviewShell (manifest, source) {
  const previewSourceLiteral = JSON.stringify(source).replace(/</g, '\\u003c')
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Isolated preview · ${htmlEscape(manifest.contract.name)}</title><style>html,body{margin:0;height:100%;background:#0e1320}iframe{border:0;width:100%;height:100%}</style></head><body><iframe title="TronIDE isolated DApp preview" sandbox="allow-scripts"></iframe><script>document.querySelector('iframe').srcdoc=${previewSourceLiteral}</script></body></html>`
}

export function buildDappProject (options = {}) {
  const manifest = buildManifest(options)
  const appJs = buildAppJs(manifest)
  const styles = buildStyles()
  const indexHtml = buildHtml(manifest)
  const files = {
    'dapp-manifest.json': json(manifest),
    'index.html': indexHtml,
    'app.js': appJs,
    'styles.css': styles,
    'preview.html': buildPreview(manifest, indexHtml, appJs, styles),
    'README.md': `# ${manifest.contract.name} TRON DApp\n\nGenerated by TronIDE 2.4.0 from the deployment address and ABI.\n\n- Network binding: **${manifest.contract.network}**\n- Contract: **${manifest.contract.address}**\n- Read calls use TronWeb; write calls require TronLink and the exact bound network.\n- Payable functions include an optional Value (TRX), defaulting to 0.\n- \`preview.html\` is a UI-only sandbox: wallet connection and all contract calls are disabled.\n- No private key, API key, seed phrase, or wallet session is included.\n\nServe this directory with any static file server, for example \`npx serve .\`. Review the generated source and contract address before using it in production.`
  }
  // The producer must obey the same delivery limits as the ZIP exporter.
  // Reject before any workspace write, rather than creating an unusable project.
  if (Object.values(files).some(content => content.length > MAX_FILE_CHARS)) throw new Error('Generated DApp files exceed the size limit. Use a smaller ABI before generating.')
  return { schemaVersion: SCHEMA_VERSION, manifest, files, functions: dappFunctions(manifest.contract.abi).map((item) => ({ name: item.name, signature: functionSignature(item), readOnly: item.stateMutability === 'view' || item.stateMutability === 'pure' || item.constant === true })) }
}

export function validateDappProject (files = {}) {
  const accepted = {}
  const rejected = []
  const errors = []
  for (const [rawPath, rawContent] of Object.entries(files || {})) {
    const path = safePath(rawPath)
    if (!path || path.includes('/') || !['dapp-manifest.json', 'index.html', 'app.js', 'styles.css', 'preview.html', 'README.md'].includes(path)) {
      rejected.push(text(rawPath, 160))
      continue
    }
    accepted[path] = String(rawContent == null ? '' : rawContent)
    if (accepted[path].length > MAX_FILE_CHARS) errors.push(`${path} exceeds the ${MAX_FILE_CHARS}-character limit. Reduce this file before exporting.`)
  }
  const warnings = []
  const required = ['dapp-manifest.json', 'index.html', 'app.js', 'styles.css', 'preview.html', 'README.md']
  required.forEach((path) => { if (!accepted[path]) errors.push(`Missing ${path}.`) })
  let manifest = null
  if (accepted['dapp-manifest.json']) {
    try { manifest = JSON.parse(accepted['dapp-manifest.json']) } catch (error) { errors.push('dapp-manifest.json is not valid JSON.') }
  }
  let functions = []
  if (manifest) {
    if (manifest.schemaVersion !== SCHEMA_VERSION) errors.push(`Unsupported DApp manifest schema: ${manifest.schemaVersion}.`)
    if (!normalizeAddress(manifest.contract?.address)) errors.push('Manifest contract address is invalid.')
    if (!normalizeNetwork(manifest.contract?.network)) errors.push('Manifest network is invalid.')
    try {
      functions = dappFunctions(manifest.contract?.abi)
      if (!functions.length) errors.push('Manifest ABI has no callable functions.')
    } catch (error) { errors.push(error.message) }
    checkGeneratedBinding(accepted['app.js'], manifest, 'app.js', errors)
    const previewHtml = String(accepted['preview.html'] || '')
    const preview = previewHtml.match(/<script>document\.querySelector\('iframe'\)\.srcdoc=("[\s\S]*")<\/script>/)
    if (preview) {
      try {
        const source = JSON.parse(preview[1])
        if (typeof source !== 'string' || !source.includes('\nconst MANIFEST = ') || previewHtml.trim() !== buildPreviewShell(manifest, source)) throw new Error('Not a generated preview')
        checkGeneratedBinding(source, manifest, 'preview.html', errors)
      } catch (_) {
        errors.push('The generated preview could not be read. Regenerate the project.')
      }
    } else errors.push('The generated preview could not be read. Regenerate the project.')
  }
  for (const [path, content] of Object.entries(accepted)) {
    if (hasCredentialLiteral(content, { sourcePath: path, includeBareHex: false })) errors.push(`${path} appears to contain a credential or secret-shaped value.`)
    else if (hasCredentialLiteral(content, { sourcePath: path })) warnings.push(`${path} contains an unprefixed 32-byte value. Check that it is not a private key before sharing.`)
    if (hasAmbiguousCredentialExpression(content, { sourcePath: path })) warnings.push(`${path}: ${FILE_REVIEW_WARNING}`)
  }
  if (accepted['preview.html'] && !/sandbox=["']allow-scripts["']/i.test(accepted['preview.html'])) errors.push('preview.html does not declare an allow-scripts-only sandbox.')
  if (rejected.length) warnings.push(`${rejected.length} non-project path(s) were ignored.`)
  return { ok: errors.length === 0, schemaVersion: SCHEMA_VERSION, manifest, files: accepted, errors, warnings, functions: functions.map((item) => ({ name: item.name, signature: functionSignature(item), readOnly: item.stateMutability === 'view' || item.stateMutability === 'pure' || item.constant === true })) }
}

/**
 * Produce a delivery/readiness report after a generated DApp has been edited.
 * It separates static checks from real wallet/chain checks so a successful
 * HTML validation cannot be mistaken for a live deployment verification.
 */
export function assessDappProjectDelivery (files = {}, { activeNetwork = null, expectedNetwork = null, realReadVerified = false, realWriteVerified = false } = {}) {
  const validation = validateDappProject(files)
  const manifestNetwork = normalizeNetwork(validation.manifest?.contract?.network)
  const requestedNetwork = normalizeNetwork(expectedNetwork)
  const checks = [
    { id: 'manifest', label: 'Manifest and ABI', ok: validation.ok && Boolean(validation.manifest) },
    { id: 'preview-sandbox', label: 'Isolated preview sandbox', ok: !validation.files['preview.html'] || /sandbox=["']allow-scripts["']/i.test(validation.files['preview.html']) },
    { id: 'network-binding', label: 'Network binding', ok: (!activeNetwork || !manifestNetwork || normalizeNetwork(activeNetwork) === manifestNetwork) && (!requestedNetwork || !manifestNetwork || requestedNetwork === manifestNetwork), detail: activeNetwork && manifestNetwork && normalizeNetwork(activeNetwork) !== manifestNetwork ? `Active network ${activeNetwork} does not match ${manifestNetwork}.` : requestedNetwork && manifestNetwork && requestedNetwork !== manifestNetwork ? `Expected network ${requestedNetwork} does not match ${manifestNetwork}.` : null },
    { id: 'real-read', label: 'Live read verification', ok: realReadVerified === true, optional: true, detail: 'Not verified by static project inspection.' },
    { id: 'real-write', label: 'Live write verification', ok: realWriteVerified === true, optional: true, detail: 'Requires an explicit wallet signature and is never run by preview.' }
  ]
  const digest = Object.keys(validation.files).sort().map((path) => `${path}:${contentDigest(validation.files[path])}`).join('|')
  return {
    ok: validation.ok && checks.filter((check) => !check.optional).every((check) => check.ok),
    staticOk: validation.ok,
    liveVerification: { read: realReadVerified === true, write: realWriteVerified === true },
    expectedNetwork: requestedNetwork,
    activeNetwork: normalizeNetwork(activeNetwork),
    manifestNetwork,
    contentDigest: contentDigest(digest),
    checks,
    errors: validation.errors.slice(),
    warnings: validation.warnings.slice()
  }
}

export function dappProjectSummary (files = {}) {
  const result = validateDappProject(files)
  const manifest = result.manifest
  return {
    ok: result.ok,
    contract: manifest?.contract?.name || null,
    address: manifest?.contract?.address || null,
    network: manifest?.contract?.network || null,
    fileCount: Object.keys(result.files).length,
    functionCount: result.functions.length,
    writeFunctionCount: result.functions.filter((item) => !item.readOnly).length,
    errors: result.errors,
    warnings: result.warnings
  }
}

export { MAX_ABI_ENTRIES, MAX_FILES, MAX_FILE_CHARS, NETWORKS, SCHEMA_VERSION, dappFunctions, normalizeAddress, normalizeNetwork, safePath, sanitizeAbi, contentDigest }
