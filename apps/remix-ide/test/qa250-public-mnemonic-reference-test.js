const test = require('node:test')
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const { utils, wordlists } = require('ethers')
const { hasCredentialLiteral } = require('../../../libs/remix-code-reader/src/services/credential-content.js')
const { isPrivateAIFile } = require('../../../libs/remix-code-reader/src/services/aiFilePrivacy.js')
const { createWorkspaceBundle } = require('../../../libs/remix-code-reader/src/services/tron-workspace-bundle.js')
// Published deterministic Ganache fixture, not a user wallet. Source:
// github.com/ConsenSys-archive/ganache/blob/develop/packages/ethereum/options/src/wallet-options.ts
const development = 'myth like bonus scare over problem client lizard pioneer submit female collect'
const privateExample = 'legal winner thank year wave sausage worth useful legal winner thank yellow'
const dictionary = Array.from({ length: 2048 }, (_, index) => wordlists.en.getWord(index))
const publicFile = (path, content) => {
  assert.equal(hasCredentialLiteral(content, { sourcePath: path, includeBareHex: false }), false)
  assert.equal(isPrivateAIFile(path, content), false)
  assert.equal(createWorkspaceBundle({ files: { [path]: content } }).files[path], content)
}
for (const [label, content] of Object.entries({
  LF: dictionary.join('\n') + '\n',
  CRLF: dictionary.join('\r\n') + '\r\n',
  spaces: dictionary.join(' '),
  documentation: 'Public BIP39 English reference:\n' + dictionary.join('\n') + '\nEnd of reference.'
})) {
  test(`QA250 #85 complete public dictionary remains exportable: ${label}`, () => publicFile('english.txt', content))
}
for (const [label, content] of Object.entries({
  prose: 'Ganache development reference:\n' + development,
  comma: development.split(' ').join(', '),
  quoted: JSON.stringify(development.split(' ')),
  uppercase: development.toUpperCase()
})) {
  test(`QA250 #85 published Ganache example remains public: ${label}`, () => publicFile('README.md', content))
}
test('QA250 #85 public filenames cannot whitelist private contents', () => {
  for (const path of ['english.txt', 'README.md', 'wordlists/en.js']) {
    assert.equal(hasCredentialLiteral(privateExample, { sourcePath: path, includeBareHex: false }), true)
    assert.equal(isPrivateAIFile(path, privateExample), true)
  }
})
test('QA250 #85 public references retain private prefix and tail protection', () => {
  for (const reference of [dictionary.join('\n'), development]) {
    for (const secret of [privateExample, privateExample.split(' ').join(', '), 'apiKey="synthetic-credential";']) {
      for (const content of [secret + '\n' + reference, reference + '\n' + secret]) {
        assert.equal(hasCredentialLiteral(content, { sourcePath: 'notes.txt', includeBareHex: false }), true)
        assert.throws(() => createWorkspaceBundle({ files: { 'notes.txt': content } }), /Credential-shaped/)
      }
    }
  }
})
test('QA250 #85 public dictionary matching cannot drop or reorder arbitrary words', () => {
  const words = dictionary.slice()
  words.splice(1024, 0, ...privateExample.split(' '))
  assert.equal(hasCredentialLiteral(words.join('\n'), { sourcePath: 'english.txt', includeBareHex: false }), true)
  for (const reference of [dictionary.slice(0, 2047).join('\n'), dictionary.slice().reverse().join('\n')]) {
    assert.equal(hasCredentialLiteral(reference + '\n' + privateExample, { includeBareHex: false }), true)
  }
})
test('QA250 #85 published reference does not remove credential assignment or setter guards', () => {
  const declarations = ['seed', 'mnemonic'].map(name => `const ${name} = "${development}";`)
  for (const content of [...declarations, `setMnemonic('${development}')`]) {
    assert.equal(hasCredentialLiteral(content, { sourcePath: 'config.js', includeBareHex: false }), true)
  }
})
test('QA250 #85 a longer private phrase with a public twelve-word prefix remains protected', () => {
  const entropy = utils.mnemonicToEntropy(development)
  const checksumNibble = utils.sha256(entropy).slice(2, 3)
  const longer = utils.entropyToMnemonic(entropy + checksumNibble + '0'.repeat(31))
  assert.equal(longer.split(' ').length, 24)
  assert.equal(longer.split(' ').slice(0, 12).join(' '), development)
  assert.equal(hasCredentialLiteral(longer, { sourcePath: 'notes.txt', includeBareHex: false }), true)
})
for (const size of [100000, 300000]) {
  test(`QA250 #85 repeated public dictionaries and a private tail remain bounded: ${size}`, () => {
    const service = require.resolve('../../../libs/remix-code-reader/src/services/credential-content.js')
    const ethers = require.resolve('ethers')
    const run = `const assert=require('node:assert/strict');const {wordlists}=require(${JSON.stringify(ethers)});const {hasCredentialLiteral}=require(${JSON.stringify(service)});const unit=Array.from({length:2048},(_,i)=>wordlists.en.getWord(i)).join('\\n')+'\\n';const text=unit.repeat(Math.ceil(${size}/unit.length));assert.equal(hasCredentialLiteral(text,{includeBareHex:false}),false);assert.equal(hasCredentialLiteral(text+'\\n'+${JSON.stringify(privateExample)},{includeBareHex:false}),true);`
    const result = spawnSync(process.execPath, ['-e', run], { timeout: 3000, encoding: 'utf8' })
    assert.equal(result.error?.code, undefined)
    assert.equal(result.status, 0, result.stderr)
  })
}

test('QA250 #85 public quoted values do not stall scanning before a later credential', () => {
  const service = require.resolve('../../../libs/remix-code-reader/src/services/credential-content.js')
  const publicSource = 'const title = "Public label"; const password = "Password";'
  const run = `const assert=require('node:assert/strict');const {hasCredentialLiteral}=require(${JSON.stringify(service)});const source=${JSON.stringify(publicSource)};assert.equal(hasCredentialLiteral(source,{includeBareHex:false}),false);assert.equal(hasCredentialLiteral(source+'\\nconst apiKey="synthetic-private";',{includeBareHex:false}),true);`
  const result = spawnSync(process.execPath, ['-e', run], { timeout: 3000, encoding: 'utf8' })
  assert.equal(result.error?.code, undefined, 'zero-width quoted assignment matches must advance even when a public value is skipped')
  assert.equal(result.status, 0, result.stderr)
})
