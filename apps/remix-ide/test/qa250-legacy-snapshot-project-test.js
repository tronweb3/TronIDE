/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { keccak, bufferToHex } = require('ethereumjs-util')
require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'CommonJS', target: 'ES2020' } })
const { validateVMSnapshot } = require('../../../libs/remix-simulator/src/vm-snapshot.ts')
const hash = text => bufferToHex(keccak(Buffer.from(text, 'utf8')))
const sort = value => Array.isArray(value) ? value.map(sort) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(k => [k, sort(value[k])])) : value
function snapshot (legacy = true, profile = 'fast') {
  const payload = {
    kind: 'tronide-vm-snapshot',
    schemaVersion: 1,
    id: 'qa250-legacy',
    label: 'Legacy VM state',
    createdAt: 1,
    execution: { fork: 'tron', profile, engine: 'tvmjs' },
    stateRoot: '0x' + '01'.repeat(32),
    blockContext: { latestBlockNumber: '0x0', blockCount: 0, transactionHashes: [] },
    accounts: [{ address: '0x' + '11'.repeat(20), balance: '123', nonce: '1', code: '0x6000', storage: [{ key: '0x' + '00'.repeat(32), value: '0x2a' }], asset: { 1000001: '20' } }],
    coverage: { mode: 'observed-state', observedAddresses: 1, observedStorageSlots: 1, omittedStorageSlots: 0, warning: null }
  }
  return { ...payload, contentHash: hash(JSON.stringify(legacy ? payload : sort(payload))) }
}
function canonicalHash (value) { const { contentHash, ...payload } = value; return hash(JSON.stringify(sort(payload))) }
function freeze (value) { if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value) } return value }
async function services () {
  const project = await import('../../../libs/remix-code-reader/src/services/tron-project-bundle.js')
  const { createWorkspaceBundle } = await import('../../../libs/remix-code-reader/src/services/tron-workspace-bundle.js')
  const workspace = createWorkspaceBundle({ files: { 'A.sol': 'contract A {}' } })
  return { ...project, build: vmSnapshot => project.createTronProjectBundle({ workspace, vmSnapshot }) }
}

test('QA250 #70 valid legacy VM state survives project and layer canonicalization without mutating saved data', async () => {
  const api = await services()
  for (const profile of ['fast', 'node-constraints']) {
    const original = freeze(snapshot(true, profile)); const saved = JSON.stringify(original)
    assert.equal(validateVMSnapshot(original).valid, true)
    assert.notEqual(original.contentHash, canonicalHash(original))
    const bundle = api.build(original)
    assert.equal(JSON.stringify(original), saved)
    assert.equal(bundle.components.vmSnapshot.contentHash, canonicalHash(original))
    const roundtrip = JSON.parse(JSON.stringify(bundle))
    assert.equal(api.validateTronProjectBundle(roundtrip).ok, true)
    assert.equal(validateVMSnapshot(roundtrip.components.vmSnapshot).valid, true)
    const { contentHash, ...payload } = roundtrip.components.vmSnapshot
    const { contentHash: oldHash, ...before } = original
    assert.deepEqual(payload, before)
    const layers = api.createTronProjectBundleLayerFiles(roundtrip, { restoreLayers: true })
    assert.equal(api.validateTronProjectBundleLayerFiles(roundtrip, layers.files).ok, true)
    const recovered = api.restoreTronProjectBundleLayerFiles(layers.files)
    assert.equal(recovered.ok, true)
    assert.equal(recovered.complete, true)
    assert.equal(validateVMSnapshot(recovered.bundle.components.vmSnapshot).valid, true)
  }
})

test('QA250 #70 current hashes and opaque future components retain their existing representation', async () => {
  const { build } = await services()
  for (const upper of [false, true]) {
    const current = snapshot(false)
    if (upper) current.contentHash = '0x' + current.contentHash.slice(2).toUpperCase()
    const exported = build(current).components.vmSnapshot
    assert.equal(exported.contentHash, current.contentHash)
    assert.equal(validateVMSnapshot(exported).valid, true)
  }
  for (const foreign of [{ kind: 'opaque-snapshot', schemaVersion: 1, contentHash: 'fixture' }, { kind: 'tronide-vm-snapshot', schemaVersion: 2, contentHash: 'future' }]) assert.deepEqual(build(foreign).components.vmSnapshot, foreign)
})

