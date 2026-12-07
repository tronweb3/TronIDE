/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')
const native = path.join(__dirname, 'frontend-incremental-fixes-test.js')
const source = fs.readFileSync(native, 'utf8')
const harness = new Module(native, module)
harness.filename = native; harness.paths = Module._nodeModulePaths(path.dirname(native))
harness._compile(source.slice(0, source.indexOf('\ntest(')) + '\nmodule.exports = {FileManager,WorkspaceFileProvider,loadSource};', native)
const { FileManager, WorkspaceFileProvider, loadSource } = harness.exports
const protocol = require('../../../libs/remix-code-reader/src/services/aiTaskProtocol')
const { createDappWriteScope, getDappWriteGuard } = require('../../../libs/remix-code-reader/src/services/aiDappWriteCancellation')
const { writeFiles } = require('../src/app/udapp/dapp-project-files')
const { canonicalizeAIToolExecutionResult } = require('../../../libs/remix-code-reader/src/services/aiToolExecutionResult')
const { buildDappProject } = require('../../../libs/remix-code-reader/src/services/tron-dapp-workbench')
const { installPermissionCallerProfileResolver } = require('../src/app/ui/permission-security')
const flush = () => new Promise(resolve => setImmediate(resolve))
const runTabSource = fs.readFileSync(path.resolve(__dirname, '../src/app/udapp/run-tab.js'), 'utf8')
const stubs = Object.fromEntries([...runTabSource.matchAll(/(?:from\s+|require\()['"]([^'"]+)['"]/g)].map(match => [match[1], {}]))
Object.assign(stubs, { '@remixproject/engine-web': { ViewPlugin: class {} }, '@remix-project/remix-lib': { execution: {}, util: {} }, '../ui/permission-security': require('../src/app/ui/permission-security') })
const { RunTab } = loadSource('app/udapp/run-tab.js', stubs)

// Execute the actual Chat producer branch and actual FileManager/provider
// consumers. Only the browser filesystem/permission transport are adapters.
const chatFile = path.resolve(__dirname, '../../../libs/remix-code-reader/src/components/Chat/index.js')
const chat = fs.readFileSync(chatFile, 'utf8')
const start = chat.indexOf("    if (name === 'preview_dapp_project' || name === 'generate_dapp_project') {")
const end = chat.indexOf("    if (name === 'inspect_dapp_project'", start)
const loaded = new Module(chatFile, module)
loaded.filename = chatFile; loaded.paths = Module._nodeModulePaths(path.dirname(chatFile))
loaded._compile(ts.transpileModule('module.exports = async function (name, input, createToolErrorResult, AI_TOOL_ERROR_CODE, uiMessage, joinUiMessages) { const { plugin } = this.props;\n' + chat.slice(start, end) + '\n}', { fileName: chatFile, compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText, chatFile)
const execute = loaded.exports

function fixture (initial = { 'note.txt': 'BASELINE' }, current = 'note.txt') {
  const prefix = '.workspaces/qa/'
  const files = new Map(Object.entries(initial).map(([key, value]) => [prefix + key, value]))
  const dirs = new Set(['', '.workspaces', '.workspaces/qa'])
  for (const key of files.keys()) for (let at = key.indexOf('/'); at !== -1; at = key.indexOf('/', at + 1)) dirs.add(key.slice(0, at))
  const normalize = key => key.replace(/^\/+|\/+$/g, '')
  let active = current; let buffer = initial[current]; let checkpoint = 0
  let onWrite = () => {}; let onDurable = () => Promise.resolve(); let onRead = null
  const writes = []; const events = []
  window.remixFileSystem = {
    existsSync: key => files.has(normalize(key)) || dirs.has(normalize(key)),
    statSync: key => ({ isFile: () => files.has(normalize(key)), isDirectory: () => dirs.has(normalize(key)) }),
    readFileSync: key => files.get(normalize(key)),
    readFile: (key, encoding, callback) => onRead ? onRead(key, callback) : callback(null, files.get(normalize(key))),
    writeFileSync: (key, value) => { key = normalize(key); onWrite(key, value); files.set(key, value); writes.push(key); checkpoint++ },
    mkdirSync: key => { dirs.add(normalize(key)); checkpoint++ },
    unlinkSync: key => { files.delete(normalize(key)); checkpoint++ },
    rmdirSync: key => { dirs.delete(normalize(key)); checkpoint++ },
    readdirSync: key => [...new Set([...files.keys(), ...dirs])].filter(k => k.startsWith(normalize(key) + '/') && !k.slice(normalize(key).length + 1).includes('/')).map(k => k.slice(normalize(key).length + 1))
  }
  window.tronideWorkspaceStorage = { mode: 'indexeddb-mirror', preparePath: async () => {}, assertWorkspaceReady () {}, assertWritable () {}, checkpoint: () => checkpoint, whenDurable: n => onDurable(n) }
  const provider = new WorkspaceFileProvider(); provider.setWorkspace('qa')
  const manager = Object.create(FileManager.prototype)
  manager.mode = 'browser'; manager._workspaceMutationOwner = null; manager._workspaceMutationSequence = 0; manager._fileReadEpoch = 0
  manager._deps = { workspaceExplorer: provider, config: { get: () => active } }
  manager.openedFiles = current ? { [current]: current } : {}
  manager.limitPluginScope = p => p; manager.fileProviderOf = () => provider; manager.emit = (...args) => events.push(args)
  manager.editor = { current: () => active, currentContent: () => buffer, get: p => p === active ? buffer : undefined, setText: value => { buffer = value } }
  manager.open = async () => {}
  manager._collectWorkspaceBundleFiles = async () => ({ paths: [...files.keys()].map(key => key.slice(prefix.length)), files: {}, skipped: [] })
  // Bundled AI calls are already trusted. Switching to existing bundle APIs
  // must not introduce another user permission dialog or weaken external ACLs.
  manager.askUserPermission = async () => assert.fail('bundled AI must not require an extra permission step')
  installPermissionCallerProfileResolver(manager, name => ({ name }))
  return {
    manager,
    provider,
    files,
    writes,
    events,
    read: p => files.get(prefix + p),
    buffer: () => buffer,
    edit: (value, save = false) => { buffer = value; if (save) files.set(prefix + active, value) },
    select: p => { active = p; buffer = files.get(prefix + p); manager.openedFiles[p] = p },
    writeHook: hook => { onWrite = hook },
    durableHook: hook => { onDurable = hook },
    readHook: hook => { onRead = hook }
  }
}

function holdFirstDurable (h) {
  let release; let reached
  const entered = new Promise(resolve => { reached = resolve })
  let count = 0
  h.durableHook(() => ++count === 1 ? new Promise(resolve => { release = resolve; reached() }) : Promise.resolve())
  return { entered, release: () => release() }
}

test('generic write keeps normal editor sync and preserves later typing across durable ACK', async () => {
  for (const laterEdit of [false, true]) {
    const h = fixture(); const gate = holdFirstDurable(h)
    const operation = h.manager.writeFile('note.txt', 'APPROVED')
    await gate.entered
    assert.equal(h.read('note.txt'), 'APPROVED')
    if (laterEdit) h.edit('NEW HUMAN INPUT')
    gate.release(); await operation; await flush()
    assert.equal(h.buffer(), laterEdit ? 'NEW HUMAN INPUT' : 'APPROVED')
    assert.ok(h.events.some(([name]) => name === 'fileSaved'))
  }
})

test('generic writes do not sync stale workspace epochs or failed storage writes', async () => {
  for (const mode of ['workspace', 'epoch', 'failure']) {
    const h = fixture(); const gate = holdFirstDurable(h)
    const operation = h.manager.writeFile('note.txt', 'APPROVED')
    await gate.entered
    if (mode === 'workspace') h.provider.setWorkspace('other')
    if (mode === 'epoch') h.manager._fileReadEpoch++
    if (mode === 'failure') h.edit('NEW HUMAN INPUT')
    gate.release(); await operation; await flush()
    assert.equal(h.buffer(), mode === 'failure' ? 'NEW HUMAN INPUT' : 'BASELINE')
  }
  const h = fixture()
  h.durableHook(() => Promise.reject(new Error('durability unavailable')))
  await assert.rejects(h.manager.writeFile('note.txt', 'APPROVED'), /durability unavailable/)
  assert.equal(h.buffer(), 'BASELINE')
  assert.ok(!h.events.some(([name]) => name === 'fileSaved'))
})

test('editor refresh also preserves input typed while the follow-up read is pending', async () => {
  const h = fixture(); let finish
  h.readHook((_key, callback) => { finish = callback })
  const refresh = h.manager._syncEditor('note.txt')
  await flush()
  assert.equal(typeof finish, 'function', 'the follow-up read has started after path preparation')
  h.edit('NEW DURING READ')
  finish(null, 'DISK')
  assert.equal(await refresh, false)
  assert.equal(h.buffer(), 'NEW DURING READ')
})

const input = { address: 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb', network: 'nile', contract_name: 'Storage', dir: 'qa-dapp', abi: [{ type: 'function', name: 'value', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256', name: '' }] }] }
const project = buildDappProject({ ...input, contractName: input.contract_name })
function dappFixture (dir = 'qa-dapp') {
  const h = fixture(Object.fromEntries(Object.keys(project.files).map(name => [dir + '/' + name, 'ORIGINAL ' + name])), dir + '/styles.css')
  h.manager.currentRequest = { from: 'aiPanel' }
  h.host = Object.create(RunTab.prototype)
  h.host.fileManager = h.manager; h.host.currentRequest = { from: 'aiPanel' }
  h.host.askUserPermission = async () => assert.fail('native DApp generation must retain its single AI confirmation')
  installPermissionCallerProfileResolver(h.host, name => ({ name }))
  h.controller = new AbortController()
  h.scope = createDappWriteScope(h.controller.signal)
  h.nativeWrite = value => h.host.aiWriteDappProject({ ...value, cancellationId: h.scope.id })
  h.confirmations = 0; h.undo = []
  h.chat = {
    _activeAiToolContext: { dappCancellationId: h.scope.id },
    props: {
      plugin: {
        call: async (name, method, ...args) => {
          if (name === 'udapp' && method === 'aiBuildDappProject') return { ok: true, project }
          if (name === 'udapp' && method === 'aiWriteDappProject') return h.host.aiWriteDappProject(...args)
          assert.equal(name, 'fileManager')
          assert.ok(h.manager[method], method)
          return h.manager[method](...args)
        }
      }
    },
    _revealPlugin: async () => {},
    _safeWorkspaceDir: p => p,
    _captureFileMutationContext: async () => h.manager.captureWorkspaceMutationContext('/'),
    _fileMutationScopeError: async (_plugin, expected) => JSON.stringify(h.provider.captureMutationContext()) === JSON.stringify(expected) ? '' : 'Workspace changed',
    _wsName: async () => h.provider.getWorkspace(),
    _workspaceScopeError: async expected => expected === h.provider.getWorkspace() ? '' : 'Workspace changed',
    _confirmToolAction: async () => { h.confirmations++; return true },
    _pushUndo: entry => { h.undo.push(entry) }
  }
  h.run = async () => {
    try {
      return canonicalizeAIToolExecutionResult('generate_dapp_project', await execute.call(h.chat, 'generate_dapp_project', { ...input, dir }, protocol.createToolErrorResult, protocol.AI_TOOL_ERROR_CODE, text => text, (items, separator) => items.join(separator)))
    } finally { h.scope.dispose() }
  }
  return h
}

