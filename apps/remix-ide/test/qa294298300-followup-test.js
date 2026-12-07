/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
/* eslint-disable no-template-curly-in-string */
// TRONIDE-294/298/300 follow-up review of c542e7f03: common public metadata and
// locale text that 8fee2beb exported, the literals c542 protects, and Helm env
// sections that must not become reviewable merely because they use templates.
const test = require('node:test')
const assert = require('node:assert/strict')
const { load } = require('./fixtures/qa-credential-modules.cjs')
const { hasCredentialLiteral, hasAmbiguousCredentialExpression } = load('libs/remix-code-reader/src/services/credential-content.js')
const { assertPublicAIFile } = load('libs/remix-code-reader/src/services/aiFilePrivacy.js')
const { exportWorkspaceSource } = load('apps/remix-ide/src/app/files/workspace-source-export.js')
const marker = 'QaLiteral2026'

async function policy (id, path, content, expected) {
  const literal = hasCredentialLiteral(content, { sourcePath: path, includeBareHex: false })
  const state = literal ? 'block' : hasAmbiguousCredentialExpression(content, { sourcePath: path }) ? 'review' : 'allow'
  if (expected === 'protected') assert.notEqual(state, 'allow', id)
  else assert.equal(state, expected, id)
  if (state === 'block') assert.throws(() => assertPublicAIFile(path, content), /Credential and wallet/)
  else assert.equal(assertPublicAIFile(path, content), state === 'review', id)
  const files = { [path]: content, 'Public.sol': 'contract Public {}' }
  const result = await exportWorkspaceSource.call({ _workspaceBundleName: () => 'qa294-followup', _captureWorkspaceMutationContext: () => ({ workspace: 'qa294-followup', generation: 1 }), _collectWorkspaceBundleFiles: async () => ({ files: { ...files }, skipped: [] }), openedFiles: {}, currentFile: () => path })
  assert.deepEqual({ ...result.files }, state === 'block' ? { 'Public.sol': files['Public.sol'] } : files, id)
  assert.deepEqual(result.warnings.map(w => w.path), state === 'block' ? [path] : [], id)
  assert.deepEqual(result.safetyWarnings.map(w => w.path), state === 'review' ? [path] : [], id)
  assert.ok(!JSON.stringify([...result.warnings, ...result.safetyWarnings]).includes(marker), id)
}

