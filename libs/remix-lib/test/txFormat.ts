/*
 * Original work Copyright © 2018-2021 Remix Team
 * Licensed under the Apache License, Version 2.0.
 *
 * Modifications Copyright © 2022 TronIDE
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

'use strict'
import tape from 'tape'
import * as txFormat from '../src/execution/txFormat'
import * as txHelper from '../src/execution/txHelper'
import { hexToIntArray } from '../src/util'
import { compilerInput } from '../src/helpers/compilerHelper'

const compiler = require('solc')
const solcLinker = require('solc/linker')

tape('Library linking preserves source identity for aliased same-name libraries', function (t) {
  const output = JSON.parse(compiler.compile(JSON.stringify({
    language: 'Solidity',
    sources: {
      'main.sol': { content: 'pragma solidity ^0.8.0; import {Value as Left} from "./left.sol"; import {Value as Right} from "./right.sol"; contract Main { function values() external view returns (uint, uint) { return (Left.value(), Right.value()); } }' },
      'left.sol': { content: 'pragma solidity ^0.8.0; library Value { function value() external pure returns (uint) { return 1; } }' },
      'right.sol': { content: 'pragma solidity ^0.8.0; library Value { function value() external pure returns (uint) { return 2; } }' }
    },
    settings: { outputSelection: { '*': { '*': ['abi', 'evm.bytecode'] } } }
  })))
  const contract = output.contracts['main.sol'].Main
  const libraries = {
    'left.sol': { Value: '0x1111111111111111111111111111111111111111' },
    'right.sol': { Value: '0x2222222222222222222222222222222222222222' }
  }
  const expected = solcLinker.linkBytecode(contract.evm.bytecode.object, {
    'left.sol:Value': libraries['left.sol'].Value,
    'right.sol:Value': libraries['right.sol'].Value
  })
  t.plan(7)
  const legacyLeft = txFormat.linkLibraryStandardFromlinkReferences('Value', libraries['left.sol'].Value.slice(2), contract.evm.bytecode.object, { 'left.sol': contract.evm.bytecode.linkReferences['left.sol'] })
  const legacyLinked = txFormat.linkLibraryStandard('Value', libraries['right.sol'].Value.slice(2), legacyLeft, { evm: { bytecode: { linkReferences: { 'right.sol': contract.evm.bytecode.linkReferences['right.sol'] } } } })
  t.equal(legacyLinked, expected, 'legacy short-name calls still link unambiguous source references')
  txFormat.encodeConstructorCallAndLinkLibraries(contract, '', null, libraries, contract.evm.bytecode.linkReferences, (error, result) => {
    t.error(error, 'manual linking succeeds')
    t.equal(result.dataHex, expected, 'manual producer agrees with the Solidity linker')
  })
  txFormat.encodeConstructorCallAndDeployLibraries('Main', contract, output.contracts, '', null, (error, result) => {
    t.error(error, 'auto linking succeeds')
    t.equal(result.dataHex, expected, 'auto producer agrees with the Solidity linker')
  }, () => {}, (data, callback) => {
    const file = Object.keys(libraries).find(file => output.contracts[file].Value.evm.bytecode.object === data.data.dataHex)
    t.ok(file, 'deployment uses the qualified library artifact')
    callback(null, { receipt: { contractAddress: libraries[file].Value } })
  })
})
/** default solc version is v0.8.6+commit.0e36fba, do not need to load from Remote, waste of time**/
// const solidityVersion = 'v0.8.6+commit.0e36fba'

/* tape *********************************************************** */
// tape('load compiler ' + solidityVersion, function (t) {
//   compiler.loadRemoteVersion(solidityVersion, (error, solcSnapshot) => {
//     if (error) console.log(error)
//     console.warn('testing *txFormat* against', solidityVersion)
//     compiler = solcSnapshot
//     t.end()
//   })
// })

let context
tape('ContractParameters - (TxFormat.buildData) - format input parameters', function (t) {
  let output = compiler.compile(compilerInput(uintContract))
  output = JSON.parse(output)
  const contract = output.contracts['test.sol']['uintContractTest']
  context = { output, contract }

  t.test('(TxFormat.buildData)', function (st) {
    st.plan(3)
    testWithInput(st, '123123, "0xf7a10e525d4b168f45f74db1b61f63d3e7619ea8", "34"', '000000000000000000000000000000000000000000000000000000000001e0f3000000000000000000000000f7a10e525d4b168f45f74db1b61f63d3e7619ea80000000000000000000000000000000000000000000000000000000000000022')
    testWithInput(st, '"123123" , 0xf7a10e525d4b168f45f74db1b61f63d3e7619ea8,   654   ', '000000000000000000000000000000000000000000000000000000000001e0f3000000000000000000000000f7a10e525d4b168f45f74db1b61f63d3e7619ea8000000000000000000000000000000000000000000000000000000000000028e')
    // parsing this as javascript number should overflow
    testWithInput(st, '90071992547409910000, 0xf7a10e525d4b168f45f74db1b61f63d3e7619ea8, 0', '000000000000000000000000000000000000000000000004e1ffffffffffd8f0000000000000000000000000f7a10e525d4b168f45f74db1b61f63d3e7619ea80000000000000000000000000000000000000000000000000000000000000000')
  })
})

function testWithInput (st, params, expected) {
  txFormat.buildData('uintContractTest', context.contract, context.output.contracts, true, context.contract.abi[0], params, (error, data) => {
    if (error) { return st.fails(error) }
    console.log(data)
    if (!data.dataHex.endsWith(expected)) {
      st.fail(`result of buildData ${data.dataHex} should end with ${expected} . `)
    } else {
      st.pass(`testWithInput. result of buildData ${data.dataHex} ends with correct data`)
    }
  }, () => {}, () => {})
}

