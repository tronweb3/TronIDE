/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
/* eslint-disable no-template-curly-in-string */
const test = require('node:test')
const assert = require('node:assert/strict')
const { load } = require('./fixtures/qa-credential-modules.cjs')
const { assertPublicAIFile } = load('libs/remix-code-reader/src/services/aiFilePrivacy.js')
const { exportWorkspaceSource } = load('apps/remix-ide/src/app/files/workspace-source-export.js')

const marker = 'QaFixture2026'
const variable = '"$DB_PASSWORD"'
async function check (file, content, expected) {
  let state
  try { state = assertPublicAIFile(file, content) ? 'review' : 'allow' } catch (error) {
    assert.match(error.message, /Credential and wallet/)
    state = 'block'
  }
  if (expected === 'protected') assert.notEqual(state, 'allow')
  else assert.equal(state, expected)
  const files = { [file]: content, 'Public.sol': 'contract Public {}' }
  const bundle = await exportWorkspaceSource.call({
    _workspaceBundleName: () => 'qa298-ci',
    _captureWorkspaceMutationContext: () => ({ workspace: 'qa298-ci', generation: 1 }),
    _collectWorkspaceBundleFiles: async () => ({ files: { ...files }, skipped: [] }),
    openedFiles: {},
    currentFile: () => file
  })
  assert.deepEqual({ ...bundle.files }, state === 'block' ? { 'Public.sol': files['Public.sol'] } : files)
  assert.deepEqual(bundle.warnings.map(w => w.path), state === 'block' ? [file] : [])
  assert.deepEqual(bundle.safetyWarnings.map(w => w.path), state === 'review' ? [file] : [])
  assert.ok(!JSON.stringify([...bundle.warnings, ...bundle.safetyWarnings]).includes(marker))
}

const contexts = [
  ['Jenkinsfile', cmd => "pipeline { stages { stage('test') { steps {\n  sh '" + cmd + "'\n} } } }"],
  ['Jenkinsfile.ci', cmd => 'echo "building ${env.BRANCH_NAME}"\n' + "sh '" + cmd + "'"],
  ['Jenkinsfile.release', cmd => "sh('''\n" + cmd + "\n''')"],
  ['.drone.yml', cmd => 'kind: pipeline\nsteps:\n  - name: backup\n    commands:\n      - ' + cmd],
  ['Taskfile.yml', cmd => 'tasks:\n  migrate:\n    cmds:\n      - ' + cmd],
  ['tools/Taskfile', cmd => 'tasks: {migrate: {cmds: [' + JSON.stringify(cmd) + ']}}'],
  ['Taskfile.dist.yaml', cmd => 'tasks:\n  migrate:\n    cmds:\n      - cmd: ' + cmd],
  ['roles/db/tasks/main.yml', cmd => '- name: backup\n  shell: ' + cmd],
  ['ansible/playbook.yaml', cmd => '- hosts: db\n  tasks:\n    - name: backup\n      ansible.builtin.shell:\n        cmd: |\n          ' + cmd]
]

for (const [path, wrap] of contexts) {
  test('QA298 Nov18 command references and neighboring literals: ' + path, async () => {
    await check(path, wrap('PGPASSWORD=' + variable + ' psql sample'), 'allow')
    await check(path, wrap('PGPASSWORD=' + variable + ' pg_dump sample'), 'allow')
    await check(path, wrap('DB_PASSWORD=' + variable + ' npm run migrate'), 'allow')
    await check(path, wrap('PGPASSWORD="' + marker + '" pg_dump sample'), 'block')
    await check(path, wrap('PGPASSWORD=' + variable + ' DB_PASSWORD="' + marker + '" pg_dump sample'), 'block')
    await check(path, wrap('PGPASSWORD="${DB_PASSWORD}-' + marker + '" pg_dump sample'), 'protected')
    await check(path, wrap('PGPASSWORD="${DB_PASSWORD:-' + marker + '}" pg_dump sample'), 'protected')
  })
}

