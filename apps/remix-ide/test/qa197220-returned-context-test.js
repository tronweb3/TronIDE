/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const scannerSource = require('node:fs').readFileSync(require.resolve('../../../libs/remix-code-reader/src/services/credential-content.js'), 'utf8')
const scanner = { exports: {} }
// Actual source boundary permits in-memory mutation checks without changing files.
// eslint-disable-next-line no-new-func
new Function('exports', 'require', require('typescript').transpileModule(scannerSource, { compilerOptions: { module: 1, target: 7, esModuleInterop: true } }).outputText)(scanner.exports, require('node:module').createRequire(require.resolve('../../../libs/remix-code-reader/src/services/credential-content.js')))
const { hasCredentialLiteral: privateContent, hasAmbiguousCredentialExpression: review } = scanner.exports
const privacyPath = require.resolve('../../../libs/remix-code-reader/src/services/aiFilePrivacy.js')
const privacy = { exports: {} }
const privacyRequire = require('node:module').createRequire(privacyPath)
// eslint-disable-next-line no-new-func
new Function('exports', 'require', require('typescript').transpileModule(require('node:fs').readFileSync(privacyPath, 'utf8'), { compilerOptions: { module: 1, target: 7, esModuleInterop: true } }).outputText)(privacy.exports, path => path === './credential-content.js' ? scanner.exports : privacyRequire(path))
const { assertPublicAIFile } = privacy.exports
const { createWorkspaceBundle } = require('../../../libs/remix-code-reader/src/services/tron-workspace-bundle.js')
const wrappers = [
  ['README.md', text => '```source\n' + text + '\n```'],
  ['notes.md', text => '`' + text + '`'],
  ['gen.js', text => 'const source = `\n' + text + '\n`;'],
  ['gen.py', text => 'source = """\n' + text + '\n"""']
]
const sourceForms = ['secret = () => vault.get()', 'secret = {\n  value: config.value\n}', 'secret = typeof x', 'secret = lambda: vault()', 'password = a if b else c', 'password = (char*)malloc(32);', 'password = *p;', 'password = new char[32];', 'password = process.env.PASSWORD!', 'secret = delete x', 'password = <string>x;', 'password = yield take()', 'password = x!']
for (const [path, wrap] of wrappers) {
  test('QA197220 returned context: all 13 ordinary source forms in ' + path, () => {
    for (const source of sourceForms) {
      const content = wrap(source)
      assert.equal(privateContent(content, { sourcePath: path }), false, content)
      assert.doesNotThrow(() => assertPublicAIFile(path, content))
      assert.equal(createWorkspaceBundle({ files: { [path]: content } }).files[path], content)
      for (const tail of ['\npassword="qa-synthetic-explicit"', '\nAPI_KEY = config.token || "qa-synthetic-fallback"']) {
        assert.equal(privateContent(wrap(source + tail), { sourcePath: path }), true)
      }
    }
  })
  test('QA197220 returned context: ambiguous tokens need review in ' + path, () => {
    for (const source of ['API_KEY=qa.marker.literal  # prod', 'API_KEY=config.token ; note', 'PASSWORD=qamarkerHunter2;', 'PASSWORD=!QaMarkerSynthetic', 'PASSWORD=-QaMarkerSynthetic', 'password=token;', 'password=!enabled', 'password=-value', 'password=x!', 'api_key=QaMarker!']) {
      const content = wrap(source)
      assert.equal(privateContent(content, { sourcePath: path }), false, content)
      assert.equal(review(content, { sourcePath: path }), true, content)
      assert.equal(assertPublicAIFile(path, content), true, content)
    }
  })
  test('QA197220 returned context: numeric data is not silently exempt in ' + path, () => {
    for (const source of ['PASSWORD=902610281', 'API_KEY=0x' + 'ab'.repeat(16), 'PASSWORD=1234567', 'PASSWORD=0xabcdef0', 'PASSWORD=12345e67']) assert.equal(privateContent(wrap(source), { sourcePath: path }), true, source)
    for (const value of ['0', '-1', '0x0', '0x1234', '12345', '123456', '0xabcde', '0xabcdef', '12345e6']) assert.equal(privateContent(wrap('password=' + value), { sourcePath: path }), false, value)
  })
}
test('QA197220 returned context: prose has no numeric or unary source exemption', () => {
  for (const path of ['README.md', 'notes.txt']) {
    for (const value of ['0', '-1', '902610281', '0x' + 'ab'.repeat(16), '-QaMarkerSynthetic', '!QaMarkerSynthetic', '- QaMarkerSynthetic', '! QaMarkerSynthetic']) assert.equal(privateContent('PASSWORD=' + value, { sourcePath: path }), true, path + value)
    assert.equal(privateContent('```js\npassword=0\n```\nPASSWORD=902610281', { sourcePath: path }), true)
  }
})
test('QA197220 returned context: source filenames containing env remain source but real env files stay private', () => {
  for (const path of ['src/config.env.ts', 'jest.env.js', 'src/env.ts']) {
    for (const source of ['apiKey: process.env.API_KEY,', 'process.env.API_KEY = process.env.CI_API_KEY || ""']) { assert.equal(privateContent(source, { sourcePath: path }), false); assert.equal(assertPublicAIFile(path, source), false) }
    assert.throws(() => assertPublicAIFile(path, 'apiKey: "qa-synthetic-explicit"'), /Credential and wallet/)
  }
  for (const path of ['.env', '.env.ts', '.env.local', 'src/.env.js', 'settings.env.example', 'config.env.backup', 'deploy.env.txt']) assert.equal(privateContent('password = config.token', { sourcePath: path }), true, path)
})
test('QA250-219 ordinary source members avoid review, embedded containers retain review', () => {
  for (const path of ['source.js', 'source.ts', 'source.py', 'source.sol', 'source.go', 'source.kt']) {
    for (const source of ['privateKey: wallet.privateKey', 'api_key = settings.API_KEY', 'bytes32 secret = p.secret;', 'password = BuildConfig.PASSWORD']) {
      assert.equal(assertPublicAIFile(path, source), false, path + source)
      assert.equal(assertPublicAIFile(path, '`' + source + '`'), true, path + source)
    }
  }
})
test('QA250-222 comment stripping is bounded and retains sensitive tails', () => {
  const { spawnSync } = require('node:child_process')
  const scanner = require.resolve('../../../libs/remix-code-reader/src/services/credential-content.js')
  const code = `const assert=require('node:assert/strict');const {hasCredentialLiteral:check,hasAmbiguousCredentialExpression:review}=require(${JSON.stringify(scanner)});for(const path of ['README.md','config.env.example','gen.js']){const value='password = a'+' '.repeat(640000)+'x';const text=path==='gen.js'?'\x60'+value+'\x60':value;assert.equal(check(text,{sourcePath:path}),true);assert.equal(check(text+'\\npassword="qa-tail"',{sourcePath:path}),true)} assert.equal(review('\x60API_KEY=config.token'+' '.repeat(640000)+'# note\x60',{sourcePath:'gen.js'}),true);`
  const result = spawnSync(process.execPath, ['-e', code], { timeout: 3000, encoding: 'utf8' })
  assert.equal(result.error?.code, undefined)
  assert.equal(result.status, 0, result.stderr)
})