// TRONIDE-294: "password" followed by a non-qualifier word describes a password
// unless its value is secret-shaped; primary password names stay strict.
const cases294 = [
  ['294-bitnami-auth', 'values.yaml', 'auth:\n  rootPassword: ""\n  usePasswordFiles: false\n  existingSecret: ""\n  existingSecretPasswordKey: password\n', 'allow'],
  ['294-bitnami-secret-keys', 'values.yaml', 'secretKeys:\n  adminPasswordKey: admin-password\n  userPasswordKey: user-password\n  replicationPasswordKey: replication-password\n', 'allow'],
  ['294-policy-numbers', 'config/app.yml', 'security:\n  password_reset_timeout: 3600\n  password_history: 5\n  password_max_age_days: 90\n', 'allow'],
  ['294-spring-kebab', 'application.yml', 'app:\n  password-reset-token-validity: 86400\n  password-encoder: bcrypt\n', 'allow'],
  ['294-strength-required', 'config.yml', 'password_strength: strong\npassword_required: true\npassword_auth: enabled\n', 'allow'],
  ['294-ldap-metadata', 'config.yml', 'ldap:\n  bind_password_env: LDAP_PASSWORD\n  password_attribute: userPassword\n', 'allow'],
  ['294-ssh-flags', 'config.yml', 'ssh:\n  password_authentication: false\n  PasswordAuthentication: "no"\n', 'allow'],
  ['294-pgadmin-number', 'docker-compose.yml', 'services:\n  pgadmin:\n    environment:\n      PGADMIN_CONFIG_PASSWORD_LENGTH_MIN: 8\n', 'allow'],
  ['294-i18next-messages', 'src/locales/en.json', JSON.stringify({ passwordTooShort: 'Password is too short', passwordRequired: 'Password is required', invalidPassword: 'Invalid password' }), 'allow'],
  ['294-zh-messages', 'src/locales/zh.json', JSON.stringify({ passwordTooShort: '密码太短', passwordMismatch: '两次输入的密码不一致', enterPassword: '请输入密码' }), 'allow'],
  ['294-devise-links', 'config/locales/devise.en.yml', 'en:\n  devise:\n    shared:\n      links:\n        forgot_your_password: "Forgot your password?"\n        change_your_password: "Change your password"\n', 'allow'],
  ['294-route-param', 'src/routes.js', "export const routes = { resetPassword: '/reset-password/:token', forgotPassword: '/forgot-password' }\n", 'allow'],
  ['294-endpoint-constants', 'src/api.js', "export const RESET_PASSWORD_ENDPOINT = '/api/v1/auth/password/reset'\nexport const UPDATE_PASSWORD_SUCCESS = 'auth/UPDATE_PASSWORD_SUCCESS'\n", 'allow'],
  // Secondary names keep a secret-shaped literal (c542 behaviour).
  ['294-secondary-b64-literal', 'docker-compose.yml', 'services:\n  db:\n    environment:\n      DB_PASSWORD_B64: ' + marker + '\n', 'block'],
  ['294-secondary-ci-literal', 'config.yml', 'DB_PASSWORD_CI: "' + marker + '"\n', 'block'],
  ['294-secondary-secret-literal', 'config.yml', 'DB_PASSWORD_SECRET: ' + marker + '\n', 'block'],
  ['294-secondary-salt-literal', 'src/config.js', "export const PASSWORD_SALT = '" + marker + "'\n", 'block'],
  ['294-secondary-adjacent', 'config.yml', 'password_reset_timeout: 3600\nDB_PASSWORD: ' + marker + '\n', 'block'],
  // Primary names stay strict for any literal shape.
  ['294-primary-number', 'config.yml', 'DB_PASSWORD_PROD: 123456\n', 'protected'],
  ['294-primary-identifier', 'config.yml', 'DB_PASSWORD: changeme\n', 'block'],
  ['294-primary-path', 'config.yml', 'DB_PASSWORD: /account/password\n', 'block'],
  ['294-primary-boolean', 'config.yml', 'DB_PASSWORD_PROD: true\n', 'block'],
  ['294-label-name-real-value', 'src/locales/en.json', JSON.stringify({ forgot_your_password: marker }), 'block'],
  ['294-route-name-real-value', 'src/routes.js', "export const routes = { resetPassword: '" + marker + "' }\n", 'block'],
  // Fail closed: a metadata exemption needs a value of the type the suffix names.
  ['294-secondary-weak-identifier', 'config.yml', 'DB_PASSWORD_CI: changeme\n', 'block'],
  ['294-secondary-weak-number', 'config.yml', 'DB_PASSWORD_E2E: 123456\n', 'protected'],
  ['294-secondary-passphrase', 'config.yml', 'DB_PASSWORD_SECRET: "correct horse battery staple"\n', 'block'],
  ['294-secondary-camel', 'config.yml', 'DB_PASSWORD_CI: superSecret\n', 'block'],
  ['294-secondary-constant', 'config.yml', 'DB_PASSWORD_CI: ADMIN_PASS_2026\n', 'block'],
  ['294-bitnami-files', 'values.yaml', 'auth:\n  usePasswordFiles: true\n  customPasswordFiles: {}\n', 'allow'],
  ['294-route-param-segment-only', 'src/routes.js', "export const routes = { resetPassword: '/Qa:Secret{2026}' }\n", 'block']
]
for (const [id, path, content, expected] of cases294) test('followup ' + id, () => policy(id, path, content, expected))

