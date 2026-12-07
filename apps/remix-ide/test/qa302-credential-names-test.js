/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
// TRONIDE-302: further credential names (*_SECRET, *_TOKEN, passwd/pwd, AWS,
// signing/encryption/master/auth/deployer keys, pk/privkey, kubeconfig token
// and client-key-data, npm _authToken, Docker auth) and provider token formats
// (ghp_, github_pat_, glpat-, xoxb-, sk_live_, AKIA, npm_) are protected like a
// *_PASSWORD literal. References and the reported non-credential names
// (token_type, tokenAddress, TRC20 token, TOKEN_DECIMALS ...) are unaffected.
const test = require('node:test')
const assert = require('node:assert/strict')
const { load } = require('./fixtures/qa-credential-modules.cjs')
const cases = require('./fixtures/qa302-credential-names.json')
const { hasCredentialLiteral, hasAmbiguousCredentialExpression } = load('libs/remix-code-reader/src/services/credential-content.js')
const { assertPublicAIFile } = load('libs/remix-code-reader/src/services/aiFilePrivacy.js')
const { exportWorkspaceSource } = load('apps/remix-ide/src/app/files/workspace-source-export.js')
const markers = ['QaLiteral2026x', 'Qa1b2C3d4E5f6G7h8I9j']

// Build deterministic provider-shaped samples only in memory.
const sample = 'Qa1b2C3d4E5f6G7h8I9j'
const providerFixtures = {
  ghp: 'ghp_' + sample.repeat(2),
  github_pat: 'github_pat_' + sample.repeat(4),
  glpat: 'glpat-' + sample,
  xoxb: ['xoxb', '1234567890', '1234567890123', sample].join('-'),
  sk_live: 'sk_live_' + sample.repeat(2),
  akia: 'AKIA' + 'QA1B2C3D4E5F6G7H',
  npm: 'npm_' + sample.repeat(2),
  githubPlaceholder: 'ghp_' + 'x'.repeat(36),
  awsDoc: 'AKIA' + 'IOSFODNN7EXAMPLE'
}

async function policy (id, path, content, expected) {
  const literal = hasCredentialLiteral(content, { sourcePath: path, includeBareHex: false })
  const state = literal ? 'block' : hasAmbiguousCredentialExpression(content, { sourcePath: path }) ? 'review' : 'allow'
  assert.equal(state, expected === 'allow-private' ? 'allow' : expected, id)
  // .npmrc, .env.example and ~/.aws files are excluded from AI and bundles by
  // path policy; only the content verdict itself is observable for them.
  if (expected === 'allow-private') return assert.throws(() => assertPublicAIFile(path, content), /Credential and wallet/, id)
  if (state === 'block') assert.throws(() => assertPublicAIFile(path, content), /Credential and wallet/, id)
  else assert.equal(assertPublicAIFile(path, content), state === 'review', id)
  const files = { [path]: content, 'Public.sol': 'contract Public {}' }
  const result = await exportWorkspaceSource.call({ _workspaceBundleName: () => 'qa302', _captureWorkspaceMutationContext: () => ({ workspace: 'qa302', generation: 1 }), _collectWorkspaceBundleFiles: async () => ({ files: { ...files }, skipped: [] }), openedFiles: {}, currentFile: () => path })
  assert.deepEqual({ ...result.files }, state === 'block' ? { 'Public.sol': files['Public.sol'] } : files, id)
  assert.deepEqual(result.warnings.map(w => w.path), state === 'block' ? [path] : [], id)
  assert.deepEqual(result.safetyWarnings.map(w => w.path), state === 'review' ? [path] : [], id)
  const warnings = JSON.stringify([...result.warnings, ...result.safetyWarnings])
  for (const marker of markers) assert.ok(!warnings.includes(marker), id)
}
for (const [id, path, template, expected] of cases) {
  test('QA302 ' + id, () => {
    const content = template.replace(/@fixture:(\w+)@/g, (_, name) => {
      assert.ok(Object.hasOwn(providerFixtures, name), name)
      return providerFixtures[name]
    })
    return policy(id, path, content, expected)
  })
}

