'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { tronboxConfig } = require('../src/app/tabs/runTab/model/tronbox-export')
const { createWorkspaceBundle, validateWorkspaceBundle } = require('../../../libs/remix-code-reader/src/services/tron-workspace-bundle.js')
const { createTronProjectBundle, validateTronProjectBundle } = require('../../../libs/remix-code-reader/src/services/tron-project-bundle.js')
const { buildDappProject, validateDappProject } = require('../../../libs/remix-code-reader/src/services/tron-dapp-workbench.js')

// Synthetic shape only; never sign, connect a wallet, or send these values.
// Load the actual module through an explicit source boundary so in-memory
// mutation tests work on Node 20's native ESM loader too (no copied detector).
const credentialSource = require('node:fs').readFileSync(require.resolve('../../../libs/remix-code-reader/src/services/credential-content.js'), 'utf8')
const credentialModule = { exports: {} }
// eslint-disable-next-line no-new-func -- Execute the actual transpiled detector, including in-memory mutations.
new Function('exports', 'require', require('typescript').transpileModule(credentialSource, { compilerOptions: { module: require('typescript').ModuleKind.CommonJS, target: require('typescript').ScriptTarget.ES2020 } }).outputText)(credentialModule.exports, require('node:module').createRequire(require.resolve('../../../libs/remix-code-reader/src/services/credential-content.js')))
const { hasCredentialLiteral } = credentialModule.exports

const marker = 'ab'.repeat(32)
const legalFiles = {
  'tronbox-config.js': tronboxConfig('0.8.6'),
  'Seed.sol': 'contract Seed { uint256 seed = 1; function change(uint x) public { seed = x; } }',
  'config.js': 'const apiKey = import.meta.env.VITE_API_KEY; const privateKey = process.env.PRIVATE_KEY_NILE;',
  'README.md': 'Set private key = an environment variable, not a literal.',
  'remappings.txt': 'qa-seed-lib/=lib/qa-seed-lib/'
}

test('QA220: actual generated configuration and ordinary seed code round-trip without being credentials', () => {
  const bundle = createWorkspaceBundle({ workspaceName: 'qa220', files: legalFiles })
  assert.equal(validateWorkspaceBundle(bundle).ok, true)
  assert.deepEqual(bundle.files, legalFiles)
})

test('QA220: remapping and delivery identifiers are not secrets', () => {
  const workspace = createWorkspaceBundle({ files: { 'A.sol': 'contract A {}' } })
  const bundle = createTronProjectBundle({ workspace, remappings: ['qa-seed-lib/=lib/qa-seed-lib/'], delivery: { label: 'setRevealSeed', description: 'seed variable' } })
  assert.equal(validateTronProjectBundle(bundle).ok, true)
  assert.equal(bundle.components.delivery.label, 'setRevealSeed')
  // Keep the metadata-key boundary; this is not a wallet export format.
  assert.throws(() => createTronProjectBundle({ workspace, delivery: { privateKey: marker } }), /metadata key is not allowed/)
})

test('QA220: ordinary recorded ABI identifiers survive project serialization', () => {
  // A normal data-only hand-off, not malformed ABI or Recorder execution.
  const workspace = createWorkspaceBundle({ files: { 'Seed.sol': legalFiles['Seed.sol'] } })
  const recorder = { abi: [{ type: 'function', name: 'setRevealSeed', inputs: [{ type: 'uint256', name: 'newSeed' }], outputs: [] }] }
  const bundle = createTronProjectBundle({ workspace, recorder })
  const restored = JSON.parse(JSON.stringify(bundle))
  assert.equal(validateTronProjectBundle(restored).ok, true)
  assert.deepEqual(restored.components.recorder, recorder)
})

test('QA220: quoted keys, API-key setters and headers cannot pass the source hand-off validator', () => {
  for (const content of [
    `const options = { "privateKey": "${marker}" }`,
    'const headers = { \'TRON-PRO-API-KEY\': \'synthetic-api-key\' }',
    'setApiKey(\'synthetic-api-key\')',
    'const apiKey = "synthetic-api-key"',
    `const privateKey = process.env.KEY || '${marker}'`
  ]) assert.throws(() => createWorkspaceBundle({ files: { 'config.js': content } }), /Credential-shaped/, content)
})

