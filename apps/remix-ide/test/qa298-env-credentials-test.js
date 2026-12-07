/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
/* eslint-disable no-template-curly-in-string */
const test = require('node:test')
const assert = require('node:assert/strict')
const { load } = require('./fixtures/qa-credential-modules.cjs')
const { assertPublicAIFile } = load('libs/remix-code-reader/src/services/aiFilePrivacy.js')
const { exportWorkspaceSource } = load('apps/remix-ide/src/app/files/workspace-source-export.js')
const marker = 'QaLiteral2026'
async function policy (path, content, block) {
  if (block === true) assert.throws(() => assertPublicAIFile(path, content), /Credential and wallet/)
  else assert.equal(assertPublicAIFile(path, content), block === 'review')
  const original = { 'Public.sol': 'contract Public {}', [path]: content }
  const result = await exportWorkspaceSource.call({
    _workspaceBundleName: () => 'qa298',
    _captureWorkspaceMutationContext: () => ({ workspace: 'qa298', generation: 1 }),
    _collectWorkspaceBundleFiles: async () => ({ files: { ...original }, skipped: [] }),
    openedFiles: {}, currentFile: () => path
  })
  assert.deepEqual(result.files, block === true ? { 'Public.sol': original['Public.sol'] } : original)
  assert.deepEqual(result.warnings.map(w => w.path), block === true ? [path] : [])
  assert.deepEqual(result.safetyWarnings.map(w => w.path), block === 'review' ? [path] : [])
  assert.ok(!JSON.stringify(result.warnings).includes(marker))
  assert.equal(original[path], content)
}
const names = ['PGPASSWORD', 'RABBITMQ_DEFAULT_PASS', 'DB_PASS', 'REDIS_PASS', 'dbPass', 'MYSQL_ROOT_PASSWORD']
for (const name of names) {
  for (const [path, wrap] of [
    ['run.sh', value => `${name}=${value} psql -h db -U app`],
    ['docker-compose.yml', value => `services:\n  db:\n    environment:\n      ${name}: ${value}`],
    ['docker-compose.yml', value => `services:\n  db:\n    environment:\n      - ${name}=${value}`]
  ]) {
    for (const quote of ['', '"', "'"]) {
      test(`QA298 named literal ${name} ${path} ${quote || 'bare'} ${wrap('')}`, async () => policy(path, wrap(quote + marker + quote), true))
    }
    test(`QA298 named references ${name} ${path} ${wrap('')}`, async () => {
      await policy(path, wrap('"$' + name + '"'), false)
      await policy(path, wrap('${' + name + '}'), false)
    })
  }
}
const formats = [
  ['yaml block', value => `env:\n  - name: DB_PASS\n    value: ${JSON.stringify(value)}`],
  ['yaml reversed', value => `env:\n  - value: ${JSON.stringify(value)}\n    name: DB_PASS`],
  ['yaml indentless', value => `env:\n- name: DB_PASS\n  value: ${JSON.stringify(value)}`],
  ['yaml quoted keys', value => `'env':\n  - 'name': 'DB_PASS'\n    'value': ${JSON.stringify(value)}`],
  ['yaml flow', value => `env: [{name: DB_PASS, value: ${JSON.stringify(value)}}]`],
  ['yaml flow item', value => `env:\n  - {value: ${JSON.stringify(value)}, name: DB_PASS}`],
  ['yaml nested containers', value => `apiVersion: apps/v1\nkind: Deployment\nspec:\n  template:\n    spec:\n      containers:\n        - name: app\n          env:\n            - name: DB_PASS\n              value: ${JSON.stringify(value)}`],
  ['json document', value => JSON.stringify({ spec: { containers: [{ env: [{ name: 'DB_PASS', value }] }] } })],
  ['json reversed', value => JSON.stringify({ env: [{ value, name: 'DB_PASS' }] })]
]
for (const [format, wrap] of formats) {
  const path = format.startsWith('json') ? 'deploy.json' : 'deploy.yaml'
  test(`QA298 env literal ${format}`, async () => policy(path, wrap(marker), true))
  test(`QA298 env references ${format}`, async () => {
    for (const value of ['$DB_PASS', '${DB_PASS}']) await policy(path, wrap(value), false)
  })
  test(`QA298 env fallback ${format}`, async () => policy(path, wrap('${DB_PASS:-' + marker + '}'), 'review'))
}
for (const [label, content] of [
  ['bare', `env:\n  - name: MYSQL_ROOT_PASSWORD\n    value: ${marker}`],
  ['single quoted', `env:\n  - name: MYSQL_ROOT_PASSWORD\n    value: '${marker}' # public comment`],
  ['literal block', `env:\n  - name: PGPASSWORD\n    value: |-\n      ${marker}`],
  ['folded block', `env:\n  - name: DB_PASS\n    value: >-\n      ${marker}`],
  ['multiple documents', `kind: Service\n---\nenv:\n  - name: DB_PASS\n    value: ${marker}`],
  ['alias', `entry: &entry {name: DB_PASS, value: ${marker}}\nenv: [*entry]`],
  ['merged entry', `entry: &entry {name: DB_PASS, value: ${marker}}\nenv:\n  - <<: *entry`],
  ['valueFrom cannot hide literal', `env:\n  - name: DB_PASS\n    value: ${marker}\n    valueFrom:\n      secretKeyRef: {name: db, key: password}`],
  ['multiple entries', `env:\n  - name: PUBLIC\n    value: hello\n  - name: DB_PASS\n    value: ${marker}\n  - name: LOG_LEVEL\n    value: debug`]
]) test(`QA298 env structure ${label}`, async () => policy('deploy.yaml', content, true))
for (const [label, path, content] of [
  ['secret reference', 'deploy.yaml', 'env:\n  - name: DB_PASS\n    valueFrom:\n      secretKeyRef:\n        name: db\n        key: password'],
  ['field reference', 'deploy.json', JSON.stringify({ env: [{ name: 'PGPASSWORD', valueFrom: { secretKeyRef: { name: 'db', key: 'password' } } }] })],
  ['flow reference', 'deploy.yaml', 'env: [{name: DB_PASS, valueFrom: {secretKeyRef: {name: "db", key: "password", optional: true}}}]'],
  ['no cross-entry pairing', 'deploy.yaml', `env:\n  - name: DB_PASS\n  - name: LOG_LEVEL\n    value: ${marker}`],
  ['no cross-env pairing', 'deploy.yaml', `containers:\n  - env:\n      - name: DB_PASS\n  - env:\n      - value: ${marker}`],
  ['no nested-value pairing', 'deploy.yaml', `env:\n  - name: DB_PASS\n    metadata:\n      value: ${marker}`],
  ['ordinary name/value', 'labels.json', JSON.stringify({ fields: [{ name: 'DB_PASS', value: 'Password input' }] })],
  ['public env name', 'deploy.yaml', `env:\n  - name: LOG_LEVEL\n    value: ${marker}`],
  ['literal YAML text', 'deploy.yaml', `description: |\n  env:\n    - name: DB_PASS\n      value: ${marker}`],
  ['literal JSON text', 'labels.json', JSON.stringify({ message: JSON.stringify({ env: [{ name: 'DB_PASS', value: marker }] }) })],
  ['password metadata', 'config.js', 'const PASSWORD_MIN_LENGTH = 8; const PASS_MIN_LENGTH = 8; const passwordField = "password-input";'],
  ['locale', 'labels.json', JSON.stringify({ forgot_password: 'Forgot your password?', forgot_pass: 'Forgot your password?' })],
  ['password path', 'docker-compose.yml', 'MYSQL_ROOT_PASSWORD_FILE: /run/secrets/db\nPGPASSWORD_FILE: /run/secrets/db\nDB_PASS_FILE: /run/secrets/db\nMYSQL_ALLOW_EMPTY_PASSWORD: "yes"'],
  ['ordinary pass suffixes', 'config.yml', 'compass: north\nbypass: enabled\npass: true\npassField: input'],
  ['stdin flag', 'run.sh', 'aws ecr get-login-password | docker login --username AWS --password-stdin registry.example.com'],
  ['cyclic YAML alias', 'deploy.yaml', 'node: &node {self: *node, env: [{name: LOG_LEVEL, value: debug}]}'],
  ['non-configuration source', 'app.js', 'const env = [{ name: "DB_PASS", value: "Password input" }];']
]) test(`QA298 public control ${label}`, async () => policy(path, content, false))
test('QA298 reference metadata does not exempt literal values or arbitrary credential objects', async () => {
  await policy('deploy.json', JSON.stringify({ secretKeyRef: marker }), true)
  await policy('deploy.json', JSON.stringify({ secretKeyRef: { name: 'db', key: 'password', data: marker } }), 'review')
  await policy('deploy.json', JSON.stringify({ env: [{ name: 'DB_PASS', value: marker, valueFrom: { secretKeyRef: { name: 'db', key: 'password' } } }] }), true)
})
test('QA298 malformed configuration retains existing literal protection', async () => {
  await policy('deploy.yaml', `env: [\nDB_PASS: ${marker}`, true)
})
test('QA298 escaped JSON keys retain environment ownership and reference behavior', async () => {
  const value = JSON.stringify({ env: [{ name: 'DB_PASS', value: marker }] }).replace('"env"', '"\\u0065nv"')
  await policy('deploy.json', value, true)
  const reference = JSON.stringify({ env: [{ name: 'DB_PASS', valueFrom: { secretKeyRef: { name: 'db', key: 'password' } } }] }).replace('secretKeyRef', 'secret\\u004beyRef')
  await policy('deploy.json', reference, false)
})
test('QA298 shared and cyclic aliases retain credential ownership without expanding the graph', async () => {
  await policy('deploy.yaml', `node: &node {self: *node, env: [{name: DB_PASS, value: ${marker}}]}`, true)
  const entries = Array.from({ length: 1000 }, () => '{name: LOG_LEVEL, value: debug}').join(',')
  const owners = Array.from({ length: 1000 }, () => '{env: *vars}').join(',')
  await policy('deploy.yaml', `vars: &vars [${entries}]\ncontainers: [${owners}]`, false)
})