tape('ContractStringParameters - (TxFormat.buildData) - format string input parameters', function (t) {
  let output = compiler.compile(compilerInput(stringContract))
  output = JSON.parse(output)
  const contract = output.contracts['test.sol']['stringContractTest']
  context = { output, contract }
  t.test('(TxFormat.buildData)', function (st) {
    st.plan(3)
    testWithStringInput(st, '"1,2,3,4qwerty,5", 0xf7a10e525d4b168f45f74db1b61f63d3e7619ea8, "1,a,5,34"', '0000000000000000000000000000000000000000000000000000000000000060000000000000000000000000f7a10e525d4b168f45f74db1b61f63d3e7619ea800000000000000000000000000000000000000000000000000000000000000a0000000000000000000000000000000000000000000000000000000000000000f312c322c332c347177657274792c3500000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000008312c612c352c3334000000000000000000000000000000000000000000000000')
    testWithStringInput(st, '"1,2,3,4qwerty,5", "0xf7a10e525d4b168f45f74db1b61f63d3e7619ea8", "1,a,5,34"', '0000000000000000000000000000000000000000000000000000000000000060000000000000000000000000f7a10e525d4b168f45f74db1b61f63d3e7619ea800000000000000000000000000000000000000000000000000000000000000a0000000000000000000000000000000000000000000000000000000000000000f312c322c332c347177657274792c3500000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000008312c612c352c3334000000000000000000000000000000000000000000000000')
    // string with space
    testWithStringInput(st, '"1,2,3,,4qw  erty,5", "0xf7a10e525d4b168f45f74db1b61f63d3e7619ea8", "abcdefghijkl"', '0000000000000000000000000000000000000000000000000000000000000060000000000000000000000000f7a10e525d4b168f45f74db1b61f63d3e7619ea800000000000000000000000000000000000000000000000000000000000000a00000000000000000000000000000000000000000000000000000000000000012312c322c332c2c3471772020657274792c350000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000c6162636465666768696a6b6c0000000000000000000000000000000000000000')
  })
})

function testWithStringInput (st, params, expected) {
  txFormat.buildData('stringContractTest', context.contract, context.output.contracts, true, context.contract.abi[0], params, (error, data) => {
    if (error) { return st.fails(error) }
    console.log(data)
    if (!data.dataHex.endsWith(expected)) {
      st.fail(`result of buildData ${data.dataHex} should end with ${expected} . `)
    } else {
      st.pass(`testWithStringInput. result of buildData ${data.dataHex} ends with correct data`)
    }
  }, () => {}, () => {})
}

