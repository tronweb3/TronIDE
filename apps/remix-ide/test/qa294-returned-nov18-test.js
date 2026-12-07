/* Copyright © 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { load } = require('./fixtures/qa-credential-modules.cjs')
const { assertPublicAIFile } = load('libs/remix-code-reader/src/services/aiFilePrivacy.js')
const { exportWorkspaceSource } = load('apps/remix-ide/src/app/files/workspace-source-export.js')
const marker = 'qa-synthetic-value'
async function check (path, content, expected) {
  const block = expected === 'block'
  if (block) assert.throws(() => assertPublicAIFile(path, content), /Credential and wallet/)
  else assert.doesNotThrow(() => assert.equal(assertPublicAIFile(path, content), expected === 'review'))
  const files = { [path]: content, 'Public.sol': 'contract Public {}' }
  const bundle = await exportWorkspaceSource.call({
    _workspaceBundleName: () => 'qa294',
    _captureWorkspaceMutationContext: () => ({ workspace: 'qa294', generation: 1 }),
    _collectWorkspaceBundleFiles: async () => ({ files: { ...files }, skipped: [] }),
    openedFiles: {},
    currentFile: () => path
  })
  assert.equal(bundle.files[path], block ? undefined : content)
  assert.equal(bundle.files['Public.sol'], files['Public.sol'])
  assert.deepEqual(bundle.warnings.map(w => w.path), block ? [path] : [])
  assert.deepEqual(bundle.safetyWarnings.map(w => w.path), expected === 'review' ? [path] : [])
}
for (const [key, value] of [
  ['password_reset_secret_key', marker], ['forgot_password_api_key', marker], ['passwordPrivateKey', marker],
  ['secret_key_password_history', '25'], ['password_access_token_auth', 'false'], ['passwordAPIKey', marker],
  ['password_reset_api_key', 'Password'], ['secret_key_password_require_password', 'true']
]) {
  for (const [path, content] of [
    ['options.yml', key + ': "' + value + '"'],
    ['config.json', JSON.stringify({ [key]: value })],
    ['src/config.js', 'const registration = { ' + key + ": '" + value + "' }"],
    ['deploy.yml', 'env:\n  - name: ' + key + '\n    value: "' + value + '"']
  ]) test('QA294 strong credential owner ' + key + ' ' + path, () => check(path, content, 'block'))
}
const publicCases = [
  ['simplified old', 'locales/zh.yml', 'old_password: "旧密码"'],
  ['traditional show', 'locales/zh-TW.yml', 'show_password: "顯示密碼"'],
  ['simplified show', 'locales/zh.json', '{"showPassword":"显示密码"}'],
  ['property label', 'locale.properties', 'login.forgot_password=忘记密码？'],
  ['qualified label id', 'src/form.js', 'const passwordLabelId="CHANGE_PASSWORD.NEW_PASSWORD"'],
  ['qualified property label id', 'locale.properties', 'passwordLabelId=CHANGE_PASSWORD.NEW_PASSWORD'],
  ['qualified YAML label id', 'locales/labels.yml', 'passwordLabelId: CHANGE_PASSWORD.NEW_PASSWORD'],
  ['typed null', 'config.yml', 'DB_PASSWORD: null'],
  ['typed null with comment', 'config.yml', 'DB_PASSWORD: Null # no configured password'],
  ['YAML flow typed null', 'config.yml', 'auth: {DB_PASSWORD: ~}'],
  ['Ansible vault', 'group_vars/db.yml', 'mysql_root_password: "{{ vault_mysql_root_password }}"'],
  ['Ansible dotted variable', 'roles/db/defaults/main.yml', "mysql_root_password: '{{ vault.db_password }}'"],
  ['CloudFormation Ref', 'stack.yml', 'MasterUserPassword: !Ref DBPassword'],
  ['CloudFormation sibling tag', 'stack.yml', 'Template: !Sub "example"\nMasterUserPassword: !Ref DBPassword'],
  ['CloudFormation secret', 'template.yml', 'MasterUserPassword: "{{resolve:secretsmanager:my-db:SecretString:password}}"'],
  ['CloudFormation ARN', 'template.yml', "MasterUserPassword: '{{resolve:secretsmanager:arn:aws:secretsmanager:us-east-1:123456789012:secret:dev/db:SecretString:password}}'"],
  ['CloudFormation bare', 'template.yml', 'MasterUserPassword: {{resolve:secretsmanager:example/db:SecretString:password}}'],
  ['1Password', 'config.yml', 'DB_PASSWORD: op://qa/database/password'],
  ['1Password section', 'settings.yml', "DB_PASSWORD: 'op://qa/db/primary/password'"],
  ['metadata', 'settings.yml', 'existingSecretPasswordKey: password\npassword_reset_timeout: 3600']
]
for (const [id, path, source] of publicCases) {
  test('QA294 public ' + id, () => check(path, source, 'allow'))
  test('QA294 public plus literal ' + id, () => {
    const body = path.endsWith('.json') ? JSON.stringify({ ...JSON.parse(source), DB_PASSWORD: marker })
      : path.endsWith('.js') ? source + "\nconst api_key = '" + marker + "'"
        : source + '\nDB_PASSWORD' + (path.endsWith('.properties') ? '=' : ': ') + marker
    return check(path, body, 'block')
  })
}
for (const [id, path, content] of [
  ['quoted null', 'config.yml', 'DB_PASSWORD: "null"'],
  ['string-tagged null', 'config.yml', 'DB_PASSWORD: !!str null'],
  ['null in dotenv', '.env.example', 'DB_PASSWORD=null'],
  ['label id in dotenv', '.env.example', 'passwordLabelId=CHANGE_PASSWORD.NEW_PASSWORD'],
  ['null in source', 'src/settings.js', 'const DB_PASSWORD = "null"'],
  ['quoted Ref', 'config.yml', 'DB_PASSWORD: "!Ref DBPassword"'],
  ['non-template owner', 'src/settings.js', 'const DB_PASSWORD = "{{ vault_password }}"'],
  ['arbitrary literal in Jinja', 'group_vars/app.yml', 'DB_PASSWORD: "{{ vault_password | default(\'qa-synthetic-value\') }}"'],
  ['suffix after variable', 'group_vars/app.yml', 'DB_PASSWORD: "{{ vault_password }}' + marker + '"'],
  ['folded password', 'config.yml', 'DB_PASSWORD: op://qa/db/password\n    more literal words'],
  ['incomplete locator', 'config.yml', 'DB_PASSWORD: op://qa/item'],
  ['locator plus userinfo', 'config.yml', 'DB_PASSWORD: op://name:password@host/db/field'],
  ['locator plus suffix', 'config.yml', 'DB_PASSWORD: "op://qa/db/field ' + marker + '"'],
  ['dynamic reference plus suffix', 'stack.yml', 'DB_PASSWORD: "{{resolve:secretsmanager:db}}' + marker + '"'],
  ['real owner label-shaped text', 'config.yml', 'DB_PASSWORD: "旧密码"'],
  ['real value under label key', 'locales/zh.yml', 'show_password: "' + marker + '"'],
  ['real value under label-id key', 'src/form.js', 'const passwordLabelId = "' + marker + '"']
]) test('QA294 protect ' + id, () => check(path, content, 'block'))

for (const value of ['True', 'true', 'False', 'false', 'None', 'none']) {
  test('QA294 Jinja constant is a password value: ' + value, () => check('group_vars/db.yml', 'DB_PASSWORD: "{{ ' + value + ' }}"', 'block'))
}
