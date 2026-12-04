/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { load } = require('./fixtures/qa-credential-modules.cjs')
const { cases, secret, key } = require('./fixtures/qa287288-cases.cjs')
const { hasCredentialLiteral, hasAmbiguousCredentialExpression } = load('libs/remix-code-reader/src/services/credential-content.js')
const { assertPublicAIFile } = load('libs/remix-code-reader/src/services/aiFilePrivacy.js')
const { exportWorkspaceSource } = load('apps/remix-ide/src/app/files/workspace-source-export.js')
const { isWorkspaceBundlePathAllowed } = require('../../../libs/remix-code-reader/src/services/tron-workspace-bundle.js')
for (const { id, path, content, expected } of cases) {
  test(id, async () => {
    let state
    assert.doesNotThrow(() => {
      state = hasCredentialLiteral(content, { sourcePath: path, includeBareHex: false }) ? 'block'
        : hasAmbiguousCredentialExpression(content, { sourcePath: path }) ? 'review' : 'allow'
    }, 'credential inspection must not abort the file/export operation')
    if (expected === 'protected') assert.notEqual(state, 'allow')
    else assert.equal(state, expected)
    if (state === 'block') assert.throws(() => assertPublicAIFile(path, content), /Credential and wallet/)
    else assert.equal(assertPublicAIFile(path, content), state === 'review')
    // build/ is already omitted by the real collector, independently of credentials.
    // Keep that policy; verify .mk content export with the same file outside build/.
    const exportPath = path.startsWith('build/') ? path.slice('build/'.length) : path
    if (exportPath !== path) assert.equal(isWorkspaceBundlePathAllowed(path), false)
    const result = await exportWorkspaceSource.call({ _workspaceBundleName: () => 'qa287288', _captureWorkspaceMutationContext: () => ({}), _collectWorkspaceBundleFiles: async () => ({ files: { [exportPath]: content, 'public.txt': 'public control' }, skipped: [] }), openedFiles: {}, currentFile: () => exportPath })
    assert.deepEqual({ ...result.files }, state === 'block' ? { 'public.txt': 'public control' } : { [exportPath]: content, 'public.txt': 'public control' })
    assert.deepEqual(result.warnings.map(w => w.path), state === 'block' ? [exportPath] : [])
    assert.deepEqual(result.safetyWarnings.map(w => w.path), state === 'review' ? [exportPath] : [])
    for (const marker of [secret, key]) assert.ok(!JSON.stringify([...result.warnings, ...result.safetyWarnings]).includes(marker))
  })
}
