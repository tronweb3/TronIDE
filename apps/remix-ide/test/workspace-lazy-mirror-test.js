'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const browserFS = require('../src/assets/js/browserfs.min.js')
const { createInMemoryFileSystem, createDetachedFileSystem, installRootFileSystem } = require('../src/lib/workspace-storage/browserfs-factory')
const { createWorkspaceMirror, WORKSPACE_NOT_LOADED } = require('../src/lib/workspace-storage/lazy-workspaces')
const { scanTree } = require('../src/lib/workspace-storage/migration')
const { DurableMirrorController } = require('../src/lib/workspace-storage/durable-mirror')
const { createStorageService } = require('../src/lib/workspace-storage/bootstrap')
const call = (fs, method, ...args) => new Promise((resolve, reject) => fs[method](...args, (error, value) => error ? reject(error) : resolve(value)))

// Exercise the actual bundled BrowserFS API and AsyncMirror implementation.
// The backing filesystem is InMemory here: native transaction durability and
// startup timings are separate real-browser tests, not inferred from this fixture.
async function fixture () {
  const backend = await createInMemoryFileSystem(browserFS)
  const source = createDetachedFileSystem(browserFS, backend)
  for (const name of ['/.workspaces', '/.workspaces/current', '/.workspaces/未打开', '/.workspaces/未打开/empty', '/.workspaces/未打开/.git', '/.workspaces/未打开/.deps']) source.mkdirSync(name)
  source.writeFileSync('/.workspaces/current/A.txt', 'active bytes')
  source.writeFileSync('/.workspaces/未打开/B.bin', browserFS.BFSRequire('buffer').Buffer.from([0, 128, 255]))
  source.writeFileSync('/.workspaces/未打开/.git/object', 'git bytes')
  source.writeFileSync('/.workspaces/未打开/.deps/source.sol', 'dependency bytes')
  source.writeFileSync('/.marker', 'root metadata')
  const reads = []; const writes = []
  for (const method of ['stat', 'readdir', 'readFile']) {
    const original = backend[method].bind(backend)
    // AsyncMirror initialization requires an asynchronous backing store. Match
    // IndexedDB callback scheduling rather than recursively delivering the
    // synchronous InMemory adapter's callbacks in the initialization stack.
    backend[method] = (...args) => {
      reads.push([method, args[0]])
      const callback = args.pop()
      return original(...args, (...result) => queueMicrotask(() => callback(...result)))
    }
  }
  for (const method of ['writeFile', 'mkdir', 'rename', 'unlink', 'rmdir']) {
    const original = backend[method].bind(backend)
    backend[method] = (...args) => { writes.push([method, args[0]]); return original(...args) }
  }
  const mirror = await createWorkspaceMirror(browserFS, backend)
  const fs = createDetachedFileSystem(browserFS, mirror)
  const loader = mirror.workspaceLoader
  return { backend, source, reads, writes, mirror, fs, loader }
}

test('QA221 #9 initial hydration reads root metadata and workspace names, not inactive file contents', async () => {
  const f = await fixture()
  assert.equal(f.fs.readFileSync('/.marker', 'utf8'), 'root metadata')
  assert.deepEqual(f.fs.readdirSync('/.workspaces').sort(), ['current', '未打开'])
  assert.equal(f.fs.statSync('/.workspaces/未打开').isDirectory(), true)
  assert.equal(f.fs.existsSync('/.workspaces/未打开'), true)
  assert.equal(f.reads.filter(([method, name]) => method === 'readFile' && name.startsWith('/.workspaces/')).length, 0)
  assert.deepEqual(f.writes, [], 'hydration must never write back to the authoritative store')
  await f.loader.prepareWorkspace('current')
  assert.equal(f.fs.readFileSync('/.workspaces/current/A.txt', 'utf8'), 'active bytes')
  assert.equal(f.reads.some(([, name]) => name.startsWith('/.workspaces/未打开/')), false)
  assert.deepEqual(f.writes, [])
})

