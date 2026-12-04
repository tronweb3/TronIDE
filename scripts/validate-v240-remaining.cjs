#!/usr/bin/env node
/*
 * Copyright 2026 [TronIDE]
 * Licensed under the Apache License, Version 2.0.
 */

'use strict'

// D16's deterministic gate.  Every command below is local-only: no wallet,
// signing key, cloud model, FullNode, or shared service is contacted.  Live
// node/model/browser checks remain separately labelled as external conditions
// in the v2.4.0 acceptance record.
const fs = require('fs')
const path = require('path')
const { spawnSync } = require('child_process')

const root = path.resolve(__dirname, '..')
const requiredFiles = [
  'apps/remix-ide/src/app/lib/tron-resource-accounting.js',
  'apps/remix-ide/src/app/lib/tron-transaction-history.js',
  'libs/remix-code-reader/src/services/ai-mcp-connection-manager.js',
  'libs/remix-code-reader/src/services/ai-streaming-tools.js',
  'libs/remix-code-reader/src/services/tronbox-task-runner.js',
  'libs/remix-code-reader/src/services/tron-fullnode-endpoint.js',
  'libs/remix-code-reader/src/services/tron-encrypted-sync.js',
  'libs/remix-code-reader/src/services/tron-project-bundle.js',
  'libs/remix-code-reader/src/services/zk-groth16-teaching-kit.js',
  'libs/remix-code-reader/src/services/zk-teaching-kit.js',
  'libs/remix-code-reader/src/services/tron-protocol-diff.js',
  'libs/remix-code-reader/src/services/tronbox-helper-channel.js',
  'libs/remix-code-reader/src/services/agentWorkspaceProtocol.js',
  'libs/remix-code-reader/src/services/agentWorkspaceStorage.js',
  'apps/remix-ide/src/app/udapp/run-tab.js',
  'apps/remix-ide/src/app/udapp/tronbox-fullnode-integration.js'
]

const checks = [
  { id: 'resource-accounting', command: process.execPath, args: ['apps/remix-ide/test/tron-resource-accounting-test.js'] },
  { id: 'ai-local-provider', command: process.execPath, args: ['apps/remix-ide/test/ai-local-provider-test.js'] },
  { id: 'ai-task-runtime', command: process.execPath, args: ['apps/remix-ide/test/ai-task-runtime-test.js'] },
  { id: 'agent-workspace', command: process.execPath, args: ['--test', 'libs/remix-code-reader/test-agent-workspace-test.js'] },
  { id: 'ai-tron-knowledge', command: process.execPath, args: ['apps/remix-ide/test/ai-tron-knowledge-test.js'] },
  { id: 'ai-transaction-intelligence', command: process.execPath, args: ['apps/remix-ide/test/ai-transaction-intelligence-test.js'] },
  { id: 'tron-verification-history', command: path.join(root, 'node_modules/.bin/mocha'), args: ['apps/remix-ide/test/tron-verification-history-test.js', '--reporter', 'dot'] },
  { id: 'tron-transaction-history', command: path.join(root, 'node_modules/.bin/mocha'), args: ['apps/remix-ide/test/tron-transaction-history-test.js', '--reporter', 'dot'] },
  { id: 'mcp-protocol', command: process.execPath, args: ['--test', 'libs/remix-code-reader/test-ai-mcp-connection-manager-test.js'] },
  { id: 'streaming-tools', command: process.execPath, args: ['--test', 'libs/remix-code-reader/test-ai-streaming-tools-test.js'] },
  { id: 'tronbox-runner', command: process.execPath, args: ['--test', 'libs/remix-code-reader/test-tronbox-task-runner-test.js'] },
  { id: 'tronbox-fullnode-ui', command: process.execPath, args: ['apps/remix-ide/test/tronbox-fullnode-ui-test.js'] },
  { id: 'encrypted-sync', command: process.execPath, args: ['--test', 'libs/remix-code-reader/test-tron-encrypted-sync-test.js'] },
  { id: 'encrypted-sync-transport', command: process.execPath, args: ['--test', 'libs/remix-code-reader/test-tron-encrypted-sync-transport-test.js'] },
  { id: 'workspace-operation-journal', command: process.execPath, args: ['--test', 'apps/remix-ide/test/workspace-operation-journal-test.js'] },
  { id: 'project-bundle-ui', command: process.execPath, args: ['--test', 'apps/remix-ide/test/project-bundle-ui-test.js'] },
  { id: 'project-bundle', command: path.join(root, 'node_modules/.bin/mocha'), args: ['libs/remix-code-reader/test-tron-project-bundle-test.js', '--reporter', 'dot'] },
  { id: 'project-bundle-integrity', command: process.execPath, args: ['--test', 'apps/remix-ide/test/workspace-bundle-integrity-test.js'] },
  { id: 'tronbox-helper-channel', command: path.join(root, 'node_modules/.bin/mocha'), args: ['libs/remix-code-reader/test-tronbox-helper-channel-test.js', '--reporter', 'dot'] },
  { id: 'tronbox-helper-server', command: process.execPath, args: ['libs/remixd/test-tronbox-helper-server.cjs'] },
  { id: 'tronbox-process-executor', command: process.execPath, args: ['libs/remixd/test-tronbox-process-executor.cjs'] },
  { id: 'tronbox-helper-process-integration', command: process.execPath, args: ['--test', 'libs/remix-code-reader/test-tronbox-helper-process-integration-test.js'] },
  { id: 'zk-groth16-teaching', command: process.execPath, args: ['--test', 'libs/remix-code-reader/test-zk-groth16-teaching-kit-test.js'] },
  { id: 'zk-teaching', command: process.execPath, args: ['--test', 'libs/remix-code-reader/test-zk-teaching-kit-test.js'] },
  { id: 'protocol-diff', command: process.execPath, args: ['--test', 'libs/remix-code-reader/test-tron-protocol-diff-test.js'] },
  { id: 'protocol-matrix', command: process.execPath, args: ['--test', 'libs/remix-code-reader/test-tron-protocol-matrix-test.js'] },
  { id: 'conditional-capabilities', command: process.execPath, args: ['--test', 'libs/remix-code-reader/test-tronide-conditional-capabilities.js'] },
  { id: 'dapp-delivery', command: path.join(root, 'node_modules/.bin/mocha'), args: ['libs/remix-code-reader/test-tron-dapp-workbench-test.js', '--reporter', 'dot'] },
  { id: 'frontend-integrity', command: 'pnpm', args: ['test:frontend-integrity'] },
  { id: 'tronbox-handoff', command: 'pnpm', args: ['test:tronbox-handoff'] }
]

const run = ({ id, command, args }) => {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', env: { ...process.env } })
  if (result.error) throw new Error(`${id}: ${result.error.message}`)
  if (result.status !== 0) throw new Error(`${id}: exited with status ${result.status}`)
  return { id, status: 'passed' }
}

const startedAt = Date.now()
try {
  const missing = requiredFiles.filter((file) => !fs.existsSync(path.join(root, file)))
  if (missing.length) throw new Error(`required implementation files are missing: ${missing.join(', ')}`)
  const results = checks.map(run)
  console.log(JSON.stringify({
    ok: true,
    schemaVersion: 1,
    scope: 'D05-D16 local deterministic gate',
    checks: results,
    externalChecks: ['identified java-tron node diff', 'live Ollama inference', 'cloud sync identity/storage', 'wallet signature or chain write', 'browser/Playwright deployment smoke'],
    durationMs: Date.now() - startedAt
  }, null, 2))
} catch (error) {
  console.error(`[v240-remaining] FAIL: ${error.stack || error}`)
  process.exitCode = 1
}