test('QA250 #70 export never blesses a mismatched legacy or canonical content hash', async () => {
  const { build } = await services()
  for (const legacy of [false, true]) {
    for (const mutation of [s => { s.label += 'tampered' }, s => { s.accounts[0].balance = '456' }, s => { s.contentHash = '0x' + '00'.repeat(32) }, s => { s.contentHash = 'fixture' }]) {
      const value = snapshot(legacy); mutation(value)
      assert.equal(validateVMSnapshot(value).valid, false)
      const original = JSON.stringify(value)
      assert.throws(() => build(value), /VM snapshot.*hash/i)
      assert.equal(JSON.stringify(value), original)
    }
  }
})

test('QA250 #70 project privacy and component-size boundaries precede legacy hash migration', async () => {
  const { build, MAX_PROJECT_BUNDLE_COMPONENT_CHARS: limit } = await services()
  const secret = snapshot(); secret.accounts[0].privateKey = 'synthetic'
  assert.throws(() => build(secret), /secret|metadata.*not allowed/i)
  const base = snapshot(); base.coverage.warning = ''
  const baseLength = JSON.stringify(base).length
  for (const chars of [limit - 1, limit, limit + 1]) {
    const value = snapshot(); value.coverage.warning = 'x'.repeat(chars - baseLength)
    const { contentHash, ...payload } = value; value.contentHash = hash(JSON.stringify(payload))
    assert.equal(JSON.stringify(value).length, chars)
    if (chars > limit) assert.throws(() => build(value), /character limit/)
    else assert.equal(validateVMSnapshot(build(value).components.vmSnapshot).valid, true)
  }
})

test('QA250 #70 outer bundle and restored layers still reject post-export tampering', async () => {
  const api = await services(); const bundle = api.build(snapshot())
  const changed = JSON.parse(JSON.stringify(bundle)); changed.components.vmSnapshot.accounts[0].balance = '999'
  assert.equal(api.validateTronProjectBundle(changed).ok, false)
  assert.equal(validateVMSnapshot(changed.components.vmSnapshot).valid, false)
  const layers = api.createTronProjectBundleLayerFiles(bundle, { restoreLayers: true })
  const path = Object.keys(layers.files).find(path => path.endsWith('/components/vmSnapshot.json'))
  layers.files[path] = layers.files[path].replace('Legacy VM state', 'Tampered state')
  assert.equal(api.validateTronProjectBundleLayerFiles(bundle, layers.files).ok, false)
  assert.equal(api.restoreTronProjectBundleLayerFiles(layers.files).ok, false)
})

test('QA250 #70 legacy field-order variations preserve arrays and do not trust changing getters', async () => {
  const { build } = await services()
  const before = snapshot()
  before.accounts.push({ ...before.accounts[0], address: '0x' + '22'.repeat(20), balance: '456' })
  for (const reverse of [false, true]) {
    const value = Object.fromEntries(Object.entries(before).filter(([k]) => k !== 'contentHash').sort(([a], [b]) => reverse ? b.localeCompare(a) : a.localeCompare(b)))
    value.execution = { engine: 'tvmjs', profile: 'fast', fork: 'tron' }
    value.contentHash = hash(JSON.stringify(value))
    const result = build(value).components.vmSnapshot
    assert.equal(validateVMSnapshot(result).valid, true)
    assert.deepEqual(result.accounts.map(a => a.address), before.accounts.map(a => a.address))
  }
  const legacy = snapshot(); const goodLabel = legacy.label
  let reads = 0
  Object.defineProperty(legacy, 'label', { enumerable: true, get: () => ++reads === 1 ? 'UNAUTHENTICATED' : goodLabel })
  assert.throws(() => build(legacy), /VM snapshot.*hash/)
})

test('QA250 #70 new export refusal preserves an authored localized descriptor', async () => {
  const { build } = await services()
  const { uiErrorMessage } = require('../../../libs/remix-ui/i18n/messages')
  const { createI18n } = require('../../../libs/remix-ui/i18n/runtime')
  const value = snapshot(); value.label += 'tampered'
  let error
  try { build(value) } catch (caught) { error = caught }
  assert.ok(error)
  assert.match(error.message, /VM snapshot content hash is invalid/)
  for (const [locale, text] of [['zh-CN', 'VM 快照内容哈希无效'], ['zh-TW', 'VM 快照內容雜湊無效']]) {
    const translator = createI18n({ read: () => locale }, require('../../../libs/remix-ui/i18n/workbench-catalogs.cjs'))
    assert.match(translator.t(uiErrorMessage(error)), new RegExp(text))
  }
})