test('QA220: DApp constants remain valid while credential contexts are rejected', () => {
  const project = buildDappProject({
    address: 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb',
    network: 'nile',
    contractName: 'Counter',
    abi: [{ type: 'function', name: 'value', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256', name: '' }] }]
  })
  const check = extra => validateDappProject({ ...project.files, 'app.js': project.files['app.js'] + '\n' + extra })
  for (const extra of [`const ROLE = '0x${marker}';`, 'const apiKey = process.env.KEY;', 'let seed = 123;']) assert.equal(check(extra).ok, true, extra)
  for (const extra of [
    `const privateKey = "${'0'.repeat(63)}1";`,
    `const options = { "privateKey": "0x${marker}" };`,
    'const headers = { \'TRON-PRO-API-KEY\': \'synthetic-api-key\' };',
    'setApiKey(\'synthetic-api-key\');'
  ]) {
    const result = check(extra)
    assert.equal(result.ok, false, extra)
    assert.ok(result.errors.some(error => /credential/.test(error)))
  }
  const ambiguous = check(`const value = '${marker}';`)
  assert.equal(ambiguous.ok, true)
  assert.ok(ambiguous.warnings.some(warning => /private key/.test(warning)), 'ambiguous constants receive a warning, not a false security verdict')
})

test('QA220 returned: prefixed, camel-case and shell credential literals are detected without blocking public code', () => {
  for (const content of [
    ...['OWNER_PRIVATE_KEY', 'deployerPrivateKey', 'TRONGRID_API_KEY', 'TRON_PRO_API_KEY', 'ETHERSCAN_API_KEY'].map(key => `const ${key} = "0x${marker}";`),
    `export PRIVATE_KEY=0x${marker}`,
    'export MNEMONIC=alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu',
    'const seed = "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu"',
    '-----BEGIN PRIVATE KEY-----',
    'Bearer synthetic-qa-credential-token',
    'sk-' + 'syntheticQAcredentialValue123',
    'const password = "not-a-localization-label"',
    "setPassword('Password')"
  ]) assert.equal(hasCredentialLiteral(content, { includeBareHex: false }), true, content)
  for (const content of [
    // eslint-disable-next-line no-template-curly-in-string -- The fixture must contain a source-code interpolation, not execute it.
    'const headers = { Authorization: `Bearer ${token}` };',
    "const headers = { 'Authorization': 'Bearer ' + token };",
    '{"password":"Password","mnemonic":"Recovery phrase"}',
    'README: Bearer YOUR_ACCESS_TOKEN',
    `TRON transaction: ${marker}`,
    'if (password === "Password") {}',
    'const privateKey = process.env.KEY;'
  ]) assert.equal(hasCredentialLiteral(content, { includeBareHex: false }), false, content)
  for (const sourcePath of ['config.js', 'tronbox-anything.js', 'tronbox/config.js']) assert.equal(hasCredentialLiteral(`const privateKey = "${'0'.repeat(63)}1"`, { sourcePath }), true, sourcePath)
  assert.equal(hasCredentialLiteral(`const privateKey = "0x${marker}"`, { sourcePath: 'tronbox-config.js' }), true)
})

test('QA251 escaped names and preview-embedded literals keep the same credential boundary', () => {
  for (const content of [String.raw`{"private\u004bey":"synthetic-credential-value"}`, JSON.stringify({ script: 'const apiKey = "synthetic-credential-value";' }), String.raw`const privateKey = "\x61\x62";`]) assert.equal(hasCredentialLiteral(content, { includeBareHex: false }), true, content)
  const workspace = createWorkspaceBundle({ files: { 'A.sol': 'contract A {}' } })
  for (const input of [{ remappings: ['lib/=lib/' + 'sk-' + 'syntheticCredentialMarker123/'] }, { delivery: { description: 'Bearer synthetic-credential-value' } }]) assert.throws(() => createTronProjectBundle({ workspace, ...input }), /credential|secret|remapping is invalid/i)
})

test('QA220 returned: ordinary assignments, prompts and empty environment templates are public', () => {
  for (const content of [
    'password = _password;', 'password=_password;', 'password=os.environ["PASSWORD"]', 'password = os.environ["PASSWORD"]', 'export PRIVATE_KEY_NILE=\nNEXT=value',
    '{"password":"Enter password"}', "{ passphrase: 'Enter passphrase', secret: '密钥' }",
    "{ 'TRON-PRO-API-KEY': 'your api key' }"
  ]) {
    assert.equal(hasCredentialLiteral(content, { includeBareHex: false }), false, content)
    assert.deepEqual(createWorkspaceBundle({ files: { 'Vault.sol': content } }).files, { 'Vault.sol': content })
  }
  for (const content of [`{privateKey: process.env.KEY || '0x${marker}'}`, '{ \'apiKey\': process.env.KEY ?? \'synthetic-key\' }', 'export PASSWORD=synthetic-secret']) {
    assert.equal(hasCredentialLiteral(content, { includeBareHex: false }), true, content)
    assert.throws(() => createWorkspaceBundle({ files: { 'config.js': content } }), /Credential-shaped/)
  }
})

test('QA250 #37 credential fallback scanning has a bounded process budget for ordinary large source', () => {
  const { spawnSync } = require('node:child_process')
  const service = require.resolve('../../../libs/remix-code-reader/src/services/credential-content.js')
  const result = spawnSync(process.execPath, ['-e', `const {hasCredentialLiteral}=require(${JSON.stringify(service)}); const source='ordinaryName=value,'.repeat(55000); if(hasCredentialLiteral(source,{includeBareHex:false}))process.exit(2);`], { timeout: 3000, encoding: 'utf8' })
  assert.equal(result.error?.code, undefined, 'ordinary 1 MB source must not freeze credential checking for seconds')
  assert.equal(result.status, 0, result.stderr)
})

test('credential newline scanning stays bounded with empty source and long assignment continuations', () => {
  const { spawnSync } = require('node:child_process')
  const service = require.resolve('../../../libs/remix-code-reader/src/services/credential-content.js')
  const result = spawnSync(process.execPath, ['-e', `const {hasCredentialLiteral}=require(${JSON.stringify(service)}); const padding=String.fromCharCode(10).repeat(200000); for(const source of [padding, 'const privateKey ='+padding+'process.env.KEY', 'const privateKey = process.env.KEY'+padding+"|| 'synthetic-token'"]) { const expected=source.includes('synthetic-token'); if(hasCredentialLiteral(source,{includeBareHex:false,sourcePath:'config.js'})!==expected)process.exit(2); }`], { timeout: 3000, encoding: 'utf8' })
  assert.equal(result.error?.code, undefined, 'blank-line scanning must not repeatedly traverse previous lines')
  assert.equal(result.status, 0, result.stderr)
})

test('QA251 ambiguous hex is opt-in while named credentials are never exempted', () => {
  for (const includeBareHex of [false, true]) {
    assert.equal(hasCredentialLiteral(`const txid = '${marker}'`, { includeBareHex }), includeBareHex)
    assert.equal(hasCredentialLiteral(`const privateKey = '0x${marker}'`, { includeBareHex }), true)
  }
  assert.equal(hasCredentialLiteral(`{privateKey:'${'0'.repeat(63)}1'}`, { sourcePath: 'examples/tronbox-config.js', includeBareHex: false }), false)
  assert.equal(hasCredentialLiteral(`{privateKey:'${marker}'}`, { sourcePath: 'examples/tronbox-config.js', includeBareHex: false }), true)
  assert.equal(hasCredentialLiteral(`{privateKey:'${'0'.repeat(63)}1'}`, { sourcePath: 'examples/tronbox-config.js.bak', includeBareHex: false }), true)
})

test('QA251 #23 numeric public development key exemption stays bound to its original value and file', () => {
  const publicKey = '0'.repeat(63) + '1'
  assert.equal(hasCredentialLiteral(`privateKey: ${publicKey}`, { sourcePath: 'examples/tronbox-config.js', includeBareHex: false }), false)
  assert.equal(hasCredentialLiteral(`privateKey: ${marker}`, { sourcePath: 'examples/tronbox-config.js', includeBareHex: false }), true)
  assert.equal(hasCredentialLiteral(`privateKey: ${publicKey}`, { sourcePath: 'examples/tronbox-config.js.bak', includeBareHex: false }), true)
  // The historical numeric guard only exempted the unprefixed value. Do not
  // broaden that policy while restoring its regression coverage.
  assert.equal(hasCredentialLiteral(`privateKey: 0x${publicKey}`, { sourcePath: 'examples/tronbox-config.js', includeBareHex: false }), true)
})

test('QA220 object fallbacks keep literal punctuation inside the credential value', () => {
  for (const value of ['synthetic:token', 'synthetic=token', 'synthetic;token']) {
    const content = `({apiKey: process.env.KEY || '${value}'})`
    assert.equal(hasCredentialLiteral(content, { includeBareHex: false }), true, value)
    assert.throws(() => createWorkspaceBundle({ files: { 'config.js': content } }), /Credential-shaped/)
  }
})

test('QA220 formatted multiline fallbacks are checked without treating source expressions as secrets', () => {
  for (const separator of [' || ', '\n  ||\n  ', '\n  ??\n  ']) {
    for (const name of ['privateKey', 'apiKey']) {
      const content = `const ${name} =\n process.env.KEY${separator}'0x${marker}';`
      assert.equal(hasCredentialLiteral(content, { sourcePath: 'tronbox-config.js', includeBareHex: false }), true, content)
    }
  }
  for (const [sourcePath, content] of [
    ['CommitRevealHash.sol', 'secret = keccak256(abi.encodePacked(v, salt));'],
    ['VaultHash.sol', 'password = keccak256(abi.encodePacked(pw));'],
    ['Vault.sol', 'secret = bytes32(0);\nsecret = cond ? a : b;'],
    ['config.py', 'password = getpass.getpass()\napiKey = os.getenv("KEY")'],
    ['config.go', 'password = os.Getenv("PASSWORD")'],
    ['config.java', 'password = System.getenv("PASSWORD");'],
    ['app.js', 'password = await prompt("Password:");\npassword = form.get("pw");\npassword = password.trim();\napiKey = options.apiKey;'],
    ['README.md', 'export PRIVATE_KEY=...'],
    ['labels.json', '{"password":"密码","passphrase":"Enter Password","apiKey":"API key","wrapPrivateKey":"boolean"}']
  ]) assert.equal(hasCredentialLiteral(content, { sourcePath, includeBareHex: false }), false, content)
  assert.equal(hasCredentialLiteral('export PASSWORD=synthetic-secret', { sourcePath: 'deploy.sh', includeBareHex: false }), true)
})

test('QA220 credential containers stay private across documentation and script extensions', () => {
  const { isCredentialPath } = require('../../../libs/remix-code-reader/src/services/credential-path.js')
  for (const file of ['mnemonic.md', 'notes/seed.md', 'private-key.md', 'scripts/secrets.sh', 'credentials.md', 'keystore.md', 'mnemonic.sh']) assert.equal(isCredentialPath(file), true, file)
  for (const file of ['Wallet.sol', 'wallet.md', 'Wallet.vue', 'Wallet.svelte', 'Wallet.go', 'Wallet.sh', 'Secret.sol', 'secrets.js', 'credentials.go', 'secret.vue']) assert.equal(isCredentialPath(file), false, file)
  const phrase = 'abandon '.repeat(11) + 'about'
  for (const sourcePath of ['wallet.md', 'wallet.sh', 'Wallet.vue']) assert.equal(hasCredentialLiteral(phrase, { sourcePath, includeBareHex: false }), true, sourcePath)
})

test('QA250 mnemonic fragments share the AI/export boundary without treating ordinary prose as a wallet', () => {
  const { isPrivateAIFile } = require('../../../libs/remix-code-reader/src/services/aiFilePrivacy.js')
  const phrase = 'abandon '.repeat(11) + 'about'
  for (const [sourcePath, content] of [
    ['wallet.md', '# Wallet backup\n\n' + phrase + '\n'],
    ['Wallet.vue', '<template><p>' + phrase + '</p></template>'],
    ['wallet.js', `export default '${phrase}'`],
    ['notes.md', 'Recovery words:\n```text\n' + phrase + '\n```']
  ]) {
    assert.equal(hasCredentialLiteral(content, { sourcePath, includeBareHex: false }), true, sourcePath)
    assert.equal(isPrivateAIFile(sourcePath, content), true, sourcePath)
    assert.throws(() => createWorkspaceBundle({ files: { [sourcePath]: content } }), /Credential-shaped/)
  }
  for (const content of ['alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu', 'This wallet guide explains how users can safely connect their browser extension', 'abandon '.repeat(12)]) {
    assert.equal(isPrivateAIFile('docs/wallet.md', content), false, content)
    assert.equal(validateWorkspaceBundle(createWorkspaceBundle({ files: { 'docs/wallet.md': content } })).ok, true)
  }
})

test('QA250 DApp expression warnings and unquoted credential hex retain distinct meanings', () => {
  const project = buildDappProject({ address: 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb', network: 'nile', contractName: 'Counter', abi: [{ type: 'function', name: 'value', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256', name: '' }] }] })
  for (const extra of ['apiKey = options.apiKey;', 'API_KEY=alpha-beta', '`apiKey = options.apiKey;`', `const ROLE = 0x${marker};`]) {
    const result = validateDappProject({ ...project.files, 'app.js': project.files['app.js'] + '\n' + extra })
    assert.equal(result.ok, true)
    assert.deepEqual(result.warnings, extra.startsWith('`') ? ['app.js: Ambiguous credential-like expression: review this file before sharing.'] : [], extra)
  }
  for (const extra of [`PRIVATE_KEY = 0x${marker};`, `const settings = { privateKey: 0x${marker} };`, `const settings = { "privateKey": 0x${marker} };`, String.raw`settings["priv\u0061teKey"] = 0x${marker};`]) {
    const result = validateDappProject({ ...project.files, 'app.js': project.files['app.js'] + '\n' + extra })
    assert.equal(result.ok, false, extra)
    assert.ok(result.errors.some(error => /credential/.test(error)))
    assert.throws(() => createWorkspaceBundle({ files: { 'app.js': extra } }), /Credential-shaped/)
  }
})

