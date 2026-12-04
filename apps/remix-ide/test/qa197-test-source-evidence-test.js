/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')
const harnessFile = require.resolve('./qa251-unit-import-recovery-test.js')
const prelude = fs.readFileSync(harnessFile, 'utf8').split('\nfor (const surface')[0]
const harness = new Module(harnessFile, module); harness.filename = harnessFile; harness.paths = Module._nodeModulePaths(path.dirname(harnessFile))
harness._compile(prelude + '\nmodule.exports={runner,filename,cls,parsed,CompilerImports};', harnessFile)
const { runner, filename, cls, parsed, CompilerImports } = harness.exports
const methods = ['testFromPath', 'testFromSource', 'aiRunTests'].map(name => cls.members.find(n => n.name?.getText(parsed) === name).getText(parsed)).join(',\n')
const loaded = new Module(filename, module); loaded.filename = filename; loaded.paths = Module._nodeModulePaths(path.dirname(filename))
loaded._compile(`const AI_TEST_RUN_TIMEOUT_MS=90000,AI_TEST_FILE_TIMEOUT_MS=20000;
const urlFromVersion=()=> 'local-bundled-solc',canUseWorker=()=>false,workerCompilerVersion=x=>x;
const formatCompilerImportError=require('../../../../../libs/remix-ui/solidity-compiler/src/lib/logic/import-diagnostic');
module.exports={${methods}}`, filename)
const evidence = require('../../../libs/remix-code-reader/src/services/aiSourceEvidence.cjs')
const { captureAISourceDisclosure } = require('../../../libs/remix-code-reader/src/services/aiSourceDisclosure.js')
for (const secret of [false, true]) {
  test('QA197 actual unit runner captures root and resolved private import: ' + secret, { timeout: 30000 }, async () => {
    const root = 'browser/tests/Privacy_test.sol'; const dep = 'browser/tests/Needed.sol'
    const source = 'pragma solidity ^0.8.0; import "remix_tests.sol"; import "./Needed.sol"; contract Privacy { function check() public {Assert.equal(Needed.value(),uint(29),"public assertion");}}'
    const dependency = secret ? 'pragma solidity ^0.8.0; library Needed {uint256 constant PRIVATE_KEY="QaUnitImportLeak2026";function value() internal pure returns(uint){return 29;}}' : 'pragma solidity ^0.8.0; library Needed {function value() internal pure returns(uint){return 29;}}'
    const files = new Map([[root, source], [dep, dependency]])
    const provider = { type: 'browser', exists: async p => files.has(p), get: (p, cb) => cb(null, files.get(p)) }
    const imports = new CompilerImports()
    imports.call = async (plugin, name) => { assert.equal(plugin, 'fileManager'); assert.equal(name, 'getProviderOf'); return provider }
    const target = {
      ...loaded.exports,
      testTabLogic: {},
      defaultPath: 'browser/tests',
      loadTestRunner: async () => runner,
      contentImport: imports,
      fileManager: { readFile: async p => files.get(p), exists: async p => files.has(p), isDirectory: async () => false },
      compileTab: { getCurrentCompilerConfig: () => ({ currentVersion: 'builtin', evmVersion: 'istanbul', optimize: false, runs: 200 }) }
    }
    const result = await target.aiRunTests({ path: root })
    const sources = evidence.getSourceEvidence(result)
    assert.ok(sources, 'actual consumed-source evidence is required')
    assert.equal(sources[root].content, source)
    assert.ok(Object.values(sources).some(x => x.content === dependency), 'actual import callback must contribute exact bytes')
    assert.equal(Object.hasOwn(result, 'sources'), false, 'bus result cannot expose a new raw-source field')
    assert.equal(evidence.getSourceEvidence(JSON.parse(JSON.stringify(result))), undefined, 'copied/foreign results are not proof')
    const host = { _isMounted: true, props: { plugin: { call: async () => 'owned' } }, _reviewAIFile: () => assert.fail('known literal must not ask for an ambiguity exception') }
    const gate = await captureAISourceDisclosure(host, root)
    gate.capture(sources)
    if (secret) { assert.equal(result.ok, false); await assert.rejects(gate.verify(), /Credential and wallet/) } else { assert.equal(result.ok, true); assert.equal(result.totalPassing, 1); await gate.verify() }
  })
}

