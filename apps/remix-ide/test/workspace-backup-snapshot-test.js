'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const BrowserFS = require('../src/assets/js/browserfs.min.js')
const JSZip = require('jszip')
const native = path.join(__dirname, 'frontend-incremental-fixes-test.js')
const harness = new Module(native, module)
harness.filename = native
harness.paths = Module._nodeModulePaths(path.dirname(native))
const source = fs.readFileSync(native, 'utf8')
harness._compile(source.slice(0, source.indexOf('\ntest(')) + '\nmodule.exports = { FileManager, WorkspaceFileProvider, loadSource };', native)
const { FileManager, WorkspaceFileProvider, loadSource } = harness.exports
const backupTools = require('../src/lib/workspace-backup-name')

function fixture ({ review = true, current = '', drafts = { 'A.txt': 'DRAFT A', 'B.txt': 'DRAFT B' } } = {}) {
  BrowserFS.initialize(new BrowserFS.FileSystem.InMemory())
  const disk = BrowserFS.BFSRequire('fs')
  window.remixFileSystem = disk
  window.tronideWorkspaceStorage = null
  disk.mkdirSync('/.workspaces')
  disk.mkdirSync('/.workspaces/qa')
  disk.mkdirSync('/.workspaces/other')
  disk.mkdirSync('/.workspaces/qa/empty')
  for (const [name, content] of Object.entries({ 'A.txt': 'SAVED A', 'B.txt': 'SAVED B', 'literal.txt': 'data:text/plain;base64,T1JJR0lOQUw=', 'binary.bin': 'data:application/octet-stream;base64,AP8B' })) disk.writeFileSync('/.workspaces/qa/' + name, content)
  const provider = new WorkspaceFileProvider()
  provider.setWorkspace('qa')
  const state = { current, editorFile: 'A.txt', downloads: [], errors: [], reads: 0, writes: 0 }
  const buffers = new Map(Object.entries(drafts))
  const manager = Object.create(FileManager.prototype)
  Object.assign(manager, {
    mode: 'browser',
    _fileReadEpoch: 0,
    openedFiles: Object.fromEntries([...buffers.keys()].map(name => [name, {}])),
    _deps: { workspaceExplorer: provider, filesProviders: { workspace: provider, localhost: {}, browser: {} }, config: { get: () => state.current, set: (key, value) => { state.current = value } } },
    emit () {},
    editor: {
      current: () => state.editorFile,
      get: name => buffers.get(name),
      currentContent: () => buffers.get(state.editorFile),
      setText: (content, name) => buffers.set(name || state.editorFile, content),
      sessions: Object.fromEntries([...buffers.keys()].map(name => [name, {}]))
    }
  })
  manager._reviewMode = review
  const copy = provider.copyFolderToJson.bind(provider)
  provider.copyFolderToJson = (...args) => { state.reads++; return copy(...args) }
  const set = provider.set.bind(provider)
  provider.set = (...args) => { state.writes++; return set(...args) }
  const globals = { get: () => ({ api: { workspace: provider } }) }
  const plugin = { call: (name, method, ...args) => manager[method](...args) }
  function action (entry) {
    const relative = entry === 'home' ? '../src/app/ui/landing-page/landing-page.js' : '../../../libs/remix-ui/top-header/src/lib/top-header.js'
    const text = fs.readFileSync(path.join(__dirname, relative), 'utf8')
    const body = entry === 'home'
      ? text.slice(text.indexOf('    const downloadFiles = async'), text.indexOf('    const uploadFile =', text.indexOf('    const downloadFiles = async')))
      : text.slice(text.indexOf('  const backupWorkspace = async'), text.indexOf('  const renderWorkspaceLabel'))
    const args = {
      uiMessage: require('../../../libs/remix-ui/i18n/runtime').uiMessage,
      tooltip: message => state.errors.push(message),
      globalRegistry: globals,
      fileManager: manager,
      JSZip,
      ...backupTools,
      saveAs: blob => state.downloads.push(blob),
      runWorkspaceAction: fn => fn(),
      _deps: { fileProviders: { workspace: provider } },
      currentWorkspace: 'qa',
      LOCALHOST_WORKSPACE: 'localhost',
      NO_WORKSPACE: 'none',
      plugin,
      setWorkspaceMenuOpen () {}
    }
    // Execute the real UI handler, replacing only its platform dependencies.
    // eslint-disable-next-line no-new-func
    return new Function(...Object.keys(args), body + '\nreturn ' + (entry === 'home' ? 'downloadFiles' : 'backupWorkspace'))(...Object.values(args))
  }
  return { disk, provider, manager, buffers, state, action }
}

async function zipOf (blob) { return JSZip.loadAsync(Buffer.from(await blob.arrayBuffer()), { checkCRC32: true }) }