test('escaped credential containers and equality prose preserve the detection boundary', () => {
  const value = 'synthetic-credential-literal-123456'
  assert.equal(hasCredentialLiteral(String.raw`{\"password\":\"${value}\"}`, { includeBareHex: false }), true)
  assert.equal(hasCredentialLiteral(String.raw`{ "pass\u0077ord": "${value}" }`, { includeBareHex: false }), true)
  assert.equal(hasCredentialLiteral('password == userInput', { includeBareHex: false, sourcePath: 'README.md' }), false)
  // A legal shell function invocation can take "==" as an argument. It is
  // not an assignment, even though actual shell assignments allow bare values.
  assert.equal(hasCredentialLiteral('password() { :; }\npassword == userInput', { includeBareHex: false, sourcePath: 'compare.sh' }), false)
})

test('QA220 latest: unquoted numeric credentials and embedded env text are private in every source format', () => {
  for (const sourcePath of ['deploy.py', 'deploy.js', 'deploy.ts', 'Vault.sol', 'README.md', 'index.html']) {
    for (const content of [`PRIVATE_KEY = 0x${marker}`, `const privateKey = 0x${marker};`, `const script = \`PRIVATE_KEY=0x${marker}\`;`, `script = """\nPRIVATE_KEY=0x${marker}\n"""`]) {
      assert.equal(hasCredentialLiteral(content, { sourcePath, includeBareHex: false }), true, sourcePath + ': ' + content)
    }
    for (const content of [`privateKey: pick(process.env.A, process.env.B) || '0x${marker}'`, `privateKey: pick({ a: process.env.A }, process.env.B) || '0x${marker}'`, 'apiKey: process.env.KEY /* comma, colon: */ ?? \'synthetic-token\'']) {
      assert.equal(hasCredentialLiteral(content, { sourcePath, includeBareHex: false }), true, content)
    }
  }
})

