/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')
const solc = require('solc')
const i18n = require('../../../libs/remix-ui/i18n')
const { uiErrorMessage } = require('../../../libs/remix-ui/i18n/messages')
const reason = 'The workspace changed before the imported dependency could be read.'
const expectedImportDiagnostic = (reason, locale = 'en', file = '@qa-context/Dep.sol') => `${{ en: 'Unable to import source', 'zh-CN': '无法导入源文件', 'zh-TW': '無法匯入原始檔' }[locale]}: "${file}": ${reason}`
const source = 'pragma solidity ^0.8.0;\nimport "@qa-context/Dep.sol"; // ORIGINAL_SOURCE_MARKER\ncontract ReviewContext is Dep {}'
const dependency = 'pragma solidity ^0.8.0; contract Dep {}'

function load (relative, stubs) {
  const file = path.resolve(__dirname, '../../..', relative)
  const loaded = new Module(file, module)
  loaded.filename = file; loaded.paths = Module._nodeModulePaths(path.dirname(file))
  const requireNative = loaded.require.bind(loaded)
  loaded.require = name => Object.hasOwn(stubs, name) ? stubs[name] : requireNative(name)
  loaded._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText, file)
  return loaded.exports
}
class Plugin {}
const { CompilerImports } = load('libs/remix-core-plugin/src/lib/compiler-content-imports.ts', {
  '@remixproject/engine': { Plugin }, '@remix-project/remix-url-resolver': { RemixURLResolver: class {} }, '../../../remix-tests/sol/tests.sol': ''
})
const { CompileTab } = load('libs/remix-ui/solidity-compiler/src/lib/logic/compileTabLogic.ts', {
  '@remixproject/engine': { Plugin }, '@remix-project/remix-solidity': { Compiler: class { constructor (resolve) { this.resolve = resolve } } }
})

function fixture (review = true, acceptsCache = true) {
  const importer = new CompilerImports(); const writes = []
  const state = { enabled: review, workspace: 'original', generation: 1 }
  let bound; let release; let seenError; let requests = 0
  const requested = new Promise(resolve => { bound = resolve })
  const provider = { exists: async () => false, captureMutationContext: () => ({ ...state }), addExternal: (...args) => { writes.push(args); return acceptsCache } }
  let currentProvider = provider
  importer.urlResolver.resolve = async () => {
    requests++; bound()
    await new Promise(resolve => { release = resolve })
    return { content: dependency, cleanUrl: '@qa-context/Dep.sol', type: 'npm' }
  }
  importer.emit = () => {}
  importer.call = async (_, method) => method === 'getReviewMode' ? { ...state }
    : method === 'getProviderByName' ? { isConnected: () => false } : currentProvider
  const tab = new CompileTab({}, {}, {}, {}, {}, {})
  tab.call = async (_, method, url) => {
    assert.equal(method, 'resolveAndSave')
    try { return await importer.resolveAndSave(url, null) } catch (error) { seenError = error; throw error }
  }
  const resolveImport = () => new Promise(resolve => tab.compiler.resolve('@qa-context/Dep.sol', (error, content) => resolve({ error, content })))
  return { state, writes, requested, resolve: resolveImport, release: () => release(), seenError: () => seenError, requests: () => requests, replaceProvider: () => { currentProvider = { ...provider } } }
}

for (const [locale, expected] of [
  ['en', reason],
  ['zh-CN', '读取导入依赖前工作区已更改，请重新编译。'],
  ['zh-TW', '讀取匯入相依項目前工作區已變更，請重新編譯。']
]) {
  test('QA250 #64 trusted import context failure reaches the compiler callback in ' + locale, async () => {
    i18n.setLocale(locale)
    try {
      const f = fixture(); const pending = f.resolve(); await f.requested
      f.state.enabled = false; f.state.generation++; f.release()
      const result = await pending
      assert.equal(f.seenError().message, reason, 'service error stays English')
      assert.equal(result.error, expectedImportDiagnostic(expected, locale)); assert.equal(result.content, undefined); assert.deepEqual(f.writes, [])
      const compiled = JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', sources: { 'Main.sol': { content: source } }, settings: { outputSelection: { '*': { '*': ['abi'] } } } }), { import: () => ({ error: result.error }) }))
      const diagnostic = compiled.errors.find(error => error.severity === 'error').formattedMessage
      assert.ok(diagnostic.includes(expected)); assert.ok(diagnostic.includes('// ORIGINAL_SOURCE_MARKER'))
      assert.equal(compiled.contracts, undefined)
      const recovered = await f.resolve()
      assert.equal(recovered.error, null); assert.equal(recovered.content, dependency)
      assert.equal(f.requests(), 1, 'explicit retry may reuse resolved bytes but must bind fresh context')
      assert.equal(f.writes.length, 1)
    } finally { i18n.setLocale('en') }
  })
}

for (const boundary of ['workspace', 'generation', 'provider', 'review']) {
  test('QA250 #64 late Review dependency rejects changed ' + boundary + ' without a cache write', async () => {
    const f = fixture(); const pending = f.resolve(); await f.requested
    if (boundary === 'workspace') f.state.workspace = 'other'
    if (boundary === 'generation') f.state.generation++
    if (boundary === 'provider') f.replaceProvider()
    if (boundary === 'review') f.state.enabled = false
    f.release(); const result = await pending
    assert.equal(result.error, expectedImportDiagnostic(reason)); assert.equal(result.content, undefined); assert.deepEqual(f.writes, [])
    const translator = i18n.createI18n(); translator.setLocale('zh-CN')
    assert.equal(translator.t(uiErrorMessage(f.seenError())), '读取导入依赖前工作区已更改，请重新编译。')
  })
}

test('QA250 #64 unchanged Review reads without writes and writable imports still cache', async () => {
  for (const review of [true, false]) {
    const f = fixture(review); const pending = f.resolve(); await f.requested; f.release()
    assert.deepEqual(await pending, { error: null, content: dependency }); assert.equal(f.writes.length, review ? 0 : 1)
  }
})

test('QA250 #64 a rejected writable cache remains a failure rather than a successful import', async () => {
  const f = fixture(false, false); const pending = f.resolve(); await f.requested; f.release()
  const result = await pending
  assert.equal(result.error, expectedImportDiagnostic('The workspace changed before the imported dependency could be written.'))
  assert.equal(result.content, undefined); assert.equal(f.writes.length, 1, 'one refused cache attempt, not an accepted write')
})

test('QA250 #64 plain upstream errors and descriptor lookalikes remain verbatim in Chinese UI', async () => {
  i18n.setLocale('zh-CN')
  try {
    for (const error of [new Error(reason), { message: reason, values: {}, uiMessage: reason }, new Error('ParserError: 合约.sol: raw {error} source')]) {
      const tab = new CompileTab({}, {}, {}, {}, {}, {})
      tab.call = async () => { throw error }
      const actual = await new Promise(resolve => tab.compiler.resolve('Raw.sol', resolve))
      assert.equal(actual, expectedImportDiagnostic(error.message, 'zh-CN', 'Raw.sol'))
    }
  } finally { i18n.setLocale('en') }
})