test('QA221 #9 unloaded synchronous content and mutations fail visibly, never report empty or absent', async () => {
  const f = await fixture()
  await f.loader.prepareWorkspace('current')
  const cold = error => error.code === WORKSPACE_NOT_LOADED
  const actions = [
    () => f.fs.readdirSync('/.workspaces/未打开'),
    () => f.fs.existsSync('/.workspaces/未打开/missing.txt'),
    () => f.fs.existsSync('/.workspaces/current/../未打开/B.bin'),
    () => f.fs.statSync('/.workspaces/未打开/B.bin'),
    () => f.fs.readFileSync('/.workspaces/未打开/B.bin'),
    () => f.fs.writeFileSync('/.workspaces/未打开/B.bin', 'do not overwrite'),
    () => f.fs.mkdirSync('/.workspaces/未打开/new-directory'),
    () => f.fs.unlinkSync('/.workspaces/未打开/B.bin'),
    () => f.fs.rmdirSync('/.workspaces/未打开'),
    () => f.fs.renameSync('/.workspaces/未打开', '/.workspaces/renamed'),
    () => f.fs.renameSync('/.workspaces', '/moved-workspaces'),
    () => f.fs.exists('/.workspaces/未打开/B.bin', () => assert.fail('absence-only callback cannot hide a loading error'))
  ]
  for (const action of actions) assert.throws(action, cold)
  assert.deepEqual(Array.from(f.source.readFileSync('/.workspaces/未打开/B.bin')), [0, 128, 255])
  assert.deepEqual(f.writes, [])
})

test('QA221 #9 asynchronous cold reads hydrate exact binary, Git, dependencies and empty folders on demand', async () => {
  const f = await fixture()
  assert.deepEqual(Array.from(await call(f.fs, 'readFile', '/.workspaces/未打开/B.bin')), [0, 128, 255])
  assert.equal(f.fs.readFileSync('/.workspaces/未打开/.git/object', 'utf8'), 'git bytes')
  assert.equal(f.fs.readFileSync('/.workspaces/未打开/.deps/source.sol', 'utf8'), 'dependency bytes')
  assert.deepEqual(f.fs.readdirSync('/.workspaces/未打开/empty'), [])
  assert.equal(f.fs.existsSync('/.workspaces/未打开/absent.txt'), false)
  assert.equal(f.loader.isWorkspaceReady('未打开'), true)
  assert.equal(f.loader.isWorkspaceReady('current'), false)
  assert.deepEqual(f.writes, [])
})

test('QA221 #9 concurrent demand loads share one read and do not expose partial content', async () => {
  const f = await fixture(); const original = f.backend.readFile
  let release; const gate = new Promise(resolve => { release = resolve })
  f.backend.readFile = (name, ...args) => name.endsWith('/B.bin') ? gate.then(() => original(name, ...args)) : original(name, ...args)
  const one = f.loader.prepareWorkspace('未打开'); const two = f.loader.prepareWorkspace('未打开')
  try {
    assert.ok(one === two, 'one workspace hydration flight is shared')
    assert.throws(() => f.fs.readdirSync('/.workspaces/未打开'), error => error.code === WORKSPACE_NOT_LOADED)
  } finally { release(); await Promise.allSettled([one, two]) }
  assert.equal(f.reads.filter(([method, name]) => method === 'readFile' && name.endsWith('/B.bin')).length, 1)
  assert.deepEqual(f.writes, [])
})

