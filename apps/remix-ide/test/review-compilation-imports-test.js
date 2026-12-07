'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')
const solc = require('solc')
const filename = path.resolve(__dirname, '../../../libs/remix-core-plugin/src/lib/compiler-content-imports.ts')
const source = fs.readFileSync(process.env.TRONIDE_QA_IMPORT_SOURCE || filename, 'utf8')
const loaded = new Module(filename, module)
loaded.filename = filename
loaded.paths = Module._nodeModulePaths(path.dirname(filename))
const nativeRequire = loaded.require.bind(loaded)
loaded.require = name => name === '@remixproject/engine' ? { Plugin: class {} }
  : name === '@remix-project/remix-url-resolver' ? { RemixURLResolver: class {} }
    : name.endsWith('remix-tests/sol/tests.sol') ? '' : nativeRequire(name)
loaded._compile(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, filename)
const { CompilerImports } = loaded.exports

for (const mode of ['review', 'writable', 'changed-workspace', 'review-disabled', 'changed-provider', 'changed-generation']) {
  test(`QA198 cold dependency compilation is read-only and context-bound: ${mode}`, async () => {
  const host = Object.create(CompilerImports.prototype)
  const state = { review: mode !== 'writable', workspace: 'original', generation: 1 }
  const writes = []
  const provider = { captureMutationContext: () => ({ workspace: state.workspace, generation: state.generation }), addExternal: (...args) => { writes.push(args); return !state.review } }
    let currentProvider = provider
    host.call = async (_plugin, method) => method === 'getProviderOf' ? currentProvider : { enabled: state.review, workspace: state.workspace, generation: state.generation }
  host.emit = () => {}
  const dependency = 'pragma solidity ^0.8.0; library Imported {function answer() internal pure returns(uint) {return 42;}}'
  host.import = (_url, _loading, callback) => {
    if (mode === 'changed-workspace') { state.workspace = 'other'; state.generation++ }
    if (mode === 'review-disabled') { state.review = false; state.generation++ }
      if (mode === 'changed-provider') currentProvider = { ...provider }
      if (mode === 'changed-generation') state.generation++
    callback(null, dependency, 'qa/Imported.sol', 'npm', '@qa/Imported.sol')
  }
  const result = await new Promise(resolve => host.importExternal('@qa/Imported.sol', null, (error, content) => resolve({ error, content })))
    if (['changed-workspace', 'review-disabled', 'changed-provider', 'changed-generation'].includes(mode)) {
    assert.match(result.error?.message || '', /workspace changed/)
    assert.equal(result.content, undefined)
  } else {
    assert.equal(result.error, null)
    const compiled = JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', sources: { 'Main.sol': { content: 'pragma solidity ^0.8.0; import "@qa/Imported.sol"; contract Main {function answer() external pure returns(uint) {return Imported.answer();}}' } }, settings: { outputSelection: { '*': { '*': ['abi'] } } } }), { import: () => ({ contents: result.content }) }))
    assert.deepEqual((compiled.errors || []).filter(error => error.severity === 'error'), [])
    assert.ok(compiled.contracts['Main.sol'].Main)
  }
  assert.equal(writes.length, mode === 'writable' ? 1 : 0)
  })
}

for (const review of [false, true]) test(`QA198 verified-source debugger compilation does not persist files in Review=${review}`, async () => {
  const filename = path.resolve(__dirname, '../../../libs/remix-core-plugin/src/lib/compiler-fetch-and-compile.ts')
  const loaded = new Module(filename, module)
  loaded.filename = filename
  loaded.paths = Module._nodeModulePaths(path.dirname(filename))
  const nativeRequire = loaded.require.bind(loaded)
  loaded.require = name => name === '@remixproject/engine' ? { Plugin: class {} }
    : name === '@remix-project/remix-lib' ? { util: {} }
      : name === '@remix-project/remix-solidity' ? { compile: async sources => JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', sources, settings: { outputSelection: { '*': { '*': ['abi'] } } } }))) }
        : nativeRequire(name)
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, filename)
  const host = Object.create(loaded.exports.FetchAndCompile.prototype)
  host.unresolvedAddresses = []; host.sourceVerifierNetWork = ['Main']; host.emit = () => {}
  const writes = []; const registered = []
  host.call = async (plugin, method, ...args) => {
    if (plugin === 'network') return { name: 'Main' }
    if (plugin === 'compilerArtefacts' && method === 'get') return null
    if (plugin === 'compilerArtefacts' && method === 'addResolvedContract') { registered.push(args); return }
    if (plugin === 'source-verification') return { metadata: { compiler: { version: solc.version() }, language: 'Solidity', settings: { evmVersion: 'istanbul', optimizer: { enabled: false, runs: 200 } }, sources: { 'Verified.sol': { urls: ['ipfs://qa/Verified.sol'] } } } }
    if (plugin === 'fileManager' && method === 'getReviewMode') return { enabled: review }
    if (plugin === 'fileManager' && method === 'setFile') { assert.equal(review, false); writes.push(args); return }
    if (plugin === 'contentImport' && method === 'isExternalUrl') return false
    if (plugin === 'contentImport' && method === 'resolve') return { content: 'pragma solidity ^0.8.0; contract Verified {}' }
    throw new Error('Unexpected platform call: ' + plugin + '.' + method)
  }
  const result = await host.resolve('0x' + '1'.repeat(40), '0x6000', 'verified-sources')
  assert.ok(Object.values(result.contracts).some(file => file.Verified))
  assert.equal(registered.length, 1)
  assert.equal(writes.length, review ? 0 : 2)
})

require('./qa211-compiler-imports-test')
