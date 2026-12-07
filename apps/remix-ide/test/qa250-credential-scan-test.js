'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const { hasCredentialLiteral } = require('../../../libs/remix-code-reader/src/services/credential-content.js')
const { buildDappProject, validateDappProject } = require('../../../libs/remix-code-reader/src/services/tron-dapp-workbench.js')
const service = require.resolve('../../../libs/remix-code-reader/src/services/credential-content.js')

function bounded (run, argument) {
  const result = spawnSync(process.execPath, ['-e', `const assert=require('node:assert/strict');const {hasCredentialLiteral}=require(${JSON.stringify(service)});(${run.toString()})(${JSON.stringify(argument)});`], { timeout: 3000, encoding: 'utf8' })
  assert.equal(result.error?.code, undefined, 'credential scanning must finish within the existing 3-second process budget')
  assert.equal(result.status, 0, result.stderr)
}

test('QA250 #53 unclosed comment-like 1 MB prose remains bounded and keeps its tail protected', () => {
  for (const unit of ['a/*b', 'build/*']) {
    for (const credential of [false, true]) {
      // One QA input per bounded process, as in the existing large-file guard.
      // Concurrent builds or four scans combined would measure unrelated load.
      bounded(({ unit, credential }) => {
        const text = unit.repeat(Math.ceil(1048576 / unit.length)).slice(0, 1048576)
        const tail = credential ? '\napiKey = process.env.KEY || "synthetic-token";' : ''
        assert.equal(hasCredentialLiteral(text + tail, { sourcePath: 'README.md', includeBareHex: false }), credential)
      }, { unit, credential })
    }
  }
})

for (const quote of ["'", '"']) {
  test(`QA250 #53 repeated escaped ${quote} quotes stay bounded at 65535/65536/65537 characters`, () => {
    // The quote is serialized into the subprocess, never interpreted as code.
    bounded(quote => {
      for (const size of [65535, 65536, 65537]) {
        const text = ('\\\\' + quote).repeat(Math.ceil(size / 3)).slice(0, size)
        assert.equal(hasCredentialLiteral(text, { sourcePath: 'README.md', includeBareHex: false }), false)
        assert.equal(hasCredentialLiteral(text + '\napiKey = process.env.KEY || "synthetic-token";', { sourcePath: 'README.md', includeBareHex: false }), true)
      }
    }, quote)
  })
}

test('QA250 #53 malformed quote prefixes cannot hide later credential fallbacks', () => {
  for (const quote of ["'", '"', '`']) {
    for (const escapeCount of [0, 1, 2, 3]) {
      for (const close of ['', quote]) {
        const prefix = ('\\'.repeat(escapeCount) + quote).repeat(17) + close
        for (const separator of ['\n', '\r\n']) {
          const content = prefix + separator + 'apiKey = process.env.KEY ?? "synthetic-token";'
          assert.equal(hasCredentialLiteral(content, { sourcePath: 'README.md', includeBareHex: false }), true, JSON.stringify(content))
        }
      }
    }
  }
})

test('QA250 #58 DApp identifier expressions are not 32-byte warnings', () => {
  const project = buildDappProject({ address: 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb', network: 'nile', contractName: 'Counter', abi: [{ type: 'function', name: 'value', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256', name: '' }] }] })
  for (const suffix of ['', ';', '\n']) {
    const result = validateDappProject({ ...project.files, 'app.js': project.files['app.js'] + '\napiKey = token' + suffix })
    assert.equal(result.ok, true)
    assert.deepEqual(result.warnings, [])
  }
  const hex = validateDappProject({ ...project.files, 'app.js': project.files['app.js'] + '\nconst hash = "' + 'ab'.repeat(32) + '";' })
  assert.equal(hex.ok, true)
  assert.equal(hex.warnings.length, 1)
  assert.match(hex.warnings[0], /unprefixed 32-byte value/)
})

