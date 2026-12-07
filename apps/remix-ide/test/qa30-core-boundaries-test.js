'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')
require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'CommonJS', target: 'ES2020', esModuleInterop: true } })
const { Compiler } = require('../../../libs/remix-solidity/src/compiler/compiler.ts')
const { diagnosticPosition, diagnosticEditorColumn } = require('../../../libs/remix-ui/renderer/src/lib/diagnostic-position.ts')

test('diagnostic positions retain full columns, legacy/URL paths and missing locations', () => {
  for (const column of [1, 9, 10, 25, 106]) {
    assert.deepEqual(diagnosticPosition(` File.sol:12:${column}:\n`), { errFile: 'File.sol', errLine: 11, errCol: column })
  }
  assert.deepEqual(diagnosticPosition('https://example.test/File.sol:3:25: Error'), { errFile: 'https://example.test/File.sol', errLine: 2, errCol: 25 })
  assert.deepEqual(diagnosticPosition('File.sol:3: Warning'), { errFile: 'File.sol', errLine: 2, errCol: -1 })
  assert.equal(diagnosticPosition('Warning: no location').errLine, -1)
  assert.equal(diagnosticPosition('Warning without a location').errCol, -1)
})

test('Solidity UTF-8 columns map to zero-based Ace annotation and one-based navigation columns', () => {
  for (const prefix of ['', '/*ASCII*/ ', '/*中文🌐*/ ', '\t/*é*/ ']) {
    const source = 'first\r\n' + prefix + 'missing;'
    const byteColumn = Buffer.byteLength(prefix) + 1
    assert.equal(diagnosticEditorColumn(source, 1, byteColumn), prefix.length + 1)
    assert.equal(diagnosticEditorColumn(source, 1, byteColumn) - 1, prefix.length)
  }
  assert.equal(diagnosticEditorColumn(undefined, 1, 25), 25)
  assert.equal(diagnosticEditorColumn('x', -1, -1), -1)
})

test('invalidating workspace jobs suppresses stale success/failure without unloading the compiler', () => {
  const compiler = new Compiler()
  const worker = { terminate () { throw new Error('Must retain the loaded worker') } }
  const jobs = []
  const compileJSON = request => jobs.push(request)
  compiler.state.worker = worker
  compiler.state.currentVersion = '0.8.20'
  compiler.state.compileJSON = compileJSON
  let completions = 0
  compiler.event.register('compilationFinished', () => { completions++ })
  compiler.compile({ 'A.sol': { content: 'contract A {}' } }, 'A.sol')
  compiler.invalidateCompilation()
  compiler.onCompilationFinished({ contracts: {} }, [], jobs[0])
  compiler.onCompilationFinished({ error: { severity: 'error', formattedMessage: 'old error' } }, [], jobs[0])
  assert.equal(completions, 0)
  assert.equal(compiler.state.lastCompilationResult.data, null)
  assert.equal(compiler.state.worker, worker)
  assert.equal(compiler.state.currentVersion, '0.8.20')
  assert.equal(compiler.state.compileJSON, compileJSON)
  compiler.compile({ 'B.sol': { content: 'contract B {}' } }, 'B.sol')
  compiler.onCompilationFinished({ contracts: {} }, [], jobs[1])
  assert.equal(completions, 1)
  assert.equal(compiler.state.lastCompilationResult.source.target, 'B.sol')
})

test('workspace invalidation also drops a request queued during compiler loading', () => {
  const compiler = new Compiler()
  compiler.compilerLoadState = 'loading'
  compiler.compile({ 'A.sol': { content: 'contract A {}' } }, 'A.sol')
  assert.ok(compiler.pendingCompilation)
  compiler.invalidateCompilation()
  assert.equal(compiler.pendingCompilation, null)
  assert.equal(compiler.compilerLoadState, 'loading')
})