for (const [id, content] of [
  ['variables', 'variables:\n  DB_PASSWORD: $(db_password)'],
  ['step env', 'steps:\n  - script: echo migrating\n    env:\n      DB_PASSWORD: "$(Db.Password)"'],
  ['flow', "variables: { DB_PASSWORD: '$(Db.Password)' }"],
  ['stages and jobs', 'stages:\n- stage: ci\n  jobs:\n  - job: build\n    steps:\n    - script: echo ok\n      env:\n        DB_PASSWORD: $(secretVar)']
]) {
  test('QA298 Nov18 Azure expands whole macros in ' + id, async () => {
    await check('ci/azure-pipelines.yml', content, 'allow')
    await check('ci/azure-pipelines.yml', content + '\nother:\n  DB_PASSWORD: "' + marker + '"', 'block')
    await check('ci/azure-pipelines.yml', content.replace(/\$\([\w.]+\)/, '$(DB_PASSWORD)' + marker), 'protected')
    await check('ci/azure-pipelines.yml', content.replace(/\$\([\w.]+\)/, '$(DB_PASSWORD ' + marker + ')'), 'protected')
  })
}

for (const [id, file, content] of [
  ['ordinary YAML', 'data.yml', 'variables:\n  DB_PASSWORD: $(DB_PASSWORD)'],
  ['Azure non-variable data', 'azure-pipelines.yml', 'metadata:\n  DB_PASSWORD: "$(DB_PASSWORD)"'],
  ['Azure nested metadata', 'azure-pipelines.yml', 'steps:\n  - metadata:\n      env:\n        DB_PASSWORD: "$(DB_PASSWORD)"'],
  ['Azure root env', 'azure-pipelines.yml', 'env:\n  DB_PASSWORD: "$(DB_PASSWORD)"'],
  ['Azure job misplaced under step', 'azure-pipelines.yml', 'steps:\n- jobs:\n  - variables:\n      DB_PASSWORD: "$(DB_PASSWORD)"'],
  ['Ansible sibling custom shell', 'roles/db/tasks/main.yml', '- shell: DB_PASSWORD="$DB_PASSWORD" npm run migrate\n  args: { executable: cmd.exe }'],
  ['Ansible mapping custom shell', 'roles/db/tasks/main.yml', "- shell: {cmd: 'DB_PASSWORD=\"$DB_PASSWORD\" npm run migrate', executable: myInterpreter}"],
  ['Drone settings', '.drone.yml', 'steps:\n- name: backup\n  settings:\n    commands:\n    - PGPASSWORD="$DB_PASSWORD" pg_dump sample'],
  ['Taskfile metadata', 'Taskfile.yml', 'tasks:\n  migrate:\n    vars:\n      cmds:\n      - DB_PASSWORD="$DB_PASSWORD" npm run migrate'],
  ['Ansible variables', 'roles/db/tasks/main.yml', '- name: data\n  vars:\n    shell: PGPASSWORD="$DB_PASSWORD" pg_dump sample'],
  ['Jenkins non-step string', 'Jenkinsfile', 'def note = \'PGPASSWORD="$DB_PASSWORD" pg_dump sample\''],
  ['Jenkins member', 'Jenkinsfile', 'object.sh \'PGPASSWORD="$DB_PASSWORD" pg_dump sample\''],
  ['Jenkins multi-line documentation', 'Jenkinsfile', 'def note = """\nsh \'PGPASSWORD="$DB_PASSWORD" pg_dump sample\'\n"""'],
  ['Jenkins concatenation', 'Jenkinsfile', 'sh \'PGPASSWORD="$DB_PASSWORD" pg_dump sample\' + dynamicSuffix'],
  ['Jenkins valid step next to data', 'Jenkinsfile', 'sh \'PGPASSWORD="$DB_PASSWORD" pg_dump sample\'\ndef note = \'DB_PASSWORD="' + marker + '"\''],
  ['Drone same text outside command', '.drone.yml', 'steps:\n- commands:\n  - PGPASSWORD="$DB_PASSWORD" pg_dump sample\n  settings:\n    example: PGPASSWORD="$DB_PASSWORD" pg_dump sample'],
  ['Taskfile shared anchor', 'Taskfile.yml', 'tasks:\n  migrate:\n    cmds:\n      - &both DB_PASSWORD="$DB_PASSWORD" npm run migrate\n    vars:\n      DB_PASS: *both']
]) {
  test('QA298 Nov18 retains credential protection in ' + id, () => check(file, content, 'protected'))
}
