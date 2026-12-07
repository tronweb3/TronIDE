/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
/* eslint-disable no-template-curly-in-string */
const test = require('node:test')
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const { load } = require('./fixtures/qa-credential-modules.cjs')
const { hasCredentialLiteral: literal, hasAmbiguousCredentialExpression: ambiguous } = load('libs/remix-code-reader/src/services/credential-content.js')
const state = (text, sourcePath) => literal(text, { sourcePath, includeBareHex: false }) ? 'block' : ambiguous(text, { sourcePath }) ? 'review' : 'allow'
for (const path of ['config.yml', 'config.toml', 'config.ini', 'run.sh', 'README.md', 'notes.txt']) {
  test('QA220 Nov10 colon backticks are data: ' + path, () => {
    for (const prefix of ['', 'export PUBLIC=1\n']) assert.notEqual(state(prefix + 'password: `QaLit2026`', path), 'allow')
  })
}
for (const language of ['yaml', 'bash', 'sh', 'toml']) test('QA220 Nov10 colon backticks in ' + language + ' fence', () => assert.notEqual(state('```' + language + '\npassword: `QaLit2026`\n```', 'README.md'), 'allow'))
for (const path of ['README.md', 'index.html', 'Makefile']) {
  test('QA220 Nov10 grouped assignment: ' + path, () => {
    for (const group of ['(PASSWORD=QaGrouped2026 npm start)', '( PASSWORD=QaGrouped2026 npm start )', '{ PASSWORD=QaGrouped2026 npm start; }']) assert.notEqual(state(group, path), 'allow', group)
  })
}
for (const flag of ['--private-key', '--secret-key', '--access-token', '--mnemonic', '--apikey', '--password', '--api-key']) {
  for (const separator of ['=', ' ']) {
    test('QA220 Nov10 nested option ' + flag + separator, () => {
      assert.notEqual(state('PASSWORD=$(tool ' + flag + separator + 'QaNested2026)', 'run.sh'), 'allow')
    })
  }
}
for (const command of ['sshpass -p QaNested2026 ssh host', 'sshpass -pQaNested2026 ssh host', 'mysql -pQaNested2026 -e x', 'curl -u user:QaNested2026 https://h', 'curl --user=user:QaNested2026 https://h']) {
  test('QA220 Nov10 command-specific credential ' + command, () => {
    assert.notEqual(state('PASSWORD=$(' + command + ')', 'run.sh'), 'allow')
    assert.notEqual(state(command, 'run.sh'), 'allow')
  })
}
for (const command of ['git push -u origin main', 'pip install -U pip', 'sudo -u postgres', 'tool -u user', 'mysql -p -e x']) test('QA220 Nov10 public option ' + command, () => assert.equal(state(command, 'run.sh'), 'allow'))
for (const content of ['PASSWORD := $(X)', 'PASSWORD := $(DB_PASSWORD)', 'API_KEY: ${{ secrets.API_KEY }}']) test('QA220 Nov10 pure config reference ' + content, () => assert.equal(state(content, content.includes(':=') ? 'Makefile' : 'ci.yml'), 'allow'))
for (const prefix of ["x-note: it's internal\n", 'x-note: (internal\n', "x-note: it's internal\r", 'x-note: (internal\r']) {
  test('QA220 Nov10 preceding prose does not swallow next field ' + JSON.stringify(prefix), () => {
    assert.equal(state(prefix + 'PASSWORD: "$PASSWORD"', 'docker-compose.yml'), 'allow')
    assert.notEqual(state(prefix + 'PASSWORD: "QaTail2026"', 'docker-compose.yml'), 'allow')
  })
}
for (const length of [65535, 65536, 65537, 260000]) {
  test('QA220 Nov10 nested substitutions linear at ' + length, () => {
    const privacy = require.resolve('../../../libs/remix-code-reader/src/services/aiFilePrivacy.js')
    const code = `const {assertPublicAIFile: check}=require(${JSON.stringify(privacy)}); const assert=require('node:assert/strict'); const depth=Math.floor((${length}-32)/9); const source=('PASSWORD='+'$(echo '.repeat(depth)+'$TOKEN'+')'.repeat(depth)).padEnd(${length},' '); assert.equal(source.length,${length}); assert.equal(check('run.sh',source),false); assert.ok(check('run.sh',source.replace('$TOKEN','QaNestedTail2026'))); const bad=source.trimEnd().slice(0,-depth); assert.throws(()=>check('run.sh',bad+'\\nPASSWORD="QaMalformedTail2026"'),/Credential and wallet/);`
    const result = spawnSync(process.execPath, ['-e', code], { timeout: 3000, encoding: 'utf8' })
    assert.equal(result.error?.code, undefined, 'original 3s budget')
    assert.equal(result.status, 0, result.stderr)
  })
}
for (const value of ['$(echo $(cat pw) QaSuffix2026)', '$(echo "$(cat pw)" QaSuffix2026)', '$(echo $(echo $TOKEN) QaSuffix2026)']) test('QA220 Nov10 nested output suffix remains sensitive: ' + value, () => assert.notEqual(state('PASSWORD=' + value, 'run.sh'), 'allow'))
for (const prefix of ['env -i ', 'sudo -u postgres ', 'command ', 'exec ']) {
  test('QA220 Nov10 wrapped curl still protects credentials: ' + prefix, () => {
    assert.notEqual(state('PASSWORD=$(' + prefix + 'curl -u user:QaWrapped2026 https://h)', 'run.sh'), 'allow')
    assert.equal(state(prefix + 'git push -u origin main', 'run.sh'), 'allow')
  })
}
