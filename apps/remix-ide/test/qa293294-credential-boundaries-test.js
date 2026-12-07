/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
/* eslint-disable no-template-curly-in-string */
const test = require('node:test')
const assert = require('node:assert/strict')
const { load } = require('./fixtures/qa-credential-modules.cjs')
const { assertPublicAIFile } = load('libs/remix-code-reader/src/services/aiFilePrivacy.js')
const { exportWorkspaceSource } = load('apps/remix-ide/src/app/files/workspace-source-export.js')
const marker = 'QaLiteral2026'
async function policy (path, content, expected) {
  if (expected === 'block') assert.throws(() => assertPublicAIFile(path, content), /Credential and wallet/)
  else {
    let review
    assert.doesNotThrow(() => { review = assertPublicAIFile(path, content) })
    assert.equal(review, expected === 'review')
  }
  const files = { 'Public.sol': 'contract Public {}', [path]: content }
  const result = await exportWorkspaceSource.call({
    _workspaceBundleName: () => 'qa293294',
    _captureWorkspaceMutationContext: () => ({ workspace: 'qa293294', generation: 1 }),
    _collectWorkspaceBundleFiles: async () => ({ files, skipped: [] }),
    openedFiles: {},
    currentFile: () => path
  })
  assert.equal(result.files[path], expected === 'block' ? undefined : content)
  assert.deepEqual(result.safetyWarnings.map(x => x.path), expected === 'review' ? [path] : [])
  assert.deepEqual(result.warnings.map(x => x.path), expected === 'block' ? [path] : [])
  assert.ok(!JSON.stringify([...result.warnings, ...result.safetyWarnings]).includes(marker))
}
for (const runner of ['docker exec', 'docker container exec', 'docker compose exec', 'docker-compose exec', 'podman exec', 'podman container exec', 'podman compose exec']) {
  for (const flags of ['', '-it', '-ti', '-t', '-i -t', '--interactive --tty', '-itd', '-d', '-T', '--privileged', '-u root -w /tmp -e MODE=test -ti', '-ti --']) {
    test(`QA293 ${runner} ${flags}: literal review and reference allowance`, async () => {
      await policy('run.sh', `${runner} ${flags} db mysql -u root -p${marker}`, 'review')
      await policy('run.sh', `${runner} ${flags} db mysql -u root -p"$MYSQL_ROOT_PASSWORD"`, 'allow')
    })
  }
}
for (const invocation of ['run --rm', '-f prod.yml exec', '--file prod.yml exec', '--file=prod.yml exec', '--verbose exec', '--project-name qa exec', 'run --rm -p 8080:80', '-f prod.yml run --rm']) {
  test(`QA293 returned: docker-compose ${invocation} retains nested credential checks`, async () => {
    await policy('run.sh', `docker-compose ${invocation} db mysql -u root -p${marker}`, 'review')
    await policy('run.sh', `docker-compose ${invocation} db mysql -u root -p"$MYSQL_ROOT_PASSWORD"`, 'allow')
    await policy('README.md', '```sh\n' + `docker-compose ${invocation} db curl -u qa:${marker}` + '\n```', 'review')
    await policy('run.sh', `docker-compose ${invocation} db echo public`, 'allow')
  })
}
for (const flags of ['-t', '-tt', '-T', '-A -C -q', '-N', '-p 2222 -i key -tt', '-o StrictHostKeyChecking=no -tt']) {
  test(`QA293 ssh ${flags}`, async () => {
    await policy('run.sh', `ssh ${flags} host "curl -u qa:${marker}"`, 'review')
    await policy('run.sh', `ssh ${flags} host "curl -u qa:${marker}"; echo done`, 'review')
    await policy('run.sh', `ssh ${flags} host 'curl -u "qa:$PASSWORD"'`, 'allow')
    await policy('run.sh', `ssh ${flags} host curl -u qa:${marker}`, 'review')
  })
}
for (const wrap of [x => x, x => JSON.stringify(x), x => JSON.stringify(x) + ' # probe', x => "'" + x + "'", x => JSON.stringify(['CMD-SHELL', x])]) {
  test('QA293 Compose healthcheck string/array preserves literal/reference distinction', async () => {
    const prefix = 'services:\n  db:\n    healthcheck:\n      test: '
    await policy('docker-compose.yml', prefix + wrap(`mysqladmin ping -u root -p${marker}`), 'review')
    await policy('docker-compose.yml', prefix + wrap('mysqladmin ping -u root -p"$$MYSQL_ROOT_PASSWORD"'), 'allow')
  })
}
test('QA293 ordinary test data and container port flags remain public', async () => {
  await policy('config.yml', `test: mysqladmin ping -p${marker}`, 'allow')
  await policy('run.sh', 'docker run -p 8080:80 nginx', 'allow')
})
for (const name of ['MYSQL_ROOT_PASSWORD', 'MYSQL_PASSWORD', 'DB_PASSWORD', 'POSTGRES_PASSWORD', 'dbPassword', 'password']) {
  for (const wrap of [v => `${name}: ${v}`, v => `${name}: "${v}"`, v => `- ${name}=${v}`]) {
    test(`QA294 ${wrap(name)} literals excluded, references allowed`, async () => {
      const prefix = 'services:\n  db:\n    environment:\n      '
      await policy('docker-compose.yml', prefix + wrap(marker), 'block')
      await policy('docker-compose.yml', prefix + wrap('${' + name + '}'), 'allow')
      await policy('docker-compose.yml', prefix + wrap('$' + name), 'allow')
    })
  }
}
test('QA294 identifier substrings stay public', async () => {
  await policy('config.yml', 'passwordless: enabled\npwdirectory: /tmp', 'allow')
})
for (const [path, content] of [
  ['docker-compose.yml', 'services:\n  db:\n    environment:\n      MYSQL_ROOT_PASSWORD_FILE: /run/secrets/mysql-root\n      POSTGRES_PASSWORD_FILE: /run/secrets/postgres'],
  ['docker-compose.yml', 'services:\n  db:\n    environment:\n      MYSQL_ALLOW_EMPTY_PASSWORD: "yes"'],
  ['labels.json', JSON.stringify({ forgot_password: 'Forgot your password?', passwordField: 'Account password input' })],
  ['config.js', 'const passwordField = "password-input"; const PASSWORD_MIN_LENGTH = 8;'],
  ['run.sh', 'aws ecr get-login-password | docker login --username AWS --password-stdin registry.example.com'],
  ['run.sh', 'aws ecr get-login-password | podman login --username AWS --password-stdin registry.example.com']
]) {
  test(`QA294 returned: public password metadata and stdin switches (${content})`, async () => {
    await policy(path, content, 'allow')
  })
}
test('QA294 metadata exemptions do not hide adjacent password values or literal stdin', async () => {
  await policy('docker-compose.yml', `services:\n  db:\n    environment:\n      MYSQL_ROOT_PASSWORD_FILE: /run/secrets/mysql-root\n      MYSQL_PASSWORD: ${marker}`, 'block')
  for (const name of ['servicePassword', 'oldPassword', 'generated_password']) {
    await policy('config.json', JSON.stringify({ [name]: marker }), 'block')
  }
  for (const command of ['docker', 'podman']) {
    await policy('run.sh', `printf '%s' ${marker} | ${command} login --username qa --password-stdin registry.example.com`, 'review')
    await policy('run.sh', `printf '%s' "$PASSWORD" | ${command} login --username qa --password-stdin registry.example.com`, 'allow')
  }
})

