/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
/* eslint-disable no-template-curly-in-string */
const test = require('node:test')
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const { load } = require('./fixtures/qa-credential-modules.cjs')
const { assertPublicAIFile } = load('libs/remix-code-reader/src/services/aiFilePrivacy.js')
const { exportWorkspaceSource } = load('apps/remix-ide/src/app/files/workspace-source-export.js')
const secret = 'QaUrlNov10Literal'
const reviewURLs = [
  ...['postgres', 'postgresql', 'mysql', 'mongodb', 'mongodb+srv', 'redis', 'ssh', 'https', 'wss', 'ftp'].map(s => `${s}://user:${secret}@host.example/db`),
  ...['client_secret', 'auth_token', 'api_token', 'pwd', 'key', 'CLIENT_SECRET', '%61uth_token'].map(n => `https://host.example/?${n}=${secret}`),
  'https://h:${PORT}/v1?apikey=' + secret,
  'https://${HOST}:${PORT}/v1?apikey=' + secret,
  'https://h:invalid/?token=' + secret,
  'https://' + secret + ':@h/',
  'https://h/?token=$API_KEY-' + secret,
  'https://h/?token=${{ secrets.TOKEN }}-' + secret,
  'https://h/?token={API_KEY}-' + secret,
  'https://h/?token=%s-' + secret
]
const publicURLs = [
  'https://h/?apikey=$API_KEY', 'https://h/?token=${{ secrets.TOKEN }}',
  'https://x-access-token:$GH_TOKEN@github.com/org/repo',
  'https://h/?apikey={API_KEY}', 'https://h/?apikey=%s',
  'https://h/?apikey=%24API_KEY', 'https://h:${PORT}/v1?mode=public',
  'postgres://user:${PASSWORD}@host/db', 'ssh://user:$PASSWORD@host',
  'https://h/?client_secret=', 'https://h/?key=YOUR_API_KEY'
]
for (const [expected, urls] of [[true, reviewURLs], [false, publicURLs]]) {
  for (const url of urls) {
    test('QA197 Nov10 ' + (expected ? 'review ' : 'allow ') + url, async () => {
      for (const [path, content] of [['README.md', '[endpoint](' + url + ')'], ['config.js', 'const endpoint=' + JSON.stringify(url)]]) {
        assert.equal(assertPublicAIFile(path, content), expected, path)
        const result = await exportWorkspaceSource.call({
          _workspaceBundleName: () => 'qa-url',
          _captureWorkspaceMutationContext: () => ({ workspace: 'qa-url', generation: 1 }),
          _collectWorkspaceBundleFiles: async () => ({ files: { [path]: content }, skipped: [] }),
          openedFiles: {},
          currentFile: () => path
        })
        assert.equal(result.files[path], content)
        assert.equal(result.safetyWarnings.length, expected ? 1 : 0)
        if (expected) assert.equal(result.safetyWarnings[0].path, path)
      }
    })
  }
}
for (const length of [131071, 131072, 131073]) {
  test('QA197 Nov10 URL parentheses linear at ' + length, () => {
    const privacy = require.resolve('../../../libs/remix-code-reader/src/services/aiFilePrivacy.js')
    const code = `const { assertPublicAIFile: check } = require(${JSON.stringify(privacy)}); const assert=require('node:assert/strict'); const text='[doc](https://h/)' + ')'.repeat(${length}) + 'X'; assert.equal(check('README.md',text),false); assert.equal(check('README.md',text+' https://h/?token=QaTail2026'),true)`
    const result = spawnSync(process.execPath, ['-e', code], { timeout: 3000, encoding: 'utf8' })
    assert.equal(result.error?.code, undefined, 'original 3s budget')
    assert.equal(result.status, 0, result.stderr)
  })
}
