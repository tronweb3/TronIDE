const test = require('node:test')
const assert = require('node:assert/strict')
const { hasCredentialLiteral } = require('../../../libs/remix-code-reader/src/services/credential-content.js')
const { isPrivateAIFile } = require('../../../libs/remix-code-reader/src/services/aiFilePrivacy.js')
const { createWorkspaceBundle } = require('../../../libs/remix-code-reader/src/services/tron-workspace-bundle.js')
const { utils } = require('ethers')
const { spawnSync } = require('node:child_process')
const formats = {
  'numbered-dot': words => words.map((word, i) => `${i + 1}. ${word}`).join('\n'),
  'numbered-parenthesis': words => words.map((word, i) => `${i + 1}) ${word}`).join('\n'),
  'numbered-wrapped': words => words.map((word, i) => `(${i + 1}) ${word}`).join('\n'),
  comma: words => words.join(', '),
  'Chinese-comma': words => words.join('，'),
  json: words => JSON.stringify(words),
  'pretty-json': words => JSON.stringify(words, null, 2),
  quoted: words => words.map(word => `'${word}'`).join(' '),
  'double-quoted': words => words.map(word => `"${word}"`).join(' '),
  'smart-quoted': words => words.map(word => `“${word}”`).join(' '),
  table: words => words.map((word, i) => `| ${i + 1} | ${word} |`).join('\n')
}
for (const [format, render] of Object.entries(formats)) {
  test(`QA250 #84 valid structured recovery phrase: ${format}`, () => {
    for (const bytes of [16, 20, 24, 28, 32]) {
      const phrase = utils.entropyToMnemonic('0x' + '80'.repeat(bytes))
      const content = render(phrase.split(' '))
      assert.equal(hasCredentialLiteral(content, { sourcePath: 'notes.txt', includeBareHex: false }), true, `${format} ${phrase.split(' ').length} words`)
      assert.equal(isPrivateAIFile('notes.txt', content), true)
      assert.throws(() => createWorkspaceBundle({ files: { 'notes.txt': content } }), /Credential-shaped/)
    }
  })
}
test('QA250 #84 malformed structured words retain checksum and unknown-word controls', () => {
  for (const render of Object.values(formats)) {
    for (const word of ['zoo', 'notabipword']) {
      assert.equal(hasCredentialLiteral(render(Array(12).fill(word)), { sourcePath: 'notes.txt', includeBareHex: false }), false)
    }
  }
})

test('QA250 #84 structured separators cannot discard unknown words or join unrelated sentences', () => {
  const words = 'legal winner thank year wave sausage worth useful legal winner thank yellow'.split(' ')
  for (const separator of ['; ', '. ', ' + ', ' 123 ', ' unknown ', ' _ ']) {
    const content = words.slice(0, 6).join(' ') + separator + words.slice(6).join(' ')
    assert.equal(hasCredentialLiteral(content, { sourcePath: 'notes.txt', includeBareHex: false }), false, separator)
  }
  assert.equal(hasCredentialLiteral(words.map(word => word + '1').join(' '), { includeBareHex: false }), false)
  for (const render of Object.values(formats)) {
    const content = render([...words.slice(0, 6), 'notabipword', ...words.slice(6)])
    assert.equal(hasCredentialLiteral(content, { sourcePath: 'notes.txt', includeBareHex: false }), false)
  }
})

for (const unit of ['zoo, ', '"zoo", ', '| 1 | zoo |\n']) {
  for (const size of [100000, 300000]) {
    test(`QA250 #84 structured prose and its protected tail stay bounded: ${JSON.stringify(unit)} ${size}`, () => {
      const service = require.resolve('../../../libs/remix-code-reader/src/services/credential-content.js')
      const tail = '\nlegal, winner, thank, year, wave, sausage, worth, useful, legal, winner, thank, yellow'
      const run = `const assert=require('node:assert/strict');const {hasCredentialLiteral}=require(${JSON.stringify(service)});const unit=${JSON.stringify(unit)};const text=unit.repeat(Math.ceil(${size}/unit.length)).slice(0,${size});assert.equal(hasCredentialLiteral(text,{includeBareHex:false}),false);assert.equal(hasCredentialLiteral(text+${JSON.stringify(tail)},{includeBareHex:false}),true);`
      const result = spawnSync(process.execPath, ['-e', run], { timeout: 3000, encoding: 'utf8' })
      assert.equal(result.error?.code, undefined, 'structured input must retain the existing 3-second process guard')
      assert.equal(result.status, 0, result.stderr)
    })
  }
}
