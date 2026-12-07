import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkspaceBundle } from '../../../libs/remix-code-reader/src/services/tron-workspace-bundle.js';
import { bundleToProject, projectToBundle } from '../cloud-sync/workspace-adapter.mjs';
import { newProjectKey, encryptProject, decryptProject } from '../cloud-sync/protocol.mjs';
test('real TronIDE bundle, compiler metadata and content hashes survive encrypted round trip', async () => {
  const bundle = createWorkspaceBundle({ workspaceName: 'cloud-research', files: { 'contracts/Hello.sol': '// 中文\npragma solidity ^0.8.20; contract Hello {}' }, metadata: { compiler: { version: '0.8.20', language: 'Solidity', optimize: true, runs: 200 }, network: { id: 'nile' } } });
  const key = await newProjectKey(), context = { owner: 'alice', workspace: 'project-one', revision: 1 };
  const encrypted = await encryptProject(bundleToProject(bundle), key, context);
  const decoded = projectToBundle(await decryptProject(encrypted, key, context));
  assert.deepEqual(decoded, bundle);
  const corrupt = structuredClone(bundle); corrupt.files['contracts/Hello.sol'] += '// corrupted';
  assert.throws(() => bundleToProject(corrupt), /INVALID_WORKSPACE_BUNDLE/);
});
test('cloud bridge strips unknown metadata and credential-bearing endpoint extensions', () => {
  const bundle = structuredClone(createWorkspaceBundle({ workspaceName: 'clean', files: { 'a.sol': '// demo' } }));
  bundle.sessionPayload = 'synthetic-secret-value';
  bundle.manifest.metadata = { extension: 'synthetic-secret-value', network: { id: 'nile', endpoint: 'https://example.com/?token=synthetic-secret-value' } };
  const project = bundleToProject(bundle);
  assert.equal(JSON.stringify(project).includes('synthetic-secret-value'), false);
  assert.deepEqual(projectToBundle(project).manifest.metadata, { network: { id: 'nile' } });
});
test('cloud bridge enforces its file limit on the inner bundle, not only its wrapper', () => {
  const files = Object.fromEntries(Array.from({ length: 201 }, (_, i) => [`a${i}.sol`, '// demo']));
  const bundle = createWorkspaceBundle({ workspaceName: 'large', files });
  assert.throws(() => bundleToProject(bundle), /TOO_MANY_CLOUD_FILES/);
});