test('DApp generation preserves one approval, six files, Unicode directories and the original dirty Undo bytes', async () => {
  const dir = '示例 app/deep'
  const h = dappFixture(dir); h.edit('UNSAVED CSS')
  const result = await h.run()
  assert.equal(result.ok, true)
  assert.equal(h.confirmations, 1)
  assert.equal(result.data.files.length, 6)
  for (const [name, value] of Object.entries(project.files)) assert.equal(h.read(dir + '/' + name), value)
  assert.equal(h.undo.length, 1)
  assert.equal(h.undo[0].prev.find(item => item.path.endsWith('/styles.css')).content, 'UNSAVED CSS')
})

test('DApp rejection and a changed confirmation baseline do not write files', async () => {
  for (const mode of ['reject', 'edit']) {
    const h = dappFixture()
    h.chat._confirmToolAction = async () => { if (mode === 'edit') h.edit('CHANGED DURING APPROVAL'); return mode !== 'reject' }
    const result = await h.run()
    assert.equal(result.ok, false)
    assert.equal(h.writes.length, 0)
    assert.equal(h.undo.length, 0)
  }
})

test('DApp rollback preserves a later saved edit in an untouched file and records only owned paths', async () => {
  const h = dappFixture(); let failed = false
  h.writeHook(key => {
    if (!failed && key.endsWith('/index.html')) { failed = true; h.edit('LATER SAVED STYLES', true); throw new Error('one-file write failure') }
  })
  const result = await h.run()
  assert.equal(result.ok, false)
  assert.equal(h.read('qa-dapp/styles.css'), 'LATER SAVED STYLES')
  assert.equal(h.buffer(), 'LATER SAVED STYLES')
  assert.ok(!result.data.affected.includes('qa-dapp/styles.css'))
  assert.deepEqual(result.data.remaining, [])
  assert.deepEqual(result.data.rollbackErrors, [])
  assert.ok(!h.writes.some(key => key.endsWith('/styles.css')))
  assert.equal(h.undo.length, 0)
})

