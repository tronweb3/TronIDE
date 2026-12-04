/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
/* eslint-disable no-template-curly-in-string -- Literal configuration examples. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { load } = require('./fixtures/qa-credential-modules.cjs')
const { assertPublicAIFile } = load('libs/remix-code-reader/src/services/aiFilePrivacy.js')
const { exportWorkspaceSource } = load('apps/remix-ide/src/app/files/workspace-source-export.js')
const marker = 'QaFixtureLocal303'
const cases = []
const add = (id, path, content, verdict) => cases.push({ id, path, content, verdict })
function pair (id, path, template, ref, literal = marker, verdict = 'protected') {
  add(id + ' literal', path, template.replace('@VALUE@', () => literal), verdict)
  add(id + ' reference', path, template.replace('@VALUE@', () => ref), 'allow')
}

pair('PHP define', 'wp-config.php', "<?php define('DB_PASSWORD', @VALUE@);", "getenv('DB_PASSWORD')", "'" + marker + "'")
pair('PHP array', 'config.php', "<?php return ['password' => @VALUE@];", "getenv('DB_PASSWORD')", "'" + marker + "'")
pair('PHP assignment', 'db.php', '<?php $password = @VALUE@;', "getenv('DB_PASSWORD')", "'" + marker + "'")
pair('Laravel default', 'config.php', "<?php return env('DB_PASSWORD', @VALUE@);", "getenv('DB_PASSWORD')", "'" + marker + "'")
pair('Maven', 'settings.xml', '<settings><server><password>@VALUE@</password></server></settings>', '${env.DB_PASSWORD}')
add('Spring XML literal fallback', 'settings.xml', '<password>${DB_PASSWORD:' + marker + '}</password>', 'block')
pair('Helm named password helper', 'templates/_helpers.tpl', '{{- define "app.password" -}}\n{{ @VALUE@ }}\n{{- end -}}', '.Values.db.password | quote', 'default "' + marker + '" .Values.db.password')
add('Helm named public helper', 'templates/_helpers.tpl', '{{- define "app.port" -}}{{ default "3306" .Values.port }}{{- end -}}', 'allow')
pair('Spring XML', 'spring.xml', '<beans><property value="@VALUE@" name="password"/></beans>', '${env.DB_PASSWORD}')
pair('Terraform', 'variables.tf', 'variable "db_password" {\n  description = "DB access"\n  default = @VALUE@\n}', 'var.db_password', '"' + marker + '"')
pair('Postman', 'dev.postman_environment.json', '{"values":[{"key":"password","value":"@VALUE@","type":"secret"}]}', '{{db_password}}')
pair('systemd', 'web.service', '[Service]\nEnvironment="DB_PASSWORD=@VALUE@"', '', marker, 'block')
pair('Ansible inventory', 'hosts.ini', '[servers]\nweb1 ansible_host=10.0.0.11 ansible_password=@VALUE@', '"{{ vault_db }}"')
pair('PowerShell', 'setup.ps1', 'ConvertTo-SecureString @VALUE@ -AsPlainText -Force', '$env:DB_PASSWORD', "'" + marker + "'")
pair('Go MySQL DSN', 'main.go', 'db, err := sql.Open("mysql", @VALUE@)', 'os.Getenv("DB_DSN")', '"app:' + marker + '@tcp(db:3306)/app"')
pair('Spring default', 'db.properties', 'spring.datasource.password=${@VALUE@}', 'DB_PASSWORD', 'DB_PASSWORD:' + marker)
for (const [name, line] of [
  ['quiet', 'docker run --rm -q mysql:8 mysql'], ['TLS', 'docker --tls run mysql:8 mysql'],
  ['compose dry run', 'docker compose --dry-run run db mysql'], ['podman replace', 'podman run --replace --rmi mysql:8 mysql'],
  ['entrypoint', 'docker run --entrypoint mysql mysql:8'], ['attached entrypoint', 'docker run --entrypoint=/bin/mysql mysql:8']
]) pair('container ' + name, 'start.sh', line + ' -h db -u root -p@VALUE@', '"$DB_PASSWORD"')
for (const [name, path, template] of [
  ['Azure bash', 'azure-pipelines.yml', 'steps:\n  - bash: mysql -h db -p@VALUE@'],
  ['Ansible shell', 'roles/db/tasks/main.yml', '- shell: mysql -h db -p@VALUE@'],
  ['Jenkins sh', 'Jenkinsfile', "sh 'mysql -h db -p@VALUE@'"],
  ['Cirrus', '.cirrus.yml', 'task:\n  backup_script: mysql -h db -p@VALUE@']
]) pair(name, path, template, '"$DB_PASSWORD"')
for (const path of ['deployment.yml', 'values.yaml.gotmpl', 'templates/_helpers.tpl']) {
  pair('Helm default ' + path, path, 'env:\n  - name: DB_PASSWORD\n    value: {{ @VALUE@ | quote }}', '.Values.db.password', '.Values.db.password | default "' + marker + '"')
  pair('Helm prefix default ' + path, path, 'env:\n  - name: DB_PASSWORD\n    value: {{ @VALUE@ }}', '.Values.db.password', 'default "' + marker + '" .Values.db.password')
}
pair('ECS environment', 'task.json', '{"containerDefinitions":[{"environment":[{"name":"DB_PASSWORD","value":"@VALUE@"}]}]}', '${DB_PASSWORD}')
pair('CloudFormation Environment', 'task.yml', 'ContainerDefinitions:\n  - Environment:\n      - Name: DB_PASSWORD\n        Value: @VALUE@', '!Ref DBPassword')
add('malformed prefix conservatively protected', 'deployment.yml', 'broken: "open quote\nenv:\n  - name: DB_PASSWORD\n    value: "' + marker + '"', 'protected')
add('unrelated Terraform default', 'variables.tf', 'variable "db_password" { sensitive = true }\nvariable "greeting" { default = "hello" }', 'allow')
add('explicit key comment', 'deploy.js', '// deployer key (nile): 0x' + 'ab'.repeat(32), 'protected')
add('unrelated bytes32', 'abi.sol', 'bytes32 constant ROLE = 0x' + 'ab'.repeat(32) + ';', 'allow')

const metadata = [
  ['apiKeyHeader', 'TRON-PRO-API-KEY'], ['privateKeyPath', './keys/deployer.pem'], ['accessTokenLifetime', '3600'],
  ['ansible_ssh_private_key_file', '~/.ssh/id_ed25519'], ['private_key_file', '/secure/deploy.pem'], ['api_key_env', 'TRONGRID_API_KEY'],
  ['privateKeyEnv', 'PRIVATE_KEY'], ['accessTokenUrl', 'https://login.example/oauth/token'], ['apiKeyRequired', 'true'],
  ['privateKeyFormat', 'hex'], ['secret_key_algorithm', 'HS256']
]
for (const [key, value] of metadata) {
  add('metadata ' + key, 'config/tron.yml', key + ': ' + value, 'allow')
  add('metadata sibling ' + key, 'config/tron.yml', key + ': ' + value + '\napiKey: ' + marker, 'block')
}
add('selector', 'deployment.yaml', 'env:\n  - name: API_KEY\n    valueFrom:\n      secretKeyRef: {name: api-secrets, key: jwt}', 'allow')
add('ExternalSecret key', 'external.yaml', 'kind: ExternalSecret\nspec:\n  data:\n    - secretKey: password\n      remoteRef: {key: db/password}', 'allow')
add('secret before metadata', 'config/tron.yml', 'apiKey: ' + marker + '\nprivateKeyPath: ./keys/export.pem', 'block')
add('Kubernetes user bearer in default kubeconfig', '.kube/config', 'users:\n  - name: qa\n    user:\n      token: QAFIXTURE', 'block')
pair('Postman standalone secret row', 'local.postman_environment.json', '{"key":"password","value":"@VALUE@","type":"secret"}', '{{db_password}}')
add('ordinary secretKey', 'app.yml', 'secretKey: ' + marker, 'block')
const schema = '{"type":"string","minLength":8}'
add('JSON Schema', 'schema.json', '{"$schema":"https://json-schema.org/draft/2020-12/schema","properties":{"password":' + schema + '}}', 'allow')
add('JSON Schema literal default', 'schema.json', '{"properties":{"password":{"type":"string","default":"' + marker + '"}}}', 'protected')
add('OpenAPI field', 'openapi.yaml', 'openapi: 3.0.3\ncomponents:\n  schemas:\n    Login:\n      properties:\n        password: {type: string, format: password}', 'allow')
add('OpenAPI scheme', 'openapi.yaml', 'openapi: 3.0.3\ncomponents:\n  securitySchemes:\n    apiKey: {type: apiKey, in: header, name: TRON-PRO-API-KEY}', 'allow')
for (const [id, path, content] of [
  ['Azure macro', 'azure-pipelines.yml', 'variables:\n  apiKey: $(trongridApiKey)'],
  ['Azure expression', 'azure-pipelines.yml', 'variables:\n  apiKey: $[variables.pw]'],
  ['CloudFormation ref', 'template.yml', 'api_key: !Ref ApiKey'],
  ['CloudFormation secret', 'template.yml', 'api_key: "{{resolve:secretsmanager:db:SecretString:apiKey}}"'],
  ['Concourse', 'pipeline.yml', 'api_key: ((secret))'], ['1Password', 'config.yml', 'api_key: op://Prod/db/password'],
  ['Vault', 'config.yml', 'api_key: vault:secret/data/db#password'],
  ['KeyVault', 'app.yml', 'api_key: "@Microsoft.KeyVault(SecretUri=https://qa.vault.azure.net/secrets/db)"'],
  ['null', 'config.yml', 'api_key: null'], ['tilde', 'config.yml', 'api_key: ~'], ['mask', 'config.yml', 'api_key: "********"'],
  ['node-config', 'config/custom-environment-variables.json', '{"privateKey":"PRIVATE_KEY"}'],
  ['Helm Secret', 'templates/db-secret.yml', 'kind: Secret\ndata:\n  password: {{ .Values.db.password | b64enc | quote }}'],
  ['UI hints', 'src/locales/en.json', '{"api_key_hint":"Paste your TronGrid API key","private_key_warning":"切勿泄露私钥"}'],
  ['INI reference', 'config.ini', '[credentials]\napi_key=${TRONGRID_API_KEY}']
]) {
  add(id, path, content, 'allow')
  const mixed = path.endsWith('.json') ? JSON.stringify({ ...JSON.parse(content), apiKey: marker }) : content + '\napiKey: ' + marker
  add(id + ' literal sibling', path, mixed, 'block')
}
add('node-config concrete value', 'config/custom-environment-variables.json', '{"privateKey":"' + marker + '"}', 'block')
add('Helm Secret literal default', 'templates/db-secret.yml', 'kind: Secret\ndata:\n  password: {{ .Values.db.password | default "' + marker + '" | b64enc }}', 'protected')
add('ordinary literal called private key', 'app.yml', 'private_key: ' + JSON.stringify('ab'.repeat(32)), 'block')
add('short named provider token', 'settings.env', 'GITHUB_TOKEN=QAFIXTURE', 'block')
add('password-like new name', 'settings.env', 'DB_PASSWD="two secret words"', 'block')

// TRONIDE-304 includes TRONIDE-250 #107 and #108. Exercise both the AI
// read decision and the contents and warnings of the source export below.
for (const path of ['settings.ini', 'settings.cfg', 'settings.conf']) {
  for (const value of ['%(db_password)s', '{{ vault_db_password }}', 'ENV:DB_PASSWORD', 'env(DB_PASSWORD)', 'changeme', '***']) {
    add('INI public value ' + path + ' ' + value, path, '[db]\r\npassword = ' + value + '\r\n', 'allow')
  }
  add('INI quoted reference ' + path, path, '[db]\npassword: "env(DB_PASSWORD)" ; injected by the service', 'allow')
  add('INI reference and literal ' + path, path, '[db]\npassword = env(DB_PASSWORD)\n[backup]\npassword = ' + marker, 'block')
  add('INI mixed value ' + path, path, '[db]\npassword = env(DB_PASSWORD)-' + marker, 'block')
  add('INI continued literal ' + path, path, '[db]\npassword = env(DB_PASSWORD)\n  ' + marker, 'block')
}
add('INI syntax inside a shell assignment', 'runtime.env', 'DB_PASSWORD=changeme', 'block')
for (const [key, label] of [
  ['password', 'Passwort'], ['password', 'Mot de passe'], ['password', 'パスワード'],
  ['password', 'Password (min 8 chars)'], ['password', 'Wallet password'],
  ['privateKey', 'Private key (hex)'], ['apiKey', 'xxxx-xxxx-xxxx']
]) {
  const locale = 'src/locales/en.json'
  add('public translation ' + label, locale, JSON.stringify({ form: { [key]: label } }), 'allow')
  add('standalone labels ' + label, 'labels.json', JSON.stringify({ [key]: label }), 'allow')
  add('translation beside literal ' + label, locale, JSON.stringify({ form: { [key]: label }, account: { [key]: marker } }), 'block')
  add('literal outside translations ' + label, 'config/app.json', JSON.stringify({ [key]: label }), 'block')
}

for (const { id, path, content, verdict } of cases) {
  test('QA303/304 ' + id, async () => {
    let state
    try { state = assertPublicAIFile(path, content) ? 'review' : 'allow' } catch (err) { assert.match(err.message, /Credential and wallet/); state = 'block' }
    if (verdict === 'protected') assert.notEqual(state, 'allow')
    else assert.equal(state, verdict)
    const files = { [path]: content, 'Public.sol': 'contract Public {}' }
    const result = await exportWorkspaceSource.call({
      _workspaceBundleName: () => 'sample',
      _captureWorkspaceMutationContext: () => ({ workspace: 'sample', generation: 1 }),
      _collectWorkspaceBundleFiles: async () => ({ files, skipped: [] }),
      openedFiles: {},
      currentFile: () => path
    })
    assert.deepEqual({ ...result.files }, state === 'block' ? { 'Public.sol': files['Public.sol'] } : files)
    assert.deepEqual(result.warnings.map(w => w.path), state === 'block' ? [path] : [])
    assert.deepEqual(result.safetyWarnings.map(w => w.path), state === 'review' ? [path] : [])
    assert.ok(!JSON.stringify([...result.warnings, ...result.safetyWarnings]).includes(marker))
  })
}