tape('ContractArrayParameters - (TxFormat.buildData) - format array input parameters', function (t) {
  let output = compiler.compile(compilerInput(arrayContract))
  output = JSON.parse(output)
  const contract = output.contracts['test.sol']['arrayContractTest']
  context = { output, contract }
  t.test('(TxFormat.buildData)', function (st) {
    st.plan(4)
    testWithArrayInput(st, '[true, false, true], ["0xf7a10e525d4b168f45f74db1b61f63d3e7619ea8", "0xf7a10e525d4b168f45f74db1b61f63d3e7619ea8"], ["0x0c5d9661b4fb92eb7472f28510ea68d4f369c8fe57b3ed4c2e8dfa4e79e549fd", "0x0c5d9661b4fb92eb7472f28510ea68d4f369c8fe57b3ed4c2e8dfa4e79e549fd"], [12, 34, 45], "itsremix"', '00000000000000000000000000000000000000000000000000000000000000a00000000000000000000000000000000000000000000000000000000000000120000000000000000000000000000000000000000000000000000000000000018000000000000000000000000000000000000000000000000000000000000001e0000000000000000000000000000000000000000000000000000000000000026000000000000000000000000000000000000000000000000000000000000000030000000000000000000000000000000000000000000000000000000000000001000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000010000000000000000000000000000000000000000000000000000000000000002000000000000000000000000f7a10e525d4b168f45f74db1b61f63d3e7619ea8000000000000000000000000f7a10e525d4b168f45f74db1b61f63d3e7619ea800000000000000000000000000000000000000000000000000000000000000020c5d9661b4fb92eb7472f28510ea68d4f369c8fe57b3ed4c2e8dfa4e79e549fd0c5d9661b4fb92eb7472f28510ea68d4f369c8fe57b3ed4c2e8dfa4e79e549fd0000000000000000000000000000000000000000000000000000000000000003000000000000000000000000000000000000000000000000000000000000000c0000000000000000000000000000000000000000000000000000000000000022000000000000000000000000000000000000000000000000000000000000002d000000000000000000000000000000000000000000000000000000000000000869747372656d6978000000000000000000000000000000000000000000000000')
    testWithArrayInput(st, '[true, false, true], ["0xf7a10e525d4b168f45f74db1b61f63d3e7619ea8", "0xf7a10e525d4b168f45f74db1b61f63d3e7619ea8"], ["0x0c5d9661b4fb92eb7472f28510ea68d4f369c8fe57b3ed4c2e8dfa4e79e549fd", "0x0c5d9661b4fb92eb7472f28510ea68d4f369c8fe57b3ed4c2e8dfa4e79e549fd"], ["12", "34", "45"], "itsremix"', '00000000000000000000000000000000000000000000000000000000000000a00000000000000000000000000000000000000000000000000000000000000120000000000000000000000000000000000000000000000000000000000000018000000000000000000000000000000000000000000000000000000000000001e0000000000000000000000000000000000000000000000000000000000000026000000000000000000000000000000000000000000000000000000000000000030000000000000000000000000000000000000000000000000000000000000001000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000010000000000000000000000000000000000000000000000000000000000000002000000000000000000000000f7a10e525d4b168f45f74db1b61f63d3e7619ea8000000000000000000000000f7a10e525d4b168f45f74db1b61f63d3e7619ea800000000000000000000000000000000000000000000000000000000000000020c5d9661b4fb92eb7472f28510ea68d4f369c8fe57b3ed4c2e8dfa4e79e549fd0c5d9661b4fb92eb7472f28510ea68d4f369c8fe57b3ed4c2e8dfa4e79e549fd0000000000000000000000000000000000000000000000000000000000000003000000000000000000000000000000000000000000000000000000000000000c0000000000000000000000000000000000000000000000000000000000000022000000000000000000000000000000000000000000000000000000000000002d000000000000000000000000000000000000000000000000000000000000000869747372656d6978000000000000000000000000000000000000000000000000')
    // with complex string containing comma, space and underscore
    testWithArrayInput(st, '[true, false, true], ["0xf7a10e525d4b168f45f74db1b61f63d3e7619ea8", "0xf7a10e525d4b168f45f74db1b61f63d3e7619ea8"], ["0x0c5d9661b4fb92eb7472f28510ea68d4f369c8fe57b3ed4c2e8dfa4e79e549fd", "0x0c5d9661b4fb92eb7472f28510ea68d4f369c8fe57b3ed4c2e8dfa4e79e549fd"], ["12", "34", "45"], "its  _  re, m,ix"', '00000000000000000000000000000000000000000000000000000000000000a00000000000000000000000000000000000000000000000000000000000000120000000000000000000000000000000000000000000000000000000000000018000000000000000000000000000000000000000000000000000000000000001e0000000000000000000000000000000000000000000000000000000000000026000000000000000000000000000000000000000000000000000000000000000030000000000000000000000000000000000000000000000000000000000000001000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000010000000000000000000000000000000000000000000000000000000000000002000000000000000000000000f7a10e525d4b168f45f74db1b61f63d3e7619ea8000000000000000000000000f7a10e525d4b168f45f74db1b61f63d3e7619ea800000000000000000000000000000000000000000000000000000000000000020c5d9661b4fb92eb7472f28510ea68d4f369c8fe57b3ed4c2e8dfa4e79e549fd0c5d9661b4fb92eb7472f28510ea68d4f369c8fe57b3ed4c2e8dfa4e79e549fd0000000000000000000000000000000000000000000000000000000000000003000000000000000000000000000000000000000000000000000000000000000c0000000000000000000000000000000000000000000000000000000000000022000000000000000000000000000000000000000000000000000000000000002d000000000000000000000000000000000000000000000000000000000000001069747320205f202072652c206d2c697800000000000000000000000000000000')
    testWithArrayInput(st, '[true, false, true], [0xf7a10e525d4b168f45f74db1b61f63d3e7619ea8, 0xf7a10e525d4b168f45f74db1b61f63d3e7619ea8], ["0x0c5d9661b4fb92eb7472f28510ea68d4f369c8fe57b3ed4c2e8dfa4e79e549fd", "0x0c5d9661b4fb92eb7472f28510ea68d4f369c8fe57b3ed4c2e8dfa4e79e549fd"], [90071992547409910000, 34, 45], "itsremix"', '00000000000000000000000000000000000000000000000000000000000000a00000000000000000000000000000000000000000000000000000000000000120000000000000000000000000000000000000000000000000000000000000018000000000000000000000000000000000000000000000000000000000000001e0000000000000000000000000000000000000000000000000000000000000026000000000000000000000000000000000000000000000000000000000000000030000000000000000000000000000000000000000000000000000000000000001000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000010000000000000000000000000000000000000000000000000000000000000002000000000000000000000000f7a10e525d4b168f45f74db1b61f63d3e7619ea8000000000000000000000000f7a10e525d4b168f45f74db1b61f63d3e7619ea800000000000000000000000000000000000000000000000000000000000000020c5d9661b4fb92eb7472f28510ea68d4f369c8fe57b3ed4c2e8dfa4e79e549fd0c5d9661b4fb92eb7472f28510ea68d4f369c8fe57b3ed4c2e8dfa4e79e549fd0000000000000000000000000000000000000000000000000000000000000003000000000000000000000000000000000000000000000004e1ffffffffffd8f00000000000000000000000000000000000000000000000000000000000000022000000000000000000000000000000000000000000000000000000000000002d000000000000000000000000000000000000000000000000000000000000000869747372656d6978000000000000000000000000000000000000000000000000')
  })
})

function testWithArrayInput (st, params, expected) {
  txFormat.buildData('arrayContractTest', context.contract, context.output.contracts, true, context.contract.abi[0], params, (error, data) => {
    if (error) { return st.fails(error) }
    console.log(data)
    if (!data.dataHex.endsWith(expected)) {
      st.fail(`result of buildData ${data.dataHex} should end with ${expected} . `)
    } else {
      st.pass(`testWithArrayInput. result of buildData ${data.dataHex} ends with correct data`)
    }
  }, () => {}, () => {})
}