test('QA221 #9 read failure is retryable and never converts the unread workspace into an empty directory', async () => {
  const f = await fixture(); const original = f.backend.readFile
  f.backend.readFile = (name, ...args) => name.endsWith('/B.bin') ? args.at(-1)(new Error('synthetic read failure')) : original(name, ...args)
  await assert.rejects(call(f.fs, 'readdir', '/.workspaces/未打开'), /read failure/)
  assert.equal(f.loader.isWorkspaceReady('未打开'), false)
  assert.throws(() => f.fs.existsSync('/.workspaces/未打开/B.bin'), error => error.code === WORKSPACE_NOT_LOADED)
  assert.deepEqual(Array.from(f.source.readFileSync('/.workspaces/未打开/B.bin')), [0, 128, 255])
  f.backend.readFile = original
  assert.deepEqual(Array.from(await call(f.fs, 'readFile', '/.workspaces/未打开/B.bin')), [0, 128, 255])
  assert.deepEqual(f.writes, [])
})

test('QA221 #9 partial in-memory hydration failure stays guarded and retries without deleting authoritative bytes', async () => {
  const f = await fixture(); const open = f.mirror._sync.openSync
  f.mirror._sync.openSync = function (name, ...args) { if (name.endsWith('/B.bin')) throw new Error('synthetic memory write failure'); return open.call(this, name, ...args) }
  await assert.rejects(f.loader.prepareWorkspace('未打开'), /memory write failure/)
  assert.equal(f.loader.isWorkspaceReady('未打开'), false)
  assert.throws(() => f.fs.readdirSync('/.workspaces/未打开/.git'), error => error.code === WORKSPACE_NOT_LOADED)
  f.mirror._sync.openSync = open
  await f.loader.prepareWorkspace('未打开')
  assert.deepEqual(Array.from(f.fs.readFileSync('/.workspaces/未打开/B.bin')), [0, 128, 255])
  assert.deepEqual(f.writes, [])
})

test('QA221 #9 cold loading waits for existing durable writes and does not acknowledge new writes early', async () => {
  const f = await fixture(); const controller = new DurableMirrorController(f.backend).install(f.mirror)
  f.loader.setDurabilityBarrier(() => controller.whenIdle())
  await f.loader.prepareWorkspace('current')
  const write = f.backend.writeFile; let commit
  f.backend.writeFile = (...args) => { commit = () => write(...args) }
  f.fs.writeFileSync('/.workspaces/current/A.txt', 'queued active bytes')
  const readCount = f.reads.length; const pending = f.loader.prepareWorkspace('未打开')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.reads.length, readCount, 'cold read must not pass the persistence boundary')
  assert.equal(controller.getStatus().state, 'saving')
  commit(); await pending
  assert.equal(controller.getStatus().state, 'idle')
  assert.equal(f.source.readFileSync('/.workspaces/current/A.txt', 'utf8'), 'queued active bytes')
  assert.deepEqual(f.writes.map(([method]) => method), ['writeFile'], 'hydration did not replay any writes')
})

test('QA221 #9 async rename loads cold source before moving it; new workspace writes do not hydrate unrelated files', async () => {
  const f = await fixture()
  await call(f.fs, 'rename', '/.workspaces/未打开', '/.workspaces/renamed')
  assert.equal(f.fs.existsSync('/.workspaces/未打开'), false)
  assert.deepEqual(Array.from(f.fs.readFileSync('/.workspaces/renamed/B.bin')), [0, 128, 255])
  assert.equal(f.source.existsSync('/.workspaces/未打开'), false)
  assert.deepEqual(Array.from(f.source.readFileSync('/.workspaces/renamed/B.bin')), [0, 128, 255])
  f.fs.mkdirSync('/.workspaces/new'); f.fs.writeFileSync('/.workspaces/new/only.txt', 'new bytes')
  assert.equal(f.loader.isWorkspaceReady('current'), false)
  assert.equal(f.source.readFileSync('/.workspaces/new/only.txt', 'utf8'), 'new bytes')
})

test('QA221 #9 an explicit recursive export reads complete workspaces, while catalog reads remain shallow', async () => {
  const f = await fixture()
  assert.deepEqual(await call(f.fs, 'readdir', '/.workspaces'), ['current', '未打开'])
  assert.equal(f.loader.isWorkspaceReady('current'), false)
  const actual = await scanTree(f.fs, '/', { includeContent: true })
  const expected = await scanTree(f.source, '/', { includeContent: true })
  assert.equal(actual.fingerprint, expected.fingerprint)
  assert.equal(actual.fileCount, 5)
  assert.deepEqual(f.writes, [])
})

