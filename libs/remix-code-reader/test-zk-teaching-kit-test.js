import assert from 'node:assert/strict'
import test from 'node:test'
import { buildZKTeachingProject, createSchnorrProof, tamperSchnorrProof, verifySchnorrProof } from './src/services/zk-teaching-kit.js'

test('ZK teaching package demonstrates valid and tampered local proofs without a secret', () => {
  const proof = createSchnorrProof({ secret: '7', nonce: '3', statement: 'owns a private witness' })
  assert.equal(verifySchnorrProof(proof).ok, true)
  assert.equal(verifySchnorrProof(tamperSchnorrProof(proof)).ok, false)
  assert.equal(Object.hasOwn(proof, 'secret'), false)
  const project = buildZKTeachingProject({ statement: 'owns a private witness' })
  assert.equal(project.verification.valid.ok, true)
  assert.equal(project.verification.invalid.ok, false)
  assert.equal(project.manifest.educationalOnly, true)
  assert.equal(project.manifest.onChainWorkflow, 'not-enabled')
  assert.match(project.files['README.md'], /不上传秘密|完整 ZK 链上流程当前未开放/)
})

test('ZK teaching proof rejects invalid scalar/public inputs', () => {
  assert.throws(() => createSchnorrProof({ secret: '0', nonce: '1' }), /secret/)
  assert.equal(verifySchnorrProof({ schemaVersion: 1, publicValue: '0', commitment: '2', challenge: '1', response: '1', statement: 'x' }).ok, false)
})