tape('ContractNestedArrayParameters - (TxFormat.buildData) - format nested array input parameters', function (t) {
  let output = compiler.compile(compilerInput(nestedArrayContract))
  output = JSON.parse(output)
  const contract = output.contracts['test.sol']['nestedArrayContractTest']
  context = { output, contract }
  t.test('(TxFormat.buildData)', function (st) {
    st.plan(2)
    testWithNestedArrayInput(st, '[[true],[false]]  , [ [[1,2],[3,4],[5,6]],  [[1,2],[3,4],[5,6]],  [ [1,2],[3,4],[5,6]] ],  "ab ab, a,b",  145', '0000000000000000000000000000000000000000000000000000000000000001000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000010000000000000000000000000000000000000000000000000000000000000002000000000000000000000000000000000000000000000000000000000000000300000000000000000000000000000000000000000000000000000000000000040000000000000000000000000000000000000000000000000000000000000005000000000000000000000000000000000000000000000000000000000000000600000000000000000000000000000000000000000000000000000000000000010000000000000000000000000000000000000000000000000000000000000002000000000000000000000000000000000000000000000000000000000000000300000000000000000000000000000000000000000000000000000000000000040000000000000000000000000000000000000000000000000000000000000005000000000000000000000000000000000000000000000000000000000000000600000000000000000000000000000000000000000000000000000000000000010000000000000000000000000000000000000000000000000000000000000002000000000000000000000000000000000000000000000000000000000000000300000000000000000000000000000000000000000000000000000000000000040000000000000000000000000000000000000000000000000000000000000005000000000000000000000000000000000000000000000000000000000000000600000000000000000000000000000000000000000000000000000000000002c00000000000000000000000000000000000000000000000000000000000000091000000000000000000000000000000000000000000000000000000000000000a61622061622c20612c6200000000000000000000000000000000000000000000')
    testWithNestedArrayInput(st, '[[true],[false]]  , [ [["1","2"],["3","4"],["5","6"]],  [ ["1","2"],["3","4"],["5","6"]],  [ ["1","2"],["3","4"],["5","6"]] ],  "ab ab, a,b",  "145"', '0000000000000000000000000000000000000000000000000000000000000001000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000010000000000000000000000000000000000000000000000000000000000000002000000000000000000000000000000000000000000000000000000000000000300000000000000000000000000000000000000000000000000000000000000040000000000000000000000000000000000000000000000000000000000000005000000000000000000000000000000000000000000000000000000000000000600000000000000000000000000000000000000000000000000000000000000010000000000000000000000000000000000000000000000000000000000000002000000000000000000000000000000000000000000000000000000000000000300000000000000000000000000000000000000000000000000000000000000040000000000000000000000000000000000000000000000000000000000000005000000000000000000000000000000000000000000000000000000000000000600000000000000000000000000000000000000000000000000000000000000010000000000000000000000000000000000000000000000000000000000000002000000000000000000000000000000000000000000000000000000000000000300000000000000000000000000000000000000000000000000000000000000040000000000000000000000000000000000000000000000000000000000000005000000000000000000000000000000000000000000000000000000000000000600000000000000000000000000000000000000000000000000000000000002c00000000000000000000000000000000000000000000000000000000000000091000000000000000000000000000000000000000000000000000000000000000a61622061622c20612c6200000000000000000000000000000000000000000000')
  })
})

function testWithNestedArrayInput (st, params, expected) {
  txFormat.buildData('nestedArrayContractTest', context.contract, context.output.contracts, true, context.contract.abi[4], params, (error, data) => {
    if (error) {
      return st.fails(error)
    }
    console.log(data)
    if (!data.dataHex.endsWith(expected)) {
      st.fail(`result of buildData ${data.dataHex} should end with ${expected} . `)
    } else {
      st.pass(`testWithNestedArrayInput. result of buildData ${data.dataHex} ends with correct data`)
    }
  }, () => {}, () => {})
}

tape('abiEncoderV2InvalidTuple - (TxFormat.buildData) - should throw error for invalid tuple value', function (t) {
  let output = compiler.compile(compilerInput(abiEncoderV2InvalidTuple))
  output = JSON.parse(output)
  const contract = output.contracts['test.sol']['test']
  context = { output, contract }
  t.test('(TxFormat.buildData)', function (st) {
    st.plan(4)
    testInvalidTupleInput(st, '[11, 12, "13"')
    testInvalidTupleInput(st, '[11, 12, 13')
    testInvalidTupleInput(st, '[11, 12, "13')
    testInvalidTupleInput(st, '[11, 12, 13"')
  })
})

function testInvalidTupleInput (st, params) {
  txFormat.buildData('abiEncoderV2InvalidTuple', context.contract, context.output.contracts, true, context.contract.abi[2], params, (error, data) => {
    if (error) {
      return st.ok(error.includes('Error encoding arguments: Error: invalid tuple params'), 'should fail because of invalid tuple input')
    }
  }, () => {}, () => {})
}

tape('findUnsafeIntegerLiteralParams identifies unsafe bare integer literals without flagging quoted values or addresses', function (t) {
  t.plan(5)

  let findings = txFormat.findUnsafeIntegerLiteralParams('9007199254740992', [{ name: 'initial_value', type: 'uint256' }])
  t.equal(findings.length, 1)
  t.equal(findings[0].name, 'initial_value')
  t.equal(findings[0].value, '9007199254740992')

  findings = txFormat.findUnsafeIntegerLiteralParams('"9007199254740992"', [{ name: 'initial_value', type: 'uint256' }])
  t.equal(findings.length, 0, 'quoted unsafe integers should not be blocked')

  findings = txFormat.findUnsafeIntegerLiteralParams('0xf7a10e525d4b168f45f74db1b61f63d3e7619ea8', [{ name: 'recipient', type: 'address' }])
  t.equal(findings.length, 0, 'address inputs should not be treated as unsafe integers')
})

/* tape *********************************************************** */

tape('parseFunctionParams preserves string payloads and escaped delimiters without rounding integers', function (t) {
  const strings = ['', '  preserve spaces  ', 'a"b', 'line1\nline2', 'a\\b', '[x], "]"', '中文']
  t.deepEqual(txFormat.parseFunctionParams(strings.map(value => JSON.stringify(value)).join(', ')), strings)
  t.deepEqual(txFormat.parseFunctionParams('["[", "a\\\"b", [9007199254740993, "  x  "]], false, 0x123'), [['[', 'a"b', ['9007199254740993', '  x  ']], 'false', '0x123'])
  t.deepEqual(txFormat.parseFunctionParams('"9007199254740993", 9007199254740993'), ['9007199254740993', '9007199254740993'])
  for (const value of ['"a" "b"', '"a"junk', '[1] [2]', '["]"', '"a\\q"', 'hello"']) t.throws(() => txFormat.parseFunctionParams(value), 'reject malformed syntax: ' + value)
  t.end()
})

// Regression for the P1 IDE-freeze defect: parseFunctionParams used to infinite-loop on
// the main thread whenever the LAST character of the argument string was an unpaired
// opening delimiter (`"` or `[`), because the loop bound `j === params.length - 1` was
// never reached (j started at params.length). Each hang case runs under a short per-test
// timeout so that a regression re-hang fails fast instead of hanging the whole suite.
const parseFunctionParamsHangInputs = ['5"', 'hello"', '"ok", 5"', '0x0000000000000000000000000000000000000000"', '[', '5,[']
parseFunctionParamsHangInputs.forEach((input) => {
  tape(`parseFunctionParams throws (not hangs) on unterminated delimiter ${JSON.stringify(input)} (P1 freeze regression)`, { timeout: 2000 }, function (t) {
    t.plan(1)
    t.throws(() => txFormat.parseFunctionParams(input), 'should throw instead of hanging')
  })
})