test('QA221 #9 global fs facade checks the current root, not a stale prior mirror', async () => {
  const f = await fixture(); const w = {}
  installRootFileSystem(browserFS, f.mirror, w)
  assert.throws(() => w.remixFileSystem.existsSync('/.workspaces/未打开/B.bin'), error => error.code === WORKSPACE_NOT_LOADED)
  const plain = await createInMemoryFileSystem(browserFS)
  installRootFileSystem(browserFS, plain, w)
  assert.equal(w.remixFileSystem.existsSync('/.workspaces/未打开/B.bin'), false)
  installRootFileSystem(browserFS, f.mirror, w)
  await f.loader.prepareWorkspace('未打开')
  assert.equal(w.remixFileSystem.existsSync('/.workspaces/未打开/B.bin'), true)
})

test('QA221 #9 path preparation rejects unsafe workspace names without reading or mutating storage', async () => {
  const f = await fixture(); const reads = f.reads.length
  for (const name of ['', '.', '..', '../other', '/current', 'a/b', 'a\\b', null]) {
    await assert.rejects(async () => f.loader.prepareWorkspace(name), /workspace name/i)
  }
  assert.equal(f.reads.length, reads); assert.deepEqual(f.writes, [])
})

function fileProvider (fixture, workspace) {
  const fs = require('node:fs')
  const Module = require('node:module')
  const ts = require('typescript')
  const filename = require.resolve('../src/app/files/fileProvider')
  const loaded = new Module(filename, module)
  loaded.filename = filename
  loaded.paths = Module._nodeModulePaths(require('node:path').dirname(filename))
  const original = loaded.require.bind(loaded)
  const stubs = {
    '@remix-project/core-plugin': {},
    '../ui/modal-dialog-custom': {},
    '../ui/tooltip': {},
    '@remix-project/remix-lib': { Storage: class { get () {} } }
  }
  loaded.require = name => name in stubs ? stubs[name] : original(name)
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, filename)
  global.window = { remixFileSystem: fixture.fs, tronideWorkspaceStorage: createStorageService({ mode: 'indexeddb-mirror', workspaceLoader: fixture.loader }) }
  const provider = new loaded.exports('browser')
  if (workspace) provider.removePrefix = path => '/.workspaces/' + workspace.name + '/' + path
  return provider
}

test('QA221 #9 browser provider reads cold contents and distinguishes missing paths from failed hydration', async () => {
  const f = await fixture(); const provider = fileProvider(f)
  assert.equal(await provider.exists('browser/.workspaces/current/A.txt'), true)
  assert.equal(await provider.exists('browser/.workspaces/current/absent.txt'), false)
  assert.equal(f.loader.isWorkspaceReady('未打开'), false)
  const read = (path) => call(provider, 'get', 'browser/.workspaces/未打开/' + path)
  const original = f.backend.readFile
  f.backend.readFile = (name, ...args) => name.endsWith('/B.bin') ? args.at(-1)(new Error('synthetic cold read failure')) : original(name, ...args)
  await assert.rejects(read('B.bin'), /cold read failure/)
  f.backend.readFile = original
  assert.equal(await read('.git/object'), 'git bytes')
  assert.equal(await read('missing.txt'), null)
  assert.deepEqual(f.writes, [])
})

