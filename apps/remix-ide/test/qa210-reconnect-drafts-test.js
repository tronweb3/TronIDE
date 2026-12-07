/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const Module = require('node:module')
const { EventEmitter } = require('node:events')
const { prepareLocalReconnect } = require('../src/lib/remixd-reconnect-guard')
require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'CommonJS', esModuleInterop: false } })
const { RemixdClient } = require('../../../libs/remixd/src/services/remixdClient.ts')
const file = 'localhost/README.md'
const filename = path.resolve(__dirname, '../src/app/files/remixDProvider.js')
const loaded = new Module(filename, module)
loaded.filename = filename; loaded.paths = Module._nodeModulePaths(path.dirname(filename))
loaded.require = name => {
  if (name === '../../../../../libs/remix-ui/i18n/messages') return require('../../../libs/remix-ui/i18n/messages')
  assert.equal(name, './fileProvider')
  return class { constructor (type) { this.type = type; this.event = new EventEmitter() } }
}
loaded._compile(fs.readFileSync(filename, 'utf8'), filename)
const Provider = loaded.exports
async function fixture () {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'qa210-source-unit-')))
  const folders = ['one', 'two'].map(name => path.join(root, name))
  for (const [i, folder] of folders.entries()) { fs.mkdirSync(folder); fs.writeFileSync(path.join(folder, 'README.md'), i ? 'second' : 'first') }
  // Transport notifications are synthetic here; browser coverage uses the
  // real authenticated WebSocket. File reads/writes below are real disk IO.
  const create = readonly => { const value = new RemixdClient(readonly); value.emit = () => {}; return value }
  let client = create(false); client.sharedFolder(folders[0])
  const events = new EventEmitter(); const calls = []
  const manager = { on: (_, name, cb) => events.on(name, cb), call: async (_, name, args) => { calls.push(name); return client[name](args) } }
  const provider = new Provider(manager)
  const content = {}; const editor = { sessions: {}, get: path => content[path], discard: path => { delete editor.sessions[path]; delete content[path] }, displayEmptyReadOnlySession () {}, _notify () {} }
  const host = { editor, events: new EventEmitter(), currentFile: () => '', mode: 'localhost', openedFiles: {}, closeFile: path => { delete host.openedFiles[path] } }
  provider.beforeReady = () => prepareLocalReconnect(host, provider)
  const init = () => new Promise((resolve, reject) => provider.init(error => error ? reject(error) : resolve()))
  const read = () => new Promise((resolve, reject) => provider.get(file, (error, value) => error ? reject(error) : resolve(value)))
  const write = text => new Promise((resolve, reject) => provider.set(file, text, error => error ? reject(error) : resolve()))
  await init(); const saved = await read(); editor.sessions[file] = {}; content[file] = saved; host.openedFiles[file] = file
  return {
    folders,
    provider,
    host,
    editor,
    content,
    calls,
    manager,
    init,
    write,
    read,
    events,
    restart: (folder, readonly = false) => { provider.close(() => {}); client = create(readonly); client.sharedFolder(folder) },
    disk: index => fs.readFileSync(path.join(folders[index], 'README.md'), 'utf8')
  }
}
for (const identical of [false, true]) {
  test('QA210 return rejects a different directory with retained drafts, identical bytes=' + identical, async () => {
    const f = await fixture(); f.content[file] = 'first draft'
    if (identical) fs.writeFileSync(path.join(f.folders[1], 'README.md'), 'first')
    f.restart(f.folders[1]); f.calls.length = 0
    await assert.rejects(f.init(), error => error.code === 'LOCAL_DRAFT_RECOVERY')
    assert.equal(f.provider.isConnected(), false)
    await assert.rejects(f.write(f.content[file]))
    assert.equal(f.disk(0), 'first'); assert.equal(f.disk(1), identical ? 'first' : 'second')
    assert.equal(f.content[file], 'first draft'); assert.ok(f.editor.sessions[file]); assert.ok(!f.calls.includes('set'))
  })
}
test('QA210 return same directory restart preserves a draft and normal saves', async () => {
  const f = await fixture(); const identity = f.provider._sharedFolderIdentity; f.content[file] = 'first draft'
  f.restart(f.folders[0]); await f.init()
  assert.equal(f.provider._sharedFolderIdentity, identity)
  await f.write(f.content[file]); assert.equal(f.disk(0), 'first draft'); assert.equal(f.disk(1), 'second')
})
test('QA210 return same directory with a changed disk file refuses draft replay', async () => {
  const f = await fixture(); f.content[file] = 'draft'; f.restart(f.folders[0])
  fs.writeFileSync(path.join(f.folders[0], 'README.md'), 'external newer')
  await assert.rejects(f.init(), error => error.code === 'LOCAL_DRAFT_RECOVERY')
  assert.equal(f.content[file], 'draft'); assert.equal(f.disk(0), 'external newer')
})
test('QA210 return clean old sessions are retired before another directory becomes writable', async () => {
  const f = await fixture(); f.restart(f.folders[1]); await f.init()
  assert.equal(f.editor.sessions[file], undefined); assert.deepEqual(f.host.openedFiles, {})
  assert.equal(f.provider.filesContent[file], undefined); assert.equal(await f.read(), 'second')
  await f.write('fresh new edit'); assert.equal(f.disk(1), 'fresh new edit'); assert.equal(f.disk(0), 'first')
})
test('QA210 return older helper can open fresh files but cannot implicitly recover drafts', async () => {
  const f = await fixture(); f.provider._sharedFolderIdentity = null; f.content[file] = 'draft'; f.restart(f.folders[0])
  const call = f.manager.call
  f.manager.call = (...args) => args[1] === 'getSharedFolderIdentity' ? Promise.reject(new Error('unsupported method')) : call(...args)
  await assert.rejects(f.init(), error => error.code === 'LOCAL_DRAFT_RECOVERY')
  assert.equal(f.disk(0), 'first'); assert.equal(f.content[file], 'draft')
  // Explicitly copied/discarded old editor state is not a retained draft.
  f.editor.discard(file); delete f.host.openedFiles[file]
  await f.init(); assert.equal(await f.read(), 'first')
})
for (const change of ['disconnect', 'edit', 'session', 'workspace']) {
  test('QA210 return refuses ' + change + ' while validating the destination', async () => {
    const f = await fixture(); f.content[file] = 'draft'; f.restart(f.folders[0]); const call = f.manager.call
    f.manager.call = async (...args) => {
      const result = await call(...args)
      if (args[1] === 'get') {
        if (change === 'disconnect') f.provider.invalidateConnection()
        if (change === 'edit') f.content[file] = 'newer draft'
        if (change === 'session') f.editor.sessions[file] = {}
        if (change === 'workspace') f.host.mode = 'browser'
      }
      return result
    }
    await assert.rejects(f.init()); assert.equal(f.provider.isConnected(), false); assert.equal(f.disk(0), 'first')
    assert.equal(f.content[file], change === 'edit' ? 'newer draft' : 'draft')
  })
}
test('QA210 return all retained drafts, not just the active tab, must be safe', async () => {
  const f = await fixture(); const other = 'localhost/Other.sol'
  f.editor.sessions[other] = {}; f.content[other] = 'hidden draft'; f.provider.filesContent[other] = 'old'
  f.restart(f.folders[1]); await assert.rejects(f.init()); assert.equal(f.content[other], 'hidden draft'); assert.equal(f.disk(1), 'second')
})
test('QA210 return read-only reconnect cannot save and browser-only sessions are not retired', async () => {
  const f = await fixture(); const browser = 'contracts/Browser.sol'
  f.editor.sessions[browser] = {}; f.content[browser] = 'browser draft'
  f.restart(f.folders[0], true); await f.init(); await assert.rejects(f.write('forbidden'), error => error.code === 'LOCAL_SAVE_FAILED' && /read-only/.test(error.cause?.message))
  assert.equal(f.disk(0), 'first'); assert.equal(f.content[browser], 'browser draft')
})
test('QA210 return daemon rejects an old root identity even before root-change notification', async () => {
  const f = await fixture(); const oldRoot = f.provider._sharedFolderIdentity
  f.restart(f.folders[1])
  await assert.rejects(f.manager.call('remixd', 'set', { path: 'README.md', content: 'stale', expectedRoot: oldRoot }), /shared folder changed/)
  assert.equal(f.disk(1), 'second')
})
test('QA210 return a disk edit after reconnect validation cannot be overwritten by deferred autosave', async () => {
  const f = await fixture(); f.content[file] = 'retained draft'; f.restart(f.folders[0]); await f.init()
  fs.writeFileSync(path.join(f.folders[0], 'README.md'), 'external after validation')
  await assert.rejects(f.write(f.content[file]), error => error.code === 'LOCAL_DRAFT_RECOVERY')
  assert.equal(f.disk(0), 'external after validation'); assert.equal(f.content[file], 'retained draft')
})
test('QA210 return replacing a directory at the same path changes its identity', async () => {
  const f = await fixture(); const identity = f.provider._sharedFolderIdentity
  fs.renameSync(f.folders[0], f.folders[0] + '-preserved')
  fs.mkdirSync(f.folders[0]); fs.writeFileSync(path.join(f.folders[0], 'README.md'), 'replacement')
  assert.notEqual(await f.manager.call('remixd', 'getSharedFolderIdentity'), identity)
  await assert.rejects(f.write('old session'), error => error.code === 'LOCAL_SAVE_FAILED' && /shared folder changed/.test(error.cause?.message))
  assert.equal(f.disk(0), 'replacement')
})