tape('parseFunctionParams still parses / throws correctly for well-formed and obviously-invalid inputs', function (t) {
  t.plan(5)
  // valid inputs must keep parsing to the same shapes
  t.deepEqual(txFormat.parseFunctionParams('7, "ok"'), ['7', 'ok'], 'mixed int + quoted string still parses')
  t.deepEqual(txFormat.parseFunctionParams('"a,b"'), ['a,b'], 'quoted string containing a comma is one arg')
  t.deepEqual(txFormat.parseFunctionParams('[1,2,3]'), [['1', '2', '3']], 'simple array still parses')
  // unterminated delimiters that are not the final char must still throw cleanly
  t.throws(() => txFormat.parseFunctionParams('"hello'), 'unterminated quote still throws')
  t.throws(() => txFormat.parseFunctionParams('[1,2,'), 'unterminated tuple still throws')
})

/* tape *********************************************************** */

tape('ContractParameters - (TxFormat.buildData) - link Libraries', function (t) {
  const compileData = compiler.compile(compilerInput(deploySimpleLib))

  const fakeDeployedContracts = {
    lib1: '0xf7a10e525d4b168f45f74db1b61f63d3e7619e11',
    lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2: '0xf7a10e525d4b168f45f74db1b61f63d3e7619e33',
    testContractLinkLibrary: '0xf7a10e525d4b168f45f74db1b61f63d3e7619e22'
  }
  const callbackDeployLibraries = (param, callback) => {
    callback(null, {
      receipt: {
        contractAddress: fakeDeployedContracts[param.data.contractName]
      }
    })
  } // fake

  t.test('(TxFormat.buildData and link library (standard way))', function (st) {
    st.plan(8)
    const output = JSON.parse(compileData)
    const contract = output.contracts['test.sol']['testContractLinkLibrary']
    context = { output, contract }
    testLinkLibrary(st, fakeDeployedContracts, callbackDeployLibraries)
  })

  t.test('(TxFormat.encodeConstructorCallAndLinkLibraries and link library (standard way))', function (st) {
    st.plan(14)
    const output = JSON.parse(compileData)
    const contract = output.contracts['test.sol']['testContractLinkLibrary']
    context = { output, contract }
    testLinkLibrary2(st, callbackDeployLibraries)
  })
})

function testLinkLibrary (st, fakeDeployedContracts, callbackDeployLibraries) {
  const deployMsg = [
    'creation of library test.sol:lib1 pending...',
    'creation of library test.sol:lib1 succeeded.',
    'creation of library test.sol:lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2 pending...',
    'creation of library test.sol:lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2 succeeded.'
  ]
  txFormat.buildData('testContractLinkLibrary', context.contract, context.output.contracts, true, context.contract.abi[0], '', (error, data) => {
    if (error) { return st.fails(error) }
    console.log(data)
    const linkedbyteCode = data.dataHex
    let libReference = context.contract.evm.bytecode.linkReferences['test.sol']['lib1']
    st.equal(linkedbyteCode.substr(2 * libReference[0].start, 40), fakeDeployedContracts['lib1'].replace('0x', ''))
    st.equal(linkedbyteCode.substr(2 * libReference[1].start, 40), fakeDeployedContracts['lib1'].replace('0x', ''))

    libReference = context.contract.evm.bytecode.linkReferences['test.sol']['lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2']
    st.equal(linkedbyteCode.substr(2 * libReference[0].start, 40), fakeDeployedContracts['lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2'].replace('0x', ''))
    st.equal(linkedbyteCode.substr(2 * libReference[1].start, 40), fakeDeployedContracts['lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2'].replace('0x', ''))
  }, (msg) => {
    st.equal(msg, deployMsg[0])
    deployMsg.shift()
  }, callbackDeployLibraries)
}

