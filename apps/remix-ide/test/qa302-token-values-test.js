/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
/* eslint-disable no-template-curly-in-string -- Synthetic shell fixture. */
'use strict'
// TRONIDE-302 (QA 92213): a value under an asset token field (token,
// loanToken, NATIVE_TOKEN ...) is judged by what it can be, not by path words
// (api/, cases_env/, Header, user/, session/) or a whitelist of owners and
// symbols. Tickers, pairs, identifiers, numbers and addresses are public;
// letter-and-digit strings, long lowercase runs, credential-word placeholders
// and provider formats are still protected. Credential owners still decide.
const test = require('node:test')
const assert = require('node:assert/strict')
const { load } = require('./fixtures/qa-credential-modules.cjs')
const { hasCredentialLiteral, hasAmbiguousCredentialExpression } = load('libs/remix-code-reader/src/services/credential-content.js')
const { assertPublicAIFile } = load('libs/remix-code-reader/src/services/aiFilePrivacy.js')
const { exportWorkspaceSource } = load('apps/remix-ide/src/app/files/workspace-source-export.js')

async function policy (id, path, content, expected) {
  const literal = hasCredentialLiteral(content, { sourcePath: path, includeBareHex: false })
  const state = literal ? 'block' : hasAmbiguousCredentialExpression(content, { sourcePath: path }) ? 'review' : 'allow'
  assert.equal(state, expected, id)
  if (state === 'block') assert.throws(() => assertPublicAIFile(path, content), /Credential and wallet/, id)
  else assert.equal(assertPublicAIFile(path, content), state === 'review', id)
  const files = { [path]: content, 'Public.sol': 'contract Public {}' }
  const result = await exportWorkspaceSource.call({ _workspaceBundleName: () => 'qa302', _captureWorkspaceMutationContext: () => ({ workspace: 'qa302', generation: 1 }), _collectWorkspaceBundleFiles: async () => ({ files: { ...files }, skipped: [] }), openedFiles: {}, currentFile: () => path })
  assert.deepEqual({ ...result.files }, state === 'block' ? { 'Public.sol': files['Public.sol'] } : files, id)
  assert.deepEqual(result.warnings.map(w => w.path), state === 'block' ? [path] : [], id)
}