for (const dirty of [false, true]) {
  test('QA210 unprefixed local sessions retain ownership after the opened-file list is cleared, dirty=' + dirty, async () => {
    const f = await fixture()
    f.editor.sessions['README.md'] = f.editor.sessions[file]
    f.content['README.md'] = dirty ? 'draft' : 'first'
    f.provider.filesContent['README.md'] = 'first'
    f.editor.discard(file); f.host.openedFiles = {}
    f.restart(f.folders[1])
    f.host.mode = 'browser' // real disconnect fallback, after ownership capture
    if (dirty) {
      await assert.rejects(f.init(), error => error.code === 'LOCAL_DRAFT_RECOVERY')
      assert.equal(f.content['README.md'], 'draft')
    } else {
      await f.init(); assert.equal(f.editor.sessions['README.md'], undefined)
    }
    assert.equal(f.disk(1), 'second')
  })
}

test('QA210 a new browser session at the same path is not an old local tab', async () => {
  const f = await fixture(); f.restart(f.folders[1]); f.host.mode = 'browser'
  f.editor.discard(file)
  f.editor.sessions['README.md'] = {}; f.content['README.md'] = 'browser draft'
  await f.init(); assert.equal(f.content['README.md'], 'browser draft'); assert.equal(f.disk(1), 'second')
})