test('DApp rollback preserves a newer writer in an accepted file and reports partial recovery honestly', async () => {
  for (const saved of [false, true]) {
    const h = dappFixture(); h.select('qa-dapp/dapp-manifest.json'); let failed = false
    h.writeHook(key => {
      if (!failed && key.endsWith('/index.html')) { failed = true; h.edit('LATER README', saved); throw new Error('one-file write failure') }
    })
    const result = await h.run()
    assert.equal(result.ok, false)
    assert.equal(result.code, 'STATE_CHANGED')
    assert.equal(h.buffer(), 'LATER README')
    assert.equal(h.read('qa-dapp/dapp-manifest.json'), saved ? 'LATER README' : project.files['dapp-manifest.json'])
    assert.deepEqual(result.data.remaining, ['qa-dapp/dapp-manifest.json'])
    assert.deepEqual(result.data.rollbackErrors, ['qa-dapp/dapp-manifest.json'])
    assert.ok(!result.data.rolledBack.includes('qa-dapp/dapp-manifest.json'))
    assert.match(result.summary, /could not be safely rolled back/)
  }
})

test('DApp writer rejects an in-flight change before the later file boundary, and rolls back accepted durable failures', async () => {
  for (const mode of ['later-file', 'durability-failure']) {
    const h = dappFixture(); let count = 0
    h.durableHook(() => {
      if (++count === 2) {
        if (mode === 'later-file') h.edit('LATER STYLES', true)
        else return Promise.reject(new Error('accepted but durability failed'))
      }
      return Promise.resolve()
    })
    const result = await h.run()
    assert.equal(result.ok, false)
    assert.deepEqual(result.data.remaining, [])
    assert.deepEqual(result.data.rollbackErrors, [])
    assert.equal(h.read('qa-dapp/styles.css'), mode === 'later-file' ? 'LATER STYLES' : 'ORIGINAL styles.css')
    assert.equal(h.read('qa-dapp/README.md'), 'ORIGINAL README.md')
    assert.equal(h.read('qa-dapp/app.js'), 'ORIGINAL app.js')
    if (mode === 'durability-failure') assert.ok(result.data.affected.includes('qa-dapp/index.html'))
  }
})

