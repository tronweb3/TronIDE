/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')
const solc = require('solc')
const file = path.resolve(__dirname, '../../../libs/remix-core-plugin/src/lib/compiler-content-imports.ts')
const fixture = new Module(file, module); fixture.filename = file; fixture.paths = Module._nodeModulePaths(path.dirname(file))
const normal = fixture.require.bind(fixture)
fixture.require = name => name === '@remixproject/engine' ? { Plugin: class {} }
  : name === '@remix-project/remix-url-resolver' ? { RemixURLResolver: class {} }
    : name === '../../../remix-tests/sol/tests.sol' ? '' : normal(name)
fixture._compile(ts.transpileModule(fs.readFileSync(file, 'utf8') + '\nexport { absolutizeGithubImports };', { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText, file)
const { absolutizeGithubImports: rewrite, CompilerImports } = fixture.exports
const parent = 'https://raw.githubusercontent.com/qa250/repo/main/src/Main.sol'
const child = 'https://raw.githubusercontent.com/qa250/repo/main/src/DepC.sol'
const dependency = 'pragma solidity ^0.8.0; contract DepC { function value() external pure returns(uint) { return 75; } } contract Other {}'
function assertCompiled (source, expectedPath) {
  const requested = []
  const output = JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', sources: { 'Imported.sol': { content: source } }, settings: { outputSelection: { '*': { '*': ['abi'] } } } }), {
    import: url => {
      requested.push(url)
      return url === expectedPath ? { contents: dependency } : { error: 'unexpected dependency: ' + url }
    }
  }))
  assert.deepEqual((output.errors || []).filter(error => error.severity === 'error'), [])
  assert.deepEqual(requested, [expectedPath])
  assert.ok(output.contracts['Imported.sol'].Main.abi.some(item => item.name === 'value'))
}
const forms = [
  ['original LF reproduction', 'import {\n DepC\n} from "./DepC.sol";', 'DepC'],
  ['CRLF alias', 'import {\r\n DepC as Alias,\r\n Other\r\n} from \'./DepC.sol\';', 'Alias'],
  ['star namespace', 'import *\n as NS\n from "./DepC.sol";', 'NS.DepC'],
  ['path namespace', 'import\n "./DepC.sol"\n as NS;', 'NS.DepC'],
  ['direct compact', 'import"./DepC.sol";', 'DepC'],
  ['named compact', 'import{DepC}from"./DepC.sol";', 'DepC'],
  ['mixed trivia', 'import /* "unrelated" */ {\n DepC /* quote: \' */ as Alias\n} // ignored "./Wrong.sol"\nfrom /* path */ "./DepC.sol" /* tail */;', 'Alias'],
  ['single-line control', 'import "./DepC.sol";', 'DepC']
]

for (const [name, directive, inherited] of forms) {
  test('QA250 #75 grammar and compiler oracle: ' + name, () => {
    const source = 'pragma solidity ^0.8.0;\n' + directive + '\ncontract Main is ' + inherited + ' {}'
    assertCompiled(source, 'DepC.sol')
    const expected = source.replace('./DepC.sol', child)
    const result = rewrite(source, parent)
    assert.equal(result, expected, 'only the real dependency path may change')
    assert.equal(rewrite(result, parent), result, 'absolutization must be idempotent')
    assertCompiled(result, child)
  })
}

test('QA250 #75 original parent hosts retain static sibling destinations', async () => {
  const cases = [
    [parent, 'https://raw.githubusercontent.com/qa250/repo/main/DepC.sol'],
    ['https://github.com/qa250/repo/blob/main/src/Main.sol', 'https://github.com/qa250/repo/blob/main/DepC.sol'],
    ['https://gist.githubusercontent.com/qa250/id/raw/rev/src/Main.sol', 'https://gist.githubusercontent.com/qa250/id/raw/rev/DepC.sol'],
    ['https://gist.github.com/qa250/id/raw/rev/src/Main.sol', 'https://gist.githubusercontent.com/qa250/id/raw/rev/DepC.sol']
  ]
  for (const [url, expected] of cases) {
    const importer = new CompilerImports()
    const source = 'import {\nDepC\n} from "../DepC.sol";'
    importer.urlResolver.resolve = async () => ({ content: source, cleanUrl: 'cached/Main.sol', type: 'https' })
    const resolved = await importer.resolve(url)
    assert.equal(resolved.content, source.replace('../DepC.sol', expected))
    assert.equal(resolved.url, url)
  }
})

test('QA250 #75 comments and string literals are not import directives', () => {
  const untouched = [
    '// import {\n// DepC\n// } from "./Wrong.sol";',
    '/* import {\n DepC\n} from "./Wrong.sol"; */',
    'contract Text { string constant text = \'import "./Wrong.sol";\'; }',
    'contract Text { string constant text = "escaped \\" import \'./Wrong.sol\';"; }',
    '/* unterminated import "./Wrong.sol";',
    '"unterminated import \'./Wrong.sol\';\\'
  ]
  for (const source of untouched) assert.equal(rewrite(source, parent), source)
  const source = untouched.slice(0, 3).join('\n') + '\n' + forms[0][1]
  assert.equal(rewrite(source, parent), source.replace('./DepC.sol', child))
})

test('QA250 #75 malformed declarations do not borrow another statement or change unrelated paths', () => {
  const cases = [
    'import { DepC } from "./DepC.sol"',
    'import { DepC }; from "./DepC.sol";',
    'import { DepCas Alias } from "./DepC.sol";',
    'import * as NSfrom "./DepC.sol";',
    'import { DepC } from "./DepC.sol\';',
    'important { DepC } from "./DepC.sol";',
    'import { DepC } from "@qa/DepC.sol";',
    'import { DepC } from "https://example.invalid/DepC.sol";'
  ]
  for (const source of cases) assert.equal(rewrite(source, parent), source)
  const repeated = forms[0][1] + '\n' + forms[7][1]
  assert.equal(rewrite(repeated, parent), repeated.replaceAll('./DepC.sol', child))
  for (const url of ['local/Main.sol', 'https://other.invalid/Main.sol', 'https://github.com/qa250']) assert.equal(rewrite(forms[0][1], url), forms[0][1])
  for (const input of [null, undefined, 75, {}]) assert.equal(rewrite(input, parent), input)
  assert.equal(rewrite('', parent), '')
})
