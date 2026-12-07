/* eslint-disable no-template-curly-in-string -- Literal environment-reference fixtures, never JavaScript interpolation. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { hasCredentialLiteral } = require('../../../libs/remix-code-reader/src/services/credential-content.js')
const { isPrivateAIFile } = require('../../../libs/remix-code-reader/src/services/aiFilePrivacy.js')
const { createWorkspaceBundle } = require('../../../libs/remix-code-reader/src/services/tron-workspace-bundle.js')
const wrappers = [
  ['README.md', text => '```python\n' + text + '\n```'],
  ['notes.md', text => '`' + text + '`'],
  ['gen.js', text => 'const source = `\n' + text + '\n`;'],
  ['gen.py', text => 'source = """\n' + text + '\n"""']
]
const check = (path, content, sensitive) => {
  assert.equal(hasCredentialLiteral(content, { sourcePath: path, includeBareHex: false }), sensitive, path + ': ' + content)
  assert.equal(isPrivateAIFile(path, content), sensitive)
  if (sensitive) assert.throws(() => createWorkspaceBundle({ files: { [path]: content } }), /Credential-shaped/)
  else assert.equal(createWorkspaceBundle({ files: { [path]: content } }).files[path], content)
}
const publicValues = ['None', 'True', 'False', 'null', 'undefined', 'true', 'false', '0', '1', '-1', '+1', '0.5', '.5', '1e3', '1_000', '0x1234', '0b101', '0o17', '23n', 'form?.password', 'obj?.[key]', 'form?.getPassword()', '[a]', '[a, b]', '(value)', '(a, b)', '{a, b}', '{value: value}', '!enabled', '~value', '-value', '+value', 'not enabled', 'await derive()', 'new Uint8Array(32)', 'salt % divisor', 'salt ** power', 'value << shift', 'a === b', 'a != b', 'condition ? left : right', 'left ?? right', 'left and right', 'left or right', 'args[0]', 'config.password', 'os.environ["PASSWORD"]', '[]', '{}', '0;']
for (const [path, wrap] of wrappers) {
  test('QA197220 return public constants and syntax stay readable/exportable: ' + path, () => {
    for (const value of publicValues) check(path, wrap('password = ' + value), false)
  })
}
const jwt = ['eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9', 'eyJzdWIiOiJxYS1zeW50aGV0aWMifQ', 'c3ludGhldGljLXNpZ25hdHVyZQ'].join('.')
for (const [path, wrap] of wrappers) {
  test('QA197220 return JWT data never uses member syntax as an escape: ' + path, () => {
    for (const value of [jwt]) {
      for (const name of ['API_KEY', 'ACCESS_TOKEN']) check(path, wrap(name + '=' + value), true)
    }
    check(path, wrap('password=' + jwt), true)
    check(path, wrap('password = form?.password\nAPI_KEY=' + jwt), true)
    check(path, wrap('API_KEY=' + jwt + '\npassword = None'), true)
  })
}
for (const path of ['application.properties', 'Makefile', 'GNUmakefile', 'env.toml', 'docker-compose.yml', 'settings.yaml', 'settings.env.example', 'config.env.backup', 'notes.rst', 'notes.adoc']) {
  test('QA197220 return unquoted data formats are private: ' + path, () => {
    for (const value of [jwt, 'qa-synthetic-value']) check(path, 'password = ' + value, true)
    check(path, 'API_KEY=' + (/\.(?:rst|adoc)$/.test(path) ? jwt : 'qa.marker.literal'), true)
    for (const value of ['', '${PASSWORD}', '<PASSWORD>']) check(path, 'password = ' + value, false)
  })
}
test('QA197220 return YAML mapping and environment-list credentials retain the actual value', () => {
  for (const text of ['password: qa.marker.literal', 'services:\n  api:\n    environment:\n      - API_KEY=qa.marker.literal', 'environment:\n  API_KEY: qa.marker.literal']) check('docker-compose.yml', text, true)
  for (const text of ['password: ${PASSWORD}', 'environment:\n  - API_KEY=${API_KEY}', 'password: ""']) check('docker-compose.yml', text, false)
})
test('QA197220 return language references remain public without helper-name allowlists', () => {
  for (const name of ['password', 'apiKey', 'PRIVATE_KEY']) {
    for (const value of ['form?.value', '[left, right]', 'None', 'obj.fn()', 'process.env.KEY', 'import.meta.env.KEY']) {
      for (const [path, wrap] of wrappers) check(path, wrap(name + ' = ' + value), false)
    }
  }
})
test('QA197220 return quoted syntax and literal fallbacks never become public', () => {
  for (const [path, wrap] of wrappers) {
    for (const value of ['None', '0', 'form?.password', '[a, b]', jwt]) check(path, wrap('password = "' + value + '"'), true)
    for (const primary of ['form?.password', 'args[0]', '(value)']) check(path, wrap('password = ' + primary + ' || "qa-private-fallback"'), true)
  }
})
test('QA197220 return neighboring data syntax cannot hide scoped keys, YAML keys or Make assignment variants', () => {
  for (const [path, source] of [
    ['application.properties', 'spring.datasource.password=qa-scoped-password'],
    ['docker-compose.yml', '"password": qa-quoted-yaml'],
    ['docker-compose.yml', "'API_KEY': qa-quoted-yaml"],
    ...['=', ':=', '?=', '+=', '!='].map(op => ['Makefile', 'API_KEY ' + op + ' qa-make-literal'])
  ]) check(path, source, true)
  for (const [path, source] of [
    ['application.properties', 'spring.datasource.password=${DB_PASSWORD}'],
    ['docker-compose.yml', '"password": ${DB_PASSWORD}'],
    ...['=', ':=', '?=', '+='].map(op => ['Makefile', 'API_KEY ' + op + ' ${API_KEY}'])
  ]) check(path, source, false)
})
test('QA197220 return JWT tokens are private even outside wrappers while malformed expression tails stay conservative', () => {
  for (const path of ['source.js', 'source.py', 'README.md']) check(path, 'password = ' + jwt + ';', true)
  for (const [path, wrap] of wrappers) {
    for (const value of ['(value)garbage', '[left, right]extra', '(value', 'NoneValue', 'NONE']) check(path, wrap('password = ' + value), true)
  }
})
test('QA197220 return quoted scoped data keys preserve literal values and placeholders', () => {
  for (const value of ['qa-scoped-literal', 'qa # literal', 'qa ; literal']) check('settings.yaml', '"db.password": "' + value + '"', true)
  for (const value of ['', '${DB_PASSWORD}', 'YOUR_PASSWORD']) check('settings.yaml', '"db.password": "' + value + '"', false)
})
test('QA197220 return repeated JWT-like prefixes remain linear and cannot hide a valid token tail', () => {
  const { spawnSync } = require('node:child_process')
  const service = require.resolve('../../../libs/remix-code-reader/src/services/credential-content.js')
  const code = `const {hasCredentialLiteral}=require(${JSON.stringify(service)});const options={sourcePath:'notes.txt',includeBareHex:false}; const text='eyJ-'.repeat(250000); if(hasCredentialLiteral(text,options))process.exit(2);if(!hasCredentialLiteral(text+' '+${JSON.stringify(jwt)},options))process.exit(3);`
  const result = spawnSync(process.execPath, ['-e', code], { timeout: 3000, encoding: 'utf8' })
  assert.equal(result.error?.code, undefined, 'one-megabyte non-token prefix chain must not rescan from each hyphen')
  assert.equal(result.status, 0, result.stderr)
})
test('QA197220 return JWT token segment boundaries do not conflate ordinary dotted references', () => {
  for (const value of ['eyJheader', 'eyJheader.eyJpayload', 'config.password.value']) check('source.js', 'const label="' + value + '"', false)
  for (const value of [jwt, 'prefix-' + jwt, 'prefix.' + jwt + '.suffix']) check('source.js', 'const label="' + value + '"', true)
})
test('QA197220 return ordinary source controls keep the same public RHS bytes without containers', () => {
  for (const path of ['source.js', 'source.py']) {
    for (const value of publicValues) check(path, 'password = ' + value, false)
  }
})

test('QA197220 return ordinary uppercase member references are not a new false positive', () => {
  for (const [path, wrap] of wrappers) {
    for (const name of ['API_KEY', 'ACCESS_TOKEN', 'password']) {
      for (const value of ['config.token', 'settings.auth.token', 'process.env.API_KEY', 'form?.password']) check(path, wrap(name + ' = ' + value), false)
    }
  }
})

test('QA197220 no-assignment fast path preserves global credential guards and the bare-hex option', () => {
  const syntheticToken = ['sk', 'qaSyntheticCredential123456789'].join('-')
  const strong = [jwt, 'Bearer qa-synthetic-credential-123456', syntheticToken, '-----BEGIN PRIVATE KEY-----\nsynthetic\n-----END PRIVATE KEY-----', 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about']
  for (const includeBareHex of [false, true]) {
    for (const sourcePath of ['notes.txt', 'source.js']) {
      for (const value of strong) assert.equal(hasCredentialLiteral(value, { sourcePath, includeBareHex }), true)
      assert.equal(hasCredentialLiteral('Public setup documentation.', { sourcePath, includeBareHex }), false)
      assert.equal(hasCredentialLiteral('cd'.repeat(32), { sourcePath, includeBareHex }), includeBareHex)
      assert.equal(hasCredentialLiteral('API_KEY="qa-synthetic-literal"', { sourcePath, includeBareHex }), true)
      assert.equal(hasCredentialLiteral('setPassword("qa-synthetic-literal")', { sourcePath, includeBareHex }), true)
    }
  }
})
