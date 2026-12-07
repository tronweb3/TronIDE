/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const scannerPath = require.resolve('../../../libs/remix-code-reader/src/services/credential-content.js')
const scanner = { exports: {} }
// Actual module bytes, including the same in-memory mutation seam as the other privacy suites.
// eslint-disable-next-line no-new-func
new Function('exports', 'require', require('typescript').transpileModule(require('node:fs').readFileSync(scannerPath, 'utf8'), { compilerOptions: { module: 1, target: 7, esModuleInterop: true } }).outputText)(scanner.exports, require('node:module').createRequire(scannerPath))
const state = (content, sourcePath) => scanner.exports.hasCredentialLiteral(content, { sourcePath }) ? 'block' : scanner.exports.hasAmbiguousCredentialExpression(content, { sourcePath }) ? 'review' : 'allow'
const wrappers = [['README.md', s => '```js\n' + s + '\n```'], ['notes.md', s => '`' + s + '`'], ['gen.js', s => 'const source = `\n' + s + '\n`;'], ['gen.py', s => 'source = """\n' + s + '\n"""']]
for (const [path, wrap] of wrappers) {
  test('QA197220 consent: non-sentinel numeric credentials are never silent in ' + path, () => {
    for (const value of ['999', '1000', '1001', '12345', '123456', '1234567', '730519', '481726', '593817', '0xc0ffee', '0xabcde', '0xabcdef', '0xabcdef0', '12345e6', '-730519']) {
      assert.notEqual(state(wrap('PASSWORD=' + value), path), 'allow', value)
    }
    for (const value of ['0', '-1', '0x0']) assert.equal(state(wrap('PASSWORD=' + value), path), 'allow', value)
  })
  test('QA197220 consent: prefix and conditional ambiguity requires review in ' + path, () => {
    for (const identifier of ['x', 'config', 'QaSyntheticMarker']) {
      for (const prefix of ['new ', 'typeof ', 'delete ', 'yield ', 'not ', '*']) assert.equal(state(wrap('password = ' + prefix + identifier), path), 'review', prefix + identifier)
      assert.equal(state(wrap('password = ' + identifier + ' if condition'), path), 'review')
    }
    assert.equal(state(wrap('password = a if b else c'), path), 'allow')
    for (const gap of ['', ' ', '\t']) assert.equal(state(wrap('password = new Uint8Array' + gap + '(32)'), path), 'allow')
  })
  test('QA197220 consent: literal-bearing functions never silently pass in ' + path, () => {
    for (const value of ['() => { return "qa-synthetic-return" }', '() => ("qa-synthetic-return")', 'x => `qa-synthetic-return`', 'lambda: f"qa-synthetic-return"', '() => {\n return "qa-synthetic-return"\n}', '() => (\n "qa-synthetic-return"\n)']) assert.notEqual(state(wrap('password = ' + value), path), 'allow', value)
    for (const value of ['() => vault.get()', 'lambda: vault()']) assert.equal(state(wrap('password = ' + value), path), 'allow', value)
    for (const value of ['"qa-synthetic-literal"', '() => "qa-synthetic-literal"', 'config.value || "qa-synthetic-fallback"']) assert.equal(state(wrap('password = ' + value), path), 'block', value)
  })
  test('QA197220 consent: conventional same-name parameter remains source in ' + path, () => {
    for (const name of ['password', 'secret', 'apiKey']) {
      for (const suffix of ['', ';']) assert.equal(state(wrap(name + ' = _' + name + suffix), path), 'allow')
      assert.equal(state(wrap(name + ' = unrelated;'), path), 'review')
    }
  })
}
for (const indent of [3, 4, 5]) {
  test('QA197220 Markdown code indentation boundary ' + indent, () => {
    for (const value of ['None', 'False', 'null', 'false']) {
      const text = 'Example:\n\n' + ' '.repeat(indent) + 'password = ' + value
      assert.equal(state(text, 'docs/indent.md'), indent < 4 ? 'block' : 'allow')
    }
    assert.equal(state('Example:\n\n' + ' '.repeat(indent) + 'password = "qa-synthetic-secret"', 'docs/indent.md'), 'block')
  })
}
for (const indent of [0, 1, 2]) {
  test('QA197220 RST literal indentation boundary ' + indent, () => {
    const head = 'Example::\n\n' + ' '.repeat(indent)
    assert.equal(state(head + 'password = None', 'docs/setup.rst'), indent ? 'allow' : 'block')
    assert.equal(state(head + 'password = "qa-synthetic-secret"', 'docs/setup.rst'), 'block')
  })
}
test('QA197220 indented code never grants the following prose an exemption', () => {
  for (const [path, head] of [['docs/indent.md', 'Example:'], ['docs/setup.rst', 'Example::']]) {
    assert.equal(state(head + '\n\n    password = None\n\nPASSWORD=730519', path), 'block')
  }
})
test('QA250 Kotlin scripts are source, embedded data and actual env files remain reviewed/protected', () => {
  assert.equal(state('val apiKey = project.apiKey', 'build.gradle.kts'), 'allow')
  assert.equal(state('`API_KEY=project.apiKey`', 'build.gradle.kts'), 'review')
  for (const path of ['.env', '.env.kts', 'settings.env.example']) assert.equal(state('PASSWORD=730519', path), 'block')
})

