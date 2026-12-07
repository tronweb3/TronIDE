/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
/* eslint-disable no-template-curly-in-string -- Synthetic, inert configuration fixtures. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { load } = require('./fixtures/qa-credential-modules.cjs')
const { assertPublicAIFile } = load('libs/remix-code-reader/src/services/aiFilePrivacy.js')
const { exportWorkspaceSource } = load('apps/remix-ide/src/app/files/workspace-source-export.js')

const marker = 'QaLocalOnly303Fixture'
const helper = (name, body) => '{{- define "sample.' + name + '" -}}\n' + body + '\n{{- end -}}'
const command = value => 'mysql -h db -u root -p' + value
const fixtures = [
  ['Helm helper sequence', 'templates/_helpers.tpl', value => helper('common', '- name: DB_PASSWORD\n  value: ' + value), marker, '{{ .Values.db.password | quote }}'],
  ['Helm helper scalar output', 'templates/_helpers.tpl', value => helper('password', value), marker, '{{ .Values.db.password | quote }}'],
  ['Helm helper quoted constant', 'templates/_helpers.tpl', value => helper('password', '{{ ' + value + ' | quote }}'), '"' + marker + '"', '.Values.db.password'],
  ['CloudFormation independent intrinsic', 'ecs.yaml', value => 'ContainerDefinitions:\n- Image: !Sub "${Repo}:latest"\n  Environment:\n  - Name: DB_PASSWORD\n    Value: ' + value, marker, '!Ref DbPassword'],
  ['CloudFormation flow entry', 'ecs.yaml', value => 'ContainerDefinitions:\n- Image: !Sub "${Repo}:latest"\n  Environment: [{Name: DB_PASSWORD, Value: ' + value + '}]', marker, '!Ref DbPassword'],
  ['Helm values file', 'values.yaml.gotmpl', value => 'db:\n  password: ' + value, marker, '{{ .Values.db.password | quote }}'],
  ['Jenkins regex before step', 'Jenkinsfile', value => 'def branch = ~/^feature\\/[^ ]+$/\nsh \'' + command(value) + '\'', marker, '"$DB_PASSWORD"'],
  ['Jenkins nested GString before step', 'Jenkinsfile', value => 'echo "${env.X ?: \'fallback\'}"\nsh \'' + command(value) + '\'', marker, '"$DB_PASSWORD"'],
  ['Jenkins double quote nested in earlier expression', 'Jenkinsfile.ci', value => 'echo "${env.X ?: "fallback"}"\nsh \'' + command(value) + '\'', marker, '"$DB_PASSWORD"'],
  ['Jenkins double quoted sh', 'Jenkinsfile', value => 'sh "' + command(value) + '"', marker, '\\$DB_PASSWORD'],
  ['Ansible unrelated anchor', 'roles/db/tasks/main.yml', value => '- name: &title check\n  shell: ' + command(value), marker, '"$DB_PASSWORD"'],
  ['Ansible task alias', 'ansible/playbook.yml', value => '- hosts: all\n  vars:\n    shared: &backup\n      shell: ' + command(value) + '\n  tasks:\n  - *backup', marker, '"$DB_PASSWORD"'],
  ['Ansible merged task', 'ansible/playbook.yml', value => '- hosts: all\n  vars:\n    shared: &backup\n      shell: ' + command(value) + '\n  tasks:\n  - <<: *backup', marker, '"$DB_PASSWORD"'],
  ['Ansible inert vault sibling', 'roles/db/tasks/main.yml', value => '- vars:\n    note: !vault |\n      ENCRYPTED_FIXTURE\n  shell: ' + command(value), marker, '"$DB_PASSWORD"'],
  ['Cirrus unrelated anchor', '.cirrus.yml', value => 'description: &title Build\ntask:\n  backup_script: ' + command(value), marker, '"$DB_PASSWORD"'],
  ['Cirrus whole task alias', '.cirrus.yml', value => 'common: &backup\n  backup_script: ' + command(value) + '\ntask: *backup', marker, '"$DB_PASSWORD"'],
  ['Cirrus merged task', '.cirrus.yml', value => 'common: &backup\n  backup_script: ' + command(value) + '\ntask:\n  <<: *backup', marker, '"$DB_PASSWORD"'],
  ['Cirrus inert vault sibling', '.cirrus.yml', value => 'description: !vault encrypted-fixture\ntask:\n  backup_script: ' + command(value), marker, '"$DB_PASSWORD"'],
  ['Go MySQL DSN variable', 'db.go', value => 'package app\nfunc connect() { dsn := ' + value + '; _ = dsn }', '"app:' + marker + '@tcp(db:3306)/app"', 'os.Getenv("DB_DSN")'],
  ['Go raw MySQL DSN', 'db.go', value => 'var dsn = ' + value, '`app:' + marker + '@unix(/tmp/mysql.sock)/app`', '"app@tcp(db:3306)/app"'],
  ['Go sql.Open DSN compatibility', 'db.go', value => 'db, err := sql.Open("mysql", ' + value + ')', '"app:' + marker + '@tcp(db:3306)/app"', 'os.Getenv("DB_DSN")'],
  ['PowerShell variable', 'setup.ps1', value => '$Password = ' + value, "'" + marker + "'", '$env:DB_PASSWORD'],
  ['PowerShell double quoted variable', 'setup.ps1', value => '$Password = "' + value + '"', marker, '$env:DB_PASSWORD'],
  ['Maven property element', 'pom.xml', value => '<properties><db.password>' + value + '</db.password></properties>', marker, '${env.DB_PASSWORD}']
]
async function check (path, content, expected) {
  let verdict
  try { verdict = assertPublicAIFile(path, content) ? 'review' : 'allow' } catch (error) {
    assert.match(error.message, /Credential and wallet/)
    verdict = 'block'
  }
  if (expected === 'protected') assert.notEqual(verdict, 'allow')
  else assert.equal(verdict, expected)
  const files = { [path]: content, 'Public.sol': 'contract Public {}' }
  const bundle = await exportWorkspaceSource.call({
    _workspaceBundleName: () => 'qa303',
    _captureWorkspaceMutationContext: () => ({ workspace: 'qa303', generation: 1 }),
    _collectWorkspaceBundleFiles: async () => ({ files: { ...files }, skipped: [] }),
    openedFiles: {},
    currentFile: () => path
  })
  assert.deepEqual({ ...bundle.files }, verdict === 'block' ? { 'Public.sol': files['Public.sol'] } : files)
  assert.deepEqual(bundle.warnings.map(w => w.path), verdict === 'block' ? [path] : [])
  assert.deepEqual(bundle.safetyWarnings.map(w => w.path), verdict === 'review' ? [path] : [])
  assert.ok(!JSON.stringify([...bundle.warnings, ...bundle.safetyWarnings]).includes(marker))
}
for (const [name, path, wrap, literal, reference] of fixtures) {
  test('QA303 returned ' + name, async () => {
    await check(path, wrap(literal), 'protected')
    await check(path, wrap(reference), 'allow')
  })
}

// The Nov 19 follow-up is about complete references and UI/key metadata.
// Each public case has a matching concrete or partially concrete control.
const gotmpl = value => 'db:\n  password: ' + value
const cfEnv = value => 'Resources:\n  Task:\n    Properties:\n      ContainerDefinitions:\n      - Environment:\n        - Name: DB_PASSWORD\n          Value: ' + value
for (const [label, value] of [
  ['requiredEnv', '{{ requiredEnv "DB_PASSWORD" }}'], ['env', '{{ env "X" | quote }}'],
  ['Environment Values', '"{{ .Environment.Values.db.password }}"'], ['StateValues', '{{ .StateValues.x | quote }}'],
  ['vault locator', 'ref+vault://secret/data/db#/password'], ['quoted vault locator', "'ref+vault://secret/data/db?version=3#/password'"]
]) {
  test('QA303 follow-up Helmfile ' + label, async () => {
    await check('values.yaml.gotmpl', gotmpl(value), 'allow')
    await check('values.yaml.gotmpl', gotmpl(value) + '\nbackup:\n  password: ' + marker, 'block')
  })
}
test('QA303 follow-up Helmfile literal portions are not references', async () => {
  for (const value of ['{{ requiredEnv "DB_PASSWORD" | default "' + marker + '" }}', '{{ env "X" }}-' + marker,
    'ref+vault://secret/data/db?secret_id=' + marker + '#/key', '{{ .StateValues.x }}\n    ' + marker,
    '{{ .Environment.Values.x }}-' + marker]) await check('values.yaml.gotmpl', gotmpl(value), 'protected')
})
for (const [label, value] of [
  ['secure parameter', '"{{resolve:ssm-secure:/project/db/password:2}}"'],
  ['GetAtt', '!GetAtt Database.MasterUserSecret.SecretArn'], ['ImportValue', '!ImportValue Shared-DbPassword'],
  ['GetAtt long form', '{Fn::GetAtt: [Database, SecretArn]}'], ['ImportValue long form', '{Fn::ImportValue: Shared-DbPassword}']
]) {
  test('QA303 follow-up CloudFormation ' + label, async () => {
    await check('stack.yml', cfEnv(value), 'allow')
    await check('stack.yml', cfEnv(value) + '\n        - Name: DB_PASSWORD\n          Value: ' + marker, 'block')
  })
}
test('QA303 follow-up CloudFormation preserves concrete data and incomplete references', async () => {
  for (const value of ['"!GetAtt Database.SecretArn"', '"{{resolve:ssm-secure:/db/password:3}}-' + marker + '"',
    '!GetAtt not-valid-attribute', '{Fn::GetAtt: [Database, SecretArn], literal: ' + marker + '}']) {
    await check('stack.yml', cfEnv(value), 'protected')
  }
})
test('QA303 follow-up CloudFormation single-key Ref is a lookup in a flow environment', async () => {
  await check('stack.yml', 'Environment: [{Name: DB_PASSWORD, Value: {Ref: DbPassword}}]', 'allow')
})
test('QA303 follow-up CloudFormation Ref is not an arbitrary or quoted mapping', async () => {
  for (const value of ['{Ref: DbPassword, extra: ' + marker + '}', '"{Ref: DbPassword}"', '{Ref: invalid.id}']) {
    await check('stack.yml', 'Environment: [{Name: DB_PASSWORD, Value: ' + value + '}]', 'protected')
  }
})
const goDSN = (format, ...args) => 'dsn := fmt.Sprintf("' + format + '", ' + args.join(', ') + ')'
for (const [label, name, ref, literal] of [
  ['tag', '!Sub "DB_PASSWORD"', '!Sub "${DbPassword}"', '!Sub "' + marker + '"'],
  ['object', '{"Fn::Sub": "DB_PASSWORD"}', '{"Fn::Sub": "${DbPassword}"}', '{"Fn::Sub": "' + marker + '"}']
]) {
  test('QA303 ECS substitution ' + label, async () => {
    const entry = value => cfEnv(value).replace('Name: DB_PASSWORD', 'Name: ' + name)
    await check('stack.yml', entry(ref), 'allow')
    await check('stack.yml', entry(marker), 'block')
    await check('stack.yml', entry(literal), 'block')
    await check('stack.yml', entry('!Sub ["${DbPassword}", {DbPassword: "' + marker + '"}]'), 'block')
    await check('stack.yml', entry('!Sub ["${X}", {X: "' + marker + '"}]'), 'block')
    await check('stack.yml', entry('!Sub "${DbPassword}' + marker + '"'), 'block')
  })
}
test('QA303 CloudFormation long-form Ref Name and non-ECS Sub property', async () => {
  await check('stack.yml', cfEnv(marker).replace('Name: DB_PASSWORD', 'Name: {Ref: DB_PASSWORD}'), 'block')
  await check('rds.yml', 'Resources:\n  DB:\n    Properties:\n      MasterUserPassword: !Sub "${DbPassword}"', 'allow')
  await check('rds.yml', 'Resources:\n  DB:\n    Properties:\n      MasterUserPassword: !Sub "' + marker + '"', 'block')
})
test('QA303 CloudFormation Sub dynamic secretsmanager and ssm-secure references stay review', async () => {
  await check('stack.yml', cfEnv('!Sub "{{resolve:secretsmanager:${DbSecret}:SecretString:password}}"'), 'review')
  await check('stack.yml', cfEnv('!Sub "{{resolve:ssm-secure:/app/${Env}/password:2}}"'), 'review')
  await check('stack.yml', cfEnv('!Sub "{{resolve:secretsmanager:${DbSecret}:SecretString:password}}-' + marker + '"'), 'block')
})
test('QA303 Go resumes at the next line after incomplete source', async () => {
  const incomplete = 'var unfinished = "unfinished\\ntext\n'
  await check('db.go', incomplete + 'var dsn = "app@tcp(localhost)/db"', 'allow')
  await check('db.go', incomplete + 'var dsn = "app:' + marker + '@tcp(localhost)/db"', 'block')
})
const pattern = '%s:%s@tcp(%s)/%s'
for (const [label, content] of [
  ['format arguments', goDSN(pattern, 'user', 'password', 'host', 'database')],
  ['format environment', goDSN(pattern, 'user', 'os.Getenv("DB_PASSWORD")', 'host', 'database')],
  ['format environment binding', 'p := os.Getenv("DB_PASSWORD")\n' + goDSN(pattern, 'user', 'p', 'host', 'database')],
  ['format field', goDSN(pattern, 'config.User', 'config.Password', 'config.Host', 'config.Name')],
  ['line comment example', '// Example DSN: "user:password@tcp(localhost:3306)/dbname"'],
  ['block comment example', '/* For example: dsn := "user:pass@tcp(db:3306)/example" */'],
  ['format comment example', '// fmt.Sprintf("%s:%s@tcp(%s)/%s", user, password, host, database)']
]) {
  test('QA303 follow-up Go ' + label, async () => {
    await check('db.go', content, 'allow')
    await check('db.go', content + '\nvar backup = "user:' + marker + '@tcp(localhost:3306)/test"', 'block')
  })
}
test('QA303 follow-up Go protects credential arguments, mixed data and real credentials in comments', async () => {
  for (const content of [
    goDSN('%s:%s-' + marker + '@tcp(%s)/%s', 'user', 'password', 'host', 'database'),
    goDSN(pattern, 'user', '"' + marker + '"', 'host', 'database'),
    goDSN(pattern, 'user', 'password + "' + marker + '"', 'host', 'database'),
    'p := "' + marker + '"\n' + goDSN(pattern, 'user', 'p', 'host', 'database'),
    'p := os.Getenv("DB_PASSWORD") + "' + marker + '"\n' + goDSN(pattern, 'user', 'p', 'host', 'database'),
    'dsn := "user:%s@tcp(db:3306)/example"', '// Historical DSN: "user:' + marker + '@tcp(db:3306)/app"'
  ]) await check('db.go', content, 'protected')
})
for (const [label, name, value] of [
  ['prompt', 'PasswordPrompt', 'Enter the database password'], ['header', 'ApiKeyHeader', 'TRON-PRO-API-KEY']
]) {
  test('QA303 follow-up PowerShell ' + label, async () => {
    await check('setup.ps1', '$' + name + ' = "' + value + '"', 'allow')
    for (const literal of ['"' + marker + '"', '"' + value + '" + "' + marker + '"']) {
      await check('setup.ps1', '$' + name + ' = ' + literal, 'protected')
    }
    await check('setup.ps1', '$' + name + ' = "' + value + '"\n$Password = "' + marker + '"', 'block')
  })
}
test('QA303 follow-up XML translates a login label, not a database password', async () => {
  await check('labels.xml', '<login.password>Password</login.password>', 'allow')
  await check('pom.xml', '<db.password>Password</db.password>', 'block')
  await check('labels.xml', '<login.password>' + marker + '</login.password>', 'block')
})
test('QA303 follow-up Helm secret key-name helper is not its value', async () => {
  await check('templates/_helpers.tpl', helper('secretKey', 'mysql-password'), 'allow')
  for (const content of [helper('secretKey', marker), helper('password', 'mysql-password'),
    helper('secretKey', 'mysql-password') + '\n' + helper('password', marker)]) await check('templates/_helpers.tpl', content, 'block')
})
test('QA303 keeps separate helper list entries and public scalar helpers public', async () => {
  await check('templates/_helpers.tpl', helper('common', '- name: DB_PASSWORD\n- name: LOG_LEVEL\n  value: info'), 'allow')
  await check('templates/_helpers.tpl', helper('imageName', 'qa-worker'), 'allow')
})
test('QA303 anchored and aliased shell commands are still inspected', async () => {
  await check('.cirrus.yml', 'task:\n  backup_script: &backup ' + command(marker), 'protected')
  await check('.cirrus.yml', 'example: &backup ' + command(marker) + '\ntask:\n  backup_script: *backup', 'protected')
})
test('QA303 only treats a Jenkins sh step in executable Groovy as a command', () => {
  const { jenkinsCIRegions } = load('libs/remix-code-reader/src/services/credential-ci.js')
  for (const prefix of [
    'def note = """\nsh \'echo plain\'\n"""',
    'def matcher = ~/line one\nsh \'echo plain\'\nline three/',
    'def note = $/line one\nsh \'echo plain\'\nline three/$',
    'echo "${env.X ?: "sh \'echo plain\'"}"',
    '// sh \'echo plain\'\n/* sh \'echo plain\' */',
    'object.sh "echo method"',
    'def half = total / 2'
  ]) {
    const steps = jenkinsCIRegions(prefix + '\nsh("echo actual")')
    assert.deepEqual(steps.map(step => step.payload), ['echo actual'])
  }
})
test('QA303 padded XML and template fields preserve later adjacent findings', async () => {
  // Ordinary editor alignment and incomplete fields; do not stress the UI.
  const pad = ' '.repeat(80)
  await check('pom.xml', '<note>' + pad + 'ok</note><db.password>' + pad + marker + pad + '</db.password>', 'protected')
  await check('pom.xml', '<note>' + pad + '</other>', 'allow')
  await check('templates/_helpers.tpl', helper('password', '{{' + pad + '.Values.db.password' + pad + '}}'), 'allow')
  await check('templates/_helpers.tpl', helper('public', '{{' + pad + '.Values.label }}') + '\n' + helper('password', marker), 'protected')
})

