/* Copyright 2026 [TronIDE]
 * Licensed under the Apache License, Version 2.0.
 */

// This is an intentionally tiny Schnorr/Fiat–Shamir example for teaching the
// shape of a zero-knowledge proof.  It is NOT a production proving system,
// trusted setup, wallet flow, verifier contract, or privacy guarantee.  The
// parameters are small so the complete proof can be reproduced in a browser
// without WASM or a network request.

export const ZK_TEACHING_SCHEMA_VERSION = 1
export const ZK_TEACHING_PARAMETERS = Object.freeze({
  fieldPrime: '23',
  subgroupOrder: '11',
  generator: '2',
  name: 'Schnorr Fiat-Shamir toy example'
})

const P = 23n
const Q = 11n
const G = 2n
const DOMAIN = 'tronide-zk-teaching-v1'

const mod = (value, modulus = P) => ((BigInt(value) % modulus) + modulus) % modulus
const modPow = (base, exponent, modulus = P) => {
  let b = mod(base, modulus)
  let e = BigInt(exponent)
  let out = 1n
  while (e > 0n) {
    if (e & 1n) out = (out * b) % modulus
    b = (b * b) % modulus
    e >>= 1n
  }
  return out
}
const scalar = (value, label) => {
  if (!/^(?:0|[1-9]\d*)$/.test(String(value ?? ''))) throw new Error(`${label} must be a non-negative integer.`)
  const result = BigInt(value)
  if (result <= 0n || result >= Q) throw new Error(`${label} must be between 1 and ${Q - 1n}.`)
  return result
}
const fieldElement = (value, label) => {
  if (!/^(?:0|[1-9]\d*)$/.test(String(value ?? ''))) throw new Error(`${label} must be a non-negative integer.`)
  const result = BigInt(value)
  if (result <= 0n || result >= P) throw new Error(`${label} must be between 1 and ${P - 1n}.`)
  return result
}

// A deterministic, dependency-free challenge hash is sufficient for this
// pedagogical fixture.  It is explicitly not suitable as a production hash.
const challenge = (commitment, publicValue, statement = 'knowledge-of-secret') => {
  let hash = 2166136261n
  for (const character of `${DOMAIN}|${statement}|${commitment}|${publicValue}`) {
    hash ^= BigInt(character.charCodeAt(0))
    hash = (hash * 16777619n) & 0xffffffffn
  }
  return hash % Q
}

export const createSchnorrProof = ({ secret, nonce, statement = 'knowledge-of-secret' } = {}) => {
  const witness = scalar(secret, 'secret')
  const random = nonce === undefined ? 1n : scalar(nonce, 'nonce')
  const publicValue = modPow(G, witness)
  const commitment = modPow(G, random)
  const c = challenge(commitment, publicValue, String(statement || 'knowledge-of-secret').slice(0, 160))
  const response = mod(random + c * witness, Q)
  return Object.freeze({
    schemaVersion: ZK_TEACHING_SCHEMA_VERSION,
    parameters: { ...ZK_TEACHING_PARAMETERS },
    statement: String(statement || 'knowledge-of-secret').slice(0, 160),
    publicValue: publicValue.toString(),
    commitment: commitment.toString(),
    challenge: c.toString(),
    response: response.toString()
  })
}

export const verifySchnorrProof = (proof = {}) => {
  try {
    if (proof.schemaVersion !== ZK_TEACHING_SCHEMA_VERSION) return { ok: false, code: 'SCHEMA_INVALID', reason: 'Unsupported teaching proof schema.' }
    const y = fieldElement(proof.publicValue, 'publicValue')
    const t = fieldElement(proof.commitment, 'commitment')
    const c = mod(BigInt(proof.challenge), Q)
    const s = mod(BigInt(proof.response), Q)
    const expectedChallenge = challenge(t, y, proof.statement)
    const equation = modPow(G, s) === mod(t * modPow(y, c))
    return { ok: equation && c === expectedChallenge, code: equation && c === expectedChallenge ? 'VALID' : 'INVALID', reason: equation && c === expectedChallenge ? null : 'The proof equation or Fiat–Shamir challenge does not match.' }
  } catch (error) {
    return { ok: false, code: 'PROOF_INVALID', reason: 'The proof contains an invalid public value or scalar.' }
  }
}

export const tamperSchnorrProof = (proof = {}, field = 'response') => {
  const copy = { ...proof }
  if (field === 'response') copy.response = ((BigInt(copy.response || 0) + 1n) % Q).toString()
  else if (field === 'publicValue') copy.publicValue = ((BigInt(copy.publicValue || 1) + 1n) % P || 1n).toString()
  else if (field === 'commitment') copy.commitment = ((BigInt(copy.commitment || 1) + 1n) % P || 1n).toString()
  else copy.challenge = ((BigInt(copy.challenge || 0) + 1n) % Q).toString()
  return copy
}

/** Build a self-contained, non-secret teaching package for the IDE entry. */
export const buildZKTeachingProject = ({ secret = '7', nonce = '3', statement = 'knowledge-of-secret' } = {}) => {
  const proof = createSchnorrProof({ secret, nonce, statement })
  const invalidProof = tamperSchnorrProof(proof)
  const manifest = {
    schemaVersion: ZK_TEACHING_SCHEMA_VERSION,
    kind: 'tronide-zk-teaching-package',
    educationalOnly: true,
    onChainWorkflow: 'not-enabled',
    parameters: { ...ZK_TEACHING_PARAMETERS },
    files: ['README.md', 'zk-manifest.json', 'valid-proof.json', 'invalid-proof.json']
  }
  const readme = '# TronIDE ZK 教学示例\n\n这是一个本地、教学用途的 Schnorr/Fiat–Shamir 小参数示例。\n\n流程：私有秘密 → 公开值 → 承诺 → 挑战 → 响应 → 本地验证。\n\n- valid-proof.json 不包含 secret；invalid-proof.json 只篡改响应，验证应失败。\n- 参数很小且 nonce 固定，仅用于理解流程，不能保护真实资产或密码。\n- 不上传秘密、不连接钱包、不部署 verifier；完整 ZK 链上流程当前未开放。\n- 该独立包不自动并入主 bundle。\n'
  return Object.freeze({
    schemaVersion: ZK_TEACHING_SCHEMA_VERSION,
    manifest,
    proof,
    invalidProof,
    files: Object.freeze({
      'README.md': readme,
      'zk-manifest.json': JSON.stringify(manifest, null, 2),
      'valid-proof.json': JSON.stringify(proof, null, 2),
      'invalid-proof.json': JSON.stringify(invalidProof, null, 2)
    }),
    verification: { valid: verifySchnorrProof(proof), invalid: verifySchnorrProof(invalidProof) }
  })
}
