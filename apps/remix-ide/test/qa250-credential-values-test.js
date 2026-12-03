'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { hasCredentialLiteral } = require('../../../libs/remix-code-reader/src/services/credential-content.js')
const { isPrivateAIFile } = require('../../../libs/remix-code-reader/src/services/aiFilePrivacy.js')
const { createWorkspaceBundle } = require('../../../libs/remix-code-reader/src/services/tron-workspace-bundle.js')

function inspect (sourcePath, content, privateValue) {
  assert.equal(hasCredentialLiteral(content, { sourcePath, includeBareHex: false }), privateValue, sourcePath + ': ' + content)
  assert.equal(isPrivateAIFile(sourcePath, content), privateValue, sourcePath + ': ' + content)
  if (privateValue) assert.throws(() => createWorkspaceBundle({ files: { [sourcePath]: content } }), /Credential-shaped/)
  else assert.deepEqual(createWorkspaceBundle({ files: { [sourcePath]: content } }).files, { [sourcePath]: content })
}

test('QA250 #54 recognizable public labels survive export while setters remain credential sinks', () => {
  for (const value of ['Please enter your password', 'Password:', 'Contraseña', '请输入私钥', 'Mnemonic phrase']) {
    inspect('labels.json', JSON.stringify({ password: value }), false)
    inspect('config.js', `setPassword(${JSON.stringify(value)})`, true)
  }
  inspect('labels.json', '{"password":"synthetic-real-looking-password"}', true)
})