const returnedMarker = 'QaLiteral2026x'
const dockerAuth = value => JSON.stringify({ auths: { 'registry.example': { auth: Buffer.from(value).toString('base64') } } })
const returned = [
  ['asset symbol in object', 'asset.js', "const asset = { token: 'usdt' }", 'allow'],
  ['asset pair in YAML', 'pair.yaml', 'token: TRX_USDT', 'allow'],
  ['asset selector', 'TokenSelect.tsx', '<TokenSelect token="usdt" />', 'allow'],
  ['bare asset object', 'demo.js', "{ token: 'usdt' }", 'allow'],
  ['asset field after other source fields', 'market.ts', "export const pair = { chain: 'tron', token: 'usdt' }", 'allow'],
  ['nested public currency', 'pairs.json', '{"market":{"token":"usdt"}}', 'allow'],
  ['service token in env is not a ticker', 'config/app.env', 'TOKEN=usdt', 'block'],
  ['authentication token is not a ticker', 'auth.yml', 'authentication:\n  token: usdt', 'block'],
  ['credentials are not market labels', 'assets.json', '{"credentials":{"token":"usdt"}}', 'block'],
  // QA 92213: a value that cannot be an access token is public without an asset owner.
  ['ticker in an application config without an asset owner', 'config.json', '{"token":"usdt"}', 'allow'],
  ['root asset manifest', 'assets.json', '{"token":"usdt"}', 'allow'],
  ['nested secret retains its credential owner', 'assets.yaml', 'credentials:\n  accounts:\n    market:\n      token: usdt', 'block'],
  ['market sibling does not mask credentials', 'settings.json', '{"market":{"token":"usdt"},"credentials":{"token":"usdt"}}', 'block'],
  ['JavaScript authentication is not an asset', 'market.js', "const credentials = { token: 'usdt' }", 'block'],
  ['token is not always an asset prop', 'AuthProvider.tsx', '<AuthProvider token="usdt" />', 'block'],
  ['Chinese token label', 'zh.json', '{"token":"代币"}', 'allow'],
  ['unknown lowercase token is not an asset symbol', 'token.json', '{"token":"opaquevalue"}', 'block'],
  ['service token is not an asset symbol', 'app.env', 'GITHUB_TOKEN=usdt', 'block'],
  ['kubeconfig token is not an asset symbol', 'kubeconfig.yaml', 'users:\n  - user:\n      token: usdt', 'block'],
  ['GitHub permissions', '.github/workflows/deploy.yml', 'permissions:\n  contents: read\n  id-token: write', 'allow'],
  ['non-workflow id-token field', 'permissions.yml', 'permissions:\n  id-token: write', 'block'],
  ['GitHub permission outside its owner', '.github/workflows/deploy.yml', 'env:\n  id-token: write', 'block'],
  ['GitHub permission with literal sibling', '.github/workflows/deploy.yml', 'permissions: {id-token: write}\nenv: {JWT_SECRET: ' + returnedMarker + '}', 'block'],
  ['npm dependency names', 'package.json', '{"dependencies":{"registry-auth-token":"^5.1.0","parse-passwd":"~1.0.0"}}', 'allow'],
  ['pnpm snapshot dependency', 'pnpm-lock.yaml', 'snapshots:\n  fixture@1.0.0:\n    dependencies:\n      registry-auth-token: 5.1.0\n      parse-passwd: 1.0.0', 'allow'],
  ['pnpm importer dependency', 'pnpm-lock.yaml', 'importers:\n  .:\n    dependencies:\n      registry-auth-token:\n        specifier: ^5.1.0\n        version: 5.1.0', 'allow'],
  ['npm non-version sibling', 'package.json', '{"dependencies":{"registry-auth-token":"^5.1.0","parse-passwd":"' + returnedMarker + '"}}', 'block'],
  ['same package-shaped field outside dependencies', 'package.json', '{"config":{"registry-auth-token":"1.2.3"}}', 'block'],
  ['nested application dependencies are not the package dependency section', 'package.json', '{"config":{"dependencies":{"registry-auth-token":"1.2.3"}}}', 'block'],
  ['image pull secret reference', 'values.yaml', 'imagePullSecret: regcred', 'allow'],
  ['Secret payload is not an image pull resource reference', 'secret.yaml', 'kind: Secret\nstringData:\n  imagePullSecret: synthetic-value', 'block'],
  ['image pull secret with credential sibling', 'values.yaml', 'imagePullSecret: regcred\nJWT_SECRET: ' + returnedMarker, 'block'],
  ['Drone secret reference', '.drone.yml', 'steps:\n  - environment:\n      DB_CREDENTIAL:\n        from_secret: docker_password', 'allow'],
  ['Drone secret reference with sibling', '.drone.yml', 'steps:\n  - environment:\n      DB_CREDENTIAL: {from_secret: docker_password}\n      JWT_SECRET: ' + returnedMarker, 'block'],
  ['WordPress sample default', 'wp-config-sample.php', "<?php define('AUTH_KEY', 'put your unique phrase here');", 'allow'],
  ['WordPress live configuration is not the sample', 'wp-config.php', "<?php define('AUTH_KEY', 'put your unique phrase here');", 'block'],
  ['WordPress sample literal', 'wp-config-sample.php', "<?php define('AUTH_KEY', '" + returnedMarker + "');", 'block'],
  ['Slack documentation placeholder', 'README.md', 'Set your token to ' + ['xoxb', 'your-bot-token'].join('-') + '.', 'allow'],
  ['Dockerfile ENV literal', 'Dockerfile', 'FROM node\nENV GITHUB_TOKEN=' + returnedMarker, 'review'],
  ['Dockerfile ENV reference', 'Dockerfile', 'FROM node\nENV GITHUB_TOKEN="$GITHUB_TOKEN"', 'allow'],
  ['docker run env literal', 'run.sh', 'docker run -e JWT_SECRET=' + returnedMarker + ' image', 'review'],
  ['docker run env reference', 'run.sh', 'docker run --env JWT_SECRET="$JWT_SECRET" image', 'allow'],
  ['service token with reference and literal suffix', 'run.sh', `GITHUB_TOKEN=\${EXTERNAL}-${returnedMarker}`, 'review'],
  ['service token with command output and literal suffix', 'run.sh', 'GITHUB_TOKEN=$(cat /run/config/value)-' + returnedMarker, 'review'],
  ['service secret with literal command output', 'run.sh', 'JWT_SECRET=$(printf ' + returnedMarker + ')', 'review'],
  ['service token using only an external reference', 'run.sh', 'GITHUB_TOKEN="$EXTERNAL"', 'allow'],
  ['compound signing key', 'settings.yaml', 'PASSWORD_SIGNING_KEY: qa-signing-value', 'block'],
  ['compound encryption key', 'settings.env', 'PASSWORD_ENCRYPTION_KEY=qaEncryptionFixture', 'block'],
  ['Docker config auth newline', '.docker/config.json', dockerAuth('user:' + returnedMarker + '\n'), 'block'],
  ['Docker config auth CRLF', '.docker/config.json', dockerAuth('user:' + returnedMarker + '\r\n'), 'block']
]
for (const [id, path, content, expected] of returned) {
  test('QA302 returned ' + id, () => policy(id, path, content, expected))
}