test('QA210 a replaced same-path root cannot consume a recovered draft even with identical disk bytes', async () => {
  const f = await fixture(); f.content[file] = 'retained draft'; f.restart(f.folders[0]); await f.init()
  fs.renameSync(f.folders[0], f.folders[0] + '-old-root')
  fs.mkdirSync(f.folders[0]); fs.writeFileSync(path.join(f.folders[0], 'README.md'), 'first')
  await assert.rejects(f.write(f.content[file]))
  assert.equal(f.disk(0), 'first'); assert.equal(f.content[file], 'retained draft')
})

test('QA210 restored verified draft remains editable without reopening', async () => {
  const dirty = true
  const f = await fixture(); let selected = file; const opened = []
  f.editor.current = () => file
  f.host.events = new EventEmitter()
  f.host.currentFile = () => selected
  f.host.openFileContent = (path, content) => { selected = path; opened.push([path, content]); f.host.openedFiles[path] = path }
  if (dirty) f.content[file] = 'retained draft'
  f.restart(f.folders[0]); f.host.mode = 'browser'; f.host.openedFiles = {}; selected = ''
  await f.init()
  assert.equal(selected, '', 'do not select a local file while still in browser mode')
  f.host.mode = 'localhost'; f.host.events.emit('workspaceChanged')
  assert.equal(selected, file)
  assert.deepEqual(opened, [[file, dirty ? 'retained draft' : 'first']])
  f.content[file] += ' continued edit'
  await f.write(f.content[file]); assert.equal(f.disk(0), f.content[file]); assert.equal(f.disk(1), 'second')
  f.host.events.emit('workspaceChanged'); assert.equal(opened.length, 1, 'restore only once')
})

