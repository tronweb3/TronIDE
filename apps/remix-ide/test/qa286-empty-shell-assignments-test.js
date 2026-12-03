/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
/* eslint-disable no-template-curly-in-string */
const test = require('node:test')
const assert = require('node:assert/strict')
const { load } = require('./fixtures/qa-credential-modules.cjs')
const { hasCredentialLiteral: literal, hasAmbiguousCredentialExpression: ambiguous } = load('libs/remix-code-reader/src/services/credential-content.js')
const { assertPublicAIFile } = load('libs/remix-code-reader/src/services/aiFilePrivacy.js')
const { exportWorkspaceSource } = load('apps/remix-ide/src/app/files/workspace-source-export.js')
const state = (text, sourcePath) => literal(text, { sourcePath, includeBareHex: false }) ? 'block' : ambiguous(text, { sourcePath }) ? 'review' : 'allow'
const names = ['PASSWORD', 'API_KEY', 'SECRET']
const empties = ['', '""', "''"]
const contexts = [
  ['run.sh', s => s], ['run.bash', s => s], ['run.zsh', s => s],
  ['inline.md', s => '`' + s + '`'], ['fence.md', s => '```sh\n' + s + '\n```'],
  ['workflow.yml', s => 'run: ' + s],
  ['package.json', s => JSON.stringify({ scripts: { start: s } })],
  ['run.js', s => 'execSync(' + JSON.stringify(s) + ')'],
  ['Makefile', s => 'all:\n\t' + s]
]
// The oracle is shell word ownership: only the word after '=' is the value.
// A following command cannot change an empty value into a credential.
for (const [path, wrap] of contexts) {
  for (const empty of empties) {
    test('QA286 empty command-prefix assignment stays public: ' + path + ' ' + JSON.stringify(empty), () => {
      for (const name of names) {
        const content = wrap(name + '=' + empty + ' npm start')
        assert.equal(state(content, path), 'allow', content)
        assert.equal(assertPublicAIFile(path, content), false, content)
      }
    })
  }
}
for (const separator of [' ', '  ', '\t', ' \\\n', ' \\\r\n', '\n', '\r\n', '; ', ' && ']) {
  test('QA286 empty value ends at shell boundary ' + JSON.stringify(separator), () => {
    for (const empty of empties) assert.equal(state('PASSWORD=' + empty + separator + 'npm start', 'run.sh'), 'allow')
  })
}
test('QA286 independent empty assignments and command scopes retain boundaries', () => {
  for (const source of [
    'PASSWORD= API_KEY="" SECRET=\'\' npm start', 'cd app && PASSWORD= npm start',
    'env PASSWORD= npm start', 'export PASSWORD=; npm start', 'f() { PASSWORD= npm start; }',
    'sh -c "PASSWORD= npm start"', 'RESULT=$(PASSWORD= npm start)', 'PASSWORD= # empty\nnpm start',
    'PASSWORD=\\\nnpm start'
  ]) {
    // No whitespace survives the final continuation: npm is the value there.
    assert.equal(state(source, 'run.sh') === 'allow', source !== 'PASSWORD=\\\nnpm start', source)
  }
})
test('QA286 data values and Make top-level values never get shell empty exemptions', () => {
  for (const path of ['config.yml', 'config.yaml', 'config.ini', 'config.toml', 'Makefile']) {
    for (const value of ['QaLit2026', '"QaLit2026"']) assert.equal(state('PASSWORD= ' + value, path), 'block', path + value)
    for (const value of ['"" npm start', "'' npm start"]) assert.notEqual(state('PASSWORD=' + value, path), 'allow', path + value)
  }
  for (const source of ['PASSWORD= npm start', 'PASSWORD="" npm start', "PASSWORD='' npm start"]) assert.notEqual(state(source, 'Makefile'), 'allow')
  assert.equal(state('const PASSWORD = "";\nconst note = "public";', 'source.js'), 'allow')
  assert.equal(state('const PASSWORD = "QaLiteral2026";', 'source.js'), 'block')
})
test('QA286 value length zero versus one and two characters preserves protection', () => {
  for (const value of ['', 'K', 'KK']) {
    for (const quote of ['', '"', "'"]) {
      const text = 'PASSWORD=' + quote + value + quote + ' npm start'
      assert.equal(state(text, 'run.sh') === 'allow', value.length === 0, text)
    }
  }
})
test('QA286 empty quote prefixes do not hide literal suffixes or unclosed values', () => {
  for (const value of ['""QaLiteral2026', "''QaLiteral2026", '"QaLiteral2026"""', "'QaLiteral2026'''", '"QaLiteral2026', "'QaLiteral2026", '\\ QaLiteral2026', '"\'\'"', "'\"\"'"]) {
    assert.notEqual(state('PASSWORD=' + value + ' npm start', 'run.sh'), 'allow', value)
  }
})
test('QA286 empty option values and YAML command blocks preserve the same word boundary', () => {
  for (const source of ['curl -u qa: https://example.invalid', 'tool --api-key="" run', "tool --password='' run"]) assert.equal(state(source, 'run.sh'), 'allow', source)
  for (const command of ['PASSWORD= npm start', 'PASSWORD="" npm start', "PASSWORD='' npm start"]) {
    const quote = command.includes("'") ? '"' : "'"
    for (const text of ['run: |\n  ' + command, 'command: ' + quote + command + quote, 'run: ' + JSON.stringify(command), "run: '" + command.replace(/'/g, "''") + "'"]) assert.equal(state(text, 'workflow.yml'), 'allow', text)
  }
})
test('QA286 YAML command unquoting never masks literal content or data fields', () => {
  for (const value of ['QaLiteral286', '${PASSWORD:-QaFallback286}', '"QaLiteral286"', "'QaLiteral286'"]) {
    assert.notEqual(state('run: ' + JSON.stringify('PASSWORD=' + value + ' npm start'), 'workflow.yml'), 'allow', value)
    assert.notEqual(state('password: ' + JSON.stringify('PASSWORD=' + value + ' npm start'), 'config.yml'), 'allow', value)
  }
  assert.equal(state('run: ' + JSON.stringify('PASSWORD="$PASSWORD" npm start'), 'workflow.yml'), 'allow')
  assert.notEqual(state('run: "PASSWORD=\\e npm start"', 'workflow.yml'), 'allow', 'unsupported YAML escapes remain conservative')
})
test('QA286 inferred examples do not reclassify untyped source RHS as shell commands', () => {
  for (const value of ['730519', '0xc0ffee', 'typeof config', 'new marker', '*pointer']) assert.notEqual(state('`PASSWORD= ' + value + '`', 'notes.md'), 'allow', value)
  assert.equal(state('`PASSWORD= npm start`', 'notes.md'), 'allow')
})
test('QA286 empty assignments never erase later credential sinks or raw secrets', () => {
  for (const suffix of [
    'API_KEY=QaLiteral2026 npm start', 'curl -u qa:QaLiteral2026 https://example.invalid',
    'npm start; SECRET=QaLiteral2026', 'npm start\npassword: "QaLiteral2026"',
    'echo "-----BEGIN PRIVATE KEY-----"'
  ]) assert.notEqual(state('PASSWORD= ' + suffix, 'run.sh'), 'allow', suffix)
  assert.throws(() => assertPublicAIFile('.env', 'PASSWORD= npm start'), /Credential and wallet/)
})
test('QA286 actual AI and source-export consumers preserve exact bytes and file-level policy', async () => {
  const publicFiles = Object.fromEntries(contexts.map(([path, wrap]) => [path, wrap('PASSWORD= API_KEY="" SECRET=\'\' npm start')]))
  const blocked = { 'data.yml': 'PASSWORD= QaLit2026', 'literal.sh': 'PASSWORD=QaLit2026 npm start' }
  for (const [path, content] of Object.entries(publicFiles)) assert.equal(assertPublicAIFile(path, content), false, path)
  for (const [path, content] of Object.entries(blocked)) assert.throws(() => assertPublicAIFile(path, content), /Credential and wallet/, path)
  const result = await exportWorkspaceSource.call({ _workspaceBundleName: () => 'qa286', _captureWorkspaceMutationContext: () => ({ workspace: 'qa286', generation: 1 }), _collectWorkspaceBundleFiles: async () => ({ files: { ...publicFiles, ...blocked }, skipped: [] }), openedFiles: {}, currentFile: () => 'run.sh' })
  assert.deepEqual({ ...result.files }, publicFiles)
  assert.deepEqual(result.safetyWarnings, [])
  assert.deepEqual(result.warnings.map(x => x.path).sort(), Object.keys(blocked).sort())
})
