/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')
const filename = require.resolve('./workspace-bundle-integrity-test.js')
const source = fs.readFileSync(filename, 'utf8')
const ast = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true)
const helper = ast.statements.find(n => ts.isFunctionDeclaration(n) && n.name.text === 'fixture')
const harness = new Module(filename, module)
harness.filename = filename; harness.paths = Module._nodeModulePaths(path.dirname(filename))
harness._compile(source.slice(0, source.indexOf('\ntest(')) + '\n' + helper.getText(ast) + '\nmodule.exports = { fixture, loadSource };', filename)
const bundleModule = require('../../../libs/remix-code-reader/src/services/tron-workspace-bundle.js')
function fixture (transport = () => bundleModule) {
  const h = harness.exports.fixture()
  let loads = 0
  const stubs = {
    '@remixproject/engine': { Plugin: class {} },
    '../../../../../libs/remix-ui/i18n/react': {},
    'antd/lib/notification': {},
    '../../global/registry': {},
    '../ui/modal-dialog-custom': {},
    '../../lib/helper.js': {}
  }
  Object.defineProperty(stubs, '../../../../../libs/remix-code-reader/src/services/tron-workspace-bundle.js', { get () { loads++; return transport() } })
  const FileManager = harness.exports.loadSource('app/files/fileManager.js', stubs)
  Object.setPrototypeOf(h.manager, FileManager.prototype)
  h.manager._getWorkspaceOperationJournal = () => null
  return { ...h, loads: () => loads }
}
const tick = () => new Promise(resolve => setImmediate(resolve))

test('QA197220 lazy privacy: file manager startup defers bundle validation until preview and import', async () => {
  const h = fixture()
  assert.equal(h.loads(), 0)
  const p = await h.manager.previewWorkspaceBundle(h.bundle)
  assert.equal(p.ok, true); assert.equal(h.loads(), 1); assert.equal(h.checkpoint(), 0)
  const imported = await h.manager.importWorkspaceBundle(h.bundle, { previewId: p.previewId, conflict: 'replace' })
  assert.equal(imported.ok, true); assert.equal(h.read('A.sol'), 'imported A'); assert.equal(h.read('B.sol'), 'imported B')
})

test('QA197220 lazy privacy: failed validation import cannot write and explicit retry works', async () => {
  let fail = true
  const h = fixture(() => { if (fail) throw new Error('synthetic validation chunk unavailable'); return bundleModule })
  assert.equal(h.loads(), 0)
  await assert.rejects(h.manager.previewWorkspaceBundle(h.bundle), /Workspace hand-off tools could not be loaded/)
  assert.equal(h.checkpoint(), 0); assert.equal(h.manager._workspaceBundlePreviews?.size || 0, 0)
  fail = false
  const preview = await h.manager.previewWorkspaceBundle(h.bundle)
  assert.equal(preview.ok, true)
  fail = true
  await assert.rejects(h.manager.importWorkspaceBundle(h.bundle, { previewId: preview.previewId, conflict: 'replace' }), /Workspace hand-off tools could not be loaded/)
  assert.equal(h.checkpoint(), 0); assert.equal(h.read('A.sol'), 'original A')
  fail = false
  const result = await h.manager.importWorkspaceBundle(h.bundle, { previewId: preview.previewId, conflict: 'replace' })
  assert.equal(result.ok, true); assert.equal(h.read('A.sol'), 'imported A')
})

for (const phase of ['preview', 'import']) {
  test('QA197220 lazy privacy: ' + phase + ' rejects workspace change during load before any destination access', async () => {
    let finish; let pause = false
    const h = fixture(() => pause ? new Promise(resolve => { finish = resolve }) : bundleModule)
    assert.equal(h.loads(), 0)
    const prior = phase === 'import' ? await h.manager.previewWorkspaceBundle(h.bundle) : null
    pause = true
    const operation = phase === 'import' ? h.manager.importWorkspaceBundle(h.bundle, { previewId: prior.previewId, conflict: 'replace' }) : h.manager.previewWorkspaceBundle(h.bundle)
    const rejected = assert.rejects(operation, /workspace|preview/i)
    await tick(); assert.equal(typeof finish, 'function')
    let reads = 0
    h.manager._workspaceBundleFileState = () => { reads++; throw new Error('must not read the new workspace') }
    h.provider.setWorkspace('other-workspace')
    finish(bundleModule); await rejected
    assert.equal(reads, 0); assert.equal(h.checkpoint(), 0)
    assert.equal(h.read('A.sol'), 'original A')
  })
}

test('QA197220 lazy privacy: actual AI search fails closed on unavailable privacy module and retries without exposing private files', async () => {
  const file = path.resolve(__dirname, '../src/app/panels/file-panel.js')
  const ast = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
  let method
  function visit (node) {
    if (ts.isMethodDeclaration(node) && node.name.getText(ast) === 'aiSearchWorkspace') method = node.getText(ast)
    ts.forEachChild(node, visit)
  }
  visit(ast); assert.ok(method)
  const privacy = require('../../../libs/remix-code-reader/src/services/aiFilePrivacy.js')
  const files = [{ path: 'public.js', content: 'const result = 1' }, { path: 'private.js', content: 'const password="qa-synthetic-secret"' }]
  let fail = true; let searches = 0; let loads = 0
  const imports = () => { loads++; if (fail) throw new Error('synthetic privacy chunk unavailable'); return searchModule.exports }
  const bindings = {
    isPrivateAIFile: privacy.isPrivateAIFile,
    requireUserPermission: async () => {},
    collectSearchableFiles: async () => ({ files, skippedFiles: 0, warnings: [], truncated: false }),
    runWorkspaceSearch: async files => { searches++; return { searchResult: { files } } },
    SEARCH_LIMITS: {},
    SEARCH_EXCLUDE: ''
  }
  const helperFile = path.resolve(__dirname, '../src/app/search/ai-workspace-search.js')
  const searchModule = { exports: {} }
  const helperRequire = name => name.includes('aiFilePrivacy') ? privacy : name === './workspace-search' ? { collectSearchableFiles: bindings.collectSearchableFiles, DEFAULT_LIMITS: bindings.SEARCH_LIMITS, DEFAULT_EXCLUDE_PATTERN: bindings.SEARCH_EXCLUDE } : name === './workspace-search-runner' ? { runWorkspaceSearch: bindings.runWorkspaceSearch } : require(name)
  // Actual moved production body, with transport/search boundaries substituted.
  // eslint-disable-next-line no-new-func
  new Function('exports', 'require', ts.transpileModule(fs.readFileSync(helperFile, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText)(searchModule.exports, helperRequire)
  const compiled = ts.transpileModule('module.exports = ({' + method + '}).aiSearchWorkspace', { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText
  const loaded = { exports: {} }
  // The production method is executed; only import transport and search I/O are synthetic.
  // eslint-disable-next-line no-new-func
  new Function('module', 'require', ...Object.keys(bindings), compiled)(loaded, imports, ...Object.values(bindings))
  const instance = { _deps: { fileManager: {} } }
  assert.equal(loads, 0)
  await assert.rejects(loaded.exports.call(instance, { query: 'const' }), /synthetic privacy chunk unavailable/)
  assert.equal(searches, 0)
  fail = false
  const result = await loaded.exports.call(instance, { query: 'const' })
  assert.deepEqual(result.files, [files[0]]); assert.equal(searches, 1); assert.equal(loads, 2)
})