function loadLogic () {
  const filename = path.resolve(__dirname, '../../../libs/remix-ui/solidity-compiler/src/lib/logic/compileTabLogic.ts')
  const loaded = new Module(filename, module)
  loaded.filename = filename; loaded.paths = Module._nodeModulePaths(path.dirname(filename))
  const original = loaded.require.bind(loaded)
  loaded.require = name => name === '@remix-project/remix-solidity' ? { Compiler, parseRemappings: value => value.split('\n') } : original(name)
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { fileName: filename, compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText, filename)
  return loaded.exports.CompileTab
}
const Logic = loadLogic()
for (const boundary of ['mappings', 'file-read', 'animation-delay', 'normal-file-switch']) {
  test(`compile preparation retains workspace identity across ${boundary}`, async () => {
    let release
    let currentFile = 'A.sol'
    const provider = { get: (_path, done) => boundary === 'file-read' ? (release = () => done(null, 'contract A {}')) : done(null, 'contract A {}') }
    const manager = {
      fileProviderOf: () => provider,
      exists: () => boundary === 'mappings' ? new Promise(resolve => { release = () => resolve(true) }) : Promise.resolve(false),
      readFile: async () => 'old/=wrong-workspace/'
    }
    const logic = new Logic({}, manager, {}, { get: () => currentFile }, {}, {})
    const jobs = []
    logic.compiler.state.currentVersion = '0.8.20'
    logic.compiler.state.compileJSON = request => jobs.push(request)
    const pending = logic.compileFile('A.sol')
    await new Promise(resolve => setImmediate(resolve))
    if (boundary === 'normal-file-switch') currentFile = 'B.sol'
    else logic.invalidateCompilation()
    if (release) release()
    assert.equal(await pending, boundary === 'normal-file-switch')
    assert.equal(jobs.length, boundary === 'normal-file-switch' ? 1 : 0)
    if (boundary === 'mappings') assert.deepEqual(logic.compiler.state.remappings, [], 'stale mappings do not alter the new workspace compiler')
  })
}

function deleteAction (manager, notes) {
  const filename = path.resolve(__dirname, '../../../libs/remix-ui/file-explorer/src/lib/file-explorer.tsx')
  const source = ts.createSourceFile(filename, fs.readFileSync(filename, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  let action
  const visit = node => { if (ts.isVariableDeclaration(node) && node.name.getText(source) === 'deletePath') action = node.initializer.getText(source); ts.forEachChild(node, visit) }
  visit(source)
  assert.ok(action)
  let approved
  const context = { workspace: 'owned' }
  const code = ts.transpileModule('const action = ' + action + '; action', { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText
  const run = require('node:vm').runInNewContext(code, {
    fileSystem: { provider: { provider: { isReadOnly: () => false, captureMutationContext: () => context } } },
    state: { fileManager: manager }, name: 'owned', deleteMessage: paths => paths.join(', '),
    modal: (_title, _message, _ok, callback) => { approved = callback }, toast: message => notes.push(message)
  })
  return { run, approve: () => approved(), context }
}
for (const result of ['false', 'throw-after-mutation', 'success']) test(`Delete handles ${result} and retains the initiating context`, async () => {
  const notes = []; const calls = []; let stats = 0
  const manager = {
    isDirectory: async () => { if (++stats > 1) throw new Error('Already removed'); return true },
    remove: async (...args) => { calls.push(args); if (result === 'throw-after-mutation') throw new Error('native commit failed'); return result !== 'false' }
  }
  const action = deleteAction(manager, notes)
  await action.run('docs')
  assert.equal(calls.length, 0, 'nothing is removed before public confirmation')
  await action.approve()
  assert.equal(calls[0][0], 'docs')
  assert.equal(calls[0][1], action.context)
  assert.equal(stats, 1, 'failure reporting never stats an optimistically removed path')
  assert.deepEqual(notes, result === 'success' ? [] : ['Failed to remove folder docs.'])
})