function testLinkLibrary2 (st, callbackDeployLibraries) {
  const librariesReference = {
    'test.sol': {
      lib1: '0xf7a10e525d4b168f45f74db1b61f63d3e7619e11',
      lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2: '0xf7a10e525d4b168f45f74db1b61f63d3e7619e33'
    }
  }

  // const data = '608060405234801561001057600080fd5b50d3801561001d57600080fd5b50d2801561002a57600080fd5b506101fc8061003a6000396000f3fe608060405234801561001057600080fd5b50d3801561001d57600080fd5b50d2801561002a57600080fd5b50600436106100455760003560e01c80636d4ce63c1461004a575b600080fd5b610052610054565b005b73f7a10e525d4b168f45f74db1b61f63d3e7619e116344733ae16040518163ffffffff1660e01b815260040160006040518083038186803b15801561009857600080fd5b505af41580156100ac573d6000803e3d6000fd5b5050505073f7a10e525d4b168f45f74db1b61f63d3e7619e336344733ae16040518163ffffffff1660e01b815260040160006040518083038186803b1580156100f457600080fd5b505af4158015610108573d6000803e3d6000fd5b5050505073f7a10e525d4b168f45f74db1b61f63d3e7619e336344733ae16040518163ffffffff1660e01b815260040160006040518083038186803b15801561015057600080fd5b505af4158015610164573d6000803e3d6000fd5b5050505073f7a10e525d4b168f45f74db1b61f63d3e7619e116344733ae16040518163ffffffff1660e01b815260040160006040518083038186803b1580156101ac57600080fd5b505af41580156101c0573d6000803e3d6000fd5b5050505056fea26474726f6e582212200d27ec8555812429446271153ba5458f32c378ffd9ea820a1f227a54dab1946364736f6c63430008060033'
  const data = '6080604052348015600e575f80fd5b506101cf8061001c5f395ff3fe608060405234801561000f575f80fd5b5060043610610029575f3560e01c80636d4ce63c1461002d575b5f80fd5b610035610037565b005b73f7a10e525d4b168f45f74db1b61f63d3e7619e116344733ae16040518163ffffffff1660e01b81526004015f6040518083038186803b158015610079575f80fd5b505af415801561008b573d5f803e3d5ffd5b5050505073f7a10e525d4b168f45f74db1b61f63d3e7619e336344733ae16040518163ffffffff1660e01b81526004015f6040518083038186803b1580156100d1575f80fd5b505af41580156100e3573d5f803e3d5ffd5b5050505073f7a10e525d4b168f45f74db1b61f63d3e7619e336344733ae16040518163ffffffff1660e01b81526004015f6040518083038186803b158015610129575f80fd5b505af415801561013b573d5f803e3d5ffd5b5050505073f7a10e525d4b168f45f74db1b61f63d3e7619e116344733ae16040518163ffffffff1660e01b81526004015f6040518083038186803b158015610181575f80fd5b505af4158015610193573d5f803e3d5ffd5b5050505056fea2646970667358221220a922cc5ec7256636336bc3b72111104dd61b63fc0c74509d9a572644e5514e6464736f6c63430008190033'

  const deployMsg = [
    'creation of library test.sol:lib1 pending...',
    'creation of library test.sol:lib1 succeeded.',
    'creation of library test.sol:lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2 pending...',
    'creation of library test.sol:lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2 succeeded.'
  ]
  txFormat.encodeConstructorCallAndLinkLibraries(context.contract, '', context.contract.abi[0], librariesReference, context.contract.evm.bytecode.linkReferences, (error, result) => {
    console.log(error, result)
    st.equal(data, result.dataHex)
    const linkedbyteCode = result.dataHex
    let libReference = context.contract.evm.bytecode.linkReferences['test.sol']['lib1']
    st.equal(linkedbyteCode.substr(2 * libReference[0].start, 40), librariesReference['test.sol']['lib1'].replace('0x', ''))
    st.equal(linkedbyteCode.substr(2 * libReference[1].start, 40), librariesReference['test.sol']['lib1'].replace('0x', ''))
    libReference = context.contract.evm.bytecode.linkReferences['test.sol']['lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2']
    st.equal(linkedbyteCode.substr(2 * libReference[0].start, 40), librariesReference['test.sol']['lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2'].replace('0x', ''))
    st.equal(linkedbyteCode.substr(2 * libReference[1].start, 40), librariesReference['test.sol']['lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2'].replace('0x', ''))
  })

  txFormat.encodeConstructorCallAndDeployLibraries('testContractLinkLibrary', context.contract, context.output.contracts, '', context.contract.abi[0], (error, result) => {
    console.log(error, result)
    st.equal(data, result.dataHex)
    const linkedbyteCode = result.dataHex
    let libReference = context.contract.evm.bytecode.linkReferences['test.sol']['lib1']
    st.equal(linkedbyteCode.substr(2 * libReference[0].start, 40), librariesReference['test.sol']['lib1'].replace('0x', ''))
    st.equal(linkedbyteCode.substr(2 * libReference[1].start, 40), librariesReference['test.sol']['lib1'].replace('0x', ''))

    libReference = context.contract.evm.bytecode.linkReferences['test.sol']['lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2']
    st.equal(linkedbyteCode.substr(2 * libReference[0].start, 40), librariesReference['test.sol']['lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2'].replace('0x', ''))
    st.equal(linkedbyteCode.substr(2 * libReference[1].start, 40), librariesReference['test.sol']['lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2'].replace('0x', ''))
  }, (msg) => {
    st.equal(msg, deployMsg[0])
    deployMsg.shift()
  }, callbackDeployLibraries)
}

/* tape *********************************************************** */

tape('EncodeParameter', function (t) {
  t.test('(TxFormat.encodeFunctionCall)', function (st) {
    st.plan(1)
    encodeFunctionCallTest(st)
  })
})

function encodeFunctionCallTest (st) {
  let output = compiler.compile(compilerInput(encodeFunctionCall))
  output = JSON.parse(output)
  const contract = output.contracts['test.sol']['testContractLinkLibrary']
  txFormat.encodeFunctionCall('123, "test string"', contract.abi[0], (error, encoded) => {
    console.log(error)
    st.equal(encoded.dataHex, '0x805da4ad000000000000000000000000000000000000000000000000000000000000007b0000000000000000000000000000000000000000000000000000000000000040000000000000000000000000000000000000000000000000000000000000000b7465737420737472696e67000000000000000000000000000000000000000000')
  })
}

/* *********************************************************** */

tape('test fallback & receive function', function (t) {
  t.test('(fallback)', function (st) {
    st.plan(3)
    let output = compiler.compile(compilerInput(fallbackAndReceiveFunction))
    output = JSON.parse(output)
    const contract = output.contracts['test.sol']['fallbackAndReceiveFunctionContract']
    st.equal(txHelper.encodeFunctionId(contract.abi[2]), '0x') // for receive function
    st.equal(txHelper.encodeFunctionId(contract.abi[1]), '0x805da4ad')
    st.equal(txHelper.encodeFunctionId(contract.abi[0]), '0x') // for fallback function
  })
})