for (const name of ['DB_PASSWORD_PROD', 'DB_PASSWORD_STAGING', 'ADMIN_PASSWORD_DEV', 'POSTGRES_PASSWORD_TEST', 'DB_PASSWORD_1', 'REDIS_PASSWORD_PRIMARY', 'dbPasswordProd']) {
  for (const [path, wrap] of [
    ['config.yml', value => `${name}: ${value}`],
    ['docker-compose.yml', value => `services:\n  db:\n    environment:\n      - ${name}=${value}`],
    ['deploy.yaml', value => `env:\n  - name: ${name}\n    value: ${value}`],
    ['config.json', value => JSON.stringify({ [name]: value })],
    ['deploy.sh', value => `${name}=${value} tool`]
  ]) {
    test(`QA298 returned: suffixed owner ${name} in ${path}`, async () => {
      await policy(path, wrap(marker), true)
      if (path !== 'config.json') await policy(path, wrap('"' + marker + '"'), true)
      await policy(path, wrap('${' + name + '}'), false)
      // Plain JSON strings do not expand shell variables; structured env
      // entries are separately normalized using their YAML reference policy.
      await policy(path, wrap('$' + name), path === 'config.json')
    })
  }
}
for (const option of ['db-password-prod', 'db-password-staging', 'admin-password-dev', 'postgres-password-test', 'db-password-1', 'redis-password-primary']) {
  test(`QA298 returned: --${option} uses existing command credential policy`, async () => {
    await policy('deploy.sh', `tool --${option}=${marker}`, 'review')
    await policy('deploy.sh', `tool --${option} ${marker}`, 'review')
    await policy('deploy.sh', `tool --${option}="${marker}"`, true)
    await policy('deploy.sh', `tool --${option}="$DB_PASSWORD_PROD"`, false)
    await policy('deploy.sh', `tool --${option} "$DB_PASSWORD_PROD"`, false)
  })
}
for (const name of ['MYSQL_ROOT_PASSWORD_FILE', 'DB_PASSWORD_PROD_FILE', 'PASSWORD_MIN_LENGTH', 'PASSWORD_MAX_LENGTH', 'passwordField', 'passwordLabel', 'passwordPath', 'passwordHint', 'passwordPlaceholder', 'passwordPattern', 'passwordPolicy', 'passwordRegex', 'passwordType']) {
  test(`QA298 returned: ${name} metadata remains public without hiding adjacent passwords`, async () => {
    await policy('config.json', JSON.stringify({ [name]: 'public metadata' }), false)
    await policy('config.json', JSON.stringify({ [name]: 'public metadata', DB_PASSWORD_PROD: marker }), true)
    await policy('config.yml', `${name}: public-metadata\nDB_PASSWORD_PROD: \${DB_PASSWORD_PROD}`, false)
  })
}