test('native DApp writer keeps legal artifact/colon directories and a maximum-entry ABI compatible', async () => {
  const abi = Array.from({ length: 256 }, (_, i) => ({ type: 'function', name: 'value' + i, stateMutability: 'view', inputs: [{ name: 'entry', type: 'uint256' }, { name: 'other', type: 'address' }], outputs: [{ name: 'result', type: 'uint256' }] }))
  const large = buildDappProject({ ...input, contractName: 'LargeLegal', abi })
  assert.ok(large.files['app.js'].length > 100000)
  for (const dir of ['artifacts/demo', 'dapp:preview', 'a'.repeat(200)]) {
    const h = dappFixture(dir)
    const prepare = await h.nativeWrite({ phase: 'prepare', dir, files: large.files })
    const applied = await h.nativeWrite({ phase: 'apply', previewId: prepare.previewId })
    assert.equal(applied.ok, true)
    assert.equal(applied.written.length, 6)
    for (const [name, value] of Object.entries(large.files)) assert.equal(h.read(dir + '/' + name), value)
  }
})

test('DApp write previews fail closed for reuse, replacement, expiry, context changes and external callers', async () => {
  for (const mode of ['reuse', 'replacement', 'expiry', 'workspace', 'review', 'external']) {
    const h = dappFixture()
    const prepare = await h.nativeWrite({ phase: 'prepare', dir: 'qa-dapp', files: project.files })
    const apply = () => h.nativeWrite({ phase: 'apply', previewId: prepare.previewId, dir: 'ignored-attack-dir', files: { 'README.md': 'ignored payload' } })
    if (mode === 'reuse') { assert.equal((await apply()).ok, true); h.writes.length = 0 }
    if (mode === 'replacement') await h.nativeWrite({ phase: 'prepare', dir: 'qa-dapp', files: project.files })
    if (mode === 'workspace') h.provider.setWorkspace('other')
    if (mode === 'review') { h.provider.setReviewMode(true); h.provider.setReviewMode(false) }
    if (mode === 'external') { h.host.currentRequest = { from: 'untrusted' }; h.host.askUserPermission = async () => true }
    const now = Date.now
    if (mode === 'expiry') Date.now = () => now() + 120001
    try {
      if (['workspace', 'review'].includes(mode)) assert.equal((await apply()).ok, false)
      else await assert.rejects(apply())
    } finally { Date.now = now }
    assert.equal(h.writes.length, 0, mode)
    assert.equal(h.read('ignored-attack-dir/README.md'), undefined)
  }
})