tape('test abiEncoderV2', function (t) {
  const functionId = '0x56d89238'
  const encodedData = '0x000000000000000000000000000000000000000000000000000000000000004000000000000000000000000000000000000000000000000000000000000000170000000000000000000000000000000000000000000000000000000000000001000000000000000000000000000000000000000000000042ed123b0bd8203c2700000000000000000000000000000000000000000000000000000000000000600000000000000000000000000000000000000000000000000000000000000090746573745f737472696e675f746573745f737472696e675f746573745f737472696e675f746573745f737472696e675f746573745f737472696e675f746573745f737472696e675f746573745f737472696e675f746573745f737472696e675f746573745f737472696e675f746573745f737472696e675f746573745f737472696e675f746573745f737472696e675f00000000000000000000000000000000'
  const value1 = '1'
  const value2 = '1234567890123456789543'
  const value3 = 'test_string_test_string_test_string_test_string_test_string_test_string_test_string_test_string_test_string_test_string_test_string_test_string_'
  const decodedData = `[${value1}, ${value2}, "${value3}"], 23`
  t.test('(abiEncoderV2)', function (st) {
    st.plan(2)
    let output = compiler.compile(compilerInput(abiEncoderV2))
    output = JSON.parse(output)
    const contract = output.contracts['test.sol']['test']
    txFormat.encodeFunctionCall(decodedData, contract.abi[0], (error, encoded) => {
      console.log(error)
      st.equal(encoded.dataHex, functionId + encodedData.replace('0x', ''))
    })
    const decoded = txFormat.decodeResponse(hexToIntArray(encodedData), contract.abi[0])
    console.log(decoded)
    st.equal(decoded[0], `tuple(uint256,uint256,string): ${value1},${value2},${value3}`)
  })
})

tape('test abiEncoderV2 array of tuple', function (t) {
  t.test('(abiEncoderV2)', function (st) {
    /*
    {
	    "685e37ad": "addStructs((uint256,string))",
	    "e5cb65f9": "addStructs((uint256,string)[])"
    }
    */
    st.plan(3)

    let output = compiler.compile(compilerInput(abiEncoderV2ArrayOfTuple))
    output = JSON.parse(output)
    const contract = output.contracts['test.sol']['test']
    txFormat.encodeParams('[34, "test"]', contract.abi[1], (error, encoded) => {
      console.log(error)
      const decoded = txFormat.decodeResponse(hexToIntArray(encoded.dataHex), contract.abi[1])
      console.log(decoded)
      st.equal(decoded[0], 'tuple(uint256,string): _strucmts 34,test')
    })

    txFormat.encodeParams('[[34, "test"], [123, "test2"]]', contract.abi[2], (error, encoded) => {
      console.log(error)
      const decoded = txFormat.decodeResponse(hexToIntArray(encoded.dataHex), contract.abi[2])
      console.log(decoded)
      st.equal(decoded[0], 'tuple(uint256,string)[]: strucmts 34,test,123,test2')
    })

    txFormat.encodeParams('[[90071992547409910000, "test"], [123, "test2"]]', contract.abi[2], (error, encoded) => {
      console.log(error)
      const decoded = txFormat.decodeResponse(hexToIntArray(encoded.dataHex), contract.abi[2])
      console.log(decoded)
      st.equal(decoded[0], 'tuple(uint256,string)[]: strucmts 90071992547409910000,test,123,test2')
    })
  })
})

const uintContract = `contract uintContractTest {
    uint _tp;
    address _ap;
    function test(uint _t, address _a, uint _i) public {
        _tp = _t;
        _ap = _a;
    }
}`

const stringContract = `contract stringContractTest {
  string _tp;
  address _ap;
  function test(string memory _t, address _a, string memory _i) public {
      _tp = _t;
      _ap = _a;
  }
}`

const arrayContract = `contract arrayContractTest {
  string _sp;
  address _ap;
  uint _up;
  bytes32 _bp;
  bool _flag;

  function test(bool[] memory _b, address[] memory _a, bytes32[] memory names, uint[] memory _nums, string memory _i) public {
      _up = _nums[0];
      _ap = _a[0];
      _bp = names[0];
      _sp = _i;
      _flag = _b[0];
  }
}`

const nestedArrayContract = `contract nestedArrayContractTest {
  uint public co;
  string public str;
  bool public b1;
  bool public b2;

  function test(bool[1][2] memory _p, uint [2][3][3] memory _u, string memory _s, uint p) public {
      co = p;
      b1 = _p[0][0];
      b2= _p[1][0];
      str = _s;
  }
}`

const deploySimpleLib = `pragma solidity >= 0.5.0 < 0.9.0;

library lib1 {
    function getEmpty () public {
    }
}

library lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2 {
    function getEmpty () public {
    }
}

contract testContractLinkLibrary {
    function get () public {
        lib1.getEmpty();
        lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2.getEmpty();
        lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2_lib2.getEmpty();
        lib1.getEmpty();
 }
 }`

const encodeFunctionCall = `pragma solidity >= 0.8.0 < 0.9.0;

contract testContractLinkLibrary {
    function get (uint _p, string memory _o) public {
    }
 }`

const fallbackAndReceiveFunction = `pragma solidity >= 0.8.0 < 0.9.0;

contract fallbackAndReceiveFunctionContract {
    function get (uint _p, string memory _o) public {
    }

    fallback () external {}

    receive() payable external{}
 }`

const abiEncoderV2 = `pragma experimental ABIEncoderV2;

contract test {
    struct p {
        uint a;
        uint b;
        string s;
    }
    function t (p memory _p, uint _i) public returns (p memory) {
        return _p;
    }

     function t () public returns (p memory) {
        p memory mm;
        mm.a = 123;
        mm.b = 133;
        return mm;
    }

    function t2 (p memory _p) public {}
}`

const abiEncoderV2InvalidTuple = `pragma experimental ABIEncoderV2;

contract test {
    struct p {
        uint a;
        uint b;
        string s;
    }

    function t2 (p memory _p) public {}
}`

const abiEncoderV2ArrayOfTuple = `pragma experimental ABIEncoderV2;
contract test {

    struct MyStruct {uint256 num; string  _string;}

    constructor (MyStruct[] memory _structs, string memory _str) public {

    }

    function addStructs(MyStruct[] memory _structs) public returns (MyStruct[] memory strucmts) {
       strucmts = _structs;
    }

    function addStructs(MyStruct memory _structs) public returns (MyStruct memory _strucmts) {
      _strucmts = _structs;
    }
}`