for (const changed of ['selection', 'session', 'connection', 'mode', 'configured file']) {
  test('QA210 pending selection restore cannot override changed ' + changed, async () => {
    const f = await fixture(); let active = file; let selected = ''; const opened = []
    f.content[file] = 'verified draft requiring continuation'
    f.editor.current = () => active
    f.host.events = new EventEmitter()
    f.host.currentFile = () => selected
    f.host.openFileContent = (...args) => opened.push(args)
    f.restart(f.folders[0]); f.host.mode = 'browser'; await f.init()
    assert.equal(f.host.events.listenerCount('workspaceChanged'), 1, 'exercise a pending verified-draft continuation, not a retired clean tab')
    f.host.mode = 'localhost'
    if (changed === 'selection') active = 'Browser.sol'
    if (changed === 'session') f.editor.sessions[file] = {}
    if (changed === 'connection') f.provider.invalidateConnection()
    if (changed === 'mode') f.host.mode = 'browser'
    if (changed === 'configured file') selected = 'Browser.sol'
    f.host.events.emit('workspaceChanged')
    assert.deepEqual(opened, [])
    assert.equal(f.disk(0), 'first'); assert.equal(f.disk(1), 'second')
  })
}

// QA's latest return: a clean tab is not a recoverable draft. Disk IO is real.
for (const disk of ['unchanged', 'modified', 'deleted']) {
  test('QA210 latest return clean same-root tab must reopen from disk, disk=' + disk, async () => {
    const f = await fixture(); let selected = ''; const rebound = []
    f.editor.current = () => file; f.host.events = new EventEmitter()
    f.host.currentFile = () => selected
    f.host.openFileContent = (path, content) => { selected = path; rebound.push([path, content]) }
    f.restart(f.folders[0]); f.host.mode = 'browser'; f.host.openedFiles = {}
    const destination = path.join(f.folders[0], 'README.md')
    if (disk === 'modified') fs.writeFileSync(destination, 'external newer bytes')
    if (disk === 'deleted') fs.unlinkSync(destination)
    await f.init(); f.host.mode = 'localhost'; f.host.events.emit('workspaceChanged')
    assert.deepEqual(rebound, [], 'never bind the old clean buffer as writable')
    assert.equal(selected, '')
    assert.equal(f.editor.sessions[file], undefined, 'retire stale clean session before reopening')
    assert.equal(f.provider.filesContent[file], undefined, 'do not retain a stale baseline')
    if (disk === 'deleted') {
      await assert.rejects(f.read()); assert.equal(fs.existsSync(destination), false)
    } else {
      assert.equal(await f.read(), disk === 'modified' ? 'external newer bytes' : 'first')
      assert.equal(f.disk(0), disk === 'modified' ? 'external newer bytes' : 'first')
    }
  })
}
test('QA210 latest return retiring selected clean tab preserves a background draft and its CAS', async () => {
  const f = await fixture(); const other = 'localhost/Other.sol'; const target = path.join(f.folders[0], 'Other.sol')
  fs.writeFileSync(target, 'background baseline')
  f.editor.sessions[other] = {}; f.content[other] = 'background draft'; f.provider.filesContent[other] = 'background baseline'
  const originalSession = f.editor.sessions[other]; const rebound = []
  f.editor.current = () => file; f.host.events = new EventEmitter(); f.host.currentFile = () => ''
  f.host.openFileContent = (...args) => rebound.push(args)
  f.restart(f.folders[0]); f.host.mode = 'browser'; f.host.openedFiles = {}
  await f.init(); f.host.mode = 'localhost'; f.host.events.emit('workspaceChanged')
  assert.deepEqual(rebound, []); assert.equal(f.editor.sessions[file], undefined)
  assert.equal(f.editor.sessions[other], originalSession); assert.equal(f.content[other], 'background draft')
  fs.writeFileSync(target, 'external after validation')
  await assert.rejects(new Promise((resolve, reject) => f.provider.set(other, f.content[other], error => error ? reject(error) : resolve())), error => error.code === 'LOCAL_DRAFT_RECOVERY')
  assert.equal(fs.readFileSync(target, 'utf8'), 'external after validation'); assert.equal(f.content[other], 'background draft')
})

