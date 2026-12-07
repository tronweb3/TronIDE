/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
// Literal interpolation syntax is fixture data, not test interpolation.
/* eslint-disable no-template-curly-in-string */
const test = require('node:test')
const assert = require('node:assert/strict')
const { load } = require('./fixtures/qa-credential-modules.cjs')
const { assertPublicAIFile } = load('libs/remix-code-reader/src/services/aiFilePrivacy.js')
const { exportWorkspaceSource } = load('apps/remix-ide/src/app/files/workspace-source-export.js')
const marker = 'QaUrlLiteral2026'
for (const url of [
  ...['apikey', 'api_key', 'token', 'access_token', 'password', 'TRON-PRO-API-KEY', 'API_KEY', '%61pi%5fkey'].map(key => 'https://nile.trongrid.io?ordinary=1&' + key + '=' + marker),
  'https://user:' + marker + '@node.example/rpc', 'https://' + marker + '@node.example/rpc'
]) {
  for (const [path, wrap] of [
    ['tronbox-config.js', url => "module.exports={networks:{nile:{privateKey:process.env.PRIVATE_KEY,fullHost:'" + url + "'}}}"],
    ['README.md', url => '[RPC](' + url + ')']
  ]) {
    test('QA197 Nov05 URL credential requires named-file review: ' + path + ' ' + url, async () => {
      const content = wrap(url)
      assert.equal(assertPublicAIFile(path, content), true)
      const files = { [path]: content, 'Public.sol': 'contract Public {}' }
      const result = await exportWorkspaceSource.call({
        _workspaceBundleName: () => 'qa-url',
        _captureWorkspaceMutationContext: () => ({ workspace: 'qa-url', generation: 1 }),
        _collectWorkspaceBundleFiles: async () => ({ files, skipped: [] }),
        openedFiles: {},
        currentFile: () => 'Public.sol'
      })
      assert.equal(result.files[path], content, 'review keeps exact source bytes, never silently rewrites a URL')
      assert.deepEqual(result.safetyWarnings, [{ path, reason: 'Ambiguous credential-like expression: review this file before sharing.' }])
    })
  }
}
for (const url of ['https://nile.trongrid.io', 'https://node.example/?page=1&mode=public', 'https://node.example/?token=', 'https://node.example/?api_key=YOUR_API_KEY', 'https://node.example/?apikey=${API_KEY}', 'https://node.example/?api_key=%24%7BAPI_KEY%7D']) {
  test('QA197 Nov05 public URL does not require consent: ' + url, () => {
    assert.equal(assertPublicAIFile('tronbox-config.js', "module.exports={fullHost:'" + url + "'}"), false)
  })
}

test('QA197 Nov05 URL scanning preserves Markdown delimiters and decoded literal queries', () => {
  for (const url of ['https://node.example/?token=', 'https://node.example/?api_key=${API_KEY}', 'https://node.example/?apikey=YOUR_API_KEY']) assert.equal(assertPublicAIFile('README.md', '[RPC](' + url + ')'), false)
  for (const url of ['https:\\/\\/node.example\\/?token=QaEscaped2026', 'https://node.example/?api\\u005fkey=QaEscaped2026', 'https://node.example/?token=${TOKEN}-QaLiteralSuffix2026']) assert.equal(assertPublicAIFile('config.js', 'const endpoint="' + url + '";'), true)
})