tape('ABI encoding rejects unknown boolean tokens, including nested inputs', function (t) {
  const helper = require('../src/execution/txHelper')
  const booleanAbi = { inputs: [{ name: 'flag', type: 'bool' }] }
  for (const value of ['abc', 'falsee', '', 2, null]) t.throws(() => helper.encodeParams(booleanAbi, [value]), /Enter true or false/)
  for (const value of [false, 'false', 'FALSE', '0', 'off']) t.ok(helper.encodeParams(booleanAbi, [value]).endsWith('0'.repeat(64)))
  const nested = { inputs: [{ name: 'items', type: 'tuple[]', components: [{ name: 'flags', type: 'bool[]' }, { name: 'amount', type: 'uint256' }] }] }
  t.throws(() => helper.encodeParams(nested, [[[['falsee'], '9007199254740993']]]), /items\[0\].flags\[0\]/)
  const encoded = helper.encodeParams(nested, [[[[false, 'true'], '9007199254740993']]])
  t.ok(encoded.endsWith('1'.padStart(64, '0')), 'nested boolean normalizes without losing the quoted integer')
  t.throws(() => helper.encodeParams(booleanAbi, [true, false]), /Too many/)
  t.end()
})

tape('raw constructor encoders recover only canonical arguments without changing deployment bytes', function (t) {
  const constructorABI = { type: 'constructor', inputs: [{ type: 'uint256' }] }
  const tail = '49'.padStart(64, '0')
  const contract = { evm: { bytecode: { object: '6000', linkReferences: {} } } }
  txFormat.buildData('RawBox', contract, {}, true, constructorABI, 'raw:0x' + tail, (error, result) => {
    t.error(error)
    t.equal(result.dataHex, '6000' + tail, 'initial deployment has exactly one copy of the constructor arguments')
    t.equal(result.contractBytecode, '6000', 'replay may relink only creation code')
    t.equal(result.rawConstructorArgs, undefined)
    t.deepEqual(result.funArgs, ['73'], 'canonical arguments become lossless typed values')
  }, undefined, undefined)
  txFormat.encodeConstructorCallAndLinkLibraries(contract, 'raw:0x' + tail, constructorABI, {}, {}, (error, result) => {
    t.error(error)
    t.equal(result.dataHex, '6000' + tail)
    t.equal(result.rawConstructorArgs, undefined)
    t.deepEqual(result.funArgs, ['73'], 'manual library-linking entry point recovers the same typed arguments')
  })
  txFormat.buildData('RawBox', contract, {}, true, constructorABI, '73', (error, result) => {
    t.error(error)
    t.equal(result.rawConstructorArgs, undefined, 'typed arguments retain their normal replay path')
  }, undefined, undefined)
  txFormat.buildData('RawBox', contract, {}, false, { type: 'function', name: 'set', inputs: constructorABI.inputs, stateMutability: 'nonpayable' }, 'raw:0x' + tail, (error, result) => {
    t.error(error)
    t.equal(result.rawConstructorArgs, undefined, 'function calldata is not mistaken for a constructor tail')
  }, undefined, undefined)
  txFormat.encodeParams('raw:0x', { type: 'constructor', inputs: [] }, (error, result) => {
    t.error(error)
    t.equal(result.rawConstructorArgs, undefined)
    t.deepEqual(result.funArgs, [], 'an explicit empty tail is canonical for a no-argument constructor')
  })
  for (const tail of ['', '49'.padStart(64, '0') + '00']) {
    txFormat.encodeConstructorCallAndLinkLibraries(contract, 'raw:0x' + tail, constructorABI, {}, {}, (error, result) => {
      t.error(error, 'non-canonical bytes do not block the original raw deployment')
      t.equal(result.dataHex, '6000' + tail)
      t.equal(result.rawConstructorArgs, '0x' + tail)
      t.deepEqual(result.funArgs, [], 'opaque bytes are not replaced with plausible arguments')
    })
  }
  txFormat.encodeParams('raw:0x' + '02'.padStart(64, '0'), { type: 'constructor', inputs: [{ type: 'bool' }] }, (error, result) => {
    t.error(error)
    t.equal(result.rawConstructorArgs, '0x' + '02'.padStart(64, '0'), 'decodable but non-canonical bool bytes are not normalized silently')
  })
  for (const params of ['raw:0x0', 'raw:0xgg', 'raw:0x0x00']) {
    txFormat.buildData('RawBox', contract, {}, true, constructorABI, params, error => t.match(error, /invalid raw hex data/), undefined, undefined)
    txFormat.encodeParams(params, constructorABI, error => t.match(error, /invalid raw hex data/))
  }
  t.end()
})

tape('decodeResponse rejects missing ABI bytes without fabricating zero or false', function (t) {
  for (const type of ['uint256', 'bool', 'address', 'bytes']) {
    const abi = { outputs: [{ type }] }
    for (const response of [undefined, null, Buffer.alloc(0), new Uint8Array(0), '', '0x']) {
      const decoded = txFormat.decodeResponse(response, abi)
      t.match(String('error' in decoded ? decoded.error : ''), /^Failed to decode output:/, type + ' rejects missing return bytes')
      t.equal(decoded[0], undefined, 'no plausible decoded value is invented')
    }
  }
  const zero = Buffer.alloc(32)
  t.deepEqual(txFormat.decodeResponse(zero, { outputs: [{ type: 'uint256' }] }), { 0: 'uint256: 0' })
  t.deepEqual(txFormat.decodeResponse(zero, { outputs: [{ type: 'bool' }] }), { 0: 'bool: false' })
  t.deepEqual(txFormat.decodeResponse(Buffer.alloc(0), { outputs: [] }), {}, 'void functions still decode successfully')
  const partial = txFormat.decodeResponse(zero, { outputs: [{ type: 'uint256' }, { type: 'bool' }] })
  t.match(String('error' in partial ? partial.error : ''), /^Failed to decode output:/, 'a partial result does not receive synthetic padding')
  t.end()
})
