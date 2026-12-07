/*
 * Copyright 2026 [TronIDE]
 * Licensed under the Apache License, Version 2.0.
 */

'use strict'

const fs = require('fs')
const path = require('path')
const Module = require('module')
const vm = require('vm')
const { parseSync } = require('@babel/core')
const test = require('tape')
const { DurableMirrorController, STORAGE_UNAVAILABLE } = require('../src/lib/workspace-storage/durable-mirror')
const { createStorageService } = require('../src/lib/workspace-storage/bootstrap')

function loadFileProvider (targetWindow) {
  const originalLoad = Module._load
  class Storage {
    set () {}
    get () { return undefined }
    remove () {}
    exists () { return false }
    keys () { return [] }
  }
  const stubs = {
    '@remix-project/core-plugin': { CompilerImports: class {} },
    '../ui/modal-dialog-custom': { alert () {} },
    '../ui/tooltip': function () {},
    '@remix-project/remix-lib': { Storage }
  }
  Module._load = function (request, parent, isMain) {
    if (Object.prototype.hasOwnProperty.call(stubs, request)) return stubs[request]
    return originalLoad.call(this, request, parent, isMain)
  }
  const babelRegister = require('@babel/register')
  // This focused test stubs every UI dependency it needs. Keep Babel on the
  // single ESM transform so the reduced CI sandbox does not load the full
  // repository-wide Nx/React Babel toolchain.
  babelRegister({
    extensions: ['.js'],
    cache: false,
    babelrc: false,
    configFile: false,
    plugins: ['@babel/plugin-transform-modules-commonjs']
  })
  const modulePath = require.resolve('../src/app/files/fileProvider')
  delete require.cache[modulePath]
  global.window = targetWindow
  try {
    return require(modulePath)
  } finally {
    Module._load = originalLoad
    babelRegister.revert()
  }
}

function persistenceHarness () {
  const pending = []
  const asyncFileSystem = {
    writeFile (filePath, content, callback) {
      pending.push({ filePath, content, callback })
    }
  }
  const mirror = { _queue: [], _queueRunning: false, enqueueOp () {} }
  const controller = new DurableMirrorController(asyncFileSystem).install(mirror)
  const files = new Map([['/contract.sol', 'before']])
  const targetWindow = {
    remixFileSystem: {
      existsSync: (filePath) => files.has(filePath),
      readFileSync: (filePath) => files.get(filePath),
      writeFileSync (filePath, content) {
        files.set(filePath, content)
        mirror.enqueueOp({ apiMethod: 'writeFile', arguments: [filePath, content] })
      }
    }
  }
  targetWindow.tronideWorkspaceStorage = createStorageService({
    mode: 'indexeddb-mirror',
    controller,
    lock: { kind: 'test', release () {} }
  })
  return { controller, files, pending, targetWindow }
}

test('workspace writes report success only after IndexedDB persistence', async (t) => {
  const harness = persistenceHarness()
  const FileProvider = loadFileProvider(harness.targetWindow)
  const provider = new FileProvider('browser')
  let callbackResult = 'pending'
  const saved = provider.set('browser/contract.sol', 'after', (error) => { callbackResult = error || 'saved' })
  let duplicateCallback = 'pending'
  const duplicate = provider.set('browser/contract.sol', 'after', (error) => { duplicateCallback = error || 'saved' })

  t.equal(harness.files.get('/contract.sol'), 'after', 'the AsyncMirror-facing copy changes in the same event turn')
  t.equal(callbackResult, 'pending', 'the UI callback is held behind the durability checkpoint')
  t.equal(duplicateCallback, 'pending', 'an identical autosave joins the pending durability checkpoint')
  t.equal(harness.controller.getStatus().state, 'saving', 'runtime status exposes the pending IndexedDB write')
  t.equal(harness.pending.length, 1, 'the persistent backend received the write')

  harness.pending.shift().callback()
  t.equal(await saved, true, 'the provider resolves after the persistent backend acknowledges the write')
  t.equal(await duplicate, true, 'a duplicate save resolves from the same durable boundary')
  t.equal(callbackResult, 'saved', 'saved UI events can now be emitted truthfully')
  t.equal(duplicateCallback, 'saved', 'duplicate saved UI events are also truthful')
  t.equal(harness.controller.getStatus().state, 'idle', 'the durability checkpoint becomes idle')
  t.end()
})

