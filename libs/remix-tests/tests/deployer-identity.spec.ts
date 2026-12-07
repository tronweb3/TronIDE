/*
 * Modifications Copyright © 2026 TronIDE
 * Licensed under the Apache License, Version 2.0.
 */

import { afterEach, describe, expect, jest, test } from '@jest/globals'
import Web3 from 'web3'
import { Provider } from '@remix-project/remix-simulator'
import { runTestSources } from '../src/runTestSources'
import { runTestFiles } from '../src/runTestFiles'

const solc = require('solc')
const assertionSource = require('../sol/tests.sol')
let compilation: any

// Node does not load the browser compiler worker. Only that download/worker
// boundary is replaced: the real solc producer, deployer, local VM, ABI linking
// and both real consumer runners execute below.
jest.mock('../src/compiler', () => ({
  compileContractSources: (_sources, _config, _imports, _options, callback) => callback(null, compilation.contracts, compilation.sources),
  compileFileOrFiles: (_file, _directory, _options, _config, callback) => callback(null, compilation.contracts, compilation.sources)
}))

const providers: Provider[] = []
afterEach(() => { providers.splice(0).forEach(provider => provider.disconnect()) })

function compile (sources: Record<string, { content: string }>) {
  compilation = JSON.parse(solc.compile(JSON.stringify({
    language: 'Solidity',
    sources: { ...sources, 'remix_tests.sol': { content: assertionSource } },
    settings: { evmVersion: 'paris', outputSelection: { '*': { '*': ['*'], '': ['ast'] } } }
  })))
  expect((compilation.errors || []).filter(error => error.severity === 'error')).toEqual([])
}

async function web3Provider () {
  const provider = new Provider()
  providers.push(provider)
  await provider.init()
  return new Web3(provider as any)
}

async function runSources (sources: Record<string, { content: string }>) {
  compile(sources)
  const web3 = await web3Provider()
  const events: any[] = []
  const result = await new Promise<any>((resolve, reject) => {
    runTestSources(sources, {} as any, event => events.push(event), () => {}, (error, result) => error ? reject(error) : resolve(result), null, { web3 })
  })
  return { result, events }
}

function testPair (rootName: string, importedName: string, importedFile = 'z_other_test.sol') {
  return {
    'a_test.sol': { content: `pragma solidity ^0.8.0; import "remix_tests.sol"; import {${importedName} as ImportedTest} from "./${importedFile}"; contract ${rootName} { function check() public { Assert.ok(false, "ROOT MUST FAIL"); } }` },
    [importedFile]: { content: `pragma solidity ^0.8.0; import "remix_tests.sol"; contract ${importedName} { function check() public { Assert.ok(true, "DEPENDENCY PASSES"); } }` }
  }
}

describe('Solidity test deployment identity', () => {
  for (const sameName of [false, true]) {
    test(`source consumer executes the failing root and passing imported test (${sameName ? 'same names' : 'distinct names'})`, async () => {
      const { result, events } = await runSources(testPair(sameName ? 'Same' : 'RootTest', 'Same'))
      expect(result.totalFailing).toBe(1)
      expect(result.totalPassing).toBe(1)
      expect(result.errors).toEqual([expect.objectContaining({ context: sameName ? 'Same' : 'RootTest', filename: 'a_test.sol', message: 'ROOT MUST FAIL' })])
      expect(events).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'testFailure', filename: 'a_test.sol', errMsg: 'ROOT MUST FAIL' })]))
    })
  }

  test('an imported non-test contract cannot replace the root test', async () => {
    const { result } = await runSources(testPair('Same', 'Same', 'z_dependency.sol'))
    expect(result.totalFailing).toBe(1)
    expect(result.totalPassing).toBe(0)
  })

  test('final errors distinguish same-name failures from multiple source files', async () => {
    const sources = testPair('Same', 'Same')
    sources['z_other_test.sol'].content = sources['z_other_test.sol'].content.replace('Assert.ok(true', 'Assert.ok(false')
    const { result } = await runSources(sources)
    expect(result.totalFailing).toBe(2)
    expect(result.errors.map(error => ({ context: error.context, filename: error.filename }))).toEqual([
      { context: 'Same', filename: 'a_test.sol' }, { context: 'Same', filename: 'z_other_test.sol' }
    ])
  })

  test('same-name libraries are linked from their own qualified artifacts', async () => {
    const { result } = await runSources({
      'a_test.sol': { content: 'pragma solidity ^0.8.0; import "remix_tests.sol"; import {Value as Left} from "./left.sol"; import {Value as Right} from "./right.sol"; contract LibraryTest { function check() public { Assert.equal(Left.value(), uint(1), "left library"); Assert.equal(Right.value(), uint(2), "right library"); } }' },
      'left.sol': { content: 'pragma solidity ^0.8.0; library Value { function value() external pure returns (uint) { return 1; } }' },
      'right.sol': { content: 'pragma solidity ^0.8.0; library Value { function value() external pure returns (uint) { return 2; } }' }
    })
    expect(result.totalPassing).toBe(1)
    expect(result.totalFailing).toBe(0)
  })

  test('a user library named Assert cannot replace the built-in assertion library', async () => {
    const { result, events } = await runSources({
      'a_test.sol': { content: 'pragma solidity ^0.8.0; import "remix_tests.sol"; import {Assert as CustomAssert} from "./z_library.sol"; contract AssertionTest { function check() public { Assert.ok(false, "BUILTIN ASSERT MUST FAIL"); CustomAssert.value(); } }' },
      'z_library.sol': { content: 'pragma solidity ^0.8.0; library Assert { function value() external pure returns (uint) { return 1; } }' }
    })
    expect(result.totalFailing).toBe(1)
    expect(events).toEqual(expect.arrayContaining([expect.objectContaining({ errMsg: 'BUILTIN ASSERT MUST FAIL' })]))
  })

  test('the CLI consumer also executes the selected root instead of a same-name import', async () => {
    const sources = testPair('Same', 'Same')
    compile(sources)
    const web3 = await web3Provider()
    const output: string[] = []
    const log = jest.spyOn(console, 'log').mockImplementation((...args) => { output.push(args.join(' ')) })
    try {
      await new Promise<void>((resolve, reject) => {
        runTestFiles('a_test.sol', false, web3, {} as any, error => error ? reject(error) : resolve())
      })
    } finally { log.mockRestore() }
    expect(output.join('\n')).toContain('1 failing')
    expect(output.join('\n')).toContain('ROOT MUST FAIL')
  })
})