test('QA197220 review: newly accepted syntax cannot hide literal returns or object data', () => {
  for (const [path, wrap] of wrappers) {
    for (const source of ['secret = () => "qa-synthetic-return"', 'secret = lambda: "qa-synthetic-return"', 'secret = {\n password: "qa-synthetic-object"\n}', 'secret = {\n value: config.value\n', 'secret = {\n value: [config.value)\n}']) assert.equal(privateContent(wrap(source), { sourcePath: path }), true, source)
    const quotedMetadata = wrap('secret = {\n value: "qa-synthetic-object"\n}')
    assert.equal(privateContent(quotedMetadata, { sourcePath: path }), false)
    assert.equal(review(quotedMetadata, { sourcePath: path }), true)
    assert.equal(createWorkspaceBundle({ files: { [path]: quotedMetadata } }).files[path], quotedMetadata)
    for (const source of ['secret = {\n value: config.value\n}', 'secret = {\n value: { nested: config.value }\n}', 'secret = {\n}', 'secret = {\n value: config.value\n}\nsecret = {\n value: other.value\n}']) assert.equal(privateContent(wrap(source), { sourcePath: path }), false, source)
  }
})

test('QA197220 review normalization agrees on escaped containers without changing their bytes', () => {
  const content = 'const source = \\`API_KEY=config.token  # comment\\`;'
  assert.equal(privateContent(content, { sourcePath: 'gen.js' }), false)
  assert.equal(assertPublicAIFile('gen.js', content), true)
  assert.equal(createWorkspaceBundle({ files: { 'gen.js': content } }).files['gen.js'], content)
})

test('QA197220 nested public object screening stays bounded and rejects an unclosed or literal-bearing object', () => {
  const { spawnSync } = require('node:child_process')
  const service = require.resolve('../../../libs/remix-code-reader/src/services/credential-content.js')
  const code = `const assert=require('node:assert/strict');const {hasCredentialLiteral:check}=require(${JSON.stringify(service)});for(const depth of [1,29,30,31,10000]){const head='secret = {\\n'+'value: {\\n'.repeat(depth);const tail='}\\n'.repeat(depth+1);const wrap=s=>'\x60'+s+'\x60';assert.equal(check(wrap(head+tail),{sourcePath:'notes.md'}),false);assert.equal(check(wrap(head+tail.slice(2)),{sourcePath:'notes.md'}),true);assert.equal(check(wrap(head+'password:"qa-synthetic-object"\\n'+tail),{sourcePath:'notes.md'}),true);}`
  const result = spawnSync(process.execPath, ['-e', code], { timeout: 3000, encoding: 'utf8' })
  assert.equal(result.error?.code, undefined)
  assert.equal(result.status, 0, result.stderr)
})