test('Home ZIP exports all inactive Review drafts without persisting them', async () => {
  const f = fixture()
  assert.equal(await f.action('home')(), true)
  assert.equal(f.state.downloads.length, 1)
  const zip = await zipOf(f.state.downloads[0])
  assert.equal(await zip.file('.workspaces/qa/A.txt').async('string'), 'DRAFT A')
  assert.equal(await zip.file('.workspaces/qa/B.txt').async('string'), 'DRAFT B')
  assert.equal(f.disk.readFileSync('/.workspaces/qa/A.txt', 'utf8'), 'SAVED A')
  assert.equal(f.disk.readFileSync('/.workspaces/qa/B.txt', 'utf8'), 'SAVED B')
  assert.equal(f.state.writes, 0)
})

test('Header uses the same full Review snapshot and preserves binary, literal data URLs and empty folders', async () => {
  const f = fixture({ drafts: { 'A.txt': 'DRAFT A', 'B.txt': 'DRAFT B', 'localhost/A.txt': 'LOCAL SECRET', 'browser/A.txt': 'EXTERNAL SECRET', '/.workspaces/other/A.txt': 'OTHER SECRET' } })
  await f.action('header')()
  const zip = await zipOf(f.state.downloads[0])
  assert.equal(await zip.file('.workspaces/qa/A.txt').async('string'), 'DRAFT A')
  assert.equal(await zip.file('.workspaces/qa/B.txt').async('string'), 'DRAFT B')
  assert.equal(await zip.file('.workspaces/qa/literal.txt').async('string'), 'data:text/plain;base64,T1JJR0lOQUw=')
  assert.deepEqual([...await zip.file('.workspaces/qa/binary.bin').async('uint8array')], [0, 255, 1])
  assert.ok(zip.files['.workspaces/qa/empty/'].dir)
  assert.ok(Object.keys(zip.files).every(name => !/localhost|browser|other/.test(name)))
  assert.equal(f.manager._reviewMode, true)
  assert.equal(f.state.writes, 0)
})

test('normal active export waits for real provider durability and never returns a blob after save failure', async () => {
  const f = fixture({ review: false, current: 'A.txt' })
  let finish
  window.tronideWorkspaceStorage = {
    mode: 'indexeddb-mirror',
    preparePath: async () => {},
    assertWorkspaceReady () {},
    assertWritable () {},
    checkpoint: () => 1,
    whenDurable: () => new Promise(resolve => { finish = resolve }),
    whenIdle: async () => {}
  }
  const pending = f.action('home')()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.state.writes, 1)
  assert.equal(f.state.reads, 0)
  assert.equal(f.state.downloads.length, 0)
  finish()
  assert.equal(await pending, true)
  const zip = await zipOf(f.state.downloads[0])
  assert.equal(await zip.file('.workspaces/qa/A.txt').async('string'), 'DRAFT A')
  assert.equal(await zip.file('.workspaces/qa/B.txt').async('string'), 'DRAFT B')
  assert.equal(f.disk.readFileSync('/.workspaces/qa/A.txt', 'utf8'), 'DRAFT A')
  assert.equal(f.disk.readFileSync('/.workspaces/qa/B.txt', 'utf8'), 'SAVED B', 'inactive overlay is not an extra write')

  const failed = fixture({ review: false, current: 'A.txt' })
  window.tronideWorkspaceStorage = { mode: 'indexeddb-mirror', preparePath: async () => {}, assertWorkspaceReady () {}, assertWritable () {}, checkpoint: () => 1, whenDurable: () => Promise.reject(new Error('native save failed')) }
  assert.equal(await failed.action('home')(), false)
  assert.match(failed.state.errors.at(-1), /native save failed/)
  assert.equal(failed.state.downloads.length, 0)
})

test('backup API permission decline reads no files and an approved retry returns the actual ZIP', async () => {
  const f = fixture()
  f.manager.currentRequest = { from: 'untrusted-backup-plugin' }
  f.manager.askUserPermission = async () => false
  await assert.rejects(f.manager.exportWorkspaceBackup(), /Permission denied exportWorkspaceBackup/)
  assert.equal(f.state.reads, 0)
  f.manager.askUserPermission = async () => true
  const backup = await f.manager.exportWorkspaceBackup()
  assert.equal(await (await zipOf(backup.blob)).file('.workspaces/qa/A.txt').async('string'), 'DRAFT A')
})

test('the invocation workspace stays bound across lazy loading and permission awaits', async () => {
  const f = fixture()
  const pending = f.manager.exportWorkspaceBackup()
  f.provider.setWorkspace('other')
  await assert.rejects(pending, /workspace or editor changed during backup/)
  assert.equal(f.state.reads, 0)

  const waiting = fixture()
  let permit
  waiting.manager.currentRequest = { from: 'untrusted-backup-plugin' }
  waiting.manager.askUserPermission = () => new Promise(resolve => { permit = resolve })
  const request = waiting.manager.exportWorkspaceBackup()
  waiting.provider.setWorkspace('other')
  permit(true)
  await assert.rejects(request, /workspace or editor changed during backup/)
  assert.equal(waiting.state.reads, 0)
})

