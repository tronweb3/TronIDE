/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
/* eslint-disable no-template-curly-in-string */
const test = require('node:test')
const assert = require('node:assert/strict')
const { load } = require('./fixtures/qa-credential-modules.cjs')
const { hasCredentialLiteral: literal, hasAmbiguousCredentialExpression: ambiguous } = load('libs/remix-code-reader/src/services/credential-content.js')
const { assertPublicAIFile } = load('libs/remix-code-reader/src/services/aiFilePrivacy.js')
const state = (text, sourcePath) => literal(text, { sourcePath, includeBareHex: false }) ? 'block' : ambiguous(text, { sourcePath }) ? 'review' : 'allow'
const secretSamples = [
  '-----BEGIN PRIVATE KEY-----\nUUFTWU5USEVUSUNPTkxZ\n-----END PRIVATE KEY-----',
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
  ['sk', 'QASyntheticOnlyNoExternalUse2026'].join('-'), 'Bearer QaSyntheticOnlyToken2026',
  'eyJhbGciOiJIUzI1NiJ9.eyJxdWEiOiJzeW50aGV0aWMifQ.c3ludGhldGlj'
]
for (const [index, marker] of secretSamples.entries()) {
  for (const wrap of [
    text => "export PRIVATE_KEY=$(cat <<'EOF'\n" + text + '\nEOF\n)',
    text => "export PRIVATE_KEY=$(cat <<< '" + text + "')",
    text => 'export PRIVATE_KEY=$(tool --opaque ' + JSON.stringify(text) + ')'
  ]) {
    test('QA220 Nov05 substitutions retain raw credential evidence ' + index + wrap(''), () => {
      const content = wrap(marker)
      assert.equal(state(content, 'run.sh'), 'block')
      assert.throws(() => assertPublicAIFile('run.sh', content), /Credential and wallet/)
    })
  }
}
for (const value of [
  '$(curl -u user:QaNestedCredential2026 https://example.invalid)',
  '$(mysql --password=QaNestedCredential2026 -e x)',
  '$(tool --api-key=QaNestedCredential2026 run)',
  "$(cat <<'EOF'\nQaNestedCredential2026\nEOF\n)",
  "$(cat <<< 'QaNestedCredential2026')"
]) test('QA220 Nov05 opaque substitution args/redirects need review: ' + value, () => assert.notEqual(state('export PASSWORD=' + value, 'run.sh'), 'allow'))
for (const path of ['run.sh', 'build.yml', 'Makefile']) {
  for (const value of ['$API_KEY', '$(cat /run/secrets/key)', '${X}', '"$X"', '"$1"', '"$@"']) {
    test('QA220 Nov05 pure reference prefix command remains exportable: ' + path + value, () => {
      const command = value => path === 'Makefile' ? 'all:\n\t' + value.replace(/\$/g, () => '$$') : path === 'build.yml' ? 'run: ' + value : value
      assert.equal(state(command('API_KEY=' + value + ' node app.js'), path), 'allow')
      assert.equal(assertPublicAIFile(path, command('API_KEY=' + value + ' node app.js')), false)
      assert.notEqual(state(command('API_KEY=' + value + ' PASSWORD=QaTrailingLiteral2026 node app.js'), path), 'allow')
    })
  }
}
for (const flag of ['--password', '--api-key', '-password']) {
  for (const gap of ['=', ' ']) {
    test('QA220 Nov05 command option values distinguish refs and literals: ' + flag + gap, () => {
      for (const value of ['$DB_PASSWORD', '$(cat pw)', '$1', '$@']) assert.equal(state('tool ' + flag + gap + '"' + value + '" run', 'run.sh'), 'allow', value)
      assert.notEqual(state('tool ' + flag + gap + 'QaOptionLiteral2026 run', 'run.sh'), 'allow')
      assert.notEqual(state('tool ' + flag + gap + '"${DB_PASSWORD:-QaFallback2026}" run', 'run.sh'), 'allow')
      for (const mixed of ['${DB_PASSWORD}QaSuffix2026', 'QaPrefix2026${DB_PASSWORD}']) assert.notEqual(state('tool ' + flag + gap + '"' + mixed + '" run', 'run.sh'), 'allow', mixed)
    })
  }
}
for (const [path, separator] of [['docker-compose.yml', ': '], ['build.yaml', ': '], ['config.toml', ' = ']]) {
  test('QA220 Nov05 config expansion remains public: ' + path, () => {
    assert.equal(state('PASSWORD' + separator + '"$DB_PASSWORD"', path), 'allow')
    assert.notEqual(state('PASSWORD' + separator + '"QaDataLiteral2026"', path), 'allow')
    assert.notEqual(state('PASSWORD' + separator + '"${DB_PASSWORD:-QaFallback2026}"', path), 'allow')
    for (const mixed of ['${DB_PASSWORD}QaSuffix2026', 'QaPrefix2026${DB_PASSWORD}']) assert.notEqual(state('PASSWORD' + separator + '"' + mixed + '"', path), 'allow', mixed)
  })
}
for (const language of ['console', 'shell-session', 'bash title="setup"', ' bash', 'yaml', 'yml', 'sh', 'shell']) {
  test('QA220 Nov05 command credentials in fence metadata: ' + language, () => {
    for (const command of ['NODE_ENV=production API_KEY=QaFenceLiteral2026 node app.js', 'env -i PASSWORD=QaFenceLiteral2026 npm start', 'echo ok | PASSWORD=QaFenceLiteral2026 node app.js']) {
      const content = '```' + language + '\n' + command + '\n```'
      assert.notEqual(state(content, 'README.md'), 'allow')
      assert.ok(assertPublicAIFile('README.md', content))
    }
  })
}
test('QA220 Nov05 content exceptions never relax .env path policy or ordinary JS literals', () => {
  assert.throws(() => assertPublicAIFile('.env', 'API_KEY="$(op read op://vault/api)"'), /Credential and wallet/)
  assert.equal(state('const password="$DB_PASSWORD";', 'app.js'), 'block')
  assert.equal(state('```js title="sample"\nconst password="$DB_PASSWORD";\n```', 'README.md'), 'block')
})