test('accepted Stop prevents later DApp writes and rollback after the first durable ACK', async () => {
  const h = dappFixture(); const gate = holdFirstDurable(h)
  const operation = h.run()
  await gate.entered
  h.controller.abort()
  // A newer human edit is never rolled back by the stopped operation.
  h.edit('HUMAN AFTER STOP', true)
  gate.release()
  const result = await operation
  assert.equal(result.ok, false)
  assert.equal(h.writes.length, 1)
  assert.equal(h.read('qa-dapp/dapp-manifest.json'), project.files['dapp-manifest.json'])
  assert.equal(h.read('qa-dapp/README.md'), 'ORIGINAL README.md')
  assert.equal(h.read('qa-dapp/styles.css'), 'HUMAN AFTER STOP')
  assert.deepEqual(result.data.affected, ['qa-dapp/dapp-manifest.json'])
  assert.deepEqual(result.data.remaining, ['qa-dapp/dapp-manifest.json'])
  assert.deepEqual(result.data.rolledBack, [])
  assert.equal(h.undo.length, 0)
  assert.match(result.summary, /already started|already accepted/)
  assert.throws(() => getDappWriteGuard(h.scope.id), { code: 'DAPP_WRITE_CANCELLED' })
})

test('DApp Stop during rollback prevents additional recovery writes without hiding accepted paths', async () => {
  const h = dappFixture(); let count = 0
  h.writeHook(key => {
    if (key.endsWith('/app.js')) throw new Error('ordinary write failure')
  })
  h.durableHook(() => {
    if (++count === 3) h.controller.abort() // first rollback write was already accepted
    return Promise.resolve()
  })
  const result = await h.run()
  assert.equal(result.ok, false)
  assert.equal(h.writes.length, 3)
  assert.deepEqual(result.data.rolledBack, ['qa-dapp/index.html'])
  assert.deepEqual(result.data.remaining, ['qa-dapp/dapp-manifest.json'])
  assert.equal(h.read('qa-dapp/dapp-manifest.json'), project.files['dapp-manifest.json'])
  assert.match(result.summary, /already started|already accepted/)
})