test('QA197 source evidence rejects unconsumed inputs and a mutated or foreign report', () => {
  const file = require.resolve('../../../libs/remix-code-reader/src/services/aiSourceEvidence.cjs')
  const actual = new Module(file, module); actual.filename = file; actual.paths = Module._nodeModulePaths(path.dirname(file)); actual._compile(fs.readFileSync(file, 'utf8'), file)
  const evidence = actual.exports
  const empty = evidence.createSourceEvidence(); const failure = empty.finish({ ok: false, compileErrors: [{ message: 'UNVERIFIED_PRIVATE_DIAGNOSTIC' }] })
  assert.equal(evidence.getSourceEvidence(failure), null)
  const owned = evidence.createSourceEvidence(); owned.capture('Public.sol', 'contract Public {}'); const result = owned.finish({ ok: true, totalPassing: 1 })
  assert.ok(evidence.getSourceEvidence(result)); result.compileErrors = [{ message: 'LATE_PRIVATE_DIAGNOSTIC' }]
  assert.equal(evidence.getSourceEvidence(result), undefined)
  const changed = evidence.createSourceEvidence(); changed.capture('Public.sol', 'old bytes'); changed.capture('Public.sol', 'new bytes')
  assert.equal(evidence.getSourceEvidence(changed.finish({ ok: true })), null)
  const incomplete = evidence.createSourceEvidence(); incomplete.capture('Public.sol', 'verified bytes'); incomplete.capture('Missing.sol')
  assert.equal(evidence.getSourceEvidence(incomplete.finish({ ok: false })), null)
})

for (const phase of ['root', 'import', 'loader']) {
  test('QA197 failed source acquisition invalidates an otherwise public diagnostic proof: ' + phase, async () => {
    const proof = evidence.createSourceEvidence(); proof.capture('Previous.sol', 'contract Previous {}')
    const marker = 'UNCONSUMED_PRIVATE_RESPONSE'
    const target = {
      ...loaded.exports,
      fileManager: { readFile: async () => { throw Error(marker) } },
      loadTestRunner: async () => {
        if (phase === 'loader') throw Error(marker)
        return { runTestSources: (sources, config, a, b, callback, imports) => imports('Missing.sol', error => callback(Error(error))) }
      },
      compileTab: { getCurrentCompilerConfig: () => ({ currentVersion: 'builtin', evmVersion: 'istanbul', optimize: false, runs: 200 }) },
      contentImport: { resolveAndSave: async () => { throw Error(marker) } }
    }
    if (phase === 'root') await assert.rejects(target.testFromPath('Second_test.sol', { captureSource: proof.capture }), /UNCONSUMED_PRIVATE_RESPONSE/)
    else await assert.rejects(target.testFromSource('contract Public {}', 'Second_test.sol', { captureSource: proof.capture }), /UNCONSUMED_PRIVATE_RESPONSE/)
    assert.equal(evidence.getSourceEvidence(proof.finish({ ok: false, message: marker })), null)
  })
}

test('QA197 Nov04 ordinary missing import keeps verifiable public compiler diagnostics', { timeout: 30000 }, async () => {
  const root = 'browser/tests/Missing_test.sol'
  const source = 'pragma solidity ^0.8.0; import "./Missing.sol"; contract MissingTest {}'
  const files = new Map([[root, source]])
  const provider = { type: 'browser', exists: async p => files.has(p), get: (p, cb) => cb(null, files.get(p)) }
  const imports = new CompilerImports(); imports.call = async () => provider
  const target = {
    ...loaded.exports,
    testTabLogic: {},
    defaultPath: root,
    loadTestRunner: async () => runner,
    contentImport: imports,
    fileManager: { exists: async p => files.has(p), isDirectory: async () => false, readFile: async p => files.get(p) },
    compileTab: { getCurrentCompilerConfig: () => ({ currentVersion: 'builtin', evmVersion: 'istanbul', optimize: false, runs: 200 }) }
  }
  const result = await target.aiRunTests({ path: root })
  assert.equal(result.ok, false)
  assert.match(JSON.stringify(result.compileErrors), /Unable to import source.*Missing.sol/)
  const snapshot = evidence.getSourceEvidence(result)
  assert.ok(snapshot, 'an authored missing-source diagnostic must not invalidate consumed public roots')
  assert.equal(snapshot[root].content, source)
  assert.equal(Object.hasOwn(snapshot, 'browser/tests/Missing.sol'), false, 'do not fabricate consumed bytes for an absent file')
})