// TRONIDE-298: Helm env values that only require/render/format a values
// reference are references; a default literal or literal suffix is not. Step
// names ending in _pass carry booleans, while DB_PASS keeps its strict policy.
const helmEnv = value => 'spec:\n  containers:\n    - name: app\n      env:\n        - name: DB_PASSWORD\n          value: ' + JSON.stringify(value) + '\n'
const cases298 = [
  ['298-helm-required-ref', 'k8s/deploy.yaml', helmEnv('{{ required "db.password is required" .Values.db.password }}'), 'allow'],
  ['298-helm-tpl-ref', 'k8s/deploy.yaml', helmEnv('{{ tpl .Values.db.password . }}'), 'allow'],
  ['298-helm-pipe-ref', 'k8s/deploy.yaml', helmEnv('{{ .Values.db.password | b64enc }}'), 'allow'],
  ['298-helm-default-literal', 'k8s/deploy.yaml', helmEnv('{{ .Values.db.password | default "' + marker + '" }}'), 'block'],
  ['298-helm-required-default-literal', 'k8s/deploy.yaml', helmEnv('{{ required "x" .Values.db.password | default "' + marker + '" }}'), 'block'],
  ['298-helm-required-token-literal', 'k8s/deploy.yaml', helmEnv('{{ required "' + marker + '" .Values.db.password }}'), 'block'],
  ['298-helm-suffix-literal', 'k8s/deploy.yaml', helmEnv('{{ .Values.db.password }}' + marker), 'block'],
  ['298-pass-ordinal-flags', 'config.yml', 'second_pass: false\nthird_pass: true\nfinal_pass: true\n', 'allow'],
  ['298-pass-ordinal-literal', 'config.yml', 'second_pass: ' + marker + '\n', 'block'],
  ['298-db-pass-boolean', 'config.yml', 'DB_PASS: false\n', 'block']
]
for (const [id, path, content, expected] of cases298) test('followup ' + id, () => policy(id, path, content, expected))

// TRONIDE-300: template control lines inside an env section are not entries.
// They neither make an ordinary Helm env list reviewable nor hide a literal.
const helmTemplate = env => 'spec:\n  template:\n    spec:\n      containers:\n        - name: {{ .Chart.Name }}\n          image: "{{ .Values.image.repository }}"\n          env:\n' + env.replace(/^/gm, '            ') + '\n'
const cases300 = [
  ['300-helm-include-public', 'chart/templates/deployment.yaml', helmTemplate('{{- include "app.env" . | nindent 12 }}\n- name: LOG_LEVEL\n  value: info'), 'allow'],
  ['300-helm-with-public', 'chart/templates/deployment.yaml', helmTemplate('- name: DB_HOST\n  value: {{ .Values.db.host }}\n{{- with .Values.extraEnv }}\n{{- toYaml . | nindent 12 }}\n{{- end }}'), 'allow'],
  ['300-helm-include-literal', 'chart/templates/deployment.yaml', helmTemplate('{{- include "app.env" . | nindent 12 }}\n- name: DB_PASSWORD\n  value: "' + marker + '"'), 'block'],
  ['300-helm-with-literal', 'chart/templates/deployment.yaml', helmTemplate('- name: DB_PASSWORD\n  value: "' + marker + '"\n{{- with .Values.extraEnv }}\n{{- toYaml . | nindent 12 }}\n{{- end }}'), 'block'],
  ['300-helm-include-reference', 'chart/templates/deployment.yaml', helmTemplate('{{- include "app.env" . | nindent 12 }}\n- name: DB_PASSWORD\n  valueFrom:\n    secretKeyRef:\n      name: db\n      key: password'), 'allow'],
  ['300-broken-password-entry', 'chart/templates/deployment.yaml', '{{- if .Values.x }}\nenv:\n  - name: DB_PASSWORD\n    value: "' + marker + '\n{{- end }}\n', 'protected'],
  ['300-broken-public-entry', 'chart/templates/deployment.yaml', '{{- if .Values.x }}\nenv:\n  - name: LOG_LEVEL\n    value: "info\n{{- end }}\n', 'allow']
]
for (const [id, path, content, expected] of cases300) test('followup ' + id, () => policy(id, path, content, expected))