test('QA197 latest: public expressions are independent of language extension and statement terminators', () => {
  for (const sourcePath of ['README.md', 'index.html', 'notes.txt', 'source.c', 'source.kt', 'source.cs', 'source.js']) {
    for (const content of ['secret = keccak256(abi.encodePacked(v, salt));', 'password = document.getElementById("pw").value', 'const password = process.env.PASSWORD\nthrow new Error(msg || "Password is required")']) {
      assert.equal(hasCredentialLiteral(content, { sourcePath, includeBareHex: false }), false, sourcePath + ': ' + content)
    }
  }
  const { isCredentialPath } = require('../../../libs/remix-code-reader/src/services/credential-path.js')
  for (const file of ['Mnemonic.vue', 'Secret.svelte', 'Credentials.vue', 'secrets.go', 'Secret.c', 'Credentials.kt']) assert.equal(isCredentialPath(file), false, file)
})

test('QA251 #20/#21 original source suffixes keep bare references distinct from literal credentials', () => {
  // The original sourceReference branch was removed, so do not restore its
  // extension rule to manufacture a matching mutation. Keep its named cases.
  for (const extension of ['c', 'h', 'cc', 'cpp', 'hpp', 'kt', 'cs']) {
    const options = { sourcePath: 'source.' + extension, includeBareHex: false }
    assert.equal(hasCredentialLiteral('password = currentPassword', options), false, extension + ' reference')
    assert.equal(hasCredentialLiteral('password = "synthetic-only-literal"', options), true, extension + ' literal')
  }
})