test('QA221 #9 browser provider export includes cold binary/Git/dependency files and empty directories', async () => {
  const f = await fixture(); const provider = fileProvider(f)
  const files = new Map(); const directories = []
  await provider.copyFolderToJson('browser/.workspaces', item => files.set(item.path, item.rawBytes), item => directories.push(item.path))
  assert.equal(files.size, 4)
  assert.deepEqual(Array.from(files.get('/.workspaces/未打开/B.bin')), [0, 128, 255])
  assert.equal(files.get('/.workspaces/current/A.txt').toString(), 'active bytes')
  assert.equal(files.get('/.workspaces/未打开/.git/object').toString(), 'git bytes')
  assert.equal(files.get('/.workspaces/未打开/.deps/source.sol').toString(), 'dependency bytes')
  assert.ok(directories.includes('/.workspaces/未打开/empty'))
  assert.deepEqual(f.writes, [])
})

test('QA221 #9 provider reads and exports retain their captured raw scope across a hydration wait', async () => {
  const f = await fixture(); const workspace = { name: '未打开' }; const provider = fileProvider(f, workspace)
  const original = f.backend.readFile
  let release
  const gate = new Promise(resolve => { release = resolve })
  f.backend.readFile = (name, ...args) => name.endsWith('/B.bin') ? gate.then(() => original(name, ...args)) : original(name, ...args)
  const read = call(provider, 'get', '.git/object')
  const files = []
  const exporting = provider.copyFolderToJson('', item => files.push(item.path))
  workspace.name = 'current'
  release()
  assert.equal(await read, 'git bytes')
  await exporting
  assert.equal(files.length, 3)
  assert.ok(files.every(name => name.startsWith('/.workspaces/未打开/')))
  assert.equal(f.loader.isWorkspaceReady('current'), false)
})

function workspaceProvider (fixture) {
  const FileProvider = fileProvider(fixture).constructor
  const fs = require('node:fs')
  const Module = require('node:module')
  const filename = require.resolve('../src/app/files/workspaceFileProvider')
  const loaded = new Module(filename, module)
  loaded.filename = filename
  loaded.paths = Module._nodeModulePaths(require('node:path').dirname(filename))
  const original = loaded.require.bind(loaded)
  loaded.require = name => name === './fileProvider' ? FileProvider : name === '../../lib/last-workspace' ? { set () {} } : original(name)
  loaded._compile(fs.readFileSync(filename, 'utf8'), filename)
  return new loaded.exports()
}

test('QA221 #9 workspace export keeps source-relative names and exact bytes if selection changes while awaiting storage', async () => {
  const f = await fixture(); const provider = workspaceProvider(f)
  await provider.prepareWorkspace('未打开'); await provider.prepareWorkspace('current')
  provider.setWorkspace('未打开')
  const files = new Map(); const folders = []
  const pending = provider.copyFolderToJson('/', item => files.set(item.path, item.rawBytes), item => folders.push(item.path))
  provider.setWorkspace('current')
  const json = await pending
  assert.deepEqual(Object.keys(json).sort(), ['.deps', '.git', 'B.bin', 'empty'])
  assert.deepEqual(Object.keys(json['.git'].children), ['.git/object'])
  assert.equal(json['.git'].children['.git/object'].content, 'git bytes')
  assert.deepEqual(Array.from(files.get('B.bin')), [0, 128, 255])
  assert.equal(files.get('.deps/source.sol').toString(), 'dependency bytes')
  assert.ok(folders.includes('empty'))
  assert.equal(provider.getWorkspace(), 'current')
  assert.deepEqual(f.writes, [])
})

test('QA221 #9 delayed directory listings keep source-relative paths after a workspace selection change', async () => {
  const f = await fixture(); const provider = workspaceProvider(f)
  await provider.prepareWorkspace('未打开'); await provider.prepareWorkspace('current')
  provider.setWorkspace('未打开')
  const pending = call(provider, 'resolveDirectory', '/')
  provider.setWorkspace('current')
  assert.deepEqual(await pending, {
    '.deps': { isDirectory: true }, '.git': { isDirectory: true }, 'B.bin': { isDirectory: false }, empty: { isDirectory: true }
  })
  assert.equal(provider.getWorkspace(), 'current')
})