for (const browserText of ['', 'browser workspace original']) {
  for (const differentRoot of [false, true]) {
    test(`QA210 cross-workspace reused session never rebinds browser bytes, empty=${!browserText}, differentRoot=${differentRoot}`, async () => {
      const f = await fixture(); const p = 'README.md'; const rebound = []
      f.editor.sessions[p] = f.editor.sessions[file]; f.content[p] = 'first'; f.provider.filesContent[p] = 'first'
      f.editor.discard(file); f.host.openedFiles = { [p]: p }
      f.editor.current = () => p; f.host.events = new EventEmitter(); f.host.currentFile = () => ''
      f.host.openFileContent = (...args) => rebound.push(args)
      f.restart(f.folders[differentRoot ? 1 : 0]); f.host.mode = 'browser'; f.host.openedFiles = { [p]: p }
      const reused = f.editor.sessions[p]; f.content[p] = browserText
      f.provider.invalidateConnection() // a second close/error in browser mode must not re-own the buffer
      await f.init(); f.host.mode = 'localhost'; f.host.events.emit('workspaceChanged')
      assert.deepEqual(rebound, []); assert.equal(f.editor.sessions[p], reused); assert.equal(f.content[p], browserText)
      assert.equal(f.disk(0), 'first'); assert.equal(f.disk(1), 'second')
      assert.ok(!f.calls.includes('set') && !f.calls.includes('setIfUnchanged'))
    })
  }
}

test('QA210 deferred local rebind refuses content changed after validation', async () => {
  const f = await fixture(); const rebound = []
  f.content[file] = 'genuine local draft'; f.editor.current = () => file
  f.host.events = new EventEmitter(); f.host.currentFile = () => ''; f.host.openFileContent = (...args) => rebound.push(args)
  f.restart(f.folders[0]); f.host.mode = 'browser'; await f.init()
  assert.equal(f.host.events.listenerCount('workspaceChanged'), 1)
  f.content[file] = 'browser content arriving after validation'
  f.host.mode = 'localhost'; f.host.events.emit('workspaceChanged')
  assert.deepEqual(rebound, []); assert.equal(f.disk(0), 'first')
})

for (const newSelection of [false, true]) {
  test('QA250 #233 browser fallback protects orphan editor but never hides a newly selected file, selection=' + newSelection, async () => {
    const f = await fixture(); const notices = []; let protectedView = false
    f.editor.current = () => file; f.host.events = new EventEmitter(); let selected = ''
    f.host.currentFile = () => selected
    f.editor.displayEmptyReadOnlySession = () => { protectedView = true }
    f.editor._notify = message => notices.push(message)
    f.restart(f.folders[0]); f.host.mode = 'browser'; f.host.openedFiles = {}; f.content[file] = 'retained browser buffer'
    await f.init(); f.host.mode = 'localhost'
    if (newSelection) selected = 'Other.sol'
    f.host.events.emit('workspaceChanged')
    assert.equal(protectedView, !newSelection)
    assert.equal(notices.length, newSelection ? 0 : 1)
    if (!newSelection) {
      const { englishMessage } = require('../../../libs/remix-ui/i18n/messages')
      assert.match(englishMessage(notices[0]), /Open a file from the file tree/)
    }
    assert.equal(f.content[file], 'retained browser buffer'); assert.equal(f.disk(0), 'first')
  })
}

for (const when of ['before publication', 'during publication', 'after publication']) {
  test(`QA210 84892 same local session keeps typing ${when} and subsequent saves`, async () => {
    const f = await fixture(); let selected = file
    f.content[file] = 'retained draft'; f.editor.current = () => file
    f.host.events = new EventEmitter(); f.host.currentFile = () => selected
    f.host.openFileContent = (path, content) => { selected = path; f.content[path] = content }
    f.restart(f.folders[0]) // Dirty local session does NOT enter browser fallback.
    if (when === 'during publication') f.host.events.on('workspaceChanged', () => { f.content[file] += ' new typing' })
    await f.init(); selected = ''
    assert.equal(f.host.mode, 'localhost')
    assert.equal(f.host.events.listenerCount('workspaceChanged'), when === 'during publication' ? 2 : 1)
    if (when === 'before publication') f.content[file] += ' new typing'
    f.host.events.emit('workspaceChanged')
    if (when === 'after publication') f.content[file] += ' new typing'
    assert.equal(selected, file, 'continued typing must not orphan the local editor')
    assert.equal(f.content[file], 'retained draft new typing')
    await f.write(f.content[file]); assert.equal(f.disk(0), 'retained draft new typing')
    f.content[file] += ' later typing'
    await f.write(f.content[file]); assert.equal(f.disk(0), 'retained draft new typing later typing')
    assert.equal(await f.read(), f.content[file]); assert.equal(f.disk(1), 'second')
  })
}
test('QA251 #58 a second disconnect forgets sessions that are no longer local', async () => {
  const f = await fixture(); f.content[file] = 'old local draft'
  f.restart(f.folders[0]); await f.init()
  assert.equal(f.provider._retainedLocalSessions.has(file), true)
  // Leave the Ace session intact, but remove every live local owner before the
  // next disconnect. An additive remember would resurrect stale ownership.
  delete f.host.openedFiles[file]; delete f.provider.filesContent[file]
  f.restart(f.folders[0]); f.host.mode = 'browser'
  assert.equal(f.provider._retainedLocalSessions.has(file), false)
  await f.init()
  assert.equal(f.content[file], 'old local draft'); assert.equal(f.disk(0), 'first')
})

