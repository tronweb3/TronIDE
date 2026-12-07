/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
/* eslint-disable no-template-curly-in-string */
const test = require('node:test')
const assert = require('node:assert/strict')
const { load } = require('./fixtures/qa-credential-modules.cjs')
const cases = require('../../remix-ide-pw/tests/fixtures/qa294298299300.json')
const { assertPublicAIFile } = load('libs/remix-code-reader/src/services/aiFilePrivacy.js')
const { exportWorkspaceSource } = load('apps/remix-ide/src/app/files/workspace-source-export.js')
const marker = 'QaLiteral2026'

async function policy (path, content, expected) {
  if (expected === 'block') assert.throws(() => assertPublicAIFile(path, content), /Credential and wallet/)
  else {
    let actual
    assert.doesNotThrow(() => { actual = assertPublicAIFile(path, content) })
    assert.equal(actual, expected === 'review')
  }
  const original = { 'Public.sol': 'contract Public {}', [path]: content }
  const result = await exportWorkspaceSource.call({
    _workspaceBundleName: () => 'qa294298300',
    _captureWorkspaceMutationContext: () => ({ workspace: 'qa294298300', generation: 1 }),
    _collectWorkspaceBundleFiles: async () => ({ files: { ...original }, skipped: [] }),
    openedFiles: {},
    currentFile: () => path
  })
  assert.deepEqual(result.files, expected === 'block' ? { 'Public.sol': original['Public.sol'] } : original)
  assert.deepEqual(result.warnings.map(w => w.path), expected === 'block' ? [path] : [])
  assert.deepEqual(result.safetyWarnings.map(w => w.path), expected === 'review' ? [path] : [])
  assert.ok(!JSON.stringify([...result.warnings, ...result.safetyWarnings]).includes(marker))
  assert.equal(original[path], content)
}

for (const { ticket, id, path, content, expected } of cases) {
  test(`QA${ticket} returned context ${id}`, async () => policy(path, content, expected))
}

for (const name of ['new_password', 'old_password', 'show_password', 'forgot_password', 'confirmPassword']) {
  for (const [path, wrap] of [
    ['messages.yaml', value => `en:\n  ${name}: ${JSON.stringify(value)}`],
    ['messages.properties', value => `login.${name}=${value}`],
    ['messages.json', value => JSON.stringify({ [name]: value })]
  ]) {
    test(`QA294 UI ownership preserves real values ${name} ${path}`, async () => {
      await policy(path, wrap('New password'), 'allow')
      await policy(path, wrap(marker), 'block')
      await policy(path, wrap('New password') + '\nDB_PASSWORD="' + marker + '"', 'block')
    })
  }
}
for (const name of ['ENABLE_PASSWORD', 'disablePassword', 'ask_vault_pass', 'ask_become_pass', 'first_pass', 'EXIT_PASS']) {
  test(`QA294/298 only typed public flags ${name}`, async () => {
    for (const value of ['false', 'True', '0', '1']) await policy('options.cfg', `${name}=${value}`, 'allow')
    await policy('options.cfg', `${name}=${marker}`, 'block')
    await policy('deploy.yaml', `env:\n  - name: ${name}\n    value: ${marker}`, 'block')
    await policy('options.sh', `${name}=false\nDB_PASSWORD=${marker}`, 'block')
  })
}
for (const name of ['DB_PASSWORD', 'DB_PASS', 'MYSQL_ROOT_PASSWORD']) {
  test(`QA294 ordinary credential booleans and UI-looking values remain private ${name}`, async () => {
    for (const value of ['false', 'true', '0', '1', 'New password']) {
      await policy('config.yaml', `${name}: ${JSON.stringify(value)}`, 'block')
      await policy('deploy.yaml', `env:\n  - name: ${name}\n    value: ${JSON.stringify(value)}`, 'block')
    }
  })
}
test('QA294 action identity is exact and metadata does not hide adjacent credentials', async () => {
  await policy('actions.js', "const RESET_PASSWORD = 'auth/RESET_PASSWORD';", 'allow')
  await policy('actions.js', "const RESET_PASSWORD = 'auth/OTHER_ACTION';", 'block')
  await policy('actions.js', "const reset_password = 'auth/reset_password';", 'block')
  await policy('actions.env', "RESET_PASSWORD='auth/RESET_PASSWORD'", 'block')
  for (const name of ['password_reset_url', 'resetPasswordUrl', 'password_hash_algorithm', 'PASSWORD_EXPIRY_DAYS', 'passwordSecretRef']) {
    await policy('config.yaml', `${name}: public\nDB_PASSWORD: ${marker}`, 'block')
  }
})
test('QA294 locale labels do not exempt environment or executable assignments', async () => {
  for (const [path, content] of [
    ['config.cfg', 'new_password="New password"'],
    ['.env', 'new_password="New password"'],
    ['deploy.yaml', 'env:\n  - name: new_password\n    value: "New password"'],
    ['docker-compose.yaml', 'new_password: "New password"'],
    ['.gitlab-ci.yml', 'before_script:\n  - new_password="New password" psql -h db']
  ]) await policy(path, content, 'block')
})