// Nov 19 second return: the same public declarations in ordinary application
// structures, and real credentials alongside and outside those structures.
const packageFile = value => JSON.stringify(value)
const step = settings => 'kind: pipeline\nsteps:\n  - name: publish\n    image: plugins/docker\n    settings:\n' + settings
const repeated = [
  ['neutral owner and mixed-case currency', 'display.js', "const params = {token: 'wstusdt'}", 'allow'],
  ['public ticker in a Vue script', 'Price.vue', "<script>export default {data() { return {token: 'usdt'} }}</script>", 'allow'],
  ['member field with default display value', 'ui.js', "state.collateralToken = '-'", 'allow'],
  ['parameter default and call argument', 'ui.js', "function render(token = 'usdt') { show({ token: 'tSPCXB' }) }", 'allow'],
  ['authentication member retains credential ownership', 'ui.js', "session.headers.token = 'usdt'", 'block'],
  ['array of assets', 'catalog.js', "export const tokens = [{ token: 'usdt' }, { token: 'usdc' }]", 'allow'],
  ['typed array of assets', 'catalog.ts', "interface Asset { token: string }\nexport const tokens: readonly Asset[] = [{ token: 'usdt' }]", 'allow'],
  ['type-wrapped array of assets', 'catalog.ts', "export const tokens = [{ token: 'usdt' }] as const satisfies readonly Asset[]", 'allow'],
  ['neutral variable with explicit asset array type', 'display.ts', "const rows: ReadonlyArray<AssetInfo> = [{token: 'usdt'}]", 'allow'],
  ['neutral expression with an asset type', 'display.ts', "const rows = [{token: 'usdt'}] satisfies readonly Asset[]", 'allow'],
  ['credential type contradicts asset-looking name', 'display.ts', "const assets: Auth.Token[] = [{token: 'usdt'}]", 'block'],
  ['typed source with a credential-shaped nested namespace', 'display.ts', "const credentials = { tokens: [{token: 'usdt'}] }", 'block'],
  ['typed single market', 'catalog.ts', "const market: Market = { token: 'usdt' }", 'allow'],
  ['asset sibling credential', 'catalog.ts', "export const tokens: Asset[] = [{ token: 'usdt', GITHUB_TOKEN: 'QaLiteral2026x' }]", 'block'],
  ['nested authentication object is not an asset', 'catalog.ts', "const tokens: Asset[] = [{ credentials: { token: 'usdt' } }]", 'block'],
  ['credential array is not an asset collection', 'catalog.js', "export const credentials = [{ token: 'usdt' }]", 'block'],
  // QA 92213: the path never decides (src/pages/user/, WalletHeader.tsx, api/, cases_env/).
  ['asset under a credential-named source path', 'auth/catalog.ts', "const tokens: Asset[] = [{ token: 'usdt' }]", 'allow'],
  ['JSX value expression after token', 'toolbar.tsx', '<TokenSelect token="usdt" value={x} />', 'allow'],
  ['nested JSX expressions before token', 'toolbar.tsx', 'const button = <><AssetSelector options={{ current: x }} token="usdc" /><TokenIcon token="代币" /></>', 'allow'],
  ['credential in another JSX prop', 'toolbar.tsx', '<TokenSelect token="usdt" value={{ GITHUB_TOKEN: "QaLiteral2026x" }} />', 'block'],
  ['JSX component without asset semantics', 'toolbar.tsx', '<AuthProvider token="usdt" value={x} />', 'block'],
  ['JSX asset under a credential-named source path', 'secrets/toolbar.tsx', '<TokenSelect token="usdt" value={x} />', 'allow'],
  ['string resembling JSX is not a component', 'catalog.ts', "const tutorial = '<TokenSelect token=\"usdt\" />'", 'block'],
  ['known trading pair under non-market route', 'routes.yaml', 'protocols:\n  testnet:\n    destinations:\n      - token: TRX_USDT', 'allow'],
  ['known trading pair in JSON collection', 'routes.json', '{"sites":[{"assetsByNetwork":{"token":"BTC_USDC"}}]}', 'allow'],
  // QA 92213: lowercase tickers and unlisted pairs under a non-asset parent (params:).
  ['single ticker without an asset owner', 'settings.yaml', 'protocols:\n  token: usdt', 'allow'],
  ['unlisted pair symbol cannot be an access token', 'settings.yaml', 'protocols:\n  token: TRX_UNKNOWN', 'allow'],
  ['trading pair below credential ancestor', 'routes.yaml', 'authentication:\n  sites:\n    token: TRX_USDT', 'block'],
  // Content is public; the file name alone keeps it out of AI (path policy).
  ['trading pair in a credential-named file', 'config/credentials.yaml', 'sites:\n  token: TRX_USDT', 'allow-private'],
  ['literal in a credential-named file', 'config/credentials.yaml', 'sites:\n  token: QaLiteral2026x', 'block'],
  ['namespaced locale label', 'src/locales/zh-CN.json', '{"wallet":{"actions":{"token":"代币"}}}', 'allow'],
  ['regional locale file without locale directory', 'texts/zh_TW.json', '{"wallet":{"token":"代幣"}}', 'allow'],
  ['locale value is not always a label', 'src/locales/zh.json', '{"wallet":{"token":"QaLiteral2026x"}}', 'block'],
  ['locale does not conceal credential sibling', 'locales/zh.json', '{"wallet":{"token":"代币","api_key":"QaLiteral2026x"}}', 'block'],
  ['Drone plugin password reference', '.drone.yml', step('      password:\n        from_secret: docker_password'), 'allow'],
  ['Drone inline setting reference', 'pipelines/.drone.yaml', step('      password: {from_secret: staging-registry-password}'), 'allow'],
  ['Drone plugin credential literal', '.drone.yml', step('      password: QaLiteral2026x'), 'block'],
  ['Drone reference does not conceal sibling', '.drone.yml', step('      password: {from_secret: registry-secret}\n      JWT_SECRET: QaLiteral2026x'), 'block'],
  ['Drone reference with unknown extra value', '.drone.yml', step('      password: {from_secret: docker_password, secret: QaLiteral2026x}'), 'block'],
  ['unrelated YAML is not Drone settings', 'app.yml', step('      password: {from_secret: docker_password}'), 'block'],
  ['WordPress database sample default', 'wordpress/wp-config-sample.php', "<?php define( 'DB_PASSWORD', 'password_here' );", 'allow'],
  ['WordPress sample database value changed', 'wp-config-sample.php', "<?php define('DB_PASSWORD', 'QaLiteral2026x');", 'block'],
  ['WordPress default outside sample', 'wp-config.php', "<?php define('DB_PASSWORD', 'password_here');", 'block'],
  ['WordPress default is not arbitrary fallback', 'wp-config-sample.php', "<?php env('DB_PASSWORD', 'password_here');", 'block'],
  ['WordPress sample default is a whole argument', 'wp-config-sample.php', "<?php define('DB_PASSWORD', 'password_here' . 'QaLiteral2026x');", 'block'],
  ['WordPress default plus literal sibling', 'wp-config-sample.php', "<?php define('DB_PASSWORD', 'password_here'); define('DB_PASSWORD_PROD', 'QaLiteral2026x');", 'block'],
  ['workspace dependency spec', 'package.json', packageFile({ dependencies: { 'parse-passwd': 'workspace:*', 'registry-auth-token': 'workspace:^' } }), 'allow'],
  ['workspace package aliases and relative locations', 'package.json', packageFile({ dependencies: { 'parse-passwd': 'workspace:@example/parsing@*', 'registry-auth-token': 'workspace:../registry-helper' } }), 'allow'],
  ['scoped npm alias dependency', 'package.json', packageFile({ devDependencies: { 'registry-auth-token': 'npm:@registry/auth-helper@^2.1.0' } }), 'allow'],
  ['override dependency spec and alias', 'package.json', packageFile({ overrides: { 'registry-auth-token': 'npm:public-helper@~2.1.0', 'parse-passwd': '^1.0.0' } }), 'allow'],
  ['nested override and dependency reference', 'package.json', packageFile({ overrides: { 'fixture@2': { 'parse-passwd': '$parse-passwd' } } }), 'allow'],
  ['nested override with a self reference', 'package.json', packageFile({ overrides: { 'registry-auth-token': { '.': '2.0.0', 'parse-passwd': '^1.0.0' } } }), 'allow'],
  ['invalid spec on credential-like package', 'package.json', packageFile({ overrides: { 'parse-passwd': 'QaLiteral2026x' } }), 'block'],
  ['override cannot conceal unrelated credentials', 'package.json', packageFile({ overrides: { 'parse-passwd': '^1.2.3' }, config: { 'parse-passwd': 'QaLiteral2026x' } }), 'block'],
  ['workspace protocol outside dependency map', 'package.json', packageFile({ settings: { dependencies: { 'parse-passwd': 'workspace:*' } } }), 'block'],
  ['npm lock installed package dependency specs', 'package-lock.json', packageFile({ lockfileVersion: 3, packages: { '': { dependencies: { 'registry-auth-token': '^2.0.0' } }, 'node_modules/cli': { dependencies: { 'parse-passwd': '~1.0.0' } }, 'node_modules/registry-auth-token': { version: '2.0.0' } } }), 'allow'],
  ['legacy npm lock requires', 'package-lock.json', packageFile({ lockfileVersion: 1, dependencies: { cli: { version: '1.0.0', requires: { 'registry-auth-token': '^2.0.0' } }, 'registry-auth-token': { version: '2.0.0' } } }), 'allow'],
  ['npm lock literal beside versioned package', 'package-lock.json', packageFile({ lockfileVersion: 3, packages: { '': { dependencies: { 'registry-auth-token': '^1.0.0' } }, 'node_modules/library': { password: 'QaLiteral2026x' } } }), 'block'],
  ['unrelated lock mapping is not package metadata', 'package-lock.json', packageFile({ lockfileVersion: 3, metadata: { dependencies: { 'parse-passwd': '1.2.3' } } }), 'block']
]
for (const [id, path, content, expected] of repeated) {
  test('QA302 repeated ' + id, () => policy(id, path, content, expected))
}