test('native DApp scopes fail closed when missing, disposed or different from the prepared operation', async () => {
  for (const mode of ['missing', 'disposed', 'mismatch']) {
    const h = dappFixture()
    const prepared = await h.nativeWrite({ phase: 'prepare', dir: 'qa-dapp', files: project.files })
    const other = createDappWriteScope(new AbortController().signal)
    if (mode === 'disposed') h.scope.dispose()
    const cancellationId = mode === 'missing' ? undefined : mode === 'mismatch' ? other.id : h.scope.id
    await assert.rejects(h.host.aiWriteDappProject({ phase: 'apply', previewId: prepared.previewId, cancellationId }))
    assert.equal(h.writes.length, 0)
    h.scope.dispose(); other.dispose()
  }
  const h = dappFixture()
  await assert.rejects(h.host.aiWriteDappProject({ phase: 'prepare', dir: 'qa-dapp', files: project.files }))
  h.scope.dispose()
})

test('native DApp request identity is captured before permission and import awaits', async () => {
  const h = dappFixture()
  const preparing = h.nativeWrite({ phase: 'prepare', dir: 'qa-dapp', files: project.files })
  h.host.currentRequest = { from: 'aiPanel', id: 'later-request' }
  await assert.rejects(preparing, { code: 'DAPP_WRITE_CANCELLED' })
  assert.equal(h.writes.length, 0)
  h.scope.dispose()
})

test('an obsolete DApp request cannot continue or cancel a newer operation', async () => {
  const h = dappFixture(); const gate = holdFirstDurable(h)
  const prepared = await h.nativeWrite({ phase: 'prepare', dir: 'qa-dapp', files: project.files })
  const applying = h.nativeWrite({ phase: 'apply', previewId: prepared.previewId })
  await gate.entered
  h.host.currentRequest = { from: 'aiPanel', id: 'later-request' }
  const controller = new AbortController(); const next = createDappWriteScope(controller.signal)
  const newer = await h.host.aiWriteDappProject({ phase: 'prepare', dir: 'next-dapp', files: project.files, cancellationId: next.id })
  gate.release()
  const stopped = await applying
  assert.equal(stopped.ok, false)
  assert.deepEqual(stopped.remaining, ['qa-dapp/dapp-manifest.json'])
  assert.equal(h.writes.length, 1)
  h.controller.abort(); h.scope.dispose()
  // A delayed call from the disposed scope cannot consume the newer preview.
  await assert.rejects(h.nativeWrite({ phase: 'apply', previewId: newer.previewId }))
  const applied = await h.host.aiWriteDappProject({ phase: 'apply', previewId: newer.previewId, cancellationId: next.id })
  assert.equal(applied.ok, true)
  assert.equal(applied.written.length, 6)
  next.dispose()
})

test('manual DApp export does not require or depend on an AI cancellation scope', async () => {
  const h = dappFixture(); h.controller.abort(); h.scope.dispose()
  const written = await writeFiles(h.manager, 'qa-dapp', project.files)
  assert.equal(written.length, 6)
  assert.equal(h.read('qa-dapp/README.md'), project.files['README.md'])
})