// A suffix does not turn a credential into prose, a flag, or a path. Exercise
// the AI gate and exporter with the same values in each supported ownership form.
for (const [name, value] of [['API_KEY_TIMEOUT', '3600'], ['ACCESS_TOKEN_AUTH', 'false'], ['SECRET_KEY_ENDPOINT', '/' + marker]]) {
  test('followup review non-password metadata ' + name, () => policy(name, 'config.yml', name + ': ' + value, 'block'))
}
for (const name of ['DB_PASSWORD_CI', 'DB_PASSWORD_SECRET', 'DB_PASSWORD_B64']) {
  for (const [path, wrap] of [
    ['deploy.yaml', value => 'env:\n  - name: ' + name + '\n    value: ' + JSON.stringify(value)],
    ['config.yml', value => name + ': ' + JSON.stringify(value)],
    ['config.json', value => JSON.stringify({ [name]: value })],
    ['src/config.js', value => 'export const ' + name + ' = ' + JSON.stringify(value)]
  ]) {
    test('followup review credential appearances ' + name + ' ' + path, async () => {
      for (const value of ['密码' + marker + '!', 'keep this secret!', 'secret password 2026', '/' + marker, 'false', '[]']) {
        await policy(name + ' ' + value, path, wrap(value), 'block')
      }
    })
  }
}

for (const block of ['|', '>', '|-', '>+']) {
  test('followup review Helm scalar literal ' + block, () => policy(block, 'chart/templates/deployment.yaml',
    '{{- if .Values.enabled }}\nenv:\n  - name: DB_PASSWORD\n    value: ' + block + '\n      {{ "' + marker + '" }}\n{{- end }}', 'block'))
}
const reviewCases = [
  ['Helm quoted multiline literal', 'env:\n  - name: DB_PASSWORD\n    value: "\n      {{ \\"' + marker + '\\" }}\n      "', 'block'],
  ['Helm conditional owner', 'env:\n  {{- if .Values.usePassword }}\n  - name: DB_PASSWORD\n  {{- else }}\n  - name: DB_HOST\n  {{- end }}\n    value: "' + marker + '"', 'review'],
  ['Helm conditional value', 'env:\n  - name: DB_PASSWORD\n  {{- if .Values.enabled }}\n    value: "' + marker + '"\n  {{- end }}', 'review'],
  ['Helm conditional scalar', 'env:\n  - name: DB_PASSWORD\n    value:\n    {{- if .Values.enabled }}\n      "' + marker + '"\n    {{- end }}', 'review'],
  ['Helm unindented conditional owner', 'env:\n{{- if .Values.usePassword }}\n  - name: DB_PASSWORD\n{{- else }}\n  - name: DB_HOST\n{{- end }}\n    value: "' + marker + '"', 'review'],
  ['Helm complete branches', 'env:\n  {{- if .Values.usePassword }}\n  - name: DB_PASSWORD\n    value: "' + marker + '"\n  {{- else }}\n  - name: DB_HOST\n    value: localhost\n  {{- end }}', 'block'],
  ['Helm complete references', 'env:\n  {{- if .Values.usePassword }}\n  - name: DB_PASSWORD\n    valueFrom:\n      secretKeyRef:\n        name: db\n        key: password\n  {{- else }}\n  - name: DB_HOST\n    value: localhost\n  {{- end }}', 'allow'],
  ['Helm public branches', 'env:\n  {{- if .Values.enabled }}\n  - name: DB_HOST\n  {{- else }}\n  - name: LOG_LEVEL\n  {{- end }}\n    value: info', 'allow']
]
for (const [id, content, expected] of reviewCases) test('followup review ' + id, () => policy(id, 'chart/templates/deployment.yaml', '{{- if .Values.enabled }}\n' + content + '\n{{- end }}', expected))

for (const name of ['"DB_\\u0050ASSWORD"', '"DB_\\x50ASSWORD"', '"DB_PASSWORD"', "'DB_PASSWORD'"]) {
  test('followup review malformed env name ' + name, () => policy(name, 'deploy.yaml',
    '{{- if .Values.enabled }}\nenv:\n  - name: ' + name + '\n    value: "' + marker + '"\n  - name: NOTE\n    value: "unclosed\n{{- end }}', 'review'))
}
test('followup review malformed public escaped name', () => policy('public escaped name', 'deploy.yaml',
  '{{- if .Values.enabled }}\nenv:\n  - name: "LOG_\\u004cEVEL"\n    value: "unclosed\n{{- end }}', 'allow'))