for (const size of [99999, 100000, 100001, 299999, 300000, 300001]) {
  test(`QA250 #83 repeated dictionary prose stays bounded at ${size} bytes`, () => {
    bounded(size => {
      const text = 'zoo '.repeat(Math.ceil(size / 4)).slice(0, size)
      assert.equal(hasCredentialLiteral(text, { sourcePath: 'README.md', includeBareHex: false }), false)
    }, size)
  })
}
for (const size of [100000, 300000]) {
  test(`QA250 #83 bounded scan still protects a mnemonic after ${size} public bytes`, () => {
    bounded(size => {
      // Published BIP-39 test data, not a real wallet or development exception.
      const phrase = 'legal winner thank year wave sausage worth useful legal winner thank yellow'
      const text = 'zoo '.repeat(size / 4) + '\n' + phrase
      assert.equal(hasCredentialLiteral(text, { sourcePath: 'notes.txt', includeBareHex: false }), true)
    }, size)
  })
}
test('QA250 #83 lookup optimization preserves BIP39 checksums, lengths, and case', () => {
  const { utils, wordlists } = require('ethers')
  const sdkLookup = wordlists.en.getWordIndex
  for (const bytes of [16, 20, 24, 28, 32]) {
    for (const byte of ['00', '80', 'ff']) {
      const phrase = utils.entropyToMnemonic('0x' + byte.repeat(bytes), wordlists.en)
      assert.equal(utils.isValidMnemonic(phrase, wordlists.en), true)
      for (const text of [phrase, phrase.toUpperCase(), phrase.replace(/ /g, '\t\n')]) {
        assert.equal(hasCredentialLiteral(text, { sourcePath: 'notes.txt', includeBareHex: false }), true)
      }
    }
  }
  assert.equal(wordlists.en.getWordIndex, sdkLookup, 'do not mutate the shared SDK wordlist')
  for (const word of ['zoo', 'notabipword']) {
    for (const count of [11, 12, 15, 18, 21, 24, 25]) {
      const phrase = Array(count).fill(word).join(' ')
      assert.equal(utils.isValidMnemonic(phrase, wordlists.en), false)
      assert.equal(hasCredentialLiteral(phrase, { sourcePath: 'notes.txt', includeBareHex: false }), false)
    }
  }
})
test('QA250 #83 repeated invalid windows cannot hide a new phrase across a fragment reset', () => {
  const phrase = 'legal winner thank year wave sausage worth useful legal winner thank yellow'
  const words = phrase.split(' ')
  for (const unknown of ['notabipword', 'constructor', 'prototype']) {
    assert.equal(hasCredentialLiteral([...words.slice(0, 6), unknown, ...words.slice(6)].join(' '), { includeBareHex: false }), false)
  }
  for (const length of [23, 24, 25]) {
    const prefix = 'zoo '.repeat(length)
    assert.equal(hasCredentialLiteral(prefix + 'notabipword\n' + prefix, { includeBareHex: false }), false)
    for (const separator of ['\n', 'notabipword\n', ';']) {
      assert.equal(hasCredentialLiteral(prefix + separator + phrase, { includeBareHex: false }), true)
    }
  }
})
test('QA250 #83 seed literal length checks keep all existing count and character boundaries', () => {
  for (let count = 0; count <= 26; count++) {
    for (const separator of [' ', '\t', '  ']) {
      const value = Array(count).fill('notabipword').join(separator)
      for (const text of [value, ' \t' + value.toUpperCase() + '\t ']) {
        assert.equal(hasCredentialLiteral('const seed = "' + text + '";', { sourcePath: 'config.js', includeBareHex: false }), [12, 15, 18, 21, 24].includes(count))
      }
    }
  }
  for (const word of ['word1', 'not-a-word', '中文', 'ñ']) {
    assert.equal(hasCredentialLiteral('const seed = "' + Array(12).fill(word).join(' ') + '";', { sourcePath: 'config.js', includeBareHex: false }), false)
  }
})
test('QA250 #83 literal screening retains blank, interpolation, placeholder and real-value distinctions', () => {
  const cases = [
    // Literal source snippets deliberately contain unevaluated interpolation.
    // eslint-disable-next-line no-template-curly-in-string
    ['', false], [' \t\ufeff\u2000\u2028 ', false], ['${value}', false], ['prefix ${value} suffix', false],
    ['YOUR_API_KEY', false], ['<placeholder>', false], ['synthetic-value', true], ['${}', true], ['prefix ${value', true]
  ]
  for (const [value, expected] of cases) {
    assert.equal(hasCredentialLiteral('const apiKey = "' + value + '";', { sourcePath: 'config.js', includeBareHex: false }), expected)
  }
})

test('QA250 #83 scan-wide path classification retains data, documentation and source distinctions', () => {
  const groups = [
    { paths: ['config.ini', 'CONFIG.CFG', 'config.conf', 'run.sh', 'run.bash', 'run.zsh', '.env', '.env.production', 'folder/.env.production', 'config.env', 'config.env.backup'], labelIsSensitive: true, bareIsSensitive: true },
    { paths: ['env', 'env.production', 'folder/env', 'folder/env.production'], labelIsSensitive: true, bareIsSensitive: false },
    { paths: ['README.md', 'notes.txt', 'GUIDE.MDX'], labelIsSensitive: false, bareIsSensitive: true },
    { paths: ['index.js', 'file.envx', 'envoy', 'config.ini.txtx', 'folder/.environment', 'folder/env/subfile'], labelIsSensitive: false, bareIsSensitive: false }
  ]
  for (const { paths, labelIsSensitive, bareIsSensitive } of groups) {
    for (const sourcePath of paths) {
      assert.equal(hasCredentialLiteral('const password = "Password";', { sourcePath, includeBareHex: false }), labelIsSensitive, sourcePath)
      assert.equal(hasCredentialLiteral('password = synthetic-value', { sourcePath, includeBareHex: false }), bareIsSensitive, sourcePath)
      assert.equal(hasCredentialLiteral('export password = synthetic-value', { sourcePath, includeBareHex: false }), true, sourcePath)
    }
  }
})