const listed = [
  // 1. TronLink QA configurations: api/ and cases_env in the path, params: owner.
  ['market favorites under api/ and cases_env', 'tronlink-qa/cases_env/config/api/market/favorite.yml', 'name: favorite\nparams:\n  token: TRX_USDT\n  limit: 10', 'allow'],
  ['lowercase tickers in external price cases', 'tronlink-qa/cases_env/config/api/external/token_price.yml', '- name: trx\n  params:\n    token: trx\n- name: usdt\n  params:\n    token: usdt\n- name: btc\n  params:\n    token: btc', 'allow'],
  ['lowercase ticker under a non-asset parent', 'config/api/settings.yaml', 'protocols:\n  token: trx', 'allow'],
  ['root ticker in an api/ config', 'tronlink-qa/cases_env/config/api/pair.yml', 'token: trx\nlimit: 10', 'allow'],
  // 2. Path words added in c17b: Header, user(s), session(s), password, keystore.
  ['TokenIcon in a wallet header', 'src/components/WalletHeader.tsx', 'export const WalletHeader = () => <TokenIcon token="trx" />', 'allow'],
  ['TokenIcon inside an HTML header element', 'src/components/WalletHeader.tsx', 'export const WalletHeader = () => <header><TokenIcon token="trx" /></header>', 'allow'],
  ['component named Header', 'src/components/Header.tsx', 'export const Header = () => <TokenIcon token="trx" />', 'allow'],
  ['snake_case wallet_header and user_tokens', 'src/pages/user/tokens.ts', "export const user_tokens = [{ token: 'usdt' }]", 'allow'],
  ['Vue kebab wallet-header element', 'src/components/WalletHeader.vue', '<template><wallet-header token="trx" /></template>', 'allow'],
  ['Vue bound static string and boolean attr', 'src/components/Balance.vue', '<template><TokenIcon disabled :token="\'usdt\'" /></template>', 'allow'],
  ['API client call passing market token', 'src/components/PriceContent.jsx', 'let data = await ApiClientHome.getTokenPrice({ token: "trx" })', 'allow'],
  ['token list under a user page', 'src/pages/user/tokens.ts', "export const tokens = [{ token: 'usdt' }]", 'allow'],
  ['session/keystore/password directories', 'src/session/keystore/password/Header.tsx', '<TokenIcon token="usdt" />', 'allow'],
  ['Header index component', 'src/components/Header/index.tsx', 'export const Header = () => <TokenIcon token="trx" />', 'allow'],
  ['Vue template attribute', 'src/components/user/Balance.vue', '<template><TokenIcon token="usdt" /></template>', 'allow'],
  // 3. QA 92383 returned false positives: UI prose, Ansible lookup, CJK label, Homebrew shell.
  ['locale add_token and search_token prose', 'public/locales/en/all.json', '{"add_token":"Add custom token","search_token":"Search token name or address"}', 'allow'],
  ['token Not available status label', 'data/info.json', '{"token":"Not available"}', 'allow'],
  ['Ansible vault_token lookup', 'ansible/playbook.yml', 'vars:\n  token: "{{ vault_token }}"', 'allow'],
  ['EIP-712 docs CJK token contract address label', 'docs/eip712.md', '```json\n{"token": "代币合约地址"}\n```', 'allow'],
  ['Homebrew list.sh POSIX trim and jq token field', 'Library/Homebrew/list.sh', 'local token="${cask_path##*/}"\ntoken="${real_cask_path##*/}"\njq -Rnc \'map({ token: .[0][1], name: .[0][0] })\'', 'allow'],
  // 4. QA 92383 returned security leaks: shape-based low-entropy tokens must stay blocked.
  ['WeChat YAML short mixed-case token', 'config/wechat.yml', 'wx:\n  mp:\n    configs:\n      - token: QxZmWbTk', 'block'],
  ['WeChat YAML short uppercase token', 'config/wechat.yml', 'wx:\n  mp:\n    configs:\n      - token: QXZMWTBK', 'block'],
  ['WeChat YAML uppercase alphanumeric token', 'config/wechat.yml', 'wx:\n  mp:\n    configs:\n      - token: A1B2C3D4', 'block'],
  ['bot CamelCase passphrase token', 'src/bot.js', "const token = 'ZebraMarkerQuietHorse'", 'block'],
  ['bot space-separated passphrase token', 'src/bot.js', "const token = 'zebra marker quiet horse'", 'block'],
  ['Jenkins long numeric token', 'config/jenkins.json', '{"token": "583920174658392017"}', 'block'],
  ['deploy env prod uppercase underscore token', 'config/deploy.yml', 'env:\n  prod:\n    token: QXZM_WBTK_PLMN', 'block'],
  ['MixpanelProvider short consonant token', 'src/App.tsx', 'export const A = () => <MixpanelProvider token="Qxzmwbtk" />', 'block'],
  ['MixpanelProvider short vowel-bearing random token', 'src/App.tsx', 'export const A = () => <MixpanelProvider token="Qazmebtk" />', 'block'],
  ['service token with UI prose stays blocked', 'config.json', '{"github_token": "Add custom token"}', 'block'],
  ['admin token with UI prose stays blocked', 'config.json', '{"admin_token": "Not available"}', 'block'],
  ['Ansible filter default literal stays blocked', 'ansible/playbook.yml', 'vars:\n  token: "{{ vault_token | default(\'QaLiteral2026x\') }}"', 'block'],
  ['Ansible Jinja constant stays blocked', 'ansible/playbook.yml', 'vars:\n  token: "{{ true }}"', 'block'],
  // 5. Stop-bleed regressions from QA 92646: Solidity build-info AST & TRON tickers.
  ['Solidity build-info AST literal tokens', 'contracts/build-info/0001.json', '{"output":{"sources":{"A.sol":{"ast":{"nodes":[{"nodeType":"Literal","token":"number"},{"nodeType":"Literal","token":"bool"},{"nodeType":"Literal","token":"string"}]}}}}}', 'allow'],
  ['TronLink USD1 and USDDOLD tickers', 'tronlink-qa/cases_env/config/api/tokens.json', '[{"token":"USD1"},{"token":"USDDOLD"}]', 'allow'],
  ['TronLink TTOKEN test stub', 'src/fixtures/tokens.js', "export const mock = { token: 'TTOKEN' }", 'allow']
]