test('QA220 latest: explicit UI labels and template placeholders are not literal credentials', () => {
  for (const value of ['Enter your password', 'Recovery phrase (12 words)', 'API 密钥', 'Private key', 'Password', 'replace-with-your-key', '你的 API Key', 'xxxxxxxxxxxxxxxx']) {
    for (const content of [JSON.stringify({ privateKey: value }), `const password = ${JSON.stringify(value)}`, `PRIVATE_KEY=${value}`]) assert.equal(hasCredentialLiteral(content, { includeBareHex: false, sourcePath: 'README.md' }), false, content)
  }
  assert.equal(hasCredentialLiteral('PRIVATE_KEY=synthetic-real-looking-token', { includeBareHex: false, sourcePath: 'README.md' }), true)
})

test('QA197/220 slash-like text cannot hide a later credential fallback', () => {
  const prefixes = [String.raw`const path = s.replace(/^\/*/, '');`, 'Source files: contracts/*.sol', 'See https://example.invalid/path ']
  for (const sourcePath of ['app.js', 'README.md', 'index.html']) {
    for (const prefix of prefixes) {
      const content = prefix + '\nconst apiKey = process.env.KEY || \'synthetic-fallback-token\';\n/** later documentation */'
      assert.equal(hasCredentialLiteral(content, { sourcePath, includeBareHex: false }), true, sourcePath + ': ' + prefix)
    }
  }
})

