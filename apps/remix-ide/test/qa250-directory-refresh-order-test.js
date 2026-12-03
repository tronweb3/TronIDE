/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')
const { createRequire } = require('node:module')
const { EventEmitter } = require('node:events')
function load (relative) {
  const filename = path.resolve(__dirname, '../../../libs/remix-ui/file-explorer/src/lib', relative)
  const local = createRequire(filename); const module = { exports: {} }
  const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText
  // Load the actual production TypeScript module without copying its behavior.
  // eslint-disable-next-line no-new-func
  new Function('require', 'module', 'exports', code)(name => name === '../utils' ? load('utils/index.ts') : local(name), module, module.exports)
  return module.exports
}
const actions = load('actions/fileSystem.ts')
const { fileSystemReducer: reduce } = load('reducers/fileSystem.ts')
const tick = () => new Promise(resolve => setImmediate(resolve))
function fixture () {
  const reads = []; const provider = { workspace: 'qa79', type: 'browser', event: new EventEmitter(), resolveDirectory: (path, callback) => reads.push({ path, callback }) }
  let state = reduce(undefined, actions.fetchProviderSuccess(provider))
  const dispatch = action => { state = reduce(state, action) }
  dispatch(actions.fetchDirectorySuccess('qa79', {
    qa79: {
      'old.sol': { path: 'old.sol', name: 'old.sol', type: 'file', isDirectory: false },
      a: { path: 'a', name: 'a', type: 'folder', isDirectory: true, child: { 'kept.sol': { path: 'a/kept.sol', isDirectory: false } } },
      b: { path: 'b', name: 'b', type: 'folder', isDirectory: true }
    }
  }))
  const stop = actions.init(provider, { emit () {} }, {})(dispatch)
  return { provider, reads, dispatch, stop, state: () => state, reply: async (index, files, error = null) => { reads[index].callback(error, files); await tick() } }
}
for (const dir of ['qa79', 'a']) {
  for (const type of ['file', 'folder']) {
    test(`QA250 #79 ${dir} refresh preserves live ${type} input but removes absent real files`, () => {
      const f = fixture(); const root = dir === 'qa79'; const leaf = dir + '/blank'
      const blank = { path: leaf, name: '', type, isDirectory: type === 'folder' }
      f.dispatch(actions.addInputFieldSuccess(dir, { [dir]: { [leaf]: blank } }))
      const previous = f.state().files; const before = structuredClone(previous)
      for (const action of [root ? actions.fetchDirectorySuccess : actions.resolveDirectorySuccess, actions.fileAddedSuccess, actions.folderAddedSuccess]) {
        f.dispatch(action(dir, { [dir]: { a: { path: 'a', name: 'a', type: 'folder', isDirectory: true } } }))
        const children = root ? f.state().files.files.qa79 : f.state().files.files.qa79.a.child
        assert.deepEqual(children[leaf], blank)
        assert.equal(children['old.sol'], undefined)
      }
      assert.deepEqual(previous, before, 'refresh leaves the earlier tree immutable')
      f.dispatch(actions.removeInputFieldSuccess(dir))
      f.dispatch(actions.fileAddedSuccess(dir, { [dir]: {} }))
      assert.equal((root ? f.state().files.files.qa79 : f.state().files.files.qa79.a.child)[leaf], undefined)
      f.stop()
    })
  }
}
test('QA250 #79 a real file named blank is not retained as an unfinished input', () => {
  const f = fixture()
  f.dispatch(actions.fileAddedSuccess('qa79', { qa79: { blank: { path: 'blank', name: 'blank', type: 'file', isDirectory: false } } }))
  f.dispatch(actions.fileAddedSuccess('qa79', { qa79: {} }))
  assert.deepEqual(f.state().files.files.qa79, {}); f.stop()
})
test('QA250 #79 older root fetch cannot hide a file from a newer mutation refresh', async () => {
  const f = fixture(); const old = actions.fetchDirectory(f.provider, 'qa79')(f.dispatch)
  f.provider.event.emit('fileAdded', 'fresh.sol')
  assert.equal(f.reads.length, 2)
  await f.reply(1, { 'fresh.sol': { isDirectory: false } })
  assert.ok(f.state().files.files.qa79['fresh.sol'])
  await f.reply(0, {}); await old
  assert.ok(f.state().files.files.qa79['fresh.sol']); f.stop()
})
for (const error of [false, true]) {
  test(`QA250 #79 old nested ${error ? 'error' : 'success'} cannot replace a newer listing`, async () => {
    const f = fixture(); const old = actions.resolveDirectory(f.provider, 'a')(f.dispatch); const oldOutcome = old.catch(e => e)
    const latest = actions.resolveDirectory(f.provider, 'a')(f.dispatch)
    await f.reply(1, { 'a/fresh.sol': { isDirectory: false } }); await latest
    const current = f.state()
    await f.reply(0, {}, error ? new Error('old read failed') : null); await oldOutcome
    assert.equal(f.state(), current, 'a stale response must not dispatch either success or error')
    assert.ok(f.state().files.files.qa79.a.child['fresh.sol']); f.stop()
  })
}
test('QA250 #79 separate directories do not suppress one another', async () => {
  const f = fixture(); const a = actions.resolveDirectory(f.provider, 'a')(f.dispatch); const b = actions.resolveDirectory(f.provider, 'b')(f.dispatch)
  await f.reply(1, { 'b/B.sol': { isDirectory: false } }); await b
  await f.reply(0, { 'a/A.sol': { isDirectory: false } }); await a
  assert.ok(f.state().files.files.qa79.a.child['A.sol']); assert.ok(f.state().files.files.qa79.b.child['B.sol']); f.stop()
})
for (const change of ['workspace', 'disposed']) {
  test(`QA250 #79 old explicit listing does not update a ${change} context`, async () => {
    const f = fixture(); const old = actions.resolveDirectory(f.provider, 'a')(f.dispatch)
    if (change === 'workspace') f.provider.workspace = 'new79'
    else f.stop()
    const before = f.state(); await f.reply(0, { 'a/stale.sol': { isDirectory: false } }); await old
    assert.equal(f.state(), before); f.stop()
  })
}
test('QA250 #79 an older input-opening read retains the draft intent without replacing newer files', async () => {
  const f = fixture(); const input = actions.addInputField(f.provider, 'file', 'a')(f.dispatch)
  const newest = actions.resolveDirectory(f.provider, 'a')(f.dispatch)
  await f.reply(1, { 'a/fresh.sol': { isDirectory: false } }); await newest
  await f.reply(0, {}); await input
  assert.ok(f.state().files.files.qa79.a.child['fresh.sol'])
  assert.equal(f.state().files.files.qa79.a.child['a/blank'].name, '')
  f.dispatch(actions.removeInputFieldSuccess('a')); assert.ok(f.state().files.files.qa79.a.child['fresh.sol']); f.stop()
})
test('QA250 #79 a fresher listing does not suppress the test-file creation notification', async () => {
  const f = fixture(); const emitted = []; f.stop()
  const stop = actions.init(f.provider, { emit: (...args) => emitted.push(args) }, {})(f.dispatch)
  f.provider.event.emit('fileAdded', 'a/new_test.sol')
  const newer = actions.resolveDirectory(f.provider, 'a')(f.dispatch)
  await f.reply(1, { 'a/new_test.sol': { isDirectory: false } }); await newer
  await f.reply(0, {})
  assert.ok(f.state().files.files.qa79.a.child['new_test.sol'])
  assert.deepEqual(emitted, [['newTestFileCreated', 'a/new_test.sol']]); stop()
})
test('QA250 #79 cleanup after a workspace change invalidates its outstanding listing too', async () => {
  const f = fixture(); f.provider.workspace = 'new79'
  const newer = actions.resolveDirectory(f.provider, 'a')(f.dispatch); f.stop()
  const before = f.state(); await f.reply(0, { 'a/stale.sol': { isDirectory: false } }); await newer
  assert.equal(f.state(), before)
})
test('QA250 #79 explorers sharing one provider still complete independently', async () => {
  const f = fixture(); let other = reduce(undefined, actions.fetchProviderSuccess(f.provider))
  const dispatch = action => { other = reduce(other, action) }
  const stop = actions.init(f.provider, { emit () {} }, {})(dispatch)
  const first = actions.resolveDirectory(f.provider, 'a')(f.dispatch)
  const second = actions.resolveDirectory(f.provider, 'a')(dispatch)
  await f.reply(1, { 'a/second.sol': { isDirectory: false } }); await second
  await f.reply(0, { 'a/first.sol': { isDirectory: false } }); await first
  assert.ok(f.state().files.files.qa79.a.child['first.sol'])
  assert.ok(other.files.files.qa79.a.child['second.sol']); stop(); f.stop()
})
test('QA250 #79 a superseded input intent cannot reopen in an earlier directory', async () => {
  const f = fixture(); const first = actions.addInputField(f.provider, 'file', 'a')(f.dispatch)
  const second = actions.addInputField(f.provider, 'folder', 'b')(f.dispatch)
  await f.reply(1, {}); await second
  await f.reply(0, {}); await first
  assert.equal(f.state().files.files.qa79.a.child['a/blank'], undefined)
  assert.equal(f.state().files.files.qa79.b.child['b/blank'].type, 'folder')
  const pending = actions.addInputField(f.provider, 'file', 'b')(f.dispatch)
  actions.removeInputField('b')(f.dispatch)
  await f.reply(2, {}); await pending
  assert.equal(f.state().files.files.qa79.b.child['b/blank'], undefined); f.stop()
})
test('QA250 #79 removal invalidates an older directory listing', async () => {
  const f = fixture(); const old = actions.fetchDirectory(f.provider, 'qa79')(f.dispatch)
  f.provider.event.emit('fileRemoved', 'old.sol'); await tick()
  await f.reply(0, { 'old.sol': { isDirectory: false } }); await old
  assert.equal(f.state().files.files.qa79['old.sol'], undefined); f.stop()
})
test('QA250 #79 a stale root-folder event cannot replace a newer explicit root read', async () => {
  const f = fixture(); f.provider.event.emit('rootFolderChanged')
  const newest = actions.fetchDirectory(f.provider, 'qa79')(f.dispatch)
  await f.reply(1, { 'fresh.sol': { isDirectory: false } }); await newest
  const before = f.state(); await f.reply(0, {}, new Error('old root failed'))
  assert.equal(f.state(), before); f.stop()
})
test('QA250 #79 an old rename does not refresh the destination in a new workspace', async () => {
  const f = fixture(); f.provider.event.emit('fileRenamed', 'a/old.sol', 'b/moved.sol')
  f.provider.workspace = 'new79'; await f.reply(0, {})
  assert.equal(f.reads.length, 1, 'no destination read in the changed workspace'); f.stop()
})
test('QA250 #79 old cleanup cannot invalidate a newly initialized provider', async () => {
  const f = fixture(); const reads = []
  const provider = { ...f.provider, event: new EventEmitter(), resolveDirectory: (path, callback) => reads.push(callback) }
  const stop = actions.init(provider, { emit () {} }, {})(f.dispatch)
  const current = actions.resolveDirectory(provider, 'a')(f.dispatch)
  f.stop(); reads[0](null, { 'a/new.sol': { isDirectory: false } }); await current; await tick()
  assert.ok(f.state().files.files.qa79.a.child['new.sol']); stop()
})