const values = [
  // Public: cannot be an issued access token.
  ['mixed-case staked ticker', "{ token: 'wstusdt' }", 'allow'],
  ['test-net symbol', "{ token: 'tSPCXB' }", 'allow'],
  ['prefixed test ticker', "{ token: 'TestUSDT' }", 'allow'],
  ['TRON native stub', "{ NATIVE_TOKEN: 'TNative' }", 'allow'],
  ['prefixed selected token field', "{ wstUSDTSelectedToken: 'wstusdt' }", 'allow'],
  ['mixed-case pair symbol', "{ token: 'sTRX_USDT' }", 'allow'],
  ['standard-suffixed pair symbol', "{ token: 'USDT_TRC20' }", 'allow'],
  ['DEX base and quote token roles', "{ baseToken: 'trx', quoteToken: 'usdt' }", 'allow'],
  ['display placeholder', "{ token: 'UNKNOWN' }", 'allow'],
  ['display label Rewards', "{ token: 'Rewards' }", 'allow'],
  ['dash placeholder', "{ loanToken: '--' }", 'allow'],
  ['amount', "{ rewardToken: '1000' }", 'allow'],
  ['bare 0x and selector placeholder', "{ loanToken: '0x', collateralToken: '0xcollateral' }", 'allow'],
  ['EVM token address', "{ token: '0xdac17f958d2ee523a2206206994597c13d831ec7' }", 'allow'],
  ['TRON token address', "{ token: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t' }", 'allow'],
  ['market role names', "{ loanToken: 'collateral', collateralToken: 'token', supplyToken: 'loan' }", 'allow'],
  ['identifier value', "{ token: 'collateralToken' }", 'allow'],
  ['brand name', "{ token: 'TokenPocket' }", 'allow'],
  ['symbol path', "{ token: 'trx/usdt' }", 'allow'],
  ['translated label', "{ token: '代币' }", 'allow'],
  ['market selector prompt', "{ token: 'Select a token' }", 'allow'],
  ['unrecognized text value', "{ token: 'Fixture QA2026' }", 'block'],
  ['prose with mixed-case secret', "{ token: 'Add token QxZmWbTk' }", 'block'],
  ['unrecognized translated value', "{ token: '测试QA2026' }", 'block'],
  ['long identifier segments', "{ token: 'configuration/authorization' }", 'block'],
  // Protected: may be a credential.
  ['letters and digits', "{ token: 'abc12345' }", 'block'],
  ['short random mixed case', "{ token: 'aB3dE5gH' }", 'block'],
  ['short random letters without digits', "{ token: 'kJxPzQmR' }", 'block'],
  ['eight-char random lowercase', "{ token: 'xkzqpmwb' }", 'block'],
  ['long lowercase run', "{ token: 'opaquevalue' }", 'block'],
  ['TitleCase opaque variant', "{ token: 'Opaquevalue' }", 'block'],
  ['uppercase underscore opaque variant', "{ token: 'OPAQUE_VALUE' }", 'block'],
  ['lowercase hyphen opaque variant', "{ token: 'opaque-value' }", 'block'],
  ['alternating eight-char secret', "{ token: 'aBcDeFgH' }", 'block'],
  ['mixed-case ticker collision', "{ token: 'tRx' }", 'block'],
  ['unknown token suffix pair', "{ token: 'QXZM_TOKEN' }", 'block'],
  ['long TitleCase secret', "{ token: 'Qwertyuiopasdfghjk' }", 'block'],
  ['CamelCase passphrase', "{ token: 'CorrectHorseBattery' }", 'block'],
  ['three-part dotted token', "{ token: 'abcde.fghij.klmno' }", 'block'],
  ['credential-word placeholder', "{ token: 'mytoken' }", 'block'],
  ['CamelCase credential word', "{ token: 'ProdToken' }", 'block'],
  ['delimited credential word', "{ token: 'live-token' }", 'block'],
  ['delimited API key word', "{ token: 'dev_api_key' }", 'block'],
  ['value naming a secret', "{ token: 'supersecret' }", 'block'],
  ['short lowercase secret word', "{ token: 'secretz' }", 'block'],
  ['TitleCase private word', "{ token: 'Private' }", 'block'],
  ['short value naming a secret', "{ token: 'mysecret' }", 'block'],
  ['brand-shaped value naming a secret', "{ token: 'SuperSecret' }", 'block'],
  ['alternating letters', "{ token: 'AbCdEfGhIjKlMnOpQrSt' }", 'block'],
  ['0x-prefixed 128-bit hex', "{ token: '0x5f4dcc3b5aa765d61d8327deb882cf99' }", 'block'],
  ['0x-prefixed 256-bit hex', "{ token: '0x" + 'ab'.repeat(32) + "' }", 'block'],
  ['16-digit numeric token', "{ token: '1234567890123456' }", 'block'],
  ['long numeric string', "{ token: '12345678901234567890123' }", 'block'],
  ['service token name keeps its value private', "{ VAULT_TOKEN: 'usdt' }", 'block'],
  ['admin token name keeps its value private', "{ adminToken: 'trx' }", 'block']
]