test('QA250 Kotlin source filenames and content classification agree at actual AI and export boundaries', () => {
  const { assertPublicAIFile } = require('../../../libs/remix-code-reader/src/services/aiFilePrivacy.js')
  const { createWorkspaceBundle } = require('../../../libs/remix-code-reader/src/services/tron-workspace-bundle.js')
  for (const path of ['build.gradle.kts', 'secret.kts', 'wallet.kts']) {
    const content = 'val apiKey = project.apiKey'
    assert.equal(assertPublicAIFile(path, content), false)
    assert.equal(createWorkspaceBundle({ files: { [path]: content } }).files[path], content)
    assert.throws(() => assertPublicAIFile(path, 'val apiKey="qa-synthetic-key"'), /Credential and wallet/)
  }
  for (const path of ['.env.kts', 'credentials.json', 'secret.key']) assert.throws(() => assertPublicAIFile(path, 'public'), /Credential and wallet/)
})

test('QA197220 every credential head is checked after other assignments on the same line', () => {
  for (const [path, wrap] of wrappers) {
    for (const tail of ['PASSWORD=730519', 'PASSWORD=typeof QaSynthetic', 'password=() => { return "qa-synthetic" }']) assert.notEqual(state(wrap('ordinary=0; ' + tail), path), 'allow', path + tail)
  }
})
test('QA197220 repeated safe assignment heads remain bounded and cannot hide a sensitive tail', () => {
  const { spawnSync } = require('node:child_process')
  const code = `const assert=require('node:assert/strict');const {hasAmbiguousCredentialExpression:review}=require(${JSON.stringify(scannerPath)});const prefix='password=0;ordinary=0;'.repeat(12000);assert.equal(review(prefix,{sourcePath:'notes.md'}),false);assert.equal(review(prefix+'PASSWORD=730519',{sourcePath:'notes.md'}),true)`
  const result = spawnSync(process.execPath, ['-e', code], { timeout: 3000, encoding: 'utf8' })
  assert.equal(result.error?.code, undefined)
  assert.equal(result.status, 0, result.stderr)
})

test('QA197220 consent keeps credential ownership across RHS whitespace in every code container', () => {
  for (const [path, wrap] of wrappers) {
    for (const whitespace of [' ', '\t', '\n', '\r\n', '\n\n    ']) {
      for (const value of ['730519', '0xc0ffee', 'typeof config', 'new marker', '*pointer', 'lambda: f"qa-synthetic"']) {
        assert.notEqual(state(wrap('PASSWORD=' + whitespace + value), path), 'allow', path + JSON.stringify(whitespace) + value)
      }
    }
  }
})

test('QA197220 consent: a nested parameter default cannot erase the credential function owner', () => {
  for (const [path, wrap] of wrappers) {
    for (const value of ['(x = "qa-synthetic-default") => vault(x)', '(first, x = "qa-synthetic-default") => vault(x)', '({ value: item }, x = "qa-synthetic-default") => x', '(x: string, y = "qa-synthetic-default") => y', '(x = "qa-synthetic-default") => x', '(\n x = "qa-synthetic-default"\n) => vault(x)']) {
      assert.notEqual(state(wrap('password = ' + value), path), 'allow', path + value)
    }
    for (const value of ['(x) => vault(x)', '(x: string) => vault(x)', '() => vault.get()', '(config.value)', '({ value: config.value })']) assert.equal(state(wrap('password = ' + value), path), 'allow', value)
  }
})

test('QA197220 nested assignment bookkeeping is bounded and does not absorb a later statement', () => {
  const { spawnSync } = require('node:child_process')
  const code = `const assert=require('node:assert/strict');const {hasAmbiguousCredentialExpression:review}=require(${JSON.stringify(scannerPath)});const prefix='password=({value:config.value});'.repeat(12000);assert.equal(review(prefix,{sourcePath:'notes.md'}),false);assert.equal(review(prefix+'password=({value:item},x="qa-synthetic-default")=>x',{sourcePath:'notes.md'}),true)`
  const result = spawnSync(process.execPath, ['-e', code], { timeout: 3000, encoding: 'utf8' })
  assert.equal(result.error?.code, undefined)
  assert.equal(result.status, 0, result.stderr)
})