test('QA220 comment-only lines and optional-chain continuations retain credential ownership', () => {
  for (const comment of ['// dev fallback', '// TODO: remove', '// dev only, remove later', '/* comma, colon: */']) {
    const content = `privateKey:\n  ${comment}\n  process.env.PK ||\n  '0x${marker}',`
    assert.equal(hasCredentialLiteral(content, { sourcePath: 'config.js', includeBareHex: false }), true, comment)
  }
  assert.equal(hasCredentialLiteral('apiKey = process.env.KEY\n  ?.trim() || \'synthetic-fallback-token\'', { sourcePath: 'config.ts', includeBareHex: false }), true)
})

test('QA197/220 ordinary source expressions are not unquoted shell credentials', () => {
  const examples = {
    'a.js': ['privateKey = new Uint8Array(32)', 'password = !enabled'],
    'Xor.sol': ['secret = a ^ b;'],
    'client.ts': ["class Client {\n  apiKey = config.apiKey ?? ''\n}"],
    'app.py': ['password = args.password or prompt()', 'secret = salt + pepper', 'api_key = f"{a}-{b}"', 'secret = {}']
  }
  for (const [sourcePath, contents] of Object.entries(examples)) {
    for (const content of contents) {
      assert.equal(hasCredentialLiteral(content, { sourcePath, includeBareHex: false }), false, sourcePath + ': ' + content)
      assert.deepEqual(createWorkspaceBundle({ files: { [sourcePath]: content } }).files, { [sourcePath]: content })
    }
  }
})