test('Chat disposes the native DApp scope in finally on success, failure and Stop', async () => {
  const from = chat.indexOf('  executeAiTool =')
  const to = chat.indexOf('  _executeAiTool =', from)
  const lifecycle = new Module(chatFile, module)
  lifecycle.filename = chatFile; lifecycle.paths = Module._nodeModulePaths(path.dirname(chatFile))
  lifecycle._compile(`const { createDappWriteScope } = require('../../services/aiDappWriteCancellation');
    const { canonicalizeAIToolExecutionResult } = require('../../services/aiToolExecutionResult');
    const { createToolErrorResult, AI_TOOL_ERROR_CODE } = require('../../services/aiTaskProtocol');
    module.exports = class {${chat.slice(from, to)}}`, chatFile)
  const Executor = lifecycle.exports
  for (const mode of ['success', 'failure', 'stop']) {
    const executor = new Executor(); const controller = new AbortController()
    const previous = { toolName: 'previous' }; let id; let guard
    executor._activeAiToolContext = previous
    executor.props = { plugin: { call: async () => ({ enabled: false }) } }
    executor._prepareMcpTool = async () => {}
    executor._captureAiWriteContext = async () => ({ ok: true, context: {} })
    executor._getAiWriteLock = () => ({ acquire: () => ({ ok: true }), release: () => {} })
    executor._executeAiTool = async () => {
      id = executor._activeAiToolContext.dappCancellationId
      guard = getDappWriteGuard(id)
      assert.equal(typeof id, 'string')
      if (mode === 'stop') { controller.abort(); guard() }
      if (mode === 'failure') throw new Error('producer failed')
      return 'done'
    }
    const result = executor.executeAiTool('generate_dapp_project', {}, { signal: controller.signal, policy: { riskLevel: 'R1' } })
    if (mode === 'success') assert.ok(!JSON.stringify(await result).includes(id))
    else await assert.rejects(result)
    assert.equal(executor._activeAiToolContext, previous)
    assert.throws(() => getDappWriteGuard(id), { code: 'DAPP_WRITE_CANCELLED' })
    assert.throws(guard, { code: 'DAPP_WRITE_CANCELLED' })
  }
})

test('DApp prepare cannot publish a preview after Stop while reading its baseline', async () => {
  const h = dappFixture(); let entered; let release
  const reading = new Promise(resolve => { entered = resolve })
  const nativeState = h.manager._workspaceBundleFileState.bind(h.manager)
  h.manager._workspaceBundleFileState = path => new Promise(resolve => {
    h.manager._workspaceBundleFileState = nativeState
    release = () => resolve(nativeState(path)); entered()
  })
  const preparing = h.nativeWrite({ phase: 'prepare', dir: 'qa-dapp', files: project.files })
  await reading
  h.controller.abort(); release()
  await assert.rejects(preparing, { code: 'DAPP_WRITE_CANCELLED' })
  assert.equal(h.writes.length, 0)
  h.scope.dispose()
})

test('DApp Stop during the FileManager permission await blocks forward and rollback mutations', async () => {
  for (const mode of ['forward', 'rollback']) {
    const h = dappFixture(); let entered; let release; let calls = 0
    const permissionPending = new Promise(resolve => { entered = resolve })
    h.manager.currentRequest = { from: 'external-test-adapter' }
    h.manager.askUserPermission = async method => {
      if (method === 'writeFile' && ++calls === (mode === 'forward' ? 1 : 3)) {
        return new Promise(resolve => { release = () => resolve(true); entered() })
      }
      return true
    }
    if (mode === 'rollback') {
      h.writeHook(key => {
        if (key.endsWith('/index.html')) throw new Error('ordinary failure before rollback')
      })
    }
    const operation = h.run()
    await permissionPending
    h.controller.abort(); release()
    const result = await operation
    assert.equal(result.ok, false)
    assert.equal(h.writes.length, mode === 'forward' ? 0 : 1)
    assert.deepEqual(result.data.rolledBack, [])
    assert.deepEqual(result.data.remaining, mode === 'forward' ? [] : ['qa-dapp/dapp-manifest.json'])
    assert.equal(h.read('qa-dapp/README.md'), 'ORIGINAL README.md')
  }
})