for (const laterEdit of [false, true]) {
  test('QA250 #223 acknowledged-lost save recovers against actual disk bytes, laterEdit=' + laterEdit, async () => {
    const f = await fixture(); f.content[file] = 'saved before lost acknowledgement'
    f.restart(f.folders[0]); f.host.mode = 'browser'
    fs.writeFileSync(path.join(f.folders[0], 'README.md'), f.content[file])
    await f.init()
    assert.equal(f.disk(0), f.content[file])
    if (laterEdit) {
      fs.writeFileSync(path.join(f.folders[0], 'README.md'), 'new external data')
      await assert.rejects(f.write('continued draft'), error => error.code === 'LOCAL_DRAFT_RECOVERY')
      assert.equal(f.disk(0), 'new external data')
    } else {
      await f.write('continued draft'); assert.equal(f.disk(0), 'continued draft')
    }
  })
}

test('QA251 #54 retiring a clean session clears provider read-only state', async () => {
  const f = await fixture(); f.provider._readOnlyFiles[file] = 1
  f.restart(f.folders[0]); await f.init()
  assert.equal(Object.hasOwn(f.provider._readOnlyFiles, file), false)
})

test('QA210 foreign selected buffer cannot discard a genuine background local draft', async () => {
  const f = await fixture(); const selected = 'README.md'; const other = 'Other.sol'; const rebound = []
  f.editor.sessions[selected] = f.editor.sessions[file]; f.content[selected] = 'first'; f.provider.filesContent[selected] = 'first'
  f.editor.discard(file)
  fs.writeFileSync(path.join(f.folders[0], other), 'background baseline')
  f.editor.sessions[other] = {}; f.content[other] = 'background draft'; f.provider.filesContent[other] = 'background baseline'
  f.host.openedFiles = { [selected]: selected, [other]: other }
  f.editor.current = () => selected; f.host.events = new EventEmitter(); f.host.currentFile = () => ''
  f.host.openFileContent = (...args) => rebound.push(args)
  f.restart(f.folders[0]); f.host.mode = 'browser'; f.content[selected] = 'browser bytes'
  f.provider.invalidateConnection(); await f.init(); f.host.mode = 'localhost'; f.host.events.emit('workspaceChanged')
  assert.deepEqual(rebound, []); assert.equal(f.content[selected], 'browser bytes'); assert.equal(f.content[other], 'background draft')
  await new Promise((resolve, reject) => f.provider.set(other, f.content[other], error => error ? reject(error) : resolve()))
  assert.equal(fs.readFileSync(path.join(f.folders[0], other), 'utf8'), 'background draft'); assert.equal(f.disk(0), 'first')
})

test('QA210 skipped browser buffer cannot become local on a later reconnect without reopening', async () => {
  const f = await fixture(); const p = 'README.md'; const rebound = []
  f.editor.sessions[p] = f.editor.sessions[file]; f.content[p] = 'first'; f.provider.filesContent[p] = 'first'
  f.editor.discard(file); f.host.openedFiles = { [p]: p }
  f.editor.current = () => p; f.host.events = new EventEmitter(); f.host.currentFile = () => ''
  f.host.openFileContent = (...args) => rebound.push(args)
  f.restart(f.folders[0]); f.host.mode = 'browser'; f.host.openedFiles = {}; f.content[p] = 'browser bytes'
  await f.init(); f.host.mode = 'localhost'; f.host.events.emit('workspaceChanged')
  assert.deepEqual(rebound, [])
  // No local open/edit occurs between these connections; stale provider cache
  // is not evidence that this still-retained browser buffer became local.
  f.restart(f.folders[0]); f.host.mode = 'browser'
  await f.init(); f.host.mode = 'localhost'; f.host.events.emit('workspaceChanged')
  assert.deepEqual(rebound, []); assert.equal(f.content[p], 'browser bytes'); assert.equal(f.disk(0), 'first')
})

