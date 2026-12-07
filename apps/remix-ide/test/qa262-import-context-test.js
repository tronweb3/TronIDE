/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const Module = require('node:module')
const ts = require('typescript')
const runtime = require('../../../libs/remix-ui/i18n/runtime')
const { uiError } = require('../../../libs/remix-ui/i18n/messages')
runtime.registerMessages({ 'zh-CN': require('../../../libs/remix-ui/i18n/locales/zh-CN.json'), 'zh-TW': require('../../../libs/remix-ui/i18n/locales/zh-TW.json') })
const root = path.resolve(__dirname, '../../..')
const file = path.join(root, 'libs/remix-ui/solidity-compiler/src/lib/logic/compileTabLogic.ts')
const fixture = new Module(file, module); fixture.filename = file; fixture.paths = Module._nodeModulePaths(path.dirname(file))
const normal = fixture.require.bind(fixture)
fixture.require = name => name === '@remixproject/engine' ? { Plugin: class {} } : name === '@remix-project/remix-solidity' ? { Compiler: class { constructor (resolve) { this.resolve = resolve } } } : normal(name)
fixture._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText, file)
const { CompileTab } = fixture.exports
const legacyFile = path.join(root, 'apps/remix-ide/src/app/tabs/compile-tab.js')
const parsed = ts.createSourceFile('compile-tab.tsx', fs.readFileSync(legacyFile, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
const cls = parsed.statements.find(node => ts.isClassDeclaration(node) && node.name.text === 'CompileTab')
const method = cls.members.find(node => node.name?.getText(parsed) === 'compileWithParameters').getText(parsed)
async function diagnose (surface, url, error) {
  const call = async () => { throw error }
  if (surface === 'panel') {
    const tab = new CompileTab({}, {}, {}, {}, {}, {}); tab.call = call
    return new Promise(resolve => tab.compiler.resolve(url, (error, content) => resolve({ error, content })))
  }
  const bindings = {
    requireUserPermission: async () => {},
    compile: async (_, __, resolver) => new Promise(resolve => resolver(url, (error, content) => resolve({ error, content }))),
    formatCompilerImportError: (...args) => require('../../../libs/remix-ui/solidity-compiler/src/lib/logic/import-diagnostic')(...args)
  }
  const fn = vm.runInNewContext('({' + method + '})', bindings).compileWithParameters
  return fn.call({ call, selectedVersion: 'synthetic' }, {}, {})
}
for (const surface of ['panel', 'plugin API']) {
  for (const requested of ['./Missingg.sol', '@qa262/package/Missing.sol', 'https://raw.githubusercontent.com/qa262/test/main/Second.sol']) {
    test(`QA262 ${surface} preserves import path ${requested} and HTTP failure reason`, async () => {
      runtime.setLocale('en', false)
      const error = Object.assign(new Error('Import request failed (404).'), { code: 'UNCHANGED' })
      const result = await diagnose(surface, requested, error)
      assert.equal(result.error, `Unable to import source: "${requested}": Import request failed (404).`)
      assert.equal(result.content, undefined)
      assert.equal(error.message, 'Import request failed (404).')
      assert.equal(error.code, 'UNCHANGED')
    })
  }
  for (const [locale, prefix] of [['en', 'Unable to import source'], ['zh-CN', '无法导入源文件'], ['zh-TW', '無法匯入原始檔']]) {
    test(`QA262 ${surface} ${locale} localizes only authored context, never an upstream lookalike`, async () => {
      runtime.setLocale(locale, false)
      const visiblePrefix = surface === 'panel' ? prefix : 'Unable to import source'
      const reason = 'Cancel'
      const result = await diagnose(surface, 'contracts/<img>.sol', new Error(reason))
      assert.equal(result.error, `${visiblePrefix}: "contracts/<img>.sol": Cancel`)
      const owned = await diagnose(surface, './Review.sol', uiError('The workspace changed before the imported dependency could be read.'))
      assert.ok(owned.error.startsWith(`${visiblePrefix}: "./Review.sol": `))
      assert.ok(owned.error.endsWith(surface === 'panel' ? runtime.t('The workspace changed before the imported dependency could be read.') : 'The workspace changed before the imported dependency could be read.'))
    })
  }
  test(`QA262 ${surface} URL context never adds credentials, query or fragment secrets`, async () => {
    runtime.setLocale('en', false)
    for (const requested of ['https://user:secret@github.com/qa/test/Dep.sol?token=synthetic#private', '  https://user:secret@github.com/qa/test/Dep.sol?token=synthetic#private  ']) {
      const result = await diagnose(surface, requested, 'synthetic failure')
      assert.equal(result.error, 'Unable to import source: "https://github.com/qa/test/Dep.sol": synthetic failure')
      assert.doesNotMatch(result.error, /user:|secret|token=|synthetic#|private/)
    }
    const local = await diagnose(surface, 'contracts/Question?.sol', new Error('literal path'))
    assert.equal(local.error, 'Unable to import source: "contracts/Question?.sol": literal path')
  })
}
test.after(() => runtime.setLocale('en', false))

// Latest QA return: the two Unit Testing consumers have independent callbacks.
const unitFile = path.join(root, 'apps/remix-ide/src/app/tabs/test-tab.js')
const unitParsed = ts.createSourceFile('test-tab.tsx', fs.readFileSync(process.env.TRONIDE_QA_UNIT_SOURCE || unitFile, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
let unitClass
function findUnitClass (node) {
  if (ts.isClassExpression(node) && node.name?.text === 'TestTab') unitClass = node
  else ts.forEachChild(node, findUnitClass)
}
findUnitClass(unitParsed)
assert.ok(unitClass)
async function diagnoseUnit (surface, url, error, successfulContent) {
  let received; let callbacks = 0
  const runner = {
    runTestSources (_sources, _config, _test, _results, finish, resolver) {
      return resolver(url, (failure, content) => { received = content; finish(failure, { content }) })
    }
  }
  const bindings = {
    setTimeout,
    clearTimeout,
    AbortController,
    INTERACTIVE_TEST_FILE_TIMEOUT_MS: 90000,
    urlFromVersion: () => 'synthetic-compiler-url',
    canUseWorker: () => false,
    workerCompilerVersion: value => value,
    formatCompilerImportError: require('../../../libs/remix-ui/solidity-compiler/src/lib/logic/import-diagnostic')
  }
  const name = surface === 'unit panel' ? 'runTest' : 'testFromSource'
  const actual = unitClass.members.find(node => node.name?.getText(unitParsed) === name).getText(unitParsed)
  const fn = vm.runInNewContext('({' + actual + '})', bindings)[name]
  const target = {
    hasBeenStopped: false,
    loadTestRunner: async () => runner,
    compileTab: { getCurrentCompilerConfig: () => ({ currentVersion: 'builtin', evmVersion: 'istanbul', optimize: false, runs: 200 }) },
    contentImport: { resolveAndSave: async requested => { assert.equal(requested, url); if (error !== undefined) throw error; return successfulContent } },
    fileManager: { readFile: async () => 'synthetic unit test source' },
    resultStatistics: { hidden: true },
    updateRunProgress () {},
    updateFinalResult () {},
    testCallback () {},
    resultsCallback () {}
  }
  if (surface === 'unit panel') {
    return new Promise(resolve => fn.call(target, 'tests/Qa262_test.sol', error => { callbacks++; resolve({ error, content: received, callbacks }) }))
  }
  try { await fn.call(target, 'synthetic unit test source'); callbacks++; return { error: undefined, content: received, callbacks } } catch (error) { callbacks++; return { error, content: received, callbacks } }
}
for (const surface of ['unit panel', 'unit API']) {
  for (const requested of ['./QaUnitMissing.sol', '@qa262/package/Missing.sol', 'https://raw.githubusercontent.com/qa262/test/main/Second.sol']) {
    test(`QA262 ${surface} preserves import path ${requested} and HTTP failure reason`, async () => {
      runtime.setLocale('en', false)
      const error = Object.assign(new Error('Import request failed (404).'), { code: 'UNCHANGED_UNIT' })
      const result = await diagnoseUnit(surface, requested, error)
      assert.equal(result.error, `Unable to import source: "${requested}": Import request failed (404).`)
      assert.equal(result.content, undefined); assert.equal(result.callbacks, 1)
      assert.equal(error.message, 'Import request failed (404).'); assert.equal(error.code, 'UNCHANGED_UNIT')
    })
  }
  for (const [locale, prefix] of [['en', 'Unable to import source'], ['zh-CN', '无法导入源文件'], ['zh-TW', '無法匯入原始檔']]) {
    test(`QA262 ${surface} ${locale} keeps translated context separate from upstream text`, async () => {
      runtime.setLocale(locale, false)
      const result = await diagnoseUnit(surface, './UiMissing.sol', new Error('Cancel'))
      assert.equal(result.error, `${surface === 'unit panel' ? prefix : 'Unable to import source'}: "./UiMissing.sol": Cancel`)
      const owned = await diagnoseUnit(surface, './Review.sol', uiError('The workspace changed before the imported dependency could be read.'))
      const reason = surface === 'unit panel' ? runtime.t('The workspace changed before the imported dependency could be read.') : 'The workspace changed before the imported dependency could be read.'
      assert.ok(owned.error.endsWith(reason))
    })
  }
  test(`QA262 ${surface} URL context redacts secrets but local question marks remain literal`, async () => {
    runtime.setLocale('en', false)
    const remote = await diagnoseUnit(surface, 'https://user:secret@github.com/qa/test/Dep.sol?token=synthetic#private', new Error('network failure'))
    assert.equal(remote.error, 'Unable to import source: "https://github.com/qa/test/Dep.sol": network failure')
    const local = await diagnoseUnit(surface, 'contracts/Question?.sol', new Error('literal path'))
    assert.equal(local.error, 'Unable to import source: "contracts/Question?.sol": literal path')
  })
  test(`QA262 ${surface} non-Error rejection stays a failure with path and reason`, async () => {
    runtime.setLocale('en', false)
    const result = await diagnoseUnit(surface, './StringReason.sol', 'synthetic string failure')
    assert.equal(result.error, 'Unable to import source: "./StringReason.sol": synthetic string failure')
    assert.equal(result.content, undefined); assert.equal(result.callbacks, 1)
  })
  test(`QA262 ${surface} successful import content is unchanged`, async () => {
    const content = '// 界é\npragma solidity ^0.8.0; contract UnitDep {}'
    const result = await diagnoseUnit(surface, './UnitDep.sol', undefined, content)
    assert.equal(result.error, surface === 'unit panel' ? null : undefined); assert.equal(result.content, content); assert.equal(result.callbacks, 1)
  })
}

for (const requested of ['./worker-helper.sol', './Missing.sol']) {
  test(`QA262 AI unit import filename ${requested} cannot trigger a compiler-worker fallback`, async () => {
    runtime.setLocale('en', false)
    const actual = unitClass.members.find(node => node.name?.getText(unitParsed) === 'aiRunTests').getText(unitParsed)
    const fn = vm.runInNewContext('({' + actual + '})', { AI_TEST_RUN_TIMEOUT_MS: 90000, AI_TEST_FILE_TIMEOUT_MS: 60000 }, { filename: unitFile, importModuleDynamically: vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER }).aiRunTests
    let requests = 0
    const target = {
      testTabLogic: {},
      defaultPath: 'tests',
      fileManager: { exists: async () => true, isDirectory: async () => false },
      testFromPath: async () => { requests++; const result = await diagnoseUnit('unit API', requested, new Error('Import request failed (404).')); if (result.error) throw result.error; return {} }
    }
    const result = await fn.call(target, { path: 'tests/Case_test.sol' })
    assert.equal(requests, 1, 'an import-path word is not a worker bootstrap failure')
    assert.equal(result.ok, false); assert.equal(result.compileErrors.length, 1)
  })
}
test('QA262 AI genuine worker-bootstrap failure retains one inline retry', async () => {
  const actual = unitClass.members.find(node => node.name?.getText(unitParsed) === 'aiRunTests').getText(unitParsed)
  const fn = vm.runInNewContext('({' + actual + '})', { AI_TEST_RUN_TIMEOUT_MS: 90000, AI_TEST_FILE_TIMEOUT_MS: 60000 }, { filename: unitFile, importModuleDynamically: vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER }).aiRunTests
  const calls = []
  const target = {
    testTabLogic: {},
    defaultPath: 'tests',
    fileManager: { exists: async () => true, isDirectory: async () => false },
    testFromPath: async (_file, options) => { calls.push(options); if (calls.length === 1) throw new Error('Worker bootstrap failed'); return { totalPassing: 1, totalFailing: 0, errors: [] } }
  }
  const result = await fn.call(target, { path: 'tests/Case_test.sol' })
  assert.equal(calls.length, 2); assert.equal(calls[1].usingWorker, false); assert.equal(result.ok, true)
})
for (const actualWorkerFailure of [false, true]) {
  test(`QA262 AI result errors distinguish import context from worker bootstrap: ${actualWorkerFailure}`, async () => {
    const actual = unitClass.members.find(node => node.name?.getText(unitParsed) === 'aiRunTests').getText(unitParsed)
    const fn = vm.runInNewContext('({' + actual + '})', { AI_TEST_RUN_TIMEOUT_MS: 90000, AI_TEST_FILE_TIMEOUT_MS: 60000 }, { filename: unitFile, importModuleDynamically: vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER }).aiRunTests
    let calls = 0
    const target = {
      testTabLogic: {},
      defaultPath: 'tests',
      fileManager: { exists: async () => true, isDirectory: async () => false },
      testFromPath: async () => {
        calls++
        if (actualWorkerFailure && calls > 1) return { totalPassing: 1, totalFailing: 0, errors: [] }
        return { totalPassing: 0, totalFailing: 1, errors: [{ message: actualWorkerFailure ? 'WorkerGlobalScope failed' : 'Unable to import source: "./worker-helper.sol": Import request failed (404).' }] }
      }
    }
    const result = await fn.call(target, { path: 'tests/Case_test.sol' })
    assert.equal(calls, actualWorkerFailure ? 2 : 1)
    assert.equal(result.ok, actualWorkerFailure)
  })
}
