import assert from 'assert'
import {
  createTronProjectBundle,
  validateTronProjectBundle,
  previewTronProjectBundle,
  createTronProjectBundleLayerFiles,
  validateTronProjectBundleLayerFiles,
  restoreTronProjectBundleLayerFiles
} from './src/services/tron-project-bundle.js'
import { createWorkspaceBundle } from './src/services/tron-workspace-bundle.js'

const sourceBundle = () => createWorkspaceBundle({
  workspaceName: 'golden-project',
  files: {
    'contracts/Token.sol': 'pragma solidity ^0.8.20; contract Token {}',
    'tronbox.js': 'module.exports = { networks: {} }',
    'README.md': '# reproducible project'
  },
  metadata: {
    currentFile: 'contracts/Token.sol',
    compiler: { language: 'Solidity', version: '0.8.20', optimize: true, runs: 200 }
  }
})

describe('TRON project bundle', function () {
  this.timeout(10000)
  it('creates and validates a complete, integrity-bound envelope', () => {
    const bundle = createTronProjectBundle({
      workspace: sourceBundle(),
      compiler: { language: 'Solidity', version: '0.8.20', optimize: true, runs: 200, evmVersion: 'paris' },
      dependencies: [{ name: 'tronbox', version: '2.3.3', source: 'npm:tronbox', integrity: 'sha256-QUJD' }],
      remappings: ['@openzeppelin/=node_modules/@openzeppelin/'],
      artifacts: { 'build/Token.json': { data: 'aGVsbG8=', mime: 'application/json' } },
      recorder: { schemaVersion: 1, steps: [{ method: 'call', target: 'Token' }] },
      // Opaque component fixture; real schema-v1 hash checks live in QA250 #70.
      vmSnapshot: { kind: 'snapshot', stateRoot: 'abc' },
      delivery: { kind: 'dapp', entry: 'index.html' },
      reproduction: ['pnpm install --frozen-lockfile', 'pnpm test']
    })
    assert.equal(bundle.manifest.kind, 'tronide-project-bundle')
    assert.equal(bundle.manifest.completeness, 'complete')
    assert.equal(bundle.manifest.artifacts[0].bytes, 5)
    assert.equal(validateTronProjectBundle(bundle).ok, true)
    assert.equal(validateTronProjectBundle(bundle).complete, true)
    assert.equal(previewTronProjectBundle(bundle).components.length, 3)
  })

  it('marks missing compiler information as incomplete instead of claiming reproducibility', () => {
    const bundle = createTronProjectBundle({
      workspace: sourceBundle(),
      missing: ['compiler settings/version'],
      reproduction: ['Select the matching compiler before building.']
    })
    const preview = previewTronProjectBundle(bundle)
    assert.equal(preview.ok, true)
    assert.equal(preview.complete, false)
    assert.deepEqual(preview.missing, ['compiler settings/version'])
    assert.match(preview.warnings[0], /incomplete/i)
  })

  it('rejects tampering, path collisions, unsupported schema and secret-bearing metadata', () => {
    const bundle = createTronProjectBundle({ workspace: sourceBundle(), compiler: { language: 'Solidity', version: '0.8.20' } })
    const tampered = { ...bundle, artifacts: { ...bundle.artifacts, 'BUILD/Token.json': bundle.artifacts['build/Token.json'] } }
    assert.equal(validateTronProjectBundle(tampered).ok, false)
    assert.match(validateTronProjectBundle({ ...bundle, manifest: { ...bundle.manifest, schemaVersion: 99 } }).errors.join(' '), /schema/i)
    assert.throws(() => createTronProjectBundle({ workspace: sourceBundle(), compiler: { version: '0.8.20' }, delivery: { apiKey: 'do-not-export' } }), /secret|metadata|not allowed/i)
    const changed = { ...bundle, source: { ...bundle.source, files: { ...bundle.source.files, 'contracts/Token.sol': 'changed' } } }
    assert.equal(validateTronProjectBundle(changed).ok, false)
  })

  it('does not execute or mutate anything during preview', () => {
    const bundle = createTronProjectBundle({ workspace: sourceBundle(), compiler: { language: 'Solidity', version: '0.8.20' } })
    let writes = 0
    const result = previewTronProjectBundle(bundle, { write: () => { writes++ } })
    assert.equal(result.ok, true)
    assert.equal(writes, 0)
  })

  it('builds an integrity-bound, data-only persistence layer without executable paths', () => {
    const bundle = createTronProjectBundle({
      workspace: sourceBundle(),
      compiler: { language: 'Solidity', version: '0.8.20' },
      artifacts: { 'build/Token.json': { data: 'aGVsbG8=', mime: 'application/json' } },
      recorder: { steps: [{ method: 'call' }] },
      vmSnapshot: { kind: 'snapshot', stateRoot: 'abc' },
      verification: { status: 'verified', runtimeHash: 'abc' }
    })
    const layer = createTronProjectBundleLayerFiles(bundle, { restoreLayers: true })
    assert.ok(layer.paths.every(path => path.startsWith('.tronide/project-bundle/')))
    assert.equal(layer.paths.some(path => path.includes('/artifacts/build/Token.json.base64')), true)
    assert.equal(layer.paths.some(path => path.includes('/components/verification.json')), true)
    assert.equal(validateTronProjectBundleLayerFiles(bundle, layer.files).ok, true)
    const tampered = { ...layer.files, [layer.paths.find(path => path.endsWith('/manifest.json'))]: layer.files[layer.paths.find(path => path.endsWith('/manifest.json'))].replace(bundle.manifest.bundleHash, '0'.repeat(64)) }
    assert.equal(validateTronProjectBundleLayerFiles(bundle, tampered).ok, false)
  })

  it('recovers a complete layer after the original download is gone and rejects partial or tampered roots', () => {
    const bundle = createTronProjectBundle({
      workspace: sourceBundle(),
      compiler: { language: 'Solidity', version: '0.8.20' },
      artifacts: { 'build/Token.json': { data: 'aGVsbG8=', mime: 'application/json' } },
      recorder: { steps: [{ method: 'call' }] }
    })
    const layer = createTronProjectBundleLayerFiles(bundle, { restoreLayers: true })
    const recovered = restoreTronProjectBundleLayerFiles(layer.files)
    assert.equal(recovered.ok, true)
    assert.equal(recovered.complete, true)
    assert.equal(recovered.bundle.manifest.bundleHash, bundle.manifest.bundleHash)
    assert.deepEqual(recovered.bundle.source.files, bundle.source.files)

    const partial = createTronProjectBundleLayerFiles(bundle, { restoreLayers: { metadata: true } })
    const partialRecovery = restoreTronProjectBundleLayerFiles(partial.files)
    assert.equal(partialRecovery.ok, true)
    assert.equal(partialRecovery.complete, false)
    assert.ok(partialRecovery.missing.includes('build/Token.json'))

    const manifestPath = layer.paths.find(path => path.endsWith('/manifest.json'))
    const corrupted = { ...layer.files, [manifestPath]: layer.files[manifestPath].replace(bundle.manifest.bundleHash, '0'.repeat(64)) }
    assert.equal(restoreTronProjectBundleLayerFiles(corrupted).ok, false)
  })
})