test('QA210 a localhost-looking browser path cannot acquire ownership on a second reconnect', async () => {
  const f = await fixture(); const rebound = []
  f.editor.current = () => file; f.host.events = new EventEmitter(); f.host.currentFile = () => ''
  f.host.openFileContent = (...args) => rebound.push(args)
  f.restart(f.folders[0]); f.host.mode = 'browser'; f.host.openedFiles = {}; f.content[file] = 'browser nested path bytes'
  await f.init(); f.host.mode = 'localhost'; f.host.events.emit('workspaceChanged')
  f.restart(f.folders[0]); f.host.mode = 'browser'; await f.init(); f.host.mode = 'localhost'; f.host.events.emit('workspaceChanged')
  assert.deepEqual(rebound, []); assert.equal(f.content[file], 'browser nested path bytes'); assert.equal(f.disk(0), 'first')
})

for (const change of ['none', 'typing', 'binding', 'session', 'selection', 'workspace', 'epoch', 'connection']) {
  test('QA250 verified local publication requires live draft ownership: ' + change, async () => {
    const f = await fixture(); let selected = file; let current = file
    f.editor.current = () => selected; f.host.currentFile = () => current
    f.content[file] = 'retained draft'; f.restart(f.folders[0]); await f.init()
    assert.equal(f.provider._isVerifiedWorkspaceCurrent?.(), true)
    if (change === 'typing') f.content[file] += ' newer typing'
    if (change === 'binding') current = ''
    if (change === 'session') f.editor.sessions[file] = {}
    if (change === 'selection') selected = 'another.md'
    if (change === 'workspace') f.host.mode = 'browser'
    if (change === 'epoch') f.provider._connectionEpoch++
    if (change === 'connection') f.provider._isReady = false
    assert.equal(f.provider._isVerifiedWorkspaceCurrent(), ['none', 'typing'].includes(change))
    assert.equal(f.disk(0), 'first', 'ownership proof itself never writes')
  })
}

for (const scenario of ['clean', 'browser']) {
  test('QA250 verified local publication cannot bypass ' + scenario + ' workspace retirement', async () => {
    const f = await fixture(); f.editor.current = () => file; f.host.currentFile = () => file
    if (scenario === 'browser') f.content[file] = 'retained draft'
    f.restart(f.folders[0]); if (scenario === 'browser') f.host.mode = 'browser'
    await f.init(); f.host.mode = 'localhost'
    assert.equal(f.provider._isVerifiedWorkspaceCurrent(), false)
    assert.equal(f.disk(0), 'first')
  })
}

for (const protection of ['folder-readonly', 'file-readonly', 'review']) {
  test('QA250 verified local publication retains ' + protection + ' protection', async () => {
    const f = await fixture(); f.editor.current = () => file; f.host.currentFile = () => file
    f.content[file] = 'retained draft'; f.restart(f.folders[0]); await f.init()
    if (protection === 'folder-readonly') f.provider._readOnlyMode = true
    if (protection === 'file-readonly') f.provider._readOnlyFiles[file] = 1
    if (protection === 'review') f.provider._reviewMode = true
    assert.equal(f.provider._isVerifiedWorkspaceCurrent(), false)
    assert.equal(f.disk(0), 'first')
  })
}

