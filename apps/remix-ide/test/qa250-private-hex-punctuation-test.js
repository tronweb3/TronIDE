const test = require('node:test')
const assert = require('node:assert/strict')
const { hasCredentialLiteral } = require('../../../libs/remix-code-reader/src/services/credential-content.js')
const { isPrivateAIFile } = require('../../../libs/remix-code-reader/src/services/aiFilePrivacy.js')
const { createWorkspaceBundle } = require('../../../libs/remix-code-reader/src/services/tron-workspace-bundle.js')
// Public synthetic shape; never a wallet input or transaction signer.
const marker = 'ab'.repeat(32)
for (const [name, path, content] of [
  ['prose-colon', 'README.md', `Use privateKey: 0x${marker}. Then run tronbox migrate.`],
  ['prose-equals', 'README.md', `Set PRIVATE_KEY=0x${marker}.`],
  ['notes-equals', 'notes.txt', `PRIVATE_KEY = 0x${marker}.`]
]) {
  test(`QA250 #86 private hex before a period is protected: ${name}`, () => {
    assert.equal(hasCredentialLiteral(content, { sourcePath: path, includeBareHex: false }), true)
    assert.equal(isPrivateAIFile(path, content), true)
    assert.throws(() => createWorkspaceBundle({ files: { [path]: content } }), /Credential-shaped/)
  })
}
test('QA250 #86 numeric credential detection keeps exact 63/64/65 hex boundaries', () => {
  for (const length of [63, 64, 65]) {
    for (const prefix of ['', '0x']) {
      for (const ending of ['', '.', ' ']) {
        const content = `Use privateKey: ${prefix}${'a'.repeat(length)}${ending}`
        assert.equal(hasCredentialLiteral(content, { sourcePath: 'README.md', includeBareHex: false }), length === 64, `${length}/${prefix}/${JSON.stringify(ending)}`)
      }
    }
  }
})
test('QA250 #86 sentence punctuation does not exempt an explicit credential literal', () => {
  for (const ending of ['.', '. Then continue.', ',', ';', ')', '.toString()']) {
    assert.equal(hasCredentialLiteral(`Use privateKey: 0x${marker}${ending}`, { sourcePath: 'README.md', includeBareHex: false }), true, ending)
  }
})
test('QA250 #86 longer identifiers cannot be truncated to a private key', () => {
  for (const ending of ['a', 'q', '_extra', '0']) {
    assert.equal(hasCredentialLiteral(`Use privateKey: 0x${marker}${ending}.`, { sourcePath: 'README.md', includeBareHex: false }), false, ending)
  }
})
test('QA250 #86 unrelated bytes32, transaction and named hash constants stay public', () => {
  for (const content of [
    `Public transaction: 0x${marker}.`,
    `Use bytes32: 0x${marker}.`,
    `Use privateKeyHash: 0x${marker}.`,
    `const role = 0x${marker};`,
    'const privateKey = process.env.KEY;'
  ]) {
    assert.equal(hasCredentialLiteral(content, { sourcePath: 'README.md', includeBareHex: false }), false)
    assert.equal(isPrivateAIFile('README.md', content), false)
    assert.equal(createWorkspaceBundle({ files: { 'README.md': content } }).files['README.md'], content)
  }
})
