/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
/* eslint-disable no-template-curly-in-string */
const test = require('node:test')
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const { load } = require('./fixtures/qa-credential-modules.cjs')
const { hasCredentialLiteral: literal, hasAmbiguousCredentialExpression: ambiguous } = load('libs/remix-code-reader/src/services/credential-content.js')
const { assertPublicAIFile } = load('libs/remix-code-reader/src/services/aiFilePrivacy.js')
const { exportWorkspaceSource } = load('apps/remix-ide/src/app/files/workspace-source-export.js')
const state = (text, sourcePath) => literal(text, { sourcePath, includeBareHex: false }) ? 'block' : ambiguous(text, { sourcePath }) ? 'review' : 'allow'
const marker = 'QaReturnedLiteral2026'
const urlCases = [
  'https://h/?token=' + marker,
  'https://h/#access_token=' + marker + '&state=/home?tab=1',
  'wss://mainnet.infura.io/ws/v3/' + marker
]
for (const prefix of ['', '+', '-', '.', '1', '1.', '步骤1.', '++', '---', '+12.']) {
  for (const url of urlCases) {
    test('returned197/285 URL discovery retains privacy under prefix ' + JSON.stringify(prefix + url), () => {
      assert.equal(assertPublicAIFile('README.md', prefix + url), true)
      assert.equal(assertPublicAIFile('README.md', prefix + url.replace(marker, '${API_KEY}')), false)
    })
  }
}
// Redis is excluded: its clients read a lone userinfo as the password (QA 2026-11-11).
for (const scheme of ['git+ssh', 'ssh', 'postgres', 'postgresql', 'mysql', 'mariadb', 'mongodb', 'mongodb+srv']) {
  test('returned197 username is not a password: ' + scheme, () => {
    for (const user of ['git', 'postgres', 'reader']) {
      assert.equal(assertPublicAIFile('package.json', JSON.stringify({ repository: `${scheme}://${user}@host.example/app` })), false)
      assert.equal(assertPublicAIFile('.gitmodules', `url = ${scheme}://${user}:${marker}@host.example/app`), true)
    }
  })
}
test('returned197 retain explicitly chosen HTTP userinfo token boundary', () => {
  assert.equal(assertPublicAIFile('README.md', 'https://' + marker + '@host.example/'), true)
})
for (const fragment of ['access_token=' + marker + '&state=/home?tab=1', 'state=/home?tab=1&access_token=' + marker, '/callback?access_token=' + marker, 'access_token=' + marker + '?x=y']) {
  test('returned285 fragment preserves all parameter locations ' + fragment, () => assert.equal(assertPublicAIFile('README.md', 'https://h/#' + fragment), true))
}
const wraps = [
  ['run.sh', s => s],
  ['README.md', s => '```bash\n' + s + '\n```'],
  ['workflow.yml', s => 'run: ' + s],
  ['package.json', s => JSON.stringify({ scripts: { start: s } })],
  ['run.js', s => 'execSync(' + JSON.stringify(s) + ')']
]
const invocations = [
  s => s, s => '$ ' + s, s => s.replace(' -u ', ' \\\n-u '), s => '/usr/bin/' + s,
  s => 'time ' + s, s => 'nohup ' + s, s => 'xargs ' + s,
  s => 'if true; then ' + s + '; fi', s => 'for x in a; do ' + s + '; done',
  s => 'f() { ' + s + '; }', s => 'sh -c ' + JSON.stringify(s), s => 'PASSWORD=`' + s + '`'
]
for (const [path, wrap] of wraps) {
  for (const invoke of invocations) {
    test('returned220 contextual auth pair ' + path + ' ' + invoke('curl'), () => {
      assert.notEqual(state(wrap(invoke('curl -u qa:' + marker + ' https://h')), path), 'allow')
      assert.equal(state(wrap(invoke('curl -u "$USER:$PASS" https://h')), path), 'allow')
    })
  }
}
const commands = [
  'curl -U qa:' + marker + ' https://h',
  'docker login -u qa -p ' + marker,
  'mysql -u root -p' + marker + ' -e x',
  'mysql -h db -p' + marker + ' -e x',
  'sshpass -v -p ' + marker + ' ssh host',
  'mysqldump -u root -p' + marker + ' db',
  'mariadb -h db -p' + marker + ' db'
]
for (const cmd of commands) {
  test('returned220 option ownership and argument order ' + cmd, () => {
    for (const wrapper of [s => s, s => 'PASSWORD=$(' + s + ')']) assert.notEqual(state(wrapper(cmd), 'run.sh'), 'allow')
  })
}
for (const path of ['config.ini', 'config.toml', 'config.yml', 'run.sh']) {
  for (const value of ['`' + marker + '`', '"`' + marker + '`"', '"$(' + marker + ')"']) {
    test('returned220 data values never gain shell expansion: ' + path + value, () => {
      assert.notEqual(state('password: ' + value, path), 'allow')
      if (/ini|toml/.test(path)) assert.notEqual(state('password = ' + value, path), 'allow')
      assert.equal(state('password: "$PASSWORD"', path), 'allow')
    })
  }
}
const publicCommands = [
  'curl -u "$USER:$PASS" https://h', 'mysql --password -e x', 'mysql --password public_db', 'mysql -p public_db',
  'tool --api-key-file key.txt', 'tool --api-key-file=key.txt',
  '# password: see vault', 'grep password: f',
  'git push -u origin main', 'pip install -U pip', 'sudo -u postgres'
]
for (const content of publicCommands) test('returned220 public command is not a credential ' + content, () => assert.equal(state(content, 'run.sh'), 'allow'))
for (const accessor of ["secrets['K']", 'secrets["K"]', "secrets['API_KEY']", 'secrets.API_KEY']) {
  test('returned220 indexed Actions reference ' + accessor, () => {
    assert.equal(state('API_KEY: ${{ ' + accessor + ' }}', 'workflow.yml'), 'allow')
    assert.notEqual(state('API_KEY: ${{ ' + accessor + ' }}' + marker, 'workflow.yml'), 'allow')
  })
}
test('returned shared consumers retain exact bytes and file-level explanations', async () => {
  for (const [path, content, expected] of [
    ['diff.md', '+https://h/?token=' + marker, 'review'],
    ['ws.md', urlCases[2], 'review'],
    ['run.sh', 'curl -u "$USER:$PASS" https://h', 'allow'],
    ['run.sh', 'PASSWORD=$(mysql -u root -p' + marker + ')', 'review'],
    ['config.ini', 'password = `' + marker + '`', 'block']
  ]) {
    const result = await exportWorkspaceSource.call({ _workspaceBundleName: () => 'returned', _captureWorkspaceMutationContext: () => ({ workspace: 'returned', generation: 1 }), _collectWorkspaceBundleFiles: async () => ({ files: { [path]: content }, skipped: [] }), openedFiles: {}, currentFile: () => path })
    if (expected === 'block') { assert.equal(result.files[path], undefined); assert.throws(() => assertPublicAIFile(path, content), /Credential and wallet/) } else {
      assert.equal(result.files[path], content); assert.equal(result.safetyWarnings.length, expected === 'review' ? 1 : 0)
      assert.equal(assertPublicAIFile(path, content), expected === 'review')
    }
  }
})