const hooks = ['script', 'before_script', 'after_script', 'before_install', 'install', 'before_deploy', 'after_deploy', 'after_success', 'after_failure']
for (const hook of hooks) {
  for (const [kind, wrap] of [
    ['scalar', value => `${hook}: ${value}`],
    ['list', value => `${hook}:\n  - ${value}`],
    ['quoted list', value => `${hook}:\n  - '${value}'`],
    ['flow', value => `${hook}: [${JSON.stringify(value)}]`],
    ['block', value => `${hook}: |\n  ${value}`],
    ['folded', value => `${hook}: >-\n  ${value}`]
  ]) {
    test(`QA298 CI ${hook} ${kind} preserves references and literals`, async () => {
      await policy('.gitlab-ci.yml', wrap('PGPASSWORD="$DB_PASSWORD" psql -h db'), 'allow')
      await policy('.gitlab-ci.yml', wrap(`PGPASSWORD="${marker}" psql -h db`), 'block')
    })
  }
}
test('QA298 bare YAML command interpretation requires a command boundary', async () => {
  await policy('command.yml', 'PGPASSWORD="$DB_PASSWORD" psql -h db', 'allow')
  await policy('command.yml', 'PGPASSWORD="$DB_PASSWORD" suffix', 'block')
  await policy('command.yml', 'PGPASSWORD: "$DB_PASSWORD" psql -h db', 'block')
  await policy('command.yml', 'PGPASSWORD=\'$DB_PASSWORD\' psql -h db', 'block')
  await policy('command.yml', `PGPASSWORD="$DB_PASSWORD" psql -h db\nDB_PASSWORD: ${marker}`, 'block')
})
test('QA298 prompt flags consume no password argument and do not hide following sinks', async () => {
  for (const flag of ['--ask-vault-pass', '--ask-become-pass', '--ask-pass']) {
    await policy('ansible.sh', `ansible-playbook ${flag} play.yml`, 'allow')
    await policy('ansible.sh', `ansible-playbook ${flag}=${marker}`, 'review')
    await policy('ansible.sh', `ansible-playbook ${flag} --password=${marker}`, 'review')
  }
})
for (const value of ['$(DB_PASSWORD)', '{{ .Values.db.password }}', '{{- .Values.db.password -}}']) {
  test(`QA298 manifest expansion is contextual ${value}`, async () => {
    await policy('deploy.yaml', `env:\n  - name: DB_PASSWORD\n    value: ${JSON.stringify(value)}`, 'allow')
    await policy('deploy.json', JSON.stringify({ env: [{ name: 'DB_PASSWORD', value }] }), 'allow')
    await policy('config.yaml', `DB_PASSWORD: ${JSON.stringify(value)}`, 'block')
    await policy('deploy.yaml', `env:\n  - name: DB_PASSWORD\n    value: ${JSON.stringify(value + marker)}`, 'block')
    await policy('deploy.yaml', `env:\n  - name: DB_PASSWORD\n    value: ${JSON.stringify(value)}\n  - name: DB_PASS\n    value: ${marker}`, 'block')
  })
}
test('QA298 manifest commands and template fallbacks are not variable references', async () => {
  for (const value of ['$(cat /run/secrets/db)', '{{ .Values.db.password | default "' + marker + '" }}']) {
    await policy('deploy.yaml', `env:\n  - name: DB_PASSWORD\n    value: ${JSON.stringify(value)}`, 'block')
  }
})

for (const prefix of [
  'docker compose run --rm db', 'docker compose -f prod.yml run --rm db',
  'docker compose --project-name app -f prod.yml run -T --no-deps db',
  'docker-compose run --rm db', 'docker run --rm -it mysql:8',
  'podman run --rm -it mysql:8', 'docker container run --rm mysql:8',
  'docker run -p 3306:3306 -e LOG_LEVEL=debug -v ./data:/var/lib/mysql --name qa mysql:8',
  'docker compose run --rm -- db', 'docker compose exec -T db'
]) {
  test(`QA300 container command boundary ${prefix}`, async () => {
    await policy('run.sh', `${prefix} mysql -u root -p${marker}`, 'review')
    await policy('run.sh', `${prefix} mysql -u root -p"$DB_PASSWORD"`, 'allow')
    await policy('run.sh', `${prefix} mysql -u root -p'${marker}'`, 'review')
    await policy('run.sh', `${prefix} mysql -u root -p'$DB_PASSWORD'`, 'review')
  })
}
for (const prefix of [
  'docker run --init mysql:8', 'docker run --read-only mysql:8',
  'docker run --sig-proxy mysql:8', 'docker run --oom-kill-disable mysql:8',
  'docker run --publish-all mysql:8', 'docker run -P mysql:8',
  'docker compose run --no-TTY db', 'docker compose run --remove-orphans db',
  'docker --debug run mysql:8', 'docker -D run mysql:8', 'docker run -itP mysql:8'
]) {
  test(`QA300 container boolean arity ${prefix}`, async () => {
    await policy('run.sh', `${prefix} mysql -p${marker}`, 'review')
    await policy('run.sh', `${prefix} mysql -p"$DB_PASSWORD"`, 'allow')
  })
}
test('QA300 published ports and ordinary container options stay public', async () => {
  for (const command of [
    'docker run -p 8080:80 nginx:alpine', 'podman run --rm -p 8080:80 nginx:alpine',
    'docker compose -f prod.yml run -p 8080:80 --rm web',
    'docker run --name mysql -e LOG_LEVEL=debug -v ./data:/data alpine echo ready'
  ]) await policy('run.sh', command, 'allow')
})

