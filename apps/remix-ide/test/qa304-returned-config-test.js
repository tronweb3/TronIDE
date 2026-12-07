/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
/* eslint-disable no-template-curly-in-string -- Synthetic configuration fixtures. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { load } = require('./fixtures/qa-credential-modules.cjs')
const { assertPublicAIFile } = load('libs/remix-code-reader/src/services/aiFilePrivacy.js')
const { exportWorkspaceSource } = load('apps/remix-ide/src/app/files/workspace-source-export.js')

const literal = 'QaLocalFixture304'
// Start with a letter to distinguish a header-name check from an incidental
// failure of its first-character test. This is a synthetic, non-working UUID.
const uuid = 'abcdefff-1111-4222-8333-444455556666'
const cases = []
const add = (id, path, source, verdict = 'allow') => cases.push({ id, path, source, verdict })
for (const [id, value] of [
  ['Concourse', '((db_password))'],
  ['Vault', 'vault:secret/data/db#password'],
  ['Key Vault', '"@Microsoft.KeyVault(SecretUri=https://qa.vault.azure.net/secrets/db)"'],
  ['mask', '"********"']
]) {
  const source = 'password: ' + value
  add(id + ' complete scalar', 'config.yml', source)
  add(id + ' mixed file', 'config.yml', source + '\napiKey: ' + literal, 'block')
}
add('reference plus literal text', 'config.yml', 'password: ((db_password))-' + literal, 'block')

const chart = [
  'apiVersion: v1',
  'kind: Secret',
  'metadata:',
  '  name: {{ include "demo.fullname" . }}',
  '  labels:',
  '    {{- include "demo.labels" . | nindent 4 }}',
  'type: Opaque',
  'data:',
  '  password: {{ .Values.db.password | b64enc | quote }}'
].join('\n')
add('Helm chart with include and nindent', 'chart/templates/database.yaml', chart)
for (const [section, quote] of [['data', "'"], ['stringData', '"']]) {
  add('Helm quoted ' + section + ' lookup', 'chart/templates/database.yaml', chart.replace('\ndata:', '\n' + section + ':').replace(/(\{\{ \.Values[^\n]*\}\})/, quote + '$1' + quote))
}
add('Helm quoted lookup with suffix', 'chart/templates/database.yaml', chart.replace(/(\{\{ \.Values[^\n]*\}\})/, "'$1" + literal + "'"), 'protected')
add('Helm independent literal sibling', 'chart/templates/database.yaml', chart + '\n  secretKey: ' + literal, 'block')
add('Helm inline fallback', 'chart/templates/database.yaml', chart.replace('| b64enc', '| default "' + literal + '" | b64enc'), 'protected')
add('Helm separate document', 'chart/templates/database.yaml', chart + '\n---\napiKey: ' + literal, 'block')
add('Secret stringData stores payloads, not HTTP configuration', 'deploy.yml', 'kind: Secret\nstringData:\n  apiKeyHeader: Authorization', 'block')

for (const [id, path, publicText, sibling] of [
  ['JS', 'tron.config.js', "module.exports = { privateKeyPath: './keys/deployer.pem', apiKeyHeader: 'Authorization' }", ";\nconst apiKey = '" + literal + "'"],
  ['TOML', 'config.toml', 'private_key_file = "keys/deployer.pem"\napi_key_header = "Authorization"', '\napi_key = "' + literal + '"'],
  ['dotenv', 'config/app.env', 'PRIVATE_KEY_PATH=keys/deployer.pem\nAPI_KEY_HEADER=Authorization', '\nAPI_KEY=' + literal],
  ['properties', 'config.properties', 'tron.privateKeyPath=keys/deployer.pem\ntron.apiKeyHeader=Authorization', '\napi_key=' + literal],
  ['YAML', 'app.yaml', 'privateKeyFile: keys/deployer.pem\napiKeyHeader: Authorization', '\napiKey: ' + literal]
]) {
  add(id + ' positional metadata', path, publicText)
  add(id + ' separate literal', path, publicText + sibling, 'block')
  add(id + ' UUID in header field', path, publicText.replace('Authorization', uuid), 'block')
}
add('JS dynamic expression is not a public static path', 'tron.config.js', "const options = { privateKeyPath: './keys/key.pem' + '" + literal + "' }", 'protected')
add('JS path followed by a line comment', 'tron.config.js', "const options = {\n  privateKeyPath: './keys/deployer.pem' // deployment key file\n}", 'allow')
add('JS static path comment and sibling', 'tron.config.js', "const options = {\n  privateKeyPath: './keys/deployer.pem' // deployment key file\n  , apiKey: '" + literal + "'\n}", 'block')
add('JS continuation following comment', 'tron.config.js', "const options = { privateKeyPath: './keys/key.pem' // folder\n  + '" + literal + "' }", 'protected')
add('UUID by itself is not an HTTP header name', 'settings.yml', 'apiKeyHeader: ' + uuid, 'block')
add('public header and concrete header are independent', 'settings.yml', 'apiKeyHeader: TRON-PRO-API-KEY\nother:\n  apiKeyHeader: ' + uuid, 'block')

for (const fallback of ['-', '${VAULT_PW}', '#{null}']) {
  add('Spring reference fallback ' + fallback, 'application.properties', 'spring.datasource.password=${DB_PASSWORD:' + fallback + '}')
}
add('Spring literal fallback', 'application.properties', 'spring.datasource.password=${DB_PASSWORD:' + literal + '}', 'block')
add('OpenAPI block bearer scheme', 'openapi.yaml', 'components:\n  securitySchemes:\n    bearer:\n      type: http\n      scheme: bearer\n      bearerFormat: JWT\n')
for (const suffix of ['label', 'description', 'message', 'tooltip', 'placeholder', 'tip']) {
  add('locale notice under ' + suffix, 'locales/en.json', JSON.stringify({ ['api_key_' + suffix]: 'Keep your private key safe' }))
}
add('locale prompt under warning', 'locales/zh-TW.json', JSON.stringify({ private_key_warning: '請輸入您的 API Key' }))
const openApi = prop => 'openapi: 3.0.3\ncomponents:\n  schemas:\n    Login:\n      properties:\n        password: ' + prop
add('OpenAPI placeholder example and description', 'openapi.yaml', openApi('{type: string, format: password, description: Password for the account., example: "********"}'))
add('OpenAPI field description need not repeat field name', 'openapi.yaml', openApi('{type: string, description: Used when signing in.}'))
add('OpenAPI numeric limits in a public description', 'openapi.yaml', openApi('{type: string, description: Must contain 8 to 32 characters.}'))
add('OpenAPI description cannot authorize an opaque example', 'openapi.yaml', openApi('{type: string, description: Used when signing in., example: "' + literal + '"}'), 'protected')
add('OpenAPI local schema pointer', 'openapi.yaml', openApi('{$ref: "#/components/schemas/Password"}'))
add('Swagger 2 security definition', 'swagger.yaml', 'swagger: "2.0"\nsecurityDefinitions:\n  apiKey: {type: apiKey, in: header, name: Authorization, description: API key for requests.}')
add('schema concrete example is not a placeholder', 'openapi.yaml', openApi('{type: string, format: password, example: "' + literal + '"}'), 'protected')
add('schema concrete default alongside pointer', 'openapi.yaml', openApi('{$ref: "#/components/schemas/Password", default: "' + literal + '"}'), 'protected')
add('schema definition beside an independent secret', 'openapi.yaml', openApi('{$ref: "#/components/schemas/Password"}') + '\npassword: ' + literal, 'block')

for (const [id, locale, warning] of [['zh-TW', 'zh-TW', '切勿洩露私鑰'], ['English', 'en', 'Keep your private key safe']]) {
  add(id + ' private key warning', 'src/locales/' + locale + '.json', JSON.stringify({ private_key_warning: warning }))
  add(id + ' warning outside locale', 'config.json', JSON.stringify({ private_key_warning: warning }), 'block')
  add(id + ' warning with appended literal', 'src/locales/' + locale + '.json', JSON.stringify({ private_key_warning: warning + ': ' + literal }), 'block')
}

// Follow-up from QA 91834: these are whole files, not matches against
// implementation regexes. The checks below call both public policy consumers.
const helmFile = (name, labels, data, guard = false) => [
  ...(guard ? ['{{- if .Values.enabled }}'] : []),
  'apiVersion: v1', 'kind: Secret', 'metadata:', '  name: ' + name,
  ...(labels ? ['  labels:', '    ' + labels] : []),
  'data:', '  password: ' + data, ...(guard ? ['{{- end }}'] : [])
].join('\n')
const lookup = '{{ .Values.db.password | b64enc }}'
const required = '{{ required "db password is required" .Values.db.password | b64enc | quote }}'
const ordinaryChart = helmFile('{{ .Release.Name }}-db', '{{- toYaml . | nindent 4 }}', required, true)
for (const [id, source] of [
  ['outer if', helmFile('demo', '', lookup, true)],
  ['release name with suffix', helmFile('{{ .Release.Name }}-db', '', lookup)],
  ['named template', helmFile('{{ template "x.fullname" . }}', '', lookup)],
  ['indented toYaml', helmFile('demo', '{{- toYaml . | nindent 4 }}', lookup)],
  ['required message', helmFile('demo', '', required)],
  ['required short diagnostic', helmFile('demo', '', required.replace('db password is required', '…'))],
  ['combined chart', ordinaryChart], ['combined quoted stringData', ordinaryChart.replace('\ndata:', '\nstringData:').replace(required, "'" + required + "'")]
]) add('recheck public Helm ' + id, 'chart/templates/db.yaml', source)
add('recheck separate Secret data sibling', 'chart/templates/db.yaml', ordinaryChart.replace('{{- end }}', '  apiKey: ' + literal + '\n{{- end }}'), 'block')
add('recheck Helm literal value is not a reference', 'chart/templates/db.yaml', ordinaryChart.replace(required, literal), 'block')
add('recheck further YAML document', 'chart/templates/db.yaml', ordinaryChart + '\n---\napiKey: ' + literal, 'block')
add('recheck suffix on required lookup', 'chart/templates/db.yaml', ordinaryChart.replace(required, "'" + required + literal + "'"), 'protected')
const bearer = 'openapi: 3.0.3\ncomponents:\n  securitySchemes:\n    apiToken: {type: http, scheme: bearer, bearerFormat: JWT}'
add('recheck public OpenAPI generated placeholder', 'openapi.yaml', openApi('{type: string, format: password, example: "string"}'))
add('recheck public JSON Schema generated placeholder', 'schema.json', JSON.stringify({ properties: { password: { type: 'string', example: 'string' } } }))
add('recheck public OpenAPI bearer metadata', 'openapi.yaml', bearer)
add('recheck public OpenAPI API-key header scheme with JWT hint', 'openapi.yaml', bearer.replace('type: http, scheme: bearer', 'type: apiKey, in: header, name: Authorization'))
add('recheck concrete bearer value is not scheme metadata', 'openapi.yaml', bearer.replace('JWT', literal), 'protected')
add('recheck concrete default next to generated example', 'openapi.yaml', openApi('{type: string, example: "string", default: "' + literal + '"}'), 'protected')
for (const [lang, key, text] of [
  ['en', 'private_key_warning', 'Store your private key in a safe place.'],
  ['en', 'private_key_warning', 'Back up your private key in a safe place.'],
  ['en', 'private_key_warning', 'Keep your private key confidential.'],
  ['en', 'api_key_hint', 'Get a free API key at trongrid.io'],
  ['en', 'api_key_hint', 'Apply for an API key at trongrid.io'],
  ['en', 'api_key_hint', 'API key is optional for public endpoints.'],
  ['zh-CN', 'private_key_warning', '请勿将私钥透露给任何人'],
  ['zh-CN', 'private_key_warning', '请妥善保存您的私钥，切勿告知他人。'],
  ['zh-CN', 'api_key_hint', '前往 trongrid.io 获取免费 API Key'],
  ['zh-CN', 'api_key_error', 'API Key 无效，请重新输入'],
  ['zh-TW', 'private_key_warning', '請勿將私鑰透露給任何人。'],
  ['zh-TW', 'api_key_hint', '請輸入您的 TronGrid API Key'], ['zh-TW', 'api_key_hint', '請貼上您的 TronGrid API Key'],
  ['en', 'private_key_warning', 'Never share your private key with anyone.'],
  ['zh-CN', 'private_key_warning', '请妥善保管私钥，切勿泄露给他人'],
  ['zh-TW', 'private_key_warning', '請妥善保管私鑰，切勿洩露給他人。']
]) {
  const json = msg => JSON.stringify({ [key]: msg })
  add('recheck public locale ' + text, 'locales/' + lang + '.json', json(text))
  add('recheck appended text ' + text, 'locales/' + lang + '.json', json(text + ': ' + literal), 'block')
}
add('recheck locale rejects non-UI suffix', 'locales/en.json', JSON.stringify({ api_key_prod: 'Get a free API key at trongrid.io' }), 'block')
add('recheck locale rejects passphrase without key concept', 'locales/en.json', JSON.stringify({ private_key_warning: 'correct horse battery staple' }), 'block')
add('recheck locale rejects colon secret', 'locales/en.json', JSON.stringify({ private_key_warning: 'Store your private key safely: supersecret' }), 'block')
add('recheck locale rejects colon secret value', 'locales/en.json', JSON.stringify({ private_key_warning: 'Store your private key safely: secret' }), 'block')
const declaration = "const privateKeyPath = './keys/deployer.pem'"
add('recheck public JS semicolonless declaration', 'tron.config.js', declaration + '\nconsole.log(privateKeyPath)')
add('recheck public JS independent next declaration', 'tron.config.js', 'export ' + declaration + ' // file location\nexport const enabled = true')
add('recheck JS continued expression', 'tron.config.js', declaration + "\n + '" + literal + "'", 'protected')
add('recheck JS next statement independently protected', 'tron.config.js', declaration + "\nconst apiKey = '" + literal + "'", 'block')
const privateEndpoint = 'https://fixture.invalid/' + literal
for (const path of ['config/app.env', '.env', '.env.local']) add('recheck private endpoint ' + path, path, 'API_KEY_URL=' + privateEndpoint, 'block')
add('recheck private endpoint in JSON', 'config.json', JSON.stringify({ apiKeyUrl: privateEndpoint }), 'block')
add('recheck access token URL cannot carry a path value', 'app.yaml', 'accessTokenUrl: ' + privateEndpoint, 'block')
add('recheck public OAuth token endpoint', 'config/app.env', 'ACCESS_TOKEN_URL=https://login.example/oauth/token')
for (const endpoint of [
  'https://login.microsoftonline.com/common/oauth2/v2.0/token', 'https://oauth2.googleapis.com/token',
  'https://github.com/login/oauth/access_token', 'https://git.corp.example/login/oauth/access_token',
  'https://login.example/oauth2/default/v1/token', 'https://dev-123.okta.com/oauth2/v1/token',
  'https://discord.com/api/oauth2/token',
  'https://sso.example/auth/realms/main/protocol/openid-connect/token'
]) {
  add('OAuth metadata JSON ' + endpoint, 'config.json', JSON.stringify({ accessTokenUrl: endpoint }))
  add('OAuth metadata env ' + endpoint, 'config/app.env', 'ACCESS_TOKEN_URL=' + endpoint)
  add('OAuth metadata ini ' + endpoint, 'config.ini', 'access_token_url = ' + endpoint)
  add('OAuth URL with additional data ' + endpoint, 'config.json', JSON.stringify({ accessTokenUrl: endpoint + '?key=' + literal }), 'block')
}
add('OAuth Keycloak secret in realm rejected', 'config.json', JSON.stringify({ accessTokenUrl: 'https://sso.example/realms/' + literal + '/protocol/openid-connect/token' }), 'block')
add('OAuth Keycloak hex secret in realm rejected', 'config.json', JSON.stringify({ accessTokenUrl: 'https://sso.example/realms/a1b2c3d4e5f6a7b8/protocol/openid-connect/token' }), 'block')
for (const secret of [literal, 'a1b2c3d4e5f6g7h8', 'secret99key', 'xkzqpmwbtk', 'my_secret_123', 'opaquevalue']) {
  add('OAuth Keycloak realm secret ' + secret, 'config.json', JSON.stringify({ accessTokenUrl: 'https://sso.example.com/realms/' + secret + '/protocol/openid-connect/token' }), 'block')
  add('OAuth Okta subdomain secret JSON ' + secret, 'config.json', JSON.stringify({ accessTokenUrl: 'https://' + secret + '.okta.com/oauth2/default/v1/token' }), 'block')
  add('OAuth Okta subdomain secret env ' + secret, 'config/app.env', 'ACCESS_TOKEN_URL=https://' + secret + '.okta.com/oauth2/default/v1/token', 'block')
}
add('OAuth valid Okta dev tenant default endpoint', 'config.json', JSON.stringify({ accessTokenUrl: 'https://dev-123.okta.com/oauth2/default/v1/token' }))
add('OAuth valid Keycloak main realm on com domain', 'config.json', JSON.stringify({ accessTokenUrl: 'https://sso.example.com/realms/main/protocol/openid-connect/token' }))
// QA 92647 follow-up: vendor-standard OAuth placeholders & multi-label Auth0/Cognito,
// while blocking arbitrary pure-letter secrets in self-hosted domains and locale hints.
for (const endpoint of [
  'https://mycompany.okta.com/oauth2/default/v1/token',
  'https://dev-12345678.okta.com/oauth2/default/v1/token',
  'https://sso.example.com/realms/myrealm/protocol/openid-connect/token',
  'https://my-tenant.us.auth0.com/oauth/token',
  'https://my-app.auth.us-east-1.amazoncognito.com/oauth2/token'
]) {
  add('OAuth 92647 public JSON ' + endpoint, 'config.json', JSON.stringify({ accessTokenUrl: endpoint }))
  add('OAuth 92647 public env ' + endpoint, 'config/app.env', 'ACCESS_TOKEN_URL=' + endpoint)
  add('OAuth 92647 public ini ' + endpoint, 'config.ini', 'access_token_url = ' + endpoint)
}
for (const secretUrl of [
  'https://sso.abcdefghijklmn.com/realms/master/protocol/openid-connect/token',
  'https://sso.qxzmwbtkplmnqr.com/realms/master/protocol/openid-connect/token',
  'https://xkzqpmwbtk.us.auth0.com/oauth/token',
  'https://xkzqpmwbtk.auth.us-east-1.amazoncognito.com/oauth2/token'
]) {
  add('OAuth 92647 secret JSON ' + secretUrl, 'config.json', JSON.stringify({ accessTokenUrl: secretUrl }), 'block')
  add('OAuth 92647 secret env ' + secretUrl, 'config/app.env', 'ACCESS_TOKEN_URL=' + secretUrl, 'block')
  add('OAuth 92647 secret ini ' + secretUrl, 'config.ini', 'access_token_url = ' + secretUrl, 'block')
}
add('locale 92647 TronGrid.io uppercase domain allowed', 'locales/en.json', JSON.stringify({ api_key_hint: 'Get a free API key at TronGrid.io' }))
add('locale 92647 embedded consonant secret rejected', 'locales/en.json', JSON.stringify({ api_key_hint: 'Use API key Qxzmwbtkplmnqrst for testing' }), 'block')
add('locale 92647 embedded vowel secret rejected', 'locales/en.json', JSON.stringify({ api_key_hint: 'Use API key Qazmebtkiplmonqr for testing' }), 'block')
add('locale 92647 arbitrary domain secret rejected', 'locales/en.json', JSON.stringify({ api_key_hint: 'Get a free API key at qxzmwbtkplmnqrst.com' }), 'block')

for (const { id, path, source, verdict } of cases) {
  test('QA304 returned ' + id, async () => {
    let decision
    try { decision = assertPublicAIFile(path, source) ? 'review' : 'allow' } catch (error) {
      assert.match(error.message, /Credential and wallet/)
      decision = 'block'
    }
    if (verdict === 'protected') assert.notEqual(decision, 'allow')
    else assert.equal(decision, verdict)
    const result = await exportWorkspaceSource.call({
      _workspaceBundleName: () => 'qa304',
      _captureWorkspaceMutationContext: () => ({ workspace: 'qa304', generation: 1 }),
      _collectWorkspaceBundleFiles: async () => ({ files: { [path]: source, 'Public.sol': 'contract Public {}' }, skipped: [] }),
      openedFiles: {},
      currentFile: () => 'Public.sol'
    })
    assert.equal(result.files[path], decision === 'block' ? undefined : source)
    assert.deepEqual(result.warnings.map(w => w.path), decision === 'block' ? [path] : [])
    if (decision === 'review') assert.ok(result.safetyWarnings.some(w => w.path === path))
    else assert.deepEqual(result.safetyWarnings, [])
    assert.equal(result.files['Public.sol'], 'contract Public {}')
  })
}