test('QA220 typed credential fields and Python environment defaults retain literal checks', () => {
  for (const content of [
    `const privateKey: string = '0x${marker}';`,
    'privateKey: string | undefined = \'synthetic-token\';',
    `PRIVATE_KEY = os.environ.get("PK") or "0x${marker}"`,
    `PRIVATE_KEY = os.getenv("PK", "0x${marker}")`,
    'api_key = os.environ.get(\'API_KEY\', \'synthetic-default-token\')'
  ]) assert.equal(hasCredentialLiteral(content, { sourcePath: 'source.ts', includeBareHex: false }), true, content)
  for (const content of ['const privateKey: string = process.env.PK;', 'PRIVATE_KEY = os.getenv("PK", defaultKey)', 'name = os.getenv("DISPLAY", "ordinary name")']) {
    assert.equal(hasCredentialLiteral(content, { sourcePath: 'source.py', includeBareHex: false }), false, content)
  }
})

test('QA197/220 legal wrapper and comment placement transformations preserve fallback detection', () => {
  // Bounded metamorphic grammar, not a claim to parse arbitrary source languages.
  const heads = ['const apiKey = ', 'apiKey: ', 'const apiKey: string = ']
  const gaps = ['', '\n', '\n// TODO: remove, later\n', '/* dev: default, only */']
  const prefixes = ['', String.raw`pattern = /^\/*/;` + '\n', 'contracts/*.sol\n', 'https://example.invalid/\n']
  for (const head of heads) {
    for (const gap of gaps) {
      for (const prefix of prefixes) {
        const content = prefix + head + gap + 'process.env.KEY ?? \'synthetic-fallback-token\';\n/** close */'
        assert.equal(hasCredentialLiteral(content, { sourcePath: 'README.md', includeBareHex: false }), true, content)
      }
    }
  }
})

test('QA197/220 public operator expressions do not depend on a supported-language allowlist', () => {
  for (const sourcePath of ['a.js', 'Vault.sol', 'client.ts', 'app.py', 'README.md', 'notes.txt', 'source.c', 'source.kt']) {
    for (const expression of ['a - b', 'a-b', 'a ^ b', '!enabled', 'salt + pepper', 'new Uint8Array(32)', 'config.apiKey ?? \'\'', 'f"{a}-{b}"', '{}']) {
      // A bare token in documentation is ambiguous data, not proven subtraction.
      const privateDocumentToken = /\.(?:md|txt)$/.test(sourcePath) && ['a-b', '!enabled'].includes(expression)
      for (const name of ['secret', 'password', 'privateKey']) assert.equal(hasCredentialLiteral(name + ' = ' + expression, { sourcePath, includeBareHex: false }), privateDocumentToken, sourcePath + ': ' + expression)
    }
  }
})

test('QA197/220 comment-shaped prefix scanning preserves the existing bounded process budget', () => {
  const { spawnSync } = require('node:child_process')
  const service = require.resolve('../../../libs/remix-code-reader/src/services/credential-content.js')
  const result = spawnSync(process.execPath, ['-e', `const {hasCredentialLiteral}=require(${JSON.stringify(service)}); for(const close of ['', '*/']) { const source='/* '.repeat(55000)+String.fromCharCode(10)+['apiKey =', '// TODO: notes, later', "process.env.KEY || 'synthetic-token';"].join(String.fromCharCode(10))+close; if(!hasCredentialLiteral(source,{includeBareHex:false,sourcePath:'README.md'}))process.exit(2); }`], { timeout: 3000, encoding: 'utf8' })
  assert.equal(result.error?.code, undefined, 'comment lookups must not rescan the same suffix for each opener')
  assert.equal(result.status, 0, result.stderr)
})