for (const scenario of ['saved', 'newer typing', 'false result', 'rpc error', 'binding changed', 'not current']) {
  test('QA250 verified local publication durably resumes its draft: ' + scenario, async () => {
    const f = await fixture(); let current = file; const saved = []
    f.editor.current = () => file; f.host.currentFile = () => current; f.host.emit = (...args) => saved.push(args)
    f.editor.unsavedSessions = new Set([file]); f.content[file] = 'retained draft'; f.restart(f.folders[0]); await f.init()
    const call = f.manager.call; const failure = new Error('synthetic save failure')
    f.manager.call = async (...args) => {
      if (args[1] !== 'setIfUnchanged') return call(...args)
      if (scenario === 'false result') return false
      if (scenario === 'rpc error') throw failure
      const result = await call(...args)
      if (scenario === 'newer typing') f.content[file] = 'newer typed draft'
      if (scenario === 'binding changed') current = ''
      return result
    }
    if (scenario === 'not current') current = ''
    assert.equal(typeof f.provider._resumeVerifiedWorkspace, 'function')
    const pending = f.provider._resumeVerifiedWorkspace()
    if (['false result', 'rpc error', 'binding changed'].includes(scenario)) {
      await assert.rejects(pending, error => scenario !== 'binding changed' || (error.fileWritten === true && /draft was saved/.test(error.message))); assert.equal(f.editor.unsavedSessions.has(file), true); assert.deepEqual(saved, [])
      if (scenario === 'binding changed') assert.equal(f.disk(0), 'retained draft')
    } else if (scenario === 'not current') {
      assert.equal(await pending, false); assert.equal(f.disk(0), 'first'); assert.deepEqual(saved, [])
    } else {
      assert.equal(await pending, true); assert.equal(f.disk(0), 'retained draft'); assert.deepEqual(saved, [['fileSaved', file]])
      assert.equal(f.editor.unsavedSessions.has(file), scenario === 'newer typing')
      if (scenario === 'newer typing') { assert.equal(f.content[file], 'newer typed draft'); await f.write(f.content[file]); assert.equal(f.disk(0), 'newer typed draft') }
    }
    if (['false result', 'rpc error'].includes(scenario)) assert.equal(f.disk(0), 'first')
    assert.equal(f.disk(1), 'second')
  })
}

test('QA250 verified local publication rejects false after an earlier CAS consumed the pending slot', async () => {
  const f = await fixture(); const saved = []
  f.editor.current = () => file; f.host.currentFile = () => file; f.host.emit = (...args) => saved.push(args)
  f.editor.unsavedSessions = new Set([file]); f.content[file] = 'retained draft'; f.restart(f.folders[0]); await f.init()
  await f.write(f.content[file]); assert.equal(f.disk(0), 'retained draft')
  f.content[file] = 'newer draft'
  const call = f.manager.call; f.manager.call = (...args) => args[1] === 'set' ? Promise.resolve(false) : call(...args)
  await assert.rejects(f.provider._resumeVerifiedWorkspace())
  assert.equal(f.disk(0), 'retained draft'); assert.equal(f.content[file], 'newer draft')
  assert.equal(f.editor.unsavedSessions.has(file), true); assert.deepEqual(saved, [])
})

// The real provider integration above already rejects false at its producer.
// Independently exercise the actual resume consumer's callback ACK contract;
// otherwise that newer producer guard masks deleting this consumer guard.
for (const acknowledgement of [false, undefined, true]) {
  test('QA250 verified local publication checks the consumer ACK contract: ' + String(acknowledgement), async () => {
    const f = await fixture(); const saved = []
    f.editor.current = () => file; f.host.currentFile = () => file; f.host.emit = (...args) => saved.push(args)
    f.editor.unsavedSessions = new Set([file]); f.content[file] = 'retained draft'; f.restart(f.folders[0]); await f.init()
    assert.equal(f.provider._isVerifiedWorkspaceCurrent(), true)
    const nativeSet = f.provider.set
    f.provider.set = async (path, content, callback) => { assert.equal(path, file); assert.equal(content, 'retained draft'); callback(null, acknowledgement); return acknowledgement }
    try {
      if (acknowledgement === true) {
        assert.equal(await f.provider._resumeVerifiedWorkspace(), true)
        assert.deepEqual(saved, [['fileSaved', file]])
        assert.equal(f.editor.unsavedSessions.has(file), false)
      } else {
        await assert.rejects(f.provider._resumeVerifiedWorkspace(), error => error.code === 'LOCAL_DRAFT_RECOVERY')
        assert.deepEqual(saved, [], 'a refused consumer ACK must never publish fileSaved')
        assert.equal(f.editor.unsavedSessions.has(file), true)
      }
      assert.equal(f.content[file], 'retained draft'); assert.equal(f.disk(0), 'first', 'the controlled consumer contract performs no native write')
    } finally { f.provider.set = nativeSet }
  })
}
