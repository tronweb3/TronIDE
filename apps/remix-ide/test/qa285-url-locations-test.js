/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
/* eslint-disable no-template-curly-in-string */
const test = require('node:test')
const assert = require('node:assert/strict')
const { load } = require('./fixtures/qa-credential-modules.cjs')
const { assertPublicAIFile } = load('libs/remix-code-reader/src/services/aiFilePrivacy.js')
const { exportWorkspaceSource } = load('apps/remix-ide/src/app/files/workspace-source-export.js')
const literals = [
  'https://h.example/cb#access_token=QaFragLive2026',
  'https://h.example/cb#?token=QaFragLive2026',
  'https://h.example/cb#/callback?token=QaFragLive2026',
  'https://h.example/?a=1&amp;token=QaAmpLive2026',
  'https://h.example/?a=1&#38;token=QaAmpLive2026',
  'https://h.example/?a=1&#x26;token=QaAmpLive2026',
  'https://h.example/;apikey=QaMatrixLive2026',
  'https://mainnet.infura.io/v3/11223344556677889900aabbccddeeff',
  'https://eth-mainnet.g.alchemy.com/v2/QaAlchemyLive2026',
  'https://qa-endpoint.quiknode.pro/QaQuicknodeLive2026/',
  'https://api.telegram.org/bot123456:QaTelegramLive2026/sendMessage',
  'https://hooks.slack.com/services/T123/B456/QaSlackLive2026'
]
const publicURLs = [
  'https://h.example/#readme', 'https://h.example/#/token20/TExample',
  'https://h.example/cb#access_token=${TOKEN}', 'https://h.example/cb#access_token=',
  'https://mainnet.infura.io/v3/', 'https://mainnet.infura.io/v3/{API_KEY}',
  'https://eth-mainnet.g.alchemy.com/v2/', 'https://eth-mainnet.g.alchemy.com/v2/$API_KEY',
  'https://qa-endpoint.quiknode.pro/', 'https://api.telegram.org/',
  'https://hooks.slack.com/services/', 'https://hooks.slack.com/services/T123/B456/${TOKEN}',
  'https://mainnet.infura.io.example.org/v3/public', 'https://notalchemy.com/v2/public',
  'https://h.example/v3/public', 'https://h.example/?a=1&amp;page=2',
  'https://h.example/;apikey=${API_KEY}', 'https://h.example/;version=2'
]
for (const [expected, urls] of [[true, literals], [false, publicURLs]]) {
  for (const url of urls) {
    test('QA285 ' + (expected ? 'review ' : 'allow ') + url, async () => {
      const path = 'README.md'; const content = '<a href="' + url + '">RPC</a>'
      assert.equal(assertPublicAIFile(path, content), expected)
      const result = await exportWorkspaceSource.call({
        _workspaceBundleName: () => 'qa-url',
        _captureWorkspaceMutationContext: () => ({ workspace: 'qa-url', generation: 1 }),
        _collectWorkspaceBundleFiles: async () => ({ files: { [path]: content }, skipped: [] }),
        openedFiles: {},
        currentFile: () => path
      })
      assert.equal(result.files[path], content)
      assert.equal(result.safetyWarnings.length, expected ? 1 : 0)
    })
  }
}
// Metamorphic case/escaping invariants: public wrappers and URL representation
// must not remove a required consent decision; values are synthetic throughout.
for (const location of ['?token=', '#access_token=', '/;apikey=']) {
  test('QA285 encoding invariant ' + location, () => {
    for (let n = 1; n <= 24; n++) {
      const value = 'QaGenerated' + n + '_X'.repeat(n)
      for (const encoded of [value, [...value].map(c => '%' + c.charCodeAt(0).toString(16)).join('')]) {
        const url = 'https://h.example' + location + encoded
        for (const text of [url, JSON.stringify(url), '[RPC](' + url + ')']) assert.equal(assertPublicAIFile('README.md', text), true)
      }
    }
  })
}

for (const content of literals) {
  test('QA285 actual DApp warning ' + content, () => {
    const { buildDappProject, validateDappProject } = require('../../../libs/remix-code-reader/src/services/tron-dapp-workbench.js')
    const project = buildDappProject({ address: 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb', network: 'nile', contractName: 'Public', abi: [{ type: 'function', name: 'value', stateMutability: 'view', inputs: [], outputs: [] }] })
    project.files['README.md'] = content
    const result = validateDappProject(project.files)
    assert.equal(result.ok, true, 'ambiguous source stays exportable with review')
    assert.ok(result.warnings.some(warning => warning.includes('README.md') && /credential|review/i.test(warning)))
  })
}