for (const [label, root, imported, nested] of [
  ['unprefixed', 'pub2/Imp_test.sol', './Nope.sol', false],
  ['nested', 'pub2/Imp_test.sol', './Dep.sol', true],
  ['package', 'pub2/Imp_test.sol', '@qa-missing/pkg/Nope.sol', false],
  ['localhost', 'localhost/pub2/Imp_test.sol', './Nope.sol', false]
]) {
  test('QA197 Nov05 real unit compiler missing import evidence: ' + label, { timeout: 30000 }, async () => {
    const source = `pragma solidity ^0.8.0; import "${imported}"; contract PublicTest {}`
    const files = new Map([[root, source]])
    if (nested) files.set('pub2/Dep.sol', 'pragma solidity ^0.8.0; import "./Nope.sol"; library Dep {}')
    const provider = { type: label === 'localhost' ? 'localhost' : 'browser', isConnected: () => true, exists: async p => files.has(p), get: (p, cb) => cb(null, files.get(p)) }
    const imports = new CompilerImports()
    imports.call = async (_plugin, method) => method === 'getProviderOf' ? provider : method === 'getProviderByName' ? { isConnected: () => false } : false
    imports.urlResolver.resolve = async () => { throw Error('SYNTHETIC_UNRESOLVED_RESPONSE_NOT_FOR_AI') }
    const target = {
      ...loaded.exports,
      testTabLogic: {},
      defaultPath: root,
      loadTestRunner: async () => runner,
      contentImport: imports,
      fileManager: { exists: async p => files.has(p), isDirectory: async () => false, readFile: async p => files.get(p) },
      compileTab: { getCurrentCompilerConfig: () => ({ currentVersion: 'builtin', evmVersion: 'istanbul', optimize: false, runs: 200 }) }
    }
    const result = await target.aiRunTests({ path: root })
    assert.equal(result.ok, false)
    assert.match(JSON.stringify(result.compileErrors), /Unable to import source.*Nope.sol/)
    assert.ok(!JSON.stringify(result).includes('SYNTHETIC_UNRESOLVED_RESPONSE_NOT_FOR_AI'))
    const snapshot = evidence.getSourceEvidence(result)
    assert.ok(snapshot, 'missing input must not invalidate the actual consumed root/import proof')
    assert.equal(snapshot[root].content, source)
    if (nested) assert.equal(snapshot['pub2/Dep.sol'].content, files.get('pub2/Dep.sol'))
  })
}

for (const url of ['https://example.invalid/Nope.sol', 'ipfs://missing/Nope.sol', '//host/Nope.sol']) {
  test('QA197 Nov05 a remote import failure is not local absence proof: ' + url, async () => {
    const proof = evidence.createSourceEvidence()
    const target = {
      ...loaded.exports,
      fileManager: { exists: async () => false },
      loadTestRunner: async () => ({ runTestSources: (sources, config, a, b, callback, imports) => imports(url, error => callback(Error(error))) }),
      compileTab: { getCurrentCompilerConfig: () => ({ currentVersion: 'builtin' }) },
      contentImport: { resolveAndSave: async () => { throw Error('SYNTHETIC_FOREIGN_ERROR') } }
    }
    await assert.rejects(target.testFromSource('contract Public {}', 'Public_test.sol', { captureSource: proof.capture }))
    assert.equal(evidence.getSourceEvidence(proof.finish({ ok: false })), null)
  })
}