const owners = [
  ['credential ancestor owns nested fields', 'routes.yaml', 'authentication:\n  sites:\n    token: TRX_USDT', 'block'],
  ['credential ancestor through a sequence', 'routes.yaml', 'credentials:\n  - sites:\n      token: usdt', 'block'],
  ['generic owner owns its own field', 'routes.yaml', 'users:\n  token: usdt', 'block'],
  ['generic ancestor does not own nested market data', 'routes.yaml', 'environment:\n  markets:\n    token: usdt', 'allow'],
  ['headers member in source', 'ui.js', "request.headers.token = 'usdt'", 'block'],
  ['api object literal in source stays private', 'ui.js', "const api = { token: 'usdt' }", 'block'],
  ['any component token attribute', 'Price.tsx', '<PriceTag token="usdt" />', 'allow'],
  ['authentication JSX element', 'Login.tsx', '<AuthProvider token="usdt" />', 'block'],
  ['authentication JSX member element', 'Login.tsx', '<Auth.Provider token="usdt" />', 'block'],
  ['authentication Vue element', 'Login.vue', '<template><auth-provider token="usdt" /></template>', 'block'],
  ['authentication Vue element with < in prior attribute', 'Login.vue', '<template><auth-provider title="<foo>" token="usdt" /></template>', 'block'],
  ['authentication Vue element wrapping child', 'Login.vue', '<template><auth-provider><TokenIcon token="usdt" /></auth-provider></template>', 'block'],
  ['Vue sibling after an authentication element', 'Login.vue', '<template><div><auth-provider :x="y"></auth-provider><TokenIcon token="usdt" /></div></template>', 'allow'],
  ['Vue template literal', 'Price.vue', '<template><TokenIcon token="QaLiteral2026x" /></template>', 'block'],
  ['Vue script literal beside a public template', 'Price.vue', '<template><TokenIcon token="usdt" /></template><script>export default { data() { return { token: "QaLiteral2026x" } } }</script>', 'block'],
  ['.env remains strict', 'config/app.env', 'TOKEN=usdt', 'block']
]

for (const [id, path, content, expected] of listed) test('QA302 92213 ' + id, () => policy(id, path, content, expected))
for (const [id, content, expected] of values) {
  test('QA302 value ' + id, async () => {
    await policy(id, 'src/config.js', 'export const config = ' + content, expected)
    await policy(id + ' (yaml)', 'config/app.yml', content.slice(2, -2).split(', ').map(pair => pair.replace(/'/g, '')).join('\n'), expected)
  })
}
for (const [id, path, content, expected] of owners) test('QA302 owner ' + id, () => policy(id, path, content, expected))

test('QA302 Solidity artifacts/build-info AST tokens remain readable by AI', () => {
  const buildInfo = '{"output":{"sources":{"A.sol":{"ast":{"nodes":[{"nodeType":"Literal","token":"number"},{"nodeType":"Literal","token":"bool"},{"nodeType":"Literal","token":"string"}]}}}}}'
  assert.equal(hasCredentialLiteral(buildInfo, { sourcePath: 'artifacts/build-info/0001.json', includeBareHex: false }), false)
  assert.equal(assertPublicAIFile('artifacts/build-info/0001.json', buildInfo), false)
})

test('QA302 large Vue component keeps ordinary template and script assets public', () => {
  const row = '  <div class="row"><TokenIcon token="usdt" /></div>\n'
  const content = '<template>\n' + row.repeat(Math.floor(262000 / row.length)) +
    '</template>\n<script>export default { name: "AssetTable" }</script>'
  const started = performance.now()
  assert.equal(hasCredentialLiteral(content, { sourcePath: 'AssetTable.vue', includeBareHex: false }), false)
  assert.ok(performance.now() - started < 3000)
})