test('QA197/220 returned 83309: data and documentation assignments protect unquoted credentials across names and value shapes', () => {
  const { isPrivateAIFile } = require('../../../libs/remix-code-reader/src/services/aiFilePrivacy.js')
  const values = ['QaMarker2026!', 'QaMarker#2026', 'QaMarker$2026', 'QaMarker+2026', 'QaMarker/2026', 'QaMarker=2026', 'qa-marker-0123456789abcdef', 'q', 'q2', ...[33, 34, 35].map(size => 'Q'.repeat(size))]
  for (const sourcePath of ['settings.ini', 'setup.cfg', 'app.conf', 'README.md', 'notes.txt', 'deploy.env.txt']) {
    for (const name of ['password', 'PASSWORD', 'api_key', 'apiKey']) {
      for (const value of values) {
        const content = `${name} = ${value}`
        assert.equal(hasCredentialLiteral(content, { sourcePath, includeBareHex: false }), true, sourcePath + ': ' + content)
        assert.equal(isPrivateAIFile(sourcePath, content), true, sourcePath + ': ' + content)
        assert.throws(() => createWorkspaceBundle({ files: { [sourcePath]: content } }), /Credential-shaped/)
      }
      // eslint-disable-next-line no-template-curly-in-string -- Literal environment reference, not a credential.
      for (const value of ['', 'YOUR_API_KEY', 'YOUR_API_KEY # configure locally', 'YOUR_API_KEY ; configure locally', 'replace-with-your-key', '${API_KEY}']) {
        assert.equal(hasCredentialLiteral(`${name} = ${value}`, { sourcePath, includeBareHex: false }), false, sourcePath + ': ' + value)
      }
    }
    for (const value of values) assert.equal(hasCredentialLiteral(`display_name = ${value}`, { sourcePath, includeBareHex: false }), false)
  }
})

test('QA197/220 unquoted data tokens are not confused with executable-source identifiers', () => {
  for (const sourcePath of ['app.js', 'config.py', 'Vault.sol', 'client.ts']) {
    for (const value of ['someIdentifier', 'a-b', 'config.apiKey', '!enabled']) assert.equal(hasCredentialLiteral('password = ' + value, { sourcePath, includeBareHex: false }), false)
  }
  // In unmarked documentation these are indistinguishable from literal data.
  for (const sourcePath of ['README.md', 'notes.txt']) {
    for (const value of ['someIdentifier', 'a-b']) assert.equal(hasCredentialLiteral('password = ' + value, { sourcePath, includeBareHex: false }), true)
  }
})

test('QA251 #24 unprefixed full-width named hex credentials are not ordinary constants', () => {
  for (const prefix of ['', '0x']) {
    assert.equal(hasCredentialLiteral(`const privateKey = ${prefix}${marker};`, { sourcePath: 'config.js', includeBareHex: false }), true)
    for (const length of [63, 64, 65]) {
      const constant = 'a'.repeat(length)
      assert.equal(hasCredentialLiteral(`const transactionHash = ${prefix}${constant};`, { sourcePath: 'config.js', includeBareHex: false }), false)
    }
  }
})

test('QA251 #25 nested argument commas retain the outer credential owner', () => {
  for (const args of ['', 'a, ', 'a, b, ']) {
    const value = `choose(${args}input || '0x${marker}')`
    assert.equal(hasCredentialLiteral('privateKey = ' + value, { sourcePath: 'config.js', includeBareHex: false }), true)
    assert.equal(hasCredentialLiteral('transactionHash = ' + value, { sourcePath: 'config.js', includeBareHex: false }), false)
  }
  // A completed sibling assignment is a different owner, not another argument.
  assert.equal(hasCredentialLiteral(`privateKey = config.key, transactionHash = input || '0x${marker}'`, { sourcePath: 'config.js', includeBareHex: false }), false)
})

test('QA251 #17 a top-level comma ends ownership but an intervening string does not', () => {
  assert.equal(hasCredentialLiteral(`privateKey = config.key, unrelated(input || '0x${marker}')`, { sourcePath: 'config.js', includeBareHex: false }), false)
  assert.equal(hasCredentialLiteral(`privateKey = config.key + 'public-prefix' || '0x${marker}'`, { sourcePath: 'config.js', includeBareHex: false }), true)
})

test('QA251 #37 preview-escaped delimiters cannot hide the rest of an embedded credential', () => {
  // The detector also accepts preview-escaped source, not just executable JS.
  // scanText decodes one escaping layer before the embedded-region scan.
  const escaped = String.fromCharCode(92).repeat(2) + '`'
  for (const name of ['apiKey', 'PRIVATE_KEY']) {
    const prefix = 'const snippet = `ignore ' + escaped + '\n'
    const content = prefix + name + '=QaSyntheticEmbedded251\n`;'
    assert.equal(hasCredentialLiteral(content, { sourcePath: 'generator.js', includeBareHex: false }), true)
    assert.equal(hasCredentialLiteral(prefix + 'ordinary=QaSyntheticEmbedded251\n`;', { sourcePath: 'generator.js', includeBareHex: false }), false)
  }
})
