/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
// Shell reference literals are deliberately not JavaScript interpolation.
/* eslint-disable no-template-curly-in-string */
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { createRequire } = require('node:module')
const ts = require('typescript')
const filename = require.resolve('../../../libs/remix-code-reader/src/services/credential-content.js')
const scanner = { exports: {} }
// Execute the actual repository scanner, not runtime/user-supplied source.
// eslint-disable-next-line no-new-func
new Function('exports', 'require', ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: 1, target: 7, esModuleInterop: true } }).outputText)(scanner.exports, createRequire(filename))
const state = (content, sourcePath) => scanner.exports.hasCredentialLiteral(content, { sourcePath, includeBareHex: false }) ? 'block' : scanner.exports.hasAmbiguousCredentialExpression(content, { sourcePath }) ? 'review' : 'allow'
const commands = [
  'NODE_ENV=production API_KEY=QaShellLiteral2026 node app.js',
  'A=1 PASSWORD=QaShellLiteral2026 npm start',
  'echo ok | PASSWORD=QaShellLiteral2026 node app.js',
  '(PASSWORD=QaShellLiteral2026 node app.js)',
  'echo $(PASSWORD=QaShellLiteral2026 node app.js)',
  'if true; then PASSWORD=QaShellLiteral2026 node app.js; fi',
  '{ PASSWORD=QaShellLiteral2026 node app.js; }',
  'env -i PASSWORD=QaShellLiteral2026 node app.js',
  'sudo PASSWORD=QaShellLiteral2026 node app.js',
  'cd app && PASSWORD=QaShellLiteral2026 npm start'
]
const wrappers = [
  ['start.sh', x => x], ['README.md', x => '```sh\n' + x + '\n```'],
  ['README.md', x => { const fence = x.includes('`') ? '``' : '`'; return fence + x + fence }],
  ['package.json', x => JSON.stringify({ name: 'public', scripts: { start: x } })],
  ['build.js', x => 'execSync(' + JSON.stringify(x) + ');']
]
for (const [path, wrap] of wrappers) {
  test('QA220 shell command containers refuse opaque credentials: ' + path + wrap(''), () => {
    for (const command of commands) assert.notEqual(state(wrap(command), path), 'allow', command)
  })
}
for (const ref of ['$DB_PASSWORD', '${DB_PASSWORD}', '$(vault read -field=value secret/build)', '$(cat /run/secrets/password)', '$(cat "$HOME/.password")', '$(echo "$DB_PASSWORD")', "$(printf '%s' \"$DB_PASSWORD\")", '`cat /run/secrets/password`']) {
  test('QA220 whole shell references stay public: ' + ref, () => {
    for (const [path, wrap] of wrappers) {
      for (const command of [`export PASSWORD="${ref}"`, `A=1 PASSWORD="${ref}" npm start`]) assert.equal(state(wrap(command), path), 'allow', path + ': ' + command)
    }
    assert.equal(state(`PASSWORD="${ref}"`, '.env'), 'allow')
  })
}
for (const text of ['ENV PASSWORD=QaDockerLiteral2026', 'ARG PASSWORD=QaDockerLiteral2026', 'ENV PASSWORD QaDockerLiteral2026', 'ENV A=1 PASSWORD=QaDockerLiteral2026']) test('QA220 Docker credential directive: ' + text, () => assert.notEqual(state('FROM node:20\n' + text, 'Dockerfile'), 'allow'))
for (const text of ['ENV PASSWORD="$DB_PASSWORD"', 'ARG PASSWORD=${DB_PASSWORD}']) test('QA220 Docker whole reference: ' + text, () => assert.equal(state('FROM node:20\n' + text, 'Dockerfile'), 'allow'))
for (const value of ['${DB_PASSWORD:-QaLiteralFallback2026}', '$DB_PASSWORD-Qaliteral', '$(cat /run/secrets/password)-Qaliteral']) {
  test('QA220 mixed/fallback shell credentials are never exempted: ' + value, () => {
    for (const [path, wrap] of wrappers) assert.notEqual(state(wrap(`export PASSWORD="${value}"`), path), 'allow', path)
  })
}
test('QA220 a shell-reference exemption never exempts ordinary JS literal strings', () => {
  for (const value of ['$DB_PASSWORD', '$(vault read secret/build)']) assert.equal(state(`const password="${value}";`, 'config.js'), 'block')
  assert.equal(state('const password=`$(cat /run/secrets/password)`;', 'config.js'), 'block')
  assert.equal(state('const label="ordinary text";', 'config.js'), 'allow')
  assert.equal(state('function accept(s){password=s;}', 'config.js'), 'allow')
  assert.equal(state('```js\nfunction accept(s){password=s;}\n```', 'README.md'), 'allow')
})
test('QA220 nested command credentials cannot hide behind an outer whole reference', () => {
  assert.notEqual(state('export PASSWORD="$(API_KEY=QaNestedLiteral2026 vault read secret/build)"', 'start.sh'), 'allow')
})
for (const value of ['$(cat /run/secrets/password || echo QaFallbackLiteral2026)', '$(echo QaLiteralOutput2026)', '`printf QaLiteralOutput2026`']) {
  test('QA220 command substitutions with literal output/fallback still require review: ' + value, () => {
    for (const [path, wrap] of wrappers) assert.notEqual(state(wrap(`export PASSWORD="${value}"`), path), 'allow', path)
  })
}

for (const [name, line] of [['LF', '\n'], ['CR', '\r'], ['CRLF', '\r\n']]) {
  test('QA220 shell line endings preserve references and literal review: ' + name, () => {
    assert.equal(state(';' + line + 'export PASSWORD="$DB_PASSWORD"', 'README.md'), 'allow')
    assert.notEqual(state(';' + line + 'export PASSWORD="QaLineLiteral2026"', 'README.md'), 'allow')
  })
}

for (const language of ['js', 'javascript', 'ts']) {
  test('QA220 explicit code fences never become shell references: ' + language, () => {
    for (const value of ['$DB_PASSWORD', '$(vault read secret/build)']) {
      const source = '```' + language + '\nexport const password="' + value + '";\n```'
      assert.equal(state(source, 'README.md'), 'block')
      assert.equal(state('export API_KEY="$PUBLIC_REF"\n\n' + source, 'README.md'), 'block')
    }
    assert.equal(state('```\nexport PASSWORD="$DB_PASSWORD"\n```', 'README.md'), 'allow')
  })
}

for (const value of ['$DB_PASSWORD', '$(vault read secret/build)']) {
  test('QA197220 untyped document declarations require named review rather than silent shell exemption: ' + value, () => {
    const source = 'export const password="' + value + '";'
    for (const content of [source, '`' + source + '`', '```\n' + source + '\n```']) assert.equal(state(content, 'README.md'), 'review')
    assert.equal(state('```sh\nexport PASSWORD="' + value + '"\n```', 'README.md'), 'allow')
    assert.equal(state('export PASSWORD="' + value + '"', 'script.sh'), 'allow')
  })
}