test('a failed IndexedDB write blocks later workspace mutations', async (t) => {
  const harness = persistenceHarness()
  const FileProvider = loadFileProvider(harness.targetWindow)
  const provider = new FileProvider('browser')
  let callbackError
  const failed = provider.set('browser/contract.sol', 'not durable', (error) => { callbackError = error })
  const diskError = new Error('quota exceeded')
  harness.pending.shift().callback(diskError)

  try {
    await failed
    t.fail('the failed durability checkpoint must reject')
  } catch (error) {
    t.equal(error, diskError, 'the original IndexedDB failure reaches awaiting callers')
  }
  t.equal(callbackError, diskError, 'legacy callbacks receive the same persistence failure')
  t.equal(harness.controller.getStatus().state, 'failed', 'the storage service remains visibly failed')

  let blockedError
  const blocked = provider.set('browser/contract.sol', 'must not land', (error) => { blockedError = error })
  t.equal(blocked, false, 'later writes fail closed instead of changing memory only')
  t.equal(blockedError && blockedError.code, STORAGE_UNAVAILABLE, 'the blocked write has a stable recovery code')
  t.equal(harness.files.get('/contract.sol'), 'not durable', 'no later bytes enter the in-memory workspace')
  t.end()
})

test('save, Git, and runtime UI paths consume the durability barrier', (t) => {
  const root = path.resolve(__dirname, '../../..')
  const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), 'utf8')
  const gitProvider = read('apps/remix-ide/src/app/files/dgitProvider.js')
  const main = read('apps/remix-ide/src/main.js')

  t.ok(gitProvider.includes('await this._waitForWorkspaceDurability()'), 'Git rewrite operations wait for IndexedDB before unlocking editors')
  t.ok(gitProvider.includes('storage.assertWritable()'), 'new Git mutations are refused after a persistence failure')
  t.ok(main.includes('Saving locally…') && main.includes('Saved locally.') && main.includes('Local save failed.'), 'the workbench distinguishes saving, saved, and failed states')
  t.ok(main.includes('Protect local workspaces'), 'persistent storage remains an explicit user action')
  t.end()
})

// Exercise the actual autosave callback with the real durable provider instead
// of matching callback argument names in a source-code regular expression.
function loadAutosave () {
  const file = path.resolve(__dirname, '../src/app/files/fileManager.js')
  const source = fs.readFileSync(file, 'utf8')
  const ast = parseSync(source, { babelrc: false, configFile: false, sourceType: 'module', parserOpts: { plugins: ['jsx'] } })
  const manager = ast.program.body.find(node => node.type === 'ClassDeclaration' && node.id.name === 'FileManager')
  const method = manager.body.body.find(node => node.type === 'ClassMethod' && node.key.name === 'saveCurrentFile')
  return vm.runInNewContext('({' + source.slice(method.start, method.end) + '}).saveCurrentFile', { console: { error () {} } })
}
for (const scenario of ['success', 'backend failure', 'newer editor']) {
  test('autosave durable provider callback preserves saved-event and dirty-state ordering: ' + scenario, async t => {
    const harness = persistenceHarness()
    const FileProvider = loadFileProvider(harness.targetWindow)
    const provider = new FileProvider('browser'); const file = 'browser/contract.sol'; const events = []
    let editor = 'accepted draft'
    const dirty = new Set([file])
    const manager = { _deps: { config: { get: () => file } }, editor: { current: () => file, get: () => editor, unsavedSessions: dirty }, fileProviderOf: () => provider, emit: (...args) => events.push(args) }
    loadAutosave().call(manager)
    t.equal(harness.pending.length, 1, 'the real provider submitted one IndexedDB operation')
    t.deepEqual(events, [], 'no saved event precedes the durable acknowledgement')
    t.ok(dirty.has(file), 'the editor remains dirty before the durable acknowledgement')
    if (scenario === 'newer editor') editor = 'newer unsaved draft'
    harness.pending.shift().callback(scenario === 'backend failure' ? new Error('quota exceeded') : null)
    await new Promise(resolve => setImmediate(resolve))
    t.deepEqual(events, scenario === 'backend failure' ? [] : [['fileSaved', file]], 'only a successful durable acknowledgement emits the exact saved event')
    t.equal(dirty.has(file), scenario !== 'success', 'failure and newer drafts retain the unsaved marker')
    t.equal(editor, scenario === 'newer editor' ? 'newer unsaved draft' : 'accepted draft', 'autosave never overwrites editor bytes')
    t.end()
  })
}
test('autosave false acknowledgement cannot emit a saved event or clear the draft', t => {
  const file = 'browser/contract.sol'; const dirty = new Set([file]); const events = []
  const manager = { _deps: { config: { get: () => file } }, editor: { current: () => file, get: () => 'draft', unsavedSessions: dirty }, fileProviderOf: () => ({ type: 'browser', set: (path, content, callback) => callback(null, false) }), emit: (...args) => events.push(args) }
  loadAutosave().call(manager)
  t.deepEqual(events, [], 'a false ACK is not fileSaved')
  t.ok(dirty.has(file), 'a false ACK retains the draft marker')
  t.end()
})