const invalidWrappers = [
  ['helm', value => '{{- if .Values.enabled }}\n' + value + '\n{{- end }}'],
  ['duplicate', value => 'app: one\napp: two\n' + value],
  ['ref tag', value => 'meta: !Ref Db\n' + value],
  ['reference tag', value => 'meta: !reference [some, key]\n' + value],
  ['vault tag', value => 'meta: !vault |\n  ignored-placeholder\n' + value]
]
for (const [name, wrap] of invalidWrappers) {
  for (const [format, env] of [
    ['block', value => `env:\n  - name: DB_PASSWORD\n    value: ${JSON.stringify(value)}`],
    ['reverse', value => `env:\n  - value: ${JSON.stringify(value)}\n    name: DB_PASSWORD`],
    ['indentless', value => `env:\n- name: DB_PASSWORD\n  value: ${JSON.stringify(value)}`],
    ['quoted', value => `'env':\n  - 'name': 'DB_PASSWORD'\n    'value': ${JSON.stringify(value)}`],
    ['flow', value => `env: [{name: DB_PASSWORD, value: ${JSON.stringify(value)}}]`],
    ['nested', value => `spec:\n  containers:\n    - name: app\n      env:\n        - name: DB_PASSWORD\n          value: ${JSON.stringify(value)}`]
  ]) {
    test(`QA300 isolated env ${name} ${format}`, async () => {
      await policy('deployment.yaml', wrap(env(marker)), 'block')
      for (const value of ['$DB_PASSWORD', '${DB_PASSWORD}', '$(DB_PASSWORD)', '{{ .Values.db.password }}']) {
        await policy('deployment.yaml', wrap(env(value)), 'allow')
      }
    })
  }
  test(`QA300 invalid outer document keeps env ownership ${name}`, async () => {
    for (const publicEnv of [
      `env:\n  - name: DB_PASSWORD\n  - name: LOG_LEVEL\n    value: ${marker}`,
      `containers:\n  - env:\n      - name: DB_PASSWORD\n  - env:\n      - value: ${marker}`,
      `env:\n  - name: DB_PASSWORD\n    metadata:\n      value: ${marker}`,
      `description: |\n  env:\n    - name: DB_PASSWORD\n      value: ${marker}`,
      `description: >-\n  env:\n    - name: DB_PASSWORD\n      value: ${marker}`,
      `notes:\n  - |\n    env:\n      - name: DB_PASSWORD\n        value: ${marker}`,
      `notes: &notes |\n  env:\n    - name: DB_PASSWORD\n      value: ${marker}`,
      `description: "Public example\n  env:\n    - name: DB_PASSWORD\n      value: ${marker}\n  end"`,
      'env:\n  - name: DB_PASSWORD\n    valueFrom:\n      secretKeyRef:\n        name: db\n        key: password'
    ]) await policy('deployment.yaml', wrap(publicEnv), 'allow')
    await policy('deployment.yaml', wrap(`env:\n  - name: DB_PASSWORD\n    value: ${marker}\n    valueFrom:\n      secretKeyRef:\n        name: db\n        key: password`), 'block')
    await policy('deployment.yaml', wrap(`env:\n  - name: DB_PASSWORD\n    value: |-\n      ${marker}`), 'block')
    await policy('deployment.yaml', wrap(`containers: [{env: [{name: DB_PASSWORD, value: ${marker}}]}]`), 'block')
  })
}
test('QA300 duplicate env sections cannot overwrite an earlier literal', async () => {
  await policy('deployment.yaml', `env:\n  - name: DB_PASSWORD\n    value: ${marker}\nenv:\n  - name: LOG_LEVEL\n    value: debug`, 'block')
})
test('QA300 ambiguous env entries require review without guessing name/value ownership', async () => {
  for (const content of [
    `env:\n  - name: DB_PASSWORD\n    value: ${marker}\n    value: public`,
    `meta: !Ref Db\nenv:\n  - name: DB_PASSWORD\n    value: !Custom ${marker}`,
    `env:\n  - name: DB_PASSWORD\n    value: [${marker}`
  ]) await policy('deployment.yaml', content, 'review')
})