// Time complete, normally aligned public inputs through the actual file
// policy. The subprocess has a generous watchdog independent of machine
// speed; publish byte counts/times rather than asserting a flaky ratio.
function measureAlignedFiles () {
  const { assertPublicAIFile } = require(process.argv[1]).load('libs/remix-code-reader/src/services/aiFilePrivacy.js')
  const results = []
  for (const columns of [64, 128]) {
    const pad = ' '.repeat(columns)
    const rows = Array.from({ length: 32 }, (_, i) => i)
    const files = {
      'pom.xml': '<properties>\n' + rows.map(i => '<ui.column' + i + '>' + pad + 'public' + pad + '</ui.column' + i + '>').join('\n') + '\n</properties>',
      '_helpers.tpl': rows.map(i => '{{- define "app.title' + i + '" -}}\n{{' + pad + '.Values.ui.title | quote' + pad + '}}\n{{- end -}}').join('\n')
    }
    for (const [path, content] of Object.entries(files)) {
      const start = performance.now()
      require('node:assert/strict').equal(assertPublicAIFile(path, content), false)
      results.push({ path, columns, bytes: Buffer.byteLength(content), ms: Math.round(performance.now() - start) })
    }
  }
  process.stdout.write(JSON.stringify(results))
}
test('QA303 aligned XML and Helm files finish within the isolated scan budget', t => {
  const { spawnSync } = require('node:child_process')
  const measured = spawnSync(process.execPath, ['-e', '(' + measureAlignedFiles.toString() + ')()', require.resolve('./fixtures/qa-credential-modules.cjs')], { encoding: 'utf8', timeout: 30000 })
  assert.ifError(measured.error)
  assert.equal(measured.status, 0, measured.stderr)
  const results = JSON.parse(measured.stdout)
  assert.equal(results.length, 4)
  t.diagnostic(JSON.stringify(results))
})
