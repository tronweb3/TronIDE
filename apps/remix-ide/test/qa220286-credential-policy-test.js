/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
/* eslint-disable no-template-curly-in-string */
const test = require('node:test')
const assert = require('node:assert/strict')
const { load } = require('./fixtures/qa-credential-modules.cjs')
const { hasCredentialLiteral, hasAmbiguousCredentialExpression } = load('libs/remix-code-reader/src/services/credential-content.js')
const { assertPublicAIFile } = load('libs/remix-code-reader/src/services/aiFilePrivacy.js')
const { exportWorkspaceSource } = load('apps/remix-ide/src/app/files/workspace-source-export.js')

// QA220 comment 88676 and QA286 comment 88677 distinguish three outcomes.
// In particular, "not allow" is insufficient: review must not become exclusion,
// and an excluded literal must not become something the user can approve.
const marker = 'QaPolicyLiteral2026'
const publicPath = 'contracts/Public.sol'
const publicSource = 'pragma solidity ^0.8.20; contract Public {}\n'
const containers = [
  ['run.sh', source => source],
  ['README.md', source => '```bash\n' + source + '\n```'],
  ['workflow.yml', source => 'steps:\n  - run: ' + source],
  ['package.json', source => JSON.stringify({ scripts: { deploy: source } })],
  ['Dockerfile', source => 'FROM node\nRUN ' + source]
]
const commandCases = [
  ['220 docker env', `docker run -e PASSWORD=${marker} img`, 'review'],
  ['220 quoted docker env', `docker run -e "PASSWORD=${marker}" img`, 'review'],
  ['220 build argument', `docker build --build-arg API_KEY=${marker} .`, 'review'],
  ['220 make argument', `make deploy PASSWORD=${marker}`, 'review'],
  ['220 helm option', `helm install x ./chart --set password=${marker}`, 'review'],
  ['220 curl key username', `curl -u sk_live_${marker}: https://example.invalid`, 'review'],
  ['220 curl long user option', `curl --user=${marker}: https://example.invalid`, 'review'],
  ['220 token output', `TOKEN=$(echo ${marker}) ./x`, 'review'],
  ['220 service token output', `GITHUB_TOKEN=$(echo ${marker})`, 'review'],
  ['220 service printf output', `export NPM_TOKEN="$(printf ${marker})"`, 'review'],
  ['220 docker reference', 'docker run -e API_KEY="$API_KEY" img', 'allow'],
  ['220 make reference', 'make deploy PASSWORD=$PASSWORD', 'allow'],
  ['220 curl reference', 'curl -u "$STRIPE_KEY:" https://example.invalid', 'allow'],
  ['220 curl plain username', 'curl -u deploy: https://example.invalid', 'allow'],
  ['220 external token command', 'GITHUB_TOKEN=$(gh auth token)', 'allow']
]
const shellCases = [
  ['286 attached group', `PASSWORD=(${marker})`, 'block'],
  ['286 attached quoted array', `API_KEY=("${marker}")`, 'block'],
  ['286 attached brace', `PRIVATE_KEY={${marker}}`, 'block'],
  ['286 attached here-string', `PASSWORD=<<<${marker}`, 'block'],
  ['286 spaced double quote', `PASSWORD= "${marker}"`, 'block'],
  ['286 spaced single quote', `PASSWORD= '${marker}'`, 'block'],
  ['286 spaced command', `PASSWORD= $(echo ${marker})`, 'review'],
  // Preserve the existing privateFiles backtick case in qa197220286-nov11.spec;
  // QA's explicit review example is $(echo ...), not every command spelling.
  ['286 spaced backtick command', `PASSWORD= \`echo ${marker}\``, 'block'],
  ['286 empty word', 'PASSWORD= npm start', 'allow'],
  ['286 empty double quotes', 'PASSWORD="" npm start', 'allow'],
  ['286 empty single quotes', "PASSWORD='' npm start", 'allow'],
  ['286 spaced reference', 'PASSWORD= "$PW" ./x', 'allow']
]

function classify (content, sourcePath) {
  if (hasCredentialLiteral(content, { sourcePath, includeBareHex: false })) return 'block'
  return hasAmbiguousCredentialExpression(content, { sourcePath }) ? 'review' : 'allow'
}

async function assertConsumerPolicy (path, content, expected, savedContent) {
  if (expected === 'block') assert.throws(() => assertPublicAIFile(path, content), /Credential and wallet/)
  else {
    let needsReview
    assert.doesNotThrow(() => { needsReview = assertPublicAIFile(path, content) }, 'public and reviewable files are not hard-blocked')
    assert.equal(needsReview, expected === 'review', 'AI distinguishes review from silent disclosure')
  }

  const files = { [publicPath]: publicSource, [path]: savedContent === undefined ? content : savedContent }
  const host = {
    _workspaceBundleName: () => 'qa220286-policy',
    _captureWorkspaceMutationContext: () => ({ workspace: 'qa220286-policy', generation: 1 }),
    _collectWorkspaceBundleFiles: async () => ({ files: { ...files }, skipped: [] }),
    openedFiles: savedContent === undefined ? {} : { [path]: {} },
    editor: { get: file => { assert.equal(file, path); return content } },
    currentFile: () => path
  }
  let result
  await assert.doesNotReject(async () => { result = await exportWorkspaceSource.call(host) }, 'exclude only the blocked file instead of aborting the public-source backup')
  assert.deepEqual({ ...result.files }, expected === 'block' ? { [publicPath]: publicSource } : { [publicPath]: publicSource, [path]: content }, 'export preserves exact final bytes or excludes only the blocked file')
  assert.deepEqual(result.warnings.map(item => item.path), expected === 'block' ? [path] : [], 'only hard blocks are excluded')
  assert.deepEqual(result.safetyWarnings.map(item => item.path), expected === 'review' ? [path] : [], 'only review candidates need confirmation')
  assert.equal(result.summary.skippedCount, expected === 'block' ? 1 : 0)
  assert.ok(!JSON.stringify([...result.warnings, ...result.safetyWarnings]).includes(marker), 'warnings identify paths, not credential bytes')
}

for (const [path, wrap] of containers) {
  for (const [name, source, expected] of commandCases) {
    test(`QA${name}: ${path} is exactly ${expected}`, async () => {
      const content = wrap(source)
      assert.equal(classify(content, path), expected, 'classification is an exact three-state contract')
      await assertConsumerPolicy(path, content, expected)
    })
  }
}

for (const [name, content, expected] of shellCases) {
  test(`QA${name}: shell is exactly ${expected}`, async () => {
    assert.equal(classify(content, 'run.sh'), expected)
    await assertConsumerPolicy('run.sh', content, expected)
  })
}

const bufferStates = [
  ['allow', 'PASSWORD= npm start'],
  ['review', `PASSWORD= $(echo ${marker})`],
  ['block', `PASSWORD= "${marker}"`]
]
for (const [savedState, saved] of bufferStates) {
  for (const [finalState, content] of bufferStates) {
    test(`QA220286 final editor bytes replace saved ${savedState} with ${finalState}`, async () => {
      await assertConsumerPolicy('run.sh', content, finalState, saved)
    })
  }
}
