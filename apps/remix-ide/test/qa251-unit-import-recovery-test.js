/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const Module = require('node:module')
const ts = require('typescript')
require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'CommonJS', target: 'ES2020', esModuleInterop: true } })
Module.createRequire(path.resolve(__dirname, '../../../libs/remix-debug/package.json'))('tsconfig-paths/register')
const { Compiler } = require('../../../libs/remix-solidity/src/compiler/compiler.ts')
const { CompilerImports } = require('../../../libs/remix-core-plugin/src/lib/compiler-content-imports.ts')

function load (relative, overrides) {
  const filename = path.resolve(__dirname, relative)
  const loaded = new Module(filename, module)
  loaded.filename = filename; loaded.paths = Module._nodeModulePaths(path.dirname(filename))
  const normal = loaded.require.bind(loaded)
  loaded.require = name => Object.hasOwn(overrides, name) ? overrides[name] : normal(name)
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText, filename)
  return loaded.exports
}

// Replace the browser binary-download boundary only. Compilation/import
// gathering, remix-tests, deployment and the owned in-process VM remain real.
class LocalCompiler extends Compiler {
  loadVersion () { return this.onInternalCompilerLoaded() }
}
const compiler = load('../../../libs/remix-tests/src/compiler.ts', { '@remix-project/remix-solidity': { Compiler: LocalCompiler } })
const runner = load('../../../libs/remix-tests/src/runTestSources.ts', { './compiler': compiler })
const filename = path.resolve(__dirname, '../src/app/tabs/test-tab.js')
const parsed = ts.createSourceFile(filename, fs.readFileSync(filename, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
let cls
function findClass (node) {
  if (ts.isClassExpression(node) && node.name?.text === 'TestTab') cls = node
  else ts.forEachChild(node, findClass)
}
findClass(parsed)
function method (name) {
  const actual = cls.members.find(node => node.name?.getText(parsed) === name).getText(parsed)
  return vm.runInNewContext('({' + actual + '})', {
    setTimeout,
    clearTimeout,
    AbortController,
    INTERACTIVE_TEST_FILE_TIMEOUT_MS: 90000,
    urlFromVersion: () => 'local-bundled-solc',
    canUseWorker: () => false,
    workerCompilerVersion: value => value,
    formatCompilerImportError: require('../../../libs/remix-ui/solidity-compiler/src/lib/logic/import-diagnostic')
  })[name]
}

for (const surface of ['panel', 'API']) {
  test(`QA251 #56 ${surface} creates a missing local dependency and reruns the unchanged test in the real VM`, { timeout: 30000 }, async () => {
    const root = 'browser/tests/Recovery_test.sol'
    const dependency = 'browser/tests/Needed.sol'
    const source = 'pragma solidity ^0.8.0; import "remix_tests.sol"; import "./Needed.sol"; contract Recovery { function checkDependency() public { Assert.equal(Needed.value(), uint(29), "dependency bytes"); } }'
    const contents = value => `pragma solidity ^0.8.0; library Needed { function value() internal pure returns(uint) { return ${value}; } }`
    const files = new Map([[root, source]])
    const reads = []
    const provider = {
      type: 'browser',
      exists: async file => files.has(file),
      get: (file, callback) => { reads.push(file); callback(null, files.get(file)) }
    }
    const imports = new CompilerImports()
    imports.call = async (plugin, name) => {
      assert.equal(plugin, 'fileManager')
      assert.equal(name, 'getProviderOf', 'absolute browser paths must not fall back to remote sources')
      return provider
    }
    const final = []; const emitted = []
    const target = {
      hasBeenStopped: false,
      contentImport: imports,
      loadTestRunner: async () => runner,
      fileManager: { readFile: async file => { assert.ok(files.has(file)); return files.get(file) } },
      compileTab: { getCurrentCompilerConfig: () => ({ currentVersion: 'builtin', evmVersion: 'istanbul', optimize: false, runs: 200 }) },
      resultStatistics: { hidden: true },
      updateRunProgress () {},
      updateFinalResult: (error, result) => final.push({ error, result }),
      testCallback: result => emitted.push(result),
      resultsCallback: (_error, _result, done) => done(),
      testFromSource: method('testFromSource')
    }
    async function run () {
      if (surface === 'API') {
        try { return { result: await method('testFromPath').call(target, root, { timeoutMs: 20000 }) } } catch (error) { return { error } }
      }
      const before = final.length; let callbacks = 0
      await new Promise(resolve => method('runTest').call(target, root, () => { callbacks++; resolve() }))
      assert.equal(callbacks, 1)
      assert.equal(final.length, before + 1)
      return final.at(-1)
    }
    for (const unrelated of [false, true]) {
      if (unrelated) files.set('browser/other/Needed.sol', contents(29))
      const missing = await run()
      assert.ok(missing.error, 'unresolved imports cannot be reported as an empty passing run')
      assert.match(JSON.stringify(missing.error), /Unable to import source.*browser\/tests\/Needed.sol/)
      assert.equal(missing.result, undefined)
      assert.equal(files.get(root), source)
    }
    files.set(dependency, contents(29))
    const created = await run()
    assert.equal(created.error, surface === 'panel' ? null : undefined)
    assert.equal(created.result.totalPassing, 1)
    assert.equal(created.result.totalFailing, 0)
    assert.deepEqual(created.result.errors, [])
    assert.ok(reads.includes(dependency), 'the new dependency must go through the real local import resolver')

    // A successful recovery must not permanently cache the first dependency.
    // Its actual bytecode is executed, not a fabricated runTestSources result.
    files.set(dependency, contents(30))
    const edited = await run()
    assert.equal(edited.error, surface === 'panel' ? null : undefined)
    assert.equal(edited.result.totalPassing, 0)
    assert.equal(edited.result.totalFailing, 1)
    assert.match(JSON.stringify(edited.result.errors), /dependency bytes/)
    files.set(dependency, contents(29))
    const repaired = await run()
    assert.equal(repaired.error, surface === 'panel' ? null : undefined)
    assert.equal(repaired.result.totalPassing, 1)
    assert.equal(repaired.result.totalFailing, 0)
    assert.equal(files.get(root), source, 'the import must never be removed to recover')
    assert.equal(files.get('browser/other/Needed.sol'), contents(29))
    if (surface === 'panel') assert.ok(emitted.some(result => result.type === 'testPass'))
  })
}
