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
function load (relative, stubs = {}) {
  const file = path.resolve(__dirname, '../../..', relative)
  const fixture = new Module(file, module); fixture.filename = file; fixture.paths = Module._nodeModulePaths(path.dirname(file))
  const normal = fixture.require.bind(fixture)
  fixture.require = name => Object.hasOwn(stubs, name) ? stubs[name] : normal(name)
  fixture._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText, file)
  return fixture.exports
}
const evm = load('libs/remix-solidity/src/compiler/evm-version.ts')
const compilerInput = load('libs/remix-solidity/src/compiler/compiler-input.ts', { './evm-version': evm }).default
const compilerExports = {
  ...evm,
  ...load('libs/remix-solidity/src/compiler/runs.ts'),
  ...load('libs/remix-solidity/src/compiler/optimize.ts'),
  Compiler: class { constructor () { this.state = {} } set (key, value) { this.state[key] = value } }
}
const { CompileTab } = load('libs/remix-ui/solidity-compiler/src/lib/logic/compileTabLogic.ts', {
  '@remixproject/engine': { Plugin: class {} }, '@remix-project/remix-solidity': compilerExports
})
const message = 'EVM target "{target}" is not supported and was ignored. Compilations use the selected compiler\'s default target. Only "tron" is supported as an explicit target.'
function setup (target) {
  const params = { evmVersion: target }
  const tab = new CompileTab({ get: () => params, update: values => Object.assign(params, values) }, {}, {}, {}, {}, {})
  tab.init()
  return { tab, params }
}
for (const [locale, expected] of [
  ['en', 'EVM target "istanbul" is not supported and was ignored. Compilations use the selected compiler\'s default target. Only "tron" is supported as an explicit target.'],
  ['zh-CN', '不支持 EVM 目标“istanbul”，已忽略该参数。编译将使用所选编译器的默认目标；显式指定目标时仅支持“tron”。'],
  ['zh-TW', '不支援 EVM 目標「istanbul」，已忽略此參數。編譯將使用所選編譯器的預設目標；明確指定目標時僅支援「tron」。']
]) {
  test('QA250 #77 initial unsupported target retains localized feedback: ' + locale, () => {
    const { tab, params } = setup('istanbul'); const translator = i18n.createI18n(); translator.setLocale(locale)
    assert.equal(tab.ignoredEvmVersion, 'istanbul'); assert.equal(params.evmVersion, null); assert.equal(tab.compiler.state.evmVersion, null)
    assert.equal(translator.t(message, { target: tab.ignoredEvmVersion }), expected)
  })
}
test('QA250 #77 unsupported target data survives normalization without changing compile input', () => {
  for (const value of ['paris', '  ISTANBUL  ', '<img src=x onerror=qa77()>']) {
    const { tab, params } = setup(value)
    assert.equal(tab.ignoredEvmVersion, value.trim()); assert.equal(params.evmVersion, null)
    const input = JSON.parse(compilerInput({ 'Target.sol': { content: 'pragma solidity ^0.8.0; contract Target {}' } }, { evmVersion: tab.compiler.state.evmVersion }))
    assert.equal(Object.hasOwn(input.settings, 'evmVersion'), false)
  }
})
test('QA250 #77 supported and existing default sentinel targets stay quiet', () => {
  for (const value of [null, undefined, '', ' ', 'null', 'undefined', 'default', 'DEFAULT', 'tron', ' TRON ']) {
    const { tab, params } = setup(value)
    assert.equal(tab.ignoredEvmVersion, '')
    assert.equal(params.evmVersion, String(value).trim().toLowerCase() === 'tron' ? 'tron' : null)
  }
})
test('QA250 #77 reinitializing a valid target clears stale ignored-target feedback', () => {
  const { tab, params } = setup('istanbul'); assert.equal(tab.ignoredEvmVersion, 'istanbul')
  params.evmVersion = 'tron'; tab.init(); assert.equal(tab.ignoredEvmVersion, ''); assert.equal(tab.compiler.state.evmVersion, 'tron')
})
test('QA250 #77 raw URL fragments decode once before validation and malformed escapes stay literal', () => {
  const QueryParams = require('../src/lib/query-params')
  for (const [raw, normalized, ignored] of [
    ['%20TRON%20', 'tron', ''], ['%74ron', 'tron', ''], ['%64efault', null, ''],
    ['%69stanbul', null, 'istanbul'], ['%2574ron', null, '%74ron'], ['bad%ZZ', null, 'bad%ZZ'],
    ['%3Cimg%20src%3Dx%20onerror%3Dqa77()%3E', null, '<img src=x onerror=qa77()>']
  ]) {
    const query = new QueryParams({ location: { hash: '#evmVersion=' + raw, search: '' } })
    const tab = new CompileTab(query, {}, {}, {}, {}, {}); tab.init()
    assert.equal(tab.compiler.state.evmVersion, normalized)
    assert.equal(tab.ignoredEvmVersion, ignored)
    assert.equal(query.get().evmVersion, String(normalized))
  }
})
test('QA250 #77 default and logical tron still compile through actual Standard JSON generation', () => {
  for (const target of ['istanbul', 'tron', null]) {
    const { tab } = setup(target)
    const input = compilerInput({ 'Target.sol': { content: 'pragma solidity ^0.8.0; contract Target { function value() external pure returns(uint) { return 77; } }' } }, { evmVersion: tab.compiler.state.evmVersion })
    assert.equal(Object.hasOwn(JSON.parse(input).settings, 'evmVersion'), false)
    const output = JSON.parse(solc.compile(input))
    assert.deepEqual((output.errors || []).filter(e => e.severity === 'error'), [])
    assert.ok(output.contracts['Target.sol'].Target.abi.some(item => item.name === 'value'))
  }
})
