/* Copyright 2026 [TronIDE]. Licensed under the Apache License, Version 2.0. */

export const GROTH16_TEACHING_PACKAGE_KIND = 'tronide-groth16-teaching-package'
export const GROTH16_TEACHING_PACKAGE_SCHEMA_VERSION = 1
export const GROTH16_TEACHING_BASE_PATH = 'assets/zk-teaching/groth16'
export const GROTH16_TEACHING_MAX_BYTES = 8 * 1024 * 1024

const SHA256 = /^[0-9a-f]{64}$/i
const safePath = (value) => typeof value === 'string' && value.length > 0 && value.length < 300 && /^(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+$/.test(value) && !value.split('/').some((part) => part === '.' || part === '..')
const bytesToHex = (bytes) => Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('')
const textDecoder = () => new TextDecoder()

export function validateGroth16PackageManifest (manifest) {
  const errors = []
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) errors.push('Groth16 package manifest must be an object.')
  if (manifest?.kind !== GROTH16_TEACHING_PACKAGE_KIND) errors.push('Unsupported Groth16 teaching package kind.')
  if (manifest?.schemaVersion !== GROTH16_TEACHING_PACKAGE_SCHEMA_VERSION) errors.push('Unsupported Groth16 teaching package schema version.')
  if (manifest?.educationalOnly !== true || manifest?.onChainWorkflow !== 'not-enabled') errors.push('The Groth16 package must remain explicitly educational and chain-disabled.')
  if (manifest?.provingSystem !== 'Groth16' || !['bn128/alt-bn128', 'BN254'].includes(manifest?.curve)) errors.push('Groth16 curve metadata is invalid.')
  if (!Array.isArray(manifest?.files) || manifest.files.length < 1 || manifest.files.length > 64) errors.push('Groth16 package file manifest is invalid.')
  const seen = new Set()
  let bytes = 0
  for (const entry of manifest?.files || []) {
    if (!entry || !safePath(entry.path) || seen.has(entry.path) || !Number.isSafeInteger(entry.bytes) || entry.bytes < 0 || entry.bytes > GROTH16_TEACHING_MAX_BYTES || !SHA256.test(String(entry.sha256 || '')) || !['utf8', 'binary'].includes(entry.encoding)) errors.push(`Invalid Groth16 package file entry: ${String(entry?.path || '')}.`)
    seen.add(entry?.path)
    bytes += Number(entry?.bytes) || 0
  }
  if (bytes > GROTH16_TEACHING_MAX_BYTES) errors.push('Groth16 teaching package exceeds the total size limit.')
  for (const required of ['README.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md', 'package.json', 'package-lock.json', 'public/circuit.wasm', 'public/circuit.zkey', 'public/verification_key.json', 'public/valid-proof.json', 'public/invalid-proof.json', 'contracts/Groth16Verifier.sol', 'contracts/SecretProofDemo.sol', 'tests/verify.mjs']) {
    if (!seen.has(required)) errors.push(`Groth16 package is missing ${required}.`)
  }
  return { ok: errors.length === 0, errors: errors.slice(0, 64), totalBytes: bytes }
}

const digest = async (bytes, cryptoObject = globalThis.crypto) => {
  if (!cryptoObject?.subtle?.digest) throw new Error('Web Crypto is unavailable; Groth16 package integrity cannot be verified.')
  return bytesToHex(await cryptoObject.subtle.digest('SHA-256', bytes))
}

export async function fetchGroth16TeachingPackage ({ fetchImpl = globalThis.fetch, basePath = GROTH16_TEACHING_BASE_PATH, cryptoObject = globalThis.crypto, timeoutMs = 30000 } = {}) {
  if (typeof fetchImpl !== 'function') throw new Error('Browser fetch is unavailable; the Groth16 teaching package was not downloaded.')
  const base = String(basePath || '').replace(/\/$/, '')
  const read = async (url, format) => {
    const controller = new AbortController()
    let timer
    try {
      return await Promise.race([
        Promise.resolve().then(async () => {
          const response = await fetchImpl(url, { cache: 'no-store', signal: controller.signal })
          return { ok: response?.ok, data: response?.ok ? await response[format]() : null }
        }),
        new Promise((resolve, reject) => {
          timer = setTimeout(() => {
            reject(new Error('The Groth16 teaching package download timed out. Try again.'))
            controller.abort()
          }, Math.min(30000, Math.max(1, Number(timeoutMs) || 30000)))
        })
      ])
    } finally { clearTimeout(timer) }
  }
  // Bound the complete response body as well as the initial connection. A
  // stalled asset should release the existing Download button for a retry.
  const manifestResponse = await read(`${base}/tronide-groth16-package.json`, 'json')
  if (!manifestResponse?.ok) throw new Error('The Groth16 teaching package manifest is unavailable.')
  const manifest = manifestResponse.data
  const manifestCheck = validateGroth16PackageManifest(manifest)
  if (!manifestCheck.ok) throw new Error(`The Groth16 teaching package manifest is invalid: ${manifestCheck.errors.join(' ')}`)
  const files = {}
  let loadedBytes = 0
  for (const entry of manifest.files) {
    const response = await read(`${base}/${entry.path}`, 'arrayBuffer')
    if (!response?.ok) throw new Error(`The Groth16 teaching package file is unavailable: ${entry.path}.`)
    const data = new Uint8Array(response.data)
    loadedBytes += data.byteLength
    if (data.byteLength !== entry.bytes || loadedBytes > GROTH16_TEACHING_MAX_BYTES) throw new Error(`The Groth16 teaching package file size is invalid: ${entry.path}.`)
    const actual = await digest(data, cryptoObject)
    if (actual.toLowerCase() !== String(entry.sha256).toLowerCase()) throw new Error(`The Groth16 teaching package integrity check failed for ${entry.path}.`)
    files[entry.path] = entry.encoding === 'utf8' ? textDecoder().decode(data) : data
  }
  return Object.freeze({ manifest, files: Object.freeze(files), loadedBytes })
}
