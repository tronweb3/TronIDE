'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const solc = require('solc')
const { flattenSolidity } = require('../src/app/lib/solidity-flattener')

function compile (sources) {
  const output = JSON.parse(solc.compile(JSON.stringify({
    language: 'Solidity',
    sources,
    settings: { metadata: { bytecodeHash: 'none' }, outputSelection: { '*': { '*': ['abi', 'evm.deployedBytecode.object', 'userdoc'], '': ['ast'] } } }
  })))
  assert.deepEqual((output.errors || []).filter(error => error.severity === 'error'), [])
  return output
}
function roundTrip (sources, entry, name) {
  const before = compile(sources)
  const flat = flattenSolidity({ sources, asts: before.sources, entry, compilerVersion: solc.version(), resolveImport: (_, name) => name.replace(/^\.\//, '') })
  const after = compile({ 'Flat.sol': { content: flat.content } })
  const original = before.contracts[entry][name]
  const result = after.contracts['Flat.sol'][name]
  assert.deepEqual(result.abi, original.abi, 'flattening preserves every declaration and signature')
  assert.equal(result.evm.deployedBytecode.object, original.evm.deployedBytecode.object, 'runtime semantics remain identical, ignoring source metadata')
  // License identifiers move to the header; the rest of NatSpec remains intact.
  return { flat, original, result }
}
const header = '// 中文 offset 🧪\npragma solidity ^0.8.0;\n'
for (const style of ['line', 'block']) {
  const doc = style === 'line' ? '/// SPDX-License-Identifier: MIT\n/// Copyright QA fixture\n' : '/** SPDX-License-Identifier: MIT\n * Copyright QA fixture\n */\n'
  for (const location of ['contract', 'function', 'variable']) {
    test(`QA232 I-1 ${style} NatSpec SPDX on ${location} retains exact bytecode and ABI`, () => {
      const content = header + (location === 'contract' ? doc : '') + 'contract C {\n' +
        (location === 'function' ? doc : '') + 'function f() external pure returns(uint){return 1;}\n' +
        (location === 'variable' ? doc : '') + 'uint public value = 7;\nfunction g() external pure returns(uint){return 2;}\n}'
      const { flat } = roundTrip({ 'C.sol': { content } }, 'C.sol', 'C')
      assert.match(flat.content, /Copyright QA fixture/)
      assert.equal((flat.content.match(/SPDX-License-Identifier:/g) || []).length, 1)
    })
  }
  test(`QA232 I-1 ${style} SPDX and aliased inheritdoc share one documentation block`, () => {
    const doc = style === 'line' ? '/// SPDX-License-Identifier: MIT\n/// @inheritdoc Alias\n' : '/** SPDX-License-Identifier: MIT\n * @inheritdoc Alias\n */\n'
    const { flat, result } = roundTrip({
      'A.sol': { content: header + 'contract A { /// Returns one.\n function f() public virtual returns(uint){return 1;} }' },
      'C.sol': { content: header + 'import {A as Alias} from "./A.sol"; contract C is Alias {\n' + doc + 'function f() public override returns(uint){return 2;} function g() external pure returns(uint){return 3;} }' }
    }, 'C.sol', 'C')
    assert.match(flat.content, /@inheritdoc A\b/)
    assert.match(result.userdoc.methods['f()'].notice, /Returns one/)
  })
}

for (const [name, intermediary, imported] of [
  ['NB.NA.A', 'import * as NA from "./A.sol";', 'import * as NB from "./B.sol";'],
  ['NB.A', 'import {A} from "./A.sol";', 'import * as NB from "./B.sol";'],
  ['NA.A', 'import * as NA from "./A.sol";', 'import {NA} from "./B.sol";']
]) {
  test(`QA232 II-1 re-exported inheritdoc ${name} preserves compilation and inherited documentation`, () => {
    const { flat, original, result } = roundTrip({
      'A.sol': { content: header + 'contract A { /// Returns one.\n function f() public virtual returns(uint){return 1;} }' },
      'B.sol': { content: header + intermediary },
      'C.sol': { content: header + imported + ` contract C is ${name} { /// @inheritdoc ${name}\n function f() public override returns(uint){return 2;} string public note = "@inheritdoc ${name}"; }` }
    }, 'C.sol', 'C')
    assert.match(flat.content, /\/\/\/ @inheritdoc A\s/)
    assert.ok(flat.content.includes(`"@inheritdoc ${name}"`), 'do not rewrite Solidity string literals')
    assert.deepEqual(result.userdoc, original.userdoc)
  })
}
