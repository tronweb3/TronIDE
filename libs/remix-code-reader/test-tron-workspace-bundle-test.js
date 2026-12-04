import assert from 'assert'
import { createWorkspaceBundle, previewWorkspaceBundleImport, selectWorkspaceBundleFiles, validateWorkspaceBundle } from './src/services/tron-workspace-bundle.js'

describe('TRON workspace bundle', () => {
  it('creates a versioned, integrity-bound text-only handoff', () => {
    const bundle = createWorkspaceBundle({
      workspaceName: 'review-copy',
      files: { 'contracts/Token.sol': 'pragma solidity ^0.8.20;\ncontract Token {}', 'README.md': '# handoff' },
      metadata: { sourceRevision: 'abcdef1', currentFile: 'contracts/Token.sol', compiler: { version: '0.8.20', language: 'Solidity', optimize: false, runs: 200 } }
    })
    assert.equal(bundle.manifest.kind, 'tronide-workspace-bundle')
    assert.equal(bundle.manifest.schemaVersion, 1)
    assert.equal(validateWorkspaceBundle(bundle).ok, true)
    assert.equal(validateWorkspaceBundle(bundle).summary.fileCount, 2)
    assert.equal(Object.prototype.hasOwnProperty.call(bundle, 'apiKey'), false)
  })

  it('rejects traversal, secret-shaped paths/content and tampering', () => {
    assert.throws(() => createWorkspaceBundle({ files: { '../private.key': 'x' } }), /Invalid workspace path|Sensitive/) 
    assert.throws(() => createWorkspaceBundle({ files: { '.env': 'x' } }), /Sensitive/) 
    assert.throws(() => createWorkspaceBundle({ files: { 'config.txt': 'apiKey = "secret"' } }), /Credential-shaped/) 
    const bundle = createWorkspaceBundle({ files: { 'A.sol': 'contract A {}' } })
    const tampered = { ...bundle, files: { 'A.sol': 'contract B {}' } }
    assert.equal(validateWorkspaceBundle(tampered).ok, false)
  })

  it('previews conflicts without writing and requires an explicit conflict policy', () => {
    const bundle = createWorkspaceBundle({ files: { 'contracts/A.sol': 'A', 'README.md': 'readme' } })
    const preview = previewWorkspaceBundleImport(['contracts/A.sol'], bundle)
    assert.deepEqual(preview.additions, ['README.md'])
    assert.deepEqual(preview.conflicts, ['contracts/A.sol'])
    assert.equal(selectWorkspaceBundleFiles(bundle, ['contracts/A.sol']).ok, false)
    const replaced = selectWorkspaceBundleFiles(bundle, ['contracts/A.sol'], { conflict: 'replace' })
    assert.equal(replaced.ok, true)
    assert.equal(replaced.selected.length, 2)
    const skipped = selectWorkspaceBundleFiles(bundle, ['contracts/A.sol'], { conflict: 'skip' })
    assert.deepEqual(skipped.skipped, ['contracts/A.sol'])
    assert.equal(skipped.selected.length, 1)
  })
})