// Compositional controls from CLI grammar: an argument cannot become the
// executable; attached/quoted credentials have the same policy as separated ones.
for (const template of [
  'curl -uqa:VALUE https://h', 'curl -Uqa:VALUE https://h',
  'curl -suqa:VALUE https://h', 'curl -u qa:"VALUE" https://h',
  'mysql -u curl -pVALUE', 'mysql -h curl -p"VALUE"',
  'mysqldump -u mysql -pVALUE', 'sshpass -v -p"VALUE" ssh host',
  'docker login -u curl -p "VALUE"',
  'xargs -n 1 curl -u qa:VALUE', 'nice -n 5 curl -u qa:VALUE',
  'timeout 5 curl -u qa:VALUE', 'sudo -u mysql time curl -u qa:VALUE'
]) {
  test('returned220 composition ' + template, () => {
    for (const value of [marker, 'Qa!@#%^&SafeSynthetic']) {
      const command = template.replace('VALUE', value)
      for (const wrap of [s => s, s => 'PASSWORD=$(' + s + ')']) assert.notEqual(state(wrap(command), 'run.sh'), 'allow', command)
    }
    assert.equal(state(template.replace('VALUE', '${PASSWORD}'), 'run.sh'), 'allow')
  })
}
for (const value of ['', 'YOUR_PASSWORD', '${PASSWORD}', '"$PASSWORD"']) {
  test('returned220 curl password component independently public ' + value, () => {
    assert.equal(state('curl -u qa:' + value + ' https://h', 'run.sh'), 'allow')
  })
}
for (const value of ["'$PASSWORD'", "'$(cat pw)'", "'${PASSWORD}'", '\\$PASSWORD']) {
  test('returned220 shell non-expanding words remain credential data ' + value, () => {
    assert.notEqual(state('PASSWORD=' + value, 'run.sh'), 'allow')
    assert.notEqual(state('curl -u qa:' + value, 'run.sh'), 'allow')
  })
}
for (const prefix of ['1', '+12.', '---']) {
  test('returned197 prefixed username-only protocols are public ' + prefix, () => {
    for (const scheme of ['ssh', 'git+ssh', 'mongodb+srv', 'postgres']) {
      for (const user of ['git', 'git:']) assert.equal(assertPublicAIFile('README.md', prefix + scheme + '://' + user + '@host/db'), false)
    }
  })
}
for (const quote of ['"', "'"]) {
  test('returned220 child shell keeps ref vs literal output ' + quote, () => {
    for (const value of ['$PASSWORD', marker]) {
      const source = 'PASSWORD=$(sh -c ' + quote + 'echo ' + value + quote + ')'
      assert.equal(state(source, 'run.sh') === 'allow', value === '$PASSWORD', source)
    }
  })
}
for (const line of ['\n', '\r\n']) {
  test('returned220 YAML command block scope ' + JSON.stringify(line), () => {
    for (const value of ['$PASSWORD', marker]) {
      const source = ['run: |', '  PASSWORD=$(', '    echo ' + value, '  )', 'env:', '  OTHER: public'].join(line)
      assert.equal(state(source, 'ci.yml') === 'allow', value === '$PASSWORD', source)
    }
  })
}
for (const command of [
  'cu\\\nrl -u qa:VALUE https://h', 'curl --us\\\r\ner qa:VALUE https://h',
  'xargs -n1 curl -u qa:VALUE', 'nice -n5 curl -u qa:VALUE',
  'sudo -n curl -u qa:VALUE', 'xargs -r -t curl -u qa:VALUE'
]) {
  test('returned220 continuation and wrapper option grammar ' + JSON.stringify(command), () => {
    assert.notEqual(state(command.replace('VALUE', marker), 'run.sh'), 'allow')
    assert.equal(state(command.replace('VALUE', '${PASSWORD}'), 'run.sh'), 'allow')
  })
}