test('real filesystem read errors and missing owned session files never produce a successful backup', async () => {
  for (const failure of ['read', 'missing']) {
    const f = fixture()
    const read = f.disk.readFileSync
    try {
      if (failure === 'read') {
        f.disk.readFileSync = (name, ...args) => {
          if (String(name).endsWith('/A.txt')) throw new Error('native read failure')
          return read.call(f.disk, name, ...args)
        }
      } else f.disk.unlinkSync('/.workspaces/qa/A.txt')
      assert.equal(await f.action('home')(), false)
      assert.equal(f.state.downloads.length, 0)
      assert.equal(f.state.errors.length, 2, 'progress followed by the real error, not a success')
      assert.equal(f.buffers.get('A.txt'), 'DRAFT A')
    } finally { f.disk.readFileSync = read }
  }
})

test('scope epochs and buffer identity are rechecked after actual ZIP generation', async () => {
  const generate = JSZip.prototype.generateAsync
  try {
    for (const drift of ['workspace', 'epoch', 'buffer']) {
      const f = fixture()
      JSZip.prototype.generateAsync = async function (...args) {
        const blob = await generate.apply(this, args)
        if (drift === 'workspace') f.provider.setWorkspace('other')
        if (drift === 'epoch') f.manager._fileReadEpoch++
        if (drift === 'buffer') f.buffers.set('A.txt', 'LATER EDIT')
        return blob
      }
      await assert.rejects(f.action('header')(), /workspace or editor changed during backup/)
      assert.equal(f.state.downloads.length, 0)
      assert.equal(f.state.writes, 0)
    }
  } finally { JSZip.prototype.generateAsync = generate }
})

test('both UI download boundaries reject a context replaced after the native exporter returned', async () => {
  for (const entry of ['home', 'header']) {
    const f = fixture()
    const exportBackup = f.manager.exportWorkspaceBackup.bind(f.manager)
    f.manager.exportWorkspaceBackup = async () => {
      const backup = await exportBackup()
      f.provider.setWorkspace('other')
      return backup
    }
    if (entry === 'home') assert.equal(await f.action(entry)(), false)
    else await assert.rejects(f.action(entry)(), /workspace changed during export/)
    assert.equal(f.state.downloads.length, 0)
  }
})

for (const entry of ['header', 'home']) {
  test(`QA221 raw binary: ${entry} ZIP preserves actual BrowserFS byte files, not only upload wrappers`, async () => {
    const f = fixture({ drafts: {} })
    const vectors = {
      'all-bytes.bin': Uint8Array.from({ length: 256 }, (_, i) => i),
      'invalid.bin': Uint8Array.from([0, 127, 128, 255]),
      'truncated.bin': Uint8Array.from([0xe2, 0x82]),
      'empty.bin': new Uint8Array(),
      'unicode.txt': new TextEncoder().encode('\ufeff中文😀\ufffd\r\n'),
      'ascii.txt': new TextEncoder().encode('literal ASCII\n')
    }
    for (const [name, bytes] of Object.entries(vectors)) f.disk.writeFileSync('/.workspaces/qa/' + name, Buffer.from(bytes))
    const walked = []
    const json = await f.provider.copyFolderToJson('/', file => walked.push(file))
    assert.ok(walked.every(file => typeof file.content === 'string'), 'existing consumers keep strings')
    assert.ok(!JSON.stringify(json).includes('rawBytes'), 'raw byte payload is not retained in returned JSON')
    await f.action(entry)()
    const zip = await zipOf(f.state.downloads[0])
    for (const [name, bytes] of Object.entries(vectors)) {
      assert.deepEqual([...await zip.file('.workspaces/qa/' + name).async('uint8array')], [...bytes], name)
      assert.deepEqual([...f.disk.readFileSync('/.workspaces/qa/' + name)], [...bytes], name + ' original unchanged')
    }
    assert.equal(await zip.file('.workspaces/qa/literal.txt').async('string'), 'data:text/plain;base64,T1JJR0lOQUw=')
    assert.deepEqual([...await zip.file('.workspaces/qa/binary.bin').async('uint8array')], [0, 255, 1], 'wrapped upload still decoded')
  })
}

for (const review of [false, true]) {
  test(`QA221 raw binary: unchanged opened bytes survive ${review ? 'Review' : 'normal'} active export`, async () => {
    const bytes = Buffer.from([0, 127, 128, 255])
    const f = fixture({ review, current: 'raw.bin', drafts: { 'raw.bin': bytes.toString('utf8') } })
    f.state.editorFile = 'raw.bin'
    f.disk.writeFileSync('/.workspaces/qa/raw.bin', bytes)
    await f.action('header')()
    assert.equal(f.state.downloads.length, 1)
    const zip = await zipOf(f.state.downloads[0])
    assert.deepEqual([...await zip.file('.workspaces/qa/raw.bin').async('uint8array')], [...bytes])
    assert.deepEqual([...f.disk.readFileSync('/.workspaces/qa/raw.bin')], [...bytes])
    if (review) {
      f.buffers.set('raw.bin', 'INTENTIONALLY EDITED TEXT\n')
      await f.action('header')()
      const edited = await zipOf(f.state.downloads[1])
      assert.equal(await edited.file('.workspaces/qa/raw.bin').async('string'), 'INTENTIONALLY EDITED TEXT\n')
      assert.deepEqual([...f.disk.readFileSync('/.workspaces/qa/raw.bin')], [...bytes], 'Review edit is not persisted')
    }
  })
}