for (const [name, label] of [
  ['reset_password', '重置密码'], ['new_password', '新密码'], ['confirm_password', '确认密码'],
  ['resetPassword', 'Reset password'], ['newPassword', '新密碼'], ['confirmPassword', '確認密碼'],
  ['forgot_password', 'Forgot your password?'], ['forgot_pass', 'Forgot your password?']
]) {
  test(`QA294 second return: ${name} label and actual password are distinct`, async () => {
    await policy('labels.json', JSON.stringify({ [name]: label }), 'allow')
    await policy('labels.json', JSON.stringify({ [name]: marker }), 'block')
    await policy('labels.json', JSON.stringify({ [name]: label, DB_PASSWORD: marker }), 'block')
    await policy('docker-compose.yml', `${name}: "${label}"`, 'block')
  })
}
for (const name of ['MYSQL_RANDOM_ROOT_PASSWORD', 'MARIADB_ALLOW_EMPTY_ROOT_PASSWORD', 'MYSQL_ALLOW_EMPTY_PASSWORD', 'REQUIRE_PASSWORD', 'requirePassword']) {
  for (const [path, wrap] of [
    ['docker-compose.yml', value => `services:\n  db:\n    environment:\n      ${name}: ${value}`],
    ['docker-compose.yml', value => `services:\n  db:\n    environment:\n      - ${name}=${value}`],
    ['config.json', value => JSON.stringify({ [name]: value })],
    ['run.sh', value => `${name}=${value} tool`],
    ['deploy.yaml', value => `env:\n  - name: ${name}\n    value: ${value}`]
  ]) {
    test(`QA294 second return: boolean flag ${name} in ${path} ${wrap('')}`, async () => {
      for (const value of ['true', 'false', 'yes', 'no', 'on', 'off', '0', '1']) await policy(path, wrap(value), 'allow')
      if (path !== 'config.json') await policy(path, wrap('"yes"'), 'allow')
      await policy(path, wrap(marker), 'block')
      await policy(path, wrap('yes' + marker), 'block')
    })
  }
}
for (const name of ['changePassword', 'reset_password', 'forgot_password']) {
  test(`QA294 second return: ${name} route is public but values remain protected`, async () => {
    await policy('routes.js', `const routes = { ${name}: '/account/password' };`, 'allow')
    await policy('routes.json', JSON.stringify({ [name]: '/account/password' }), 'allow')
    await policy('routes.js', `const routes = { ${name}: '${marker}' };`, 'block')
    await policy('docker-compose.yml', `${name}: /account/password`, 'block')
  })
}
test('QA294 second return: flag values never whitelist an actual password owner', async () => {
  for (const value of ['true', 'false', 'yes', '1', '/account/password']) await policy('config.yml', `DB_PASSWORD: ${value}`, 'block')
})