// A data-field comment delimiter must not rescan the same whitespace run from
// every offset. The original 3s consumer budget also applies to non-comments.
for (const environment of ['native', 'Ace']) {
  for (const length of [65535, 65536, 65537, 260000]) {
    test('returned220 long data whitespace remains bounded at ' + length + ' with ' + environment, () => {
      const privacy = require.resolve('../../../libs/remix-code-reader/src/services/aiFilePrivacy.js')
      const code = `${environment === 'Ace' ? 'require(' + JSON.stringify(require.resolve('./fixtures/qa-ace-legacy-shim.cjs')) + ')();' : ''} const {load}=require(${JSON.stringify(require.resolve('./fixtures/qa-credential-modules.cjs'))}); const {assertPublicAIFile: check}=load(${JSON.stringify(privacy)}); const assert=require('node:assert/strict'); const head='password: "$PASSWORD'; const tail='not-reference"'; const content=head+' '.repeat(${length}-head.length-tail.length)+tail; assert.equal(content.length,${length}); assert.throws(()=>check('config.yml',content),/Credential and wallet/); assert.equal(check('config.yml','password: "$PASSWORD"'),false);`
      const injection = process.env.TRONIDE_QA_MUTATION ? ['--require', require.resolve('../../../scripts/check-qa-regression-mutations.cjs')] : []
      const result = spawnSync(process.execPath, [...injection, '-e', code], { timeout: 3000, encoding: 'utf8' })
      assert.equal(result.error?.code, undefined, 'original 3s budget')
      assert.equal(result.status, 0, result.stderr)
    })
  }
}

test('returned220 Ace trimming cannot change placeholder/privacy decisions', () => {
  const code = `const assert=require('node:assert/strict'); const native=String.prototype.trim; require(${JSON.stringify(require.resolve('./fixtures/qa-ace-legacy-shim.cjs'))})(); const {load}=require(${JSON.stringify(require.resolve('./fixtures/qa-credential-modules.cjs'))}); const {assertPublicAIFile:check}=load('libs/remix-code-reader/src/services/aiFilePrivacy.js'); for(const padding of [' ', '\\t', '\\u00a0', '\\ufeff']) { const value=padding+'YOUR_PASSWORD'+padding; assert.equal(native.call(value),'YOUR_PASSWORD'); assert.equal(check('config.yml','password: '+String.fromCharCode(34)+value+String.fromCharCode(34)),false); } const value='\\u180eYOUR_PASSWORD\\u180e'; assert.notEqual(native.call(value),'YOUR_PASSWORD'); assert.throws(()=>check('config.yml','password: '+String.fromCharCode(34)+value+String.fromCharCode(34)),/Credential and wallet/);`
  const injection = process.env.TRONIDE_QA_MUTATION ? ['--require', require.resolve('../../../scripts/check-qa-regression-mutations.cjs')] : []
  const result = spawnSync(process.execPath, [...injection, '-e', code], { timeout: 3000, encoding: 'utf8' })
  assert.equal(result.error?.code, undefined, 'original 3s budget')
  assert.equal(result.status, 0, result.stderr)
})