test('QA250 #54 public README placeholders retain exact recognized shapes', () => {
  for (const value of ['replace_with_your_api_key', 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx']) inspect('README.md', 'apiKey=' + value, false)
  // Only the canonical all-x UUID is a placeholder exemption; neighboring
  // lengths are ordinary ambiguous credential data, not valid UUID guidance.
  for (const [slot, lengths] of [[0, [7, 8, 9]], [1, [3, 4, 5]], [4, [11, 12, 13]]]) {
    for (const size of lengths) {
      const parts = [8, 4, 4, 4, 12].map(n => 'x'.repeat(n)); parts[slot] = 'x'.repeat(size)
      inspect('README.md', 'apiKey=' + parts.join('-'), size !== [8, 4, 4, 4, 12][slot])
    }
  }
})

test('QA250 #55 named public 0x commitment hashes are not raw credentials', () => {
  const hex = 'ab'.repeat(32)
  for (const name of ['PRIVATE_KEY_HASH', 'apiKeyHash', 'api_key_hash']) {
    inspect('Commit.sol', `bytes32 constant ${name} = 0x${hex};`, false)
    inspect('config.js', `const ${name} = "0x${hex}";`, false)
    inspect('config.js', `const ${name} = "synthetic-api-key";`, true)
    inspect('config.js', `const ${name} = options.hash ?? "0x${hex}";`, false)
    inspect('config.py', `${name} = os.getenv("HASH", "0x${hex}")`, false)
    inspect('README.md', `${name}=0x${hex}`, false)
    // The exemption is for a complete prefixed32-byte hash, not the owner name.
    for (const size of [63, 64, 65]) inspect('config.js', `const ${name} = "0x${'a'.repeat(size)}";`, size !== 64)
    inspect('config.js', `const ${name} = "0x${'g'.repeat(64)}";`, true)
  }
  for (const name of ['privateKey', 'apiKey', 'OWNER_PRIVATE_KEY']) inspect('Commit.sol', `bytes32 constant ${name} = 0x${hex};`, true)
  inspect('Commit.sol', `bytes32 constant ROLE = 0x${hex};`, false)
  assert.equal(hasCredentialLiteral(`const apiKeyHash = "${hex}"`, { sourcePath: 'config.js', includeBareHex: false }), true)
})

test('QA250 #56 data-file credential values do not inherit UI-label exemptions', () => {
  for (const sourcePath of ['deploy.env.txt', 'settings.ini', 'settings.cfg', 'settings.conf', 'setup.sh']) {
    for (const value of ['secret', 'Password', 'Password:']) {
      inspect(sourcePath, 'PASSWORD=' + value, true)
      inspect(sourcePath, 'PASSWORD=' + JSON.stringify(value), true)
    }
    for (const value of ['YOUR_PASSWORD', 'replace_with_your_api_key', '']) inspect(sourcePath, 'PASSWORD=' + value, false)
  }
  inspect('README.md', 'PRIVATE_KEY=Password', false)
  inspect('labels.json', '{"password":"Password"}', false)
  inspect('setup.js', 'export PASSWORD=secret', true)
})

test('QA250 #57 embedded env literals retain privacy across template and triple-quote wrappers', () => {
  for (const sourcePath of ['config.ts', 'config.py']) {
    for (const delimiter of ['`', "'''", '"""']) {
      for (const gap of ['', '\n', '\r\n  # local configuration\r\n  ']) {
        for (const [name, value] of [['PASSWORD', 'qamarkerHunter2'], ['password', 'secret'], ...[33, 34, 35].map(size => ['ETHERSCAN_API_KEY', 'Q'.repeat(size)])]) {
          inspect(sourcePath, `const contents = ${delimiter}${gap}${name}=${value}\n${delimiter}`, true)
        }
      }
    }
  }
})

test('QA250 #57 quoted env passwords are not UI labels but public placeholders and interpolation survive', () => {
  for (const delimiter of ['`', "'''", '"""']) {
    for (const value of ['secret', "'secret'", '"secret"']) inspect('config.ts', `const contents = ${delimiter}\nPASSWORD=${value}\n${delimiter}`, true)
    // eslint-disable-next-line no-template-curly-in-string -- These are source/data references, not credentials.
    for (const value of ['', 'YOUR_PASSWORD', 'replace_with_your_api_key', '${PASSWORD}', '$PASSWORD']) inspect('config.ts', `const contents = ${delimiter}\nPASSWORD=${value}\n${delimiter}`, false)
  }
  inspect('config.py', 'contents = f"""\nPASSWORD={password}\n"""', false)
  inspect('config.py', 'contents = f"""\nNAME={name}\nPASSWORD=qamarkerHunter2\n"""', true)
})

test('QA250 #57 literal-container scanning does not reinterpret ordinary source assignments or quoted delimiters', () => {
  for (const sourcePath of ['config.ts', 'config.py']) {
    for (const content of [
      'PASSWORD = qamarkerHunter2',
      'password = token;',
      'apiKey = process.env.KEY',
      'const delimiter = \'"""\';\npassword = token;\nconst suffix = \'"""\';',
      'const delimiter = "`";\napiKey = token;\nconst suffix = "`";',
      'const labels = `Password:\nPlease enter your password`'
    ]) inspect(sourcePath, content, false)
  }
})

test('QA250 #57 escaped container delimiters keep the existing bounded scan budget and protect a later env literal', () => {
  const service = require.resolve('../../../libs/remix-code-reader/src/services/credential-content.js')
  const tail = '\nconst contents = `\nPASSWORD=qamarkerHunter2\n`;'
  const script = `const {hasCredentialLiteral}=require(${JSON.stringify(service)}); const text=String.fromCharCode(92,92,96).repeat(22000); for(const suffix of ['',${JSON.stringify(tail)}]) { if(hasCredentialLiteral(text+suffix,{sourcePath:'config.ts',includeBareHex:false})!==Boolean(suffix))process.exit(2); }`
  const result = require('node:child_process').spawnSync(process.execPath, ['-e', script], { timeout: 3000, encoding: 'utf8' })
  assert.equal(result.error?.code, undefined, 'escaped non-openers must not repeatedly search the same suffix')
  assert.equal(result.status, 0, result.stderr)
})

test('QA250 #57 postfix-bang values use file review instead of silent code exemption', () => {
  const { assertPublicAIFile } = require('../../../libs/remix-code-reader/src/services/aiFilePrivacy.js')
  for (const path of ['config.ts', 'config.py']) {
    for (const delimiter of ['`', '"""', "'''"]) assert.equal(assertPublicAIFile(path, delimiter + 'api_key=QaMarker!\n' + delimiter), true)
  }
})
