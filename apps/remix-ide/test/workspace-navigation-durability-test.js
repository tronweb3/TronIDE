'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const { EventEmitter } = require('node:events')
const native = path.join(__dirname, 'frontend-incremental-fixes-test.js')
const source = fs.readFileSync(native, 'utf8')
const harness = new Module(native, module)
harness.filename = native
harness.paths = Module._nodeModulePaths(path.dirname(native))
harness._compile(source.slice(0, source.indexOf('\ntest(')).replace('jsx: ts.JsxEmit.React }', 'jsx: ts.JsxEmit.React, esModuleInterop: true }') + '\nmodule.exports = { FileManager, loadSource };', native)
const { FileManager, loadSource } = harness.exports
const flush = () => new Promise(resolve => setImmediate(resolve))

function fixture (ManagerType = FileManager) {
  window.sessionStorage.clear()
  const disk = { A: { 'same.txt': 'A SAVED', 'other.txt': 'OTHER', 'remote.txt': 'REMOTE' }, B: { 'same.txt': 'B SAVED' } }
  const state = { workspace: 'A', generation: 1, file: '', editorFile: '', readOnly: false, review: new Map(), pending: null, hold: false }
  const buffers = new Map()
  const writes = []
  const provider = {
    event: new EventEmitter(),
    get workspace () { return state.workspace },
    getWorkspace: () => state.workspace,
    setWorkspace: name => { state.workspace = name; state.generation++ },
    captureMutationContext: () => ({ workspace: state.workspace, generation: state.generation }),
    isReviewModeEnabled: () => state.review.get(state.workspace) === true,
    setReviewMode: enabled => { state.review.set(state.workspace, enabled); state.generation++ },
    getPathFromUrl: () => '',
    isReadOnly: file => file === 'remote.txt',
    get: (file, callback) => callback(null, disk[state.workspace][file]),
    set (file, content, callback) {
      assert.equal(provider.isReviewModeEnabled(), false, 'Review must never reach a write')
      assert.equal(provider.isReadOnly(file), false, 'external read-only sources must never reach a write')
      const workspace = state.workspace
      writes.push({ workspace, file, content })
      const done = () => { disk[workspace][file] = content; callback?.(null); return true }
      if (state.hold) {
        state.hold = false
        return new Promise(resolve => { state.pending = () => resolve(done()) })
      }
      done()
    }
  }
  const editor = {
    sessions: {},
    readOnlySessions: {},
    current: () => state.editorFile,
    get: file => buffers.get(file || state.editorFile),
    open: (file, content) => { buffers.set(file, content); state.editorFile = file; editor.sessions[file] ||= {}; editor.readOnlySessions[file] ||= false },
    openReadOnly: (file, content) => { if (!buffers.has(file)) buffers.set(file, content); state.editorFile = file; editor.sessions[file] ||= {}; editor.readOnlySessions[file] = true },
    setWorkspaceReviewMode: enabled => { state.readOnly = enabled || Boolean(editor.readOnlySessions[state.editorFile]) },
    editor: { setReadOnly: enabled => { state.readOnly = enabled }, getReadOnly: () => state.readOnly }
  }
  class Manager extends ManagerType {
    init () { this._deps = { workspaceExplorer: provider, config: { get: () => state.file, set: (_, value) => { state.file = value } } } }
    emit () {}
    fileProviderOf () { return provider }
    async isFile (file) { return Object.prototype.hasOwnProperty.call(disk[state.workspace], file) }
  }
  const manager = new Manager(editor, {})
  return { disk, state, provider, editor, manager, buffers, writes }
}

async function mountWorkspace (f, overrides = {}) {
  Object.defineProperty(global, 'navigator', { configurable: true, writable: true, value: window.navigator })
  global.getComputedStyle = window.getComputedStyle.bind(window)
  window.gtag = () => {}
  const React = require('react')
  const ReactDOM = require('react-dom')
  const { act } = require('react-dom/test-utils')
  const load = (file, stubs) => loadSource(path.resolve(__dirname, '../../../', file), stubs)
  const i18nReact = load('libs/remix-ui/i18n/react.tsx')
  const { Workspace } = load('libs/remix-ui/workspace/src/lib/remix-ui-workspace.tsx', {
    '../../../i18n/react': i18nReact,
    './remix-ui-workspace.css': {},
    '@remix-ui/file-explorer': { FileExplorer: () => null },
    '@remix-ui/modal-dialog': { ModalDialog: () => null },
    '@remix-ui/toaster': { Toaster: () => null },
    'antd/lib/tooltip': ({ children }) => children,
    '@remix-project/remix-lib': { workspace: {} }
  })
  const root = document.createElement('div')
  document.body.append(root)
  const request = {}
  await act(async () => ReactDOM.render(React.createElement(Workspace, {
    workspaces: ['A', 'B'],
    initialWorkspace: 'A',
    request,
    workspace: f.provider,
    fileManager: f.manager,
    localhost: { event: new EventEmitter(), isConnected: () => false },
    plugin: { getWorkspaces () {} },
    setWorkspace: async () => f.manager._publishReviewModeState(),
    ...overrides
  }), root))
  return { request, close: async () => { await act(async () => ReactDOM.unmountComponentAtNode(root)); root.remove() } }
}

test('QA221 #9 automatic fallback loading cannot override a later explicit selection', async () => {
  const f = fixture()
  f.state.workspace = null
  let release
  f.provider.prepareWorkspace = name => name === 'B' ? new Promise(resolve => { release = resolve }) : Promise.resolve()
  const view = await mountWorkspace(f, { initialWorkspace: null, workspaces: ['B', 'A'] })
  try {
    assert.equal(typeof release, 'function')
    assert.equal(f.state.workspace, null, 'fallback must not bind before hydration')
    await view.request.setWorkspace('A')
    release(); await flush()
    assert.equal(f.state.workspace, 'A', 'late fallback must not rebind or restamp the selection')
    assert.equal(view.request.getCurrentWorkspace().name, 'A')
  } finally { release?.(); await view.close() }
})

test('QA221 #9 a failed cold workspace load preserves the source binding, tabs and unsaved editor', async () => {
  const f = fixture()
  await f.manager.openFile('same.txt')
  const view = await mountWorkspace(f)
  f.buffers.set('same.txt', 'UNSAVED DURING LOAD')
  const requested = []
  f.provider.prepareWorkspace = async name => { requested.push(name); throw new Error('synthetic cold read failure') }
  try {
    await assert.rejects(view.request.setWorkspace('B'), /cold read failure/)
    assert.deepEqual(requested, ['B'])
    assert.equal(f.state.workspace, 'A')
    assert.equal(f.editor.get('same.txt'), 'UNSAVED DURING LOAD')
    assert.deepEqual(Object.keys(f.manager.openedFiles), ['same.txt'])
    assert.deepEqual(f.writes, [], 'failed target reads must not save or close the source')
    f.provider.prepareWorkspace = async () => {}
    await view.request.setWorkspace('B')
    assert.equal(f.disk.A['same.txt'], 'UNSAVED DURING LOAD', 'retry saves before rebinding')
    assert.equal(f.state.workspace, 'B')
  } finally { await view.close() }
})

test('QA221 #9 cold workspace loading holds the navigation lease and rejects a stale completion', async () => {
  const f = fixture()
  await f.manager.openFile('same.txt')
  const view = await mountWorkspace(f)
  let release
  f.provider.prepareWorkspace = () => new Promise(resolve => { release = resolve })
  try {
    const transition = view.request.setWorkspace('B')
    await flush()
    assert.equal(typeof release, 'function')
    assert.equal(f.state.workspace, 'A')
    assert.deepEqual(Object.keys(f.manager.openedFiles), ['same.txt'])
    await assert.rejects(view.request.setWorkspace('A'), /already in progress/)
    f.manager.assertWorkspaceMutationToken = () => { throw new Error('synthetic expired navigation lease') }
    release()
    await assert.rejects(transition, /expired navigation lease/)
    assert.equal(f.state.workspace, 'A')
    assert.deepEqual(Object.keys(f.manager.openedFiles), ['same.txt'])
    assert.deepEqual(f.writes, [])
  } finally { release?.(); await view.close() }
})

test('QA221 #9 inactive workspace rename waits for loading and rechecks the mutation lease', async () => {
  const f = fixture()
  const FilePanel = loadFilePanel()
  const panel = Object.create(FilePanel.prototype)
  const moved = []; const requested = []
  let release
  panel._deps = {
    fileManager: f.manager,
    fileProviders: {
      workspace: { getWorkspace: () => 'A', workspacesPath: '.workspaces', prepareWorkspace: name => { requested.push(name); return new Promise(resolve => { release = resolve }) } },
      browser: { rename: async (...args) => { moved.push(args) } }
    }
  }
  panel.workspaceExists = async () => false
  panel._workspaceMutation = () => ({ token: 1, owned: false })
  f.manager.assertWorkspaceMutationToken = () => true
  const rename = panel.renameWorkspace('B', 'Renamed', 1)
  await flush()
  assert.deepEqual(requested, ['B'])
  assert.deepEqual(moved, [])
  f.manager.assertWorkspaceMutationToken = () => { throw new Error('synthetic expired rename lease') }
  release()
  await assert.rejects(rename, /expired rename lease/)
  assert.deepEqual(moved, [])
})

test('QA221 #9 active rename retains its own editor lock without rejecting its mutation lease', async () => {
  Object.defineProperty(global, 'navigator', { configurable: true, writable: true, value: window.navigator })
  const f = fixture()
  await f.manager.openFile('same.txt')
  f.buffers.set('same.txt', 'DRAFT BEFORE RENAME')
  const panel = Object.create(loadFilePanel().prototype)
  const moved = []
  f.provider.workspacesPath = '.workspaces'
  f.provider.prepareWorkspace = async () => {}
  panel._deps = { fileManager: f.manager, fileProviders: { workspace: f.provider, browser: { rename: async (...args) => { assert.equal(f.state.readOnly, true); moved.push(args) } } } }
  panel.workspaceExists = async () => false
  panel._workspaceMutation = (_action, token) => ({ token, owned: false })
  const token = f.manager.beginWorkspaceMutation('rename workspaces')
  try {
    await panel.renameWorkspace('A', 'Renamed', token)
    assert.equal(moved.length, 1)
    assert.equal(f.disk.A['same.txt'], 'DRAFT BEFORE RENAME')
    assert.equal(f.state.readOnly, false, 'the owner releases its editor lock after rename')
  } finally { f.manager.endWorkspaceMutation(token) }
})

test('QA198 checked save in Review accepts only durably unchanged buffers and Home', async () => {
  const f = fixture()
  await f.manager.openFile('same.txt')
  f.manager.setReviewMode(true)
  assert.equal(await f.manager._saveCurrentFileChecked(), true)
  assert.deepEqual(f.writes, [])
  f.buffers.set('same.txt', 'UNSAVED REVIEW DRAFT')
  await assert.rejects(f.manager._saveCurrentFileChecked(), /Review mode/)
  assert.equal(f.disk.A['same.txt'], 'A SAVED')
  f.state.file = ''; f.state.editorFile = ''
  assert.equal(await f.manager._saveCurrentFileChecked(), true)
})

test('QA198 Review clean-buffer proof rejects a read invalidated by a workspace switch', async () => {
  const f = fixture()
  await f.manager.openFile('same.txt')
  f.manager.setReviewMode(true)
  let release
  f.provider.get = (_file, done) => { release = () => done(null, 'A SAVED') }
  const save = f.manager._saveCurrentFileChecked()
  await flush()
  assert.equal(typeof release, 'function', 'the actual saved bytes are read, not an editor echo')
  f.provider.setWorkspace('B')
  release()
  await assert.rejects(save, /changed|changing/i)
  assert.deepEqual(f.writes, [])
})

function loadFilePanel () {
  return loadFilePanelWithExamples()
}

function loadFilePanelWithExamples (examplesError) {
  return loadSource('app/panels/file-panel.js', {
    '@remixproject/engine-web': { ViewPlugin: class {} },
    '@remix-ui/workspace': {},
    '../../lib/helper': { checkSpecialChars: () => false, checkSlash: () => false },
    '../files/remixd-handle.js': {},
    '../files/git-handle.js': {},
    '../files/slither-handle.js': {},
    '../../global/registry': {},
    '../editor/examples': {},
    get '../editor/examples.js' () {
      if (examplesError) throw examplesError
      return { default: {} }
    },
    '@remix-project/remix-lib': { workspace: {} },
    '../../lib/gist-handler': {},
    '../../lib/query-params': {},
    '../../lib/last-workspace': {},
    '../ui/modal-dialog-custom': {}
  })
}

test('QA251 #34 actual FilePanel create and rollback consumers retain scoped clone correlation', async () => {
  const f = fixture(); const FilePanel = loadFilePanel(); const panel = Object.create(FilePanel.prototype)
  panel._deps = { fileManager: f.manager, fileProviders: { workspace: {} } }
  panel.askUserPermission = async () => true
  panel.workspaceExists = async () => false
  panel.processCreateWorkspace = async () => {}
  const observed = []
  panel.request = { setWorkspace: async () => { observed.push(f.manager._workspaceMutationSource) } }
  for (const caller of ['gitPanel', 'externalPlugin']) {
    panel.currentRequest = { from: caller }
    await panel.createWorkspace('qa251-clone', false, undefined, 'clone-251')
    await panel.setWorkspace('original', true, true, undefined, 'clone-251')
    const expected = caller === 'gitPanel' ? { from: 'gitPanel', cloneTransitionId: 'clone-251' } : caller
    assert.deepEqual(observed.slice(-2), [expected, expected])
    assert.equal(f.manager._workspaceMutationSource, null)
    assert.equal(f.manager._workspaceMutationOwner, null)
  }
})

test('native workspace leases publish the real caller without leaking or transferring their token', () => {
  Object.defineProperty(global, 'navigator', { configurable: true, writable: true, value: window.navigator })
  const previousCustomEvent = global.CustomEvent
  global.CustomEvent = window.CustomEvent
  const f = fixture()
  const FilePanel = loadFilePanel()
  const panel = Object.create(FilePanel.prototype)
  panel._deps = { fileManager: f.manager }
  panel.currentRequest = { from: 'aiPanel' }
  const observed = []
  const listen = event => observed.push(event.detail)
  window.addEventListener('tronideReviewModeChanged', listen)
  try {
    const owner = panel._workspaceMutation('create workspaces')
    f.manager._publishReviewModeState()
    assert.equal(observed.at(-1).workspaceMutationSource, 'aiPanel')
    assert.equal(observed.at(-1).token, undefined)
    assert.equal(observed.at(-1).workspaceMutationOwner, undefined)
    panel.currentRequest = { from: 'workspace' }
    assert.equal(panel._workspaceMutation('switch workspaces', owner.token).owned, false)
    assert.throws(() => panel._workspaceMutation('switch workspaces'), /already in progress/)
    assert.throws(() => f.manager.setReviewMode(true), /Wait for the workspace operation/)
    assert.equal(f.manager.endWorkspaceMutation(owner.token + 1), false)
    f.manager._publishReviewModeState()
    assert.equal(observed.at(-1).workspaceMutationSource, 'aiPanel', 'nested callbacks and wrong tokens do not replace the owner')
    f.manager.endWorkspaceMutation(owner.token)
    f.manager._publishReviewModeState()
    assert.equal(observed.at(-1).workspaceMutationSource, null)
    const manual = f.manager.beginWorkspaceMutation('switch workspaces')
    f.manager._publishReviewModeState()
    assert.equal(observed.at(-1).workspaceMutationSource, null, 'manual navigation never inherits the prior AI caller')
    f.manager.endWorkspaceMutation(manual)
  } finally {
    window.removeEventListener('tronideReviewModeChanged', listen)
    global.CustomEvent = previousCustomEvent
  }
})

function localFixture () {
  class FileProvider {
    constructor (name) { this.type = name; this.event = new EventEmitter() }
    removePrefix (file) { return file.replace(/^localhost\//, '') }
    getPathFromUrl () { return '' }
  }
  const LocalProvider = loadSource('app/files/remixDProvider.js', { './fileProvider': FileProvider })
  const saved = { 'same.txt': 'LOCAL SAVED', 'other.txt': 'LOCAL OTHER', 'protected.txt': 'PROTECTED' }
  const rpc = { calls: [], failRead: false, holdCAS: false, unsupported: false, finishCAS: null, token: 'native-context', afterRead: null }
  const provider = new LocalProvider({
    on () {},
    async call (_plugin, method, args) {
      rpc.calls.push(method)
      if (method === 'get') {
        if (rpc.failRead) throw new Error('native read offline')
        const content = saved[args.path]
        if (rpc.afterRead) { const changed = rpc.afterRead; rpc.afterRead = null; changed() }
        return { content, readonly: false }
      }
      if (method === 'getMutationContext') return rpc.unsupported ? undefined : rpc.token
      if (method === 'setIfUnchanged') {
        if (rpc.holdCAS) return new Promise(resolve => { rpc.finishCAS = resolve })
        if (args.mutationToken !== rpc.token || saved[args.path] !== args.expectedContent) return false
        saved[args.path] = args.content
        return true
      }
      if (method === 'set') { saved[args.path] = args.content; return true }
      throw new Error('Unexpected local RPC: ' + method)
    }
  })
  provider._isReady = true
  const f = fixture()
  f.manager.fileProviderOf = () => provider
  f.manager._deps.localhostExplorer = provider
  f.manager.setMode('localhost')
  return { ...f, local: provider, saved, rpc }
}

test('real workspace navigation rejects a stale save ACK and permits a fresh retry', async () => {
  const f = fixture()
  await f.manager.openFile('same.txt')
  const view = await mountWorkspace(f)
  try {
    f.buffers.set('same.txt', 'BEFORE SAVE')
    f.state.hold = true
    const switching = view.request.setWorkspace('B')
    await flush()
    f.buffers.set('same.txt', 'LATER INPUT')
    f.state.pending()
    await assert.rejects(switching, /file changed while saving/i)
    assert.equal(f.state.workspace, 'A')
    assert.equal(f.editor.get('same.txt'), 'LATER INPUT')
    assert.deepEqual(Object.keys(f.manager.openedFiles), ['same.txt'])
    await view.request.setWorkspace('B')
    await f.manager.openFile('same.txt')
    assert.equal(f.editor.get('same.txt'), 'B SAVED')
    await view.request.setWorkspace('A')
    assert.equal(f.editor.get('same.txt'), 'LATER INPUT')
    assert.equal(f.disk.A['same.txt'], 'LATER INPUT')
  } finally { await view.close() }
})

test('real workspace rename rejects later input before moving its root', async () => {
  const f = fixture()
  await f.manager.openFile('same.txt')
  const FilePanel = loadFilePanel()
  const panel = Object.create(FilePanel.prototype)
  const moved = []
  panel._deps = { fileManager: f.manager, fileProviders: { workspace: { getWorkspace: () => 'A', workspacesPath: '.workspaces' }, browser: { rename: async (...args) => { moved.push(args) } } } }
  panel.workspaceExists = async () => false
  panel._workspaceMutation = () => ({ token: 1, owned: false })
  f.manager.assertWorkspaceMutationToken = () => true
  f.buffers.set('same.txt', 'BEFORE SAVE')
  f.state.hold = true
  const renaming = panel.renameWorkspace('A', 'Renamed', 1)
  await flush()
  f.buffers.set('same.txt', 'LATER INPUT')
  f.state.pending()
  await assert.rejects(renaming, /file changed while saving/i)
  assert.deepEqual(moved, [])
  assert.equal(f.editor.get('same.txt'), 'LATER INPUT')
  await panel.renameWorkspace('A', 'Renamed', 1)
  assert.equal(moved.length, 1)
  assert.equal(f.disk.A['same.txt'], 'LATER INPUT')
})

test('Review file navigation retains a pre-existing dirty session without writing', async () => {
  const f = fixture()
  await f.manager.openFile('same.txt')
  f.buffers.set('same.txt', 'PRIVATE UNSAVED REVIEW')
  f.manager.setReviewMode(true)
  await f.manager.openFile('other.txt')
  await f.manager.openFile('same.txt')
  assert.equal(f.editor.get('same.txt'), 'PRIVATE UNSAVED REVIEW')
  f.manager.openFileContent('same.txt', 'OLDER DISK CONTENT')
  assert.equal(f.editor.get('same.txt'), 'PRIVATE UNSAVED REVIEW')
  assert.equal(f.disk.A['same.txt'], 'A SAVED')
  assert.deepEqual(f.writes, [])
  await f.manager.setReviewMode(false)
  await f.manager.saveCurrentFileChecked()
  assert.equal(f.disk.A['same.txt'], 'PRIVATE UNSAVED REVIEW')
})

test('Review workspace navigation keeps unsaved buffers visible and allows an explicit save and retry', async () => {
  const f = fixture()
  await f.manager.openFile('same.txt')
  const view = await mountWorkspace(f)
  try {
    f.buffers.set('same.txt', 'PRIVATE UNSAVED REVIEW')
    f.manager.setReviewMode(true)
    await assert.rejects(view.request.setWorkspace('B'), /Turn Review mode off and save/)
    assert.equal(f.state.workspace, 'A')
    assert.equal(f.editor.get('same.txt'), 'PRIVATE UNSAVED REVIEW')
    assert.equal(f.state.readOnly, true)
    assert.equal(f.disk.A['same.txt'], 'A SAVED')
    assert.deepEqual(f.writes, [], 'no write to protected source')
    assert.ok(!window.sessionStorage.getItem('tronide.editor-tabs.v1').includes('PRIVATE UNSAVED REVIEW'))
    await f.manager.setReviewMode(false)
    await f.manager.saveCurrentFileChecked()
    await view.request.setWorkspace('B')
    await f.manager.openFile('same.txt')
    assert.equal(f.editor.get('same.txt'), 'B SAVED')
    await view.request.setWorkspace('A')
    assert.equal(f.editor.get('same.txt'), 'PRIVATE UNSAVED REVIEW')
    assert.equal(f.disk.A['same.txt'], 'PRIVATE UNSAVED REVIEW')
  } finally { await view.close() }
})

test('only the final root rename is locked, and success or failure restores editing', async () => {
  for (const fail of [false, true]) {
    const f = fixture()
    await f.manager.openFile('same.txt')
    const FilePanel = loadFilePanel()
    const panel = Object.create(FilePanel.prototype)
    let finish
    panel._deps = {
      fileManager: f.manager,
      fileProviders: {
        workspace: { getWorkspace: () => 'A', workspacesPath: '.workspaces' },
        browser: { rename: () => new Promise((resolve, reject) => { finish = () => fail ? reject(new Error('rename failed')) : resolve() }) }
      }
    }
    panel.workspaceExists = async () => false
    panel._workspaceMutation = () => ({ token: 1, owned: false })
    f.manager.assertWorkspaceMutationToken = () => true
    f.state.hold = true
    const renamed = panel.renameWorkspace('A', 'Renamed', 1)
    await flush()
    assert.equal(f.state.readOnly, false, 'typing remains available throughout the save')
    f.state.pending()
    await flush()
    assert.equal(f.state.readOnly, true, 'the final root mutation alone is read-only')
    assert.equal(f.manager.saveCurrentFile(), false, 'a late autosave cannot recreate the old root')
    await assert.rejects(f.manager.saveCurrentFileChecked(), /workspace change is in progress/)
    assert.equal(await f.manager.openFile('other.txt'), false)
    assert.equal(f.manager.openFileContent('other.txt', 'stale'), false)
    if (fail) f.editor.storagePaused = true
    finish()
    if (fail) await assert.rejects(renamed, /rename failed/)
    else await renamed
    assert.equal(f.state.readOnly, fail, 'release must not override storage failure protection')
    assert.equal(f.state.file, 'same.txt')
  }
})

test('read-only external sources are checked without writing; dirty protected contents stay open', async () => {
  const f = fixture()
  await f.manager.openFile('remote.txt')
  assert.equal(f.editor.readOnlySessions['remote.txt'], true)
  await f.manager.prepareWorkspaceChange()
  assert.deepEqual(f.writes, [])
  f.buffers.set('remote.txt', 'OLDER PRE-READONLY EDIT')
  await assert.rejects(f.manager.prepareWorkspaceChange(), /This file has unsaved changes/)
  assert.equal(f.editor.get('remote.txt'), 'OLDER PRE-READONLY EDIT')
  assert.equal(f.disk.A['remote.txt'], 'REMOTE')
  f.manager.setReviewMode(true)
  await f.manager.openFile('other.txt')
  await f.manager.openFile('remote.txt')
  assert.equal(f.editor.get('remote.txt'), 'OLDER PRE-READONLY EDIT')
  assert.equal(f.editor.readOnlySessions['remote.txt'], true)
  assert.deepEqual(f.writes, [])
})

test('Review navigation from Home checks inactive drafts; clean Review remains navigable', async () => {
  const f = fixture()
  await f.manager.openFile('same.txt')
  const view = await mountWorkspace(f)
  try {
    f.manager.setReviewMode(true)
    await view.request.setWorkspace('B')
    await f.manager.openFile('same.txt')
    f.manager.setReviewMode(true)
    await f.manager.setReviewMode(false)
    await view.request.setWorkspace('A')
    assert.equal(f.manager._getReviewModeState().enabled, true, 'B mode changes do not alter A')
    f.buffers.set('same.txt', 'INACTIVE DRAFT')
    f.manager.unselectCurrentFile()
    await assert.rejects(view.request.setWorkspace('B'), /Turn Review mode off and save/)
    assert.equal(f.state.workspace, 'A')
    assert.equal(f.editor.get('same.txt'), 'INACTIVE DRAFT')
    assert.equal(f.disk.A['same.txt'], 'A SAVED')
    assert.equal(f.disk.B['same.txt'], 'B SAVED')
    assert.ok(f.writes.every(write => write.workspace !== 'A'))
  } finally { await view.close() }
})

test('unreadable Review files reject workspace navigation without closing or writing', async () => {
  const f = fixture()
  await f.manager.openFile('same.txt')
  f.manager.setReviewMode(true)
  f.provider.get = (_file, callback) => callback(new Error('read failed'))
  await assert.rejects(f.manager.prepareWorkspaceChange(), /read failed/)
  assert.equal(f.state.workspace, 'A')
  assert.equal(f.editor.get('same.txt'), 'A SAVED')
  assert.ok(f.manager.openedFiles['same.txt'])
  assert.deepEqual(f.writes, [])
})

test('workspace change failures preserve editors and reject identity changes before closing', async () => {
  for (const mutation of ['save-failure', 'selection', 'generation']) {
    const f = fixture()
    await f.manager.openFile('same.txt')
    f.buffers.set('same.txt', 'UNSAVED')
    f.state.hold = true
    if (mutation === 'save-failure') f.provider.set = () => Promise.reject(new Error('disk full'))
    const changing = f.manager.prepareWorkspaceChange()
    const rejected = assert.rejects(changing, mutation === 'save-failure' ? /disk full/ : /file changed while saving/i)
    await flush()
    if (mutation === 'selection') f.state.file = 'other.txt'
    if (mutation === 'generation') f.state.generation++
    if (mutation !== 'save-failure') f.state.pending()
    await rejected
    assert.equal(f.editor.get('same.txt'), 'UNSAVED')
    assert.ok(f.manager.openedFiles['same.txt'])
  }
})

test('lazy checked-save keeps its invocation snapshot and rejects changes before writing', async () => {
  for (const change of ['typing', 'workspace', 'review']) {
    const f = fixture()
    await f.manager.openFile('same.txt')
    const saving = f.manager.saveCurrentFileChecked()
    if (change === 'typing') f.buffers.set('same.txt', 'LATER INPUT')
    if (change === 'workspace') f.provider.setWorkspace('B')
    if (change === 'review') f.manager.setReviewMode(true)
    await assert.rejects(saving, /session is changing/)
    assert.deepEqual(f.writes, [])
    assert.equal(f.disk.A['same.txt'], 'A SAVED')
    assert.equal(f.disk.B['same.txt'], 'B SAVED')
  }
})

test('extracted checked-save preserves callback and authoritative Promise settlement', async () => {
  for (const mode of ['callback', 'promise', 'return-false', 'promise-false', 'throw', 'callback-error']) {
    const f = fixture()
    await f.manager.openFile('same.txt')
    const calls = []
    f.manager.emit = (event, file) => calls.push([event, file])
    let finish
    f.provider.set = function (_file, _content, callback) {
      if (mode === 'throw') throw new Error('disk full')
      if (mode === 'callback-error') return callback(new Error('disk full'))
      callback(null)
      if (mode === 'return-false') return false
      if (mode.startsWith('promise')) return new Promise(resolve => { finish = () => resolve(mode !== 'promise-false') })
    }
    const saving = f.manager.saveCurrentFileChecked()
    const checking = ['callback', 'promise'].includes(mode) ? saving : assert.rejects(saving, /disk full|Could not save/)
    await flush()
    if (finish) {
      assert.deepEqual(calls, [], 'a synchronous callback cannot outrun the returned Promise')
      finish()
    }
    await checking
    assert.deepEqual(calls, ['callback', 'promise'].includes(mode) ? [['fileSaved', 'same.txt']] : [])
  }
})

test('leaving Review saves only dirty inactive sessions without hiding clean provider updates', async () => {
  const f = fixture()
  await f.manager.openFile('same.txt')
  f.buffers.set('same.txt', 'PRIVATE DRAFT')
  f.manager.setReviewMode(true)
  await f.manager.openFile('other.txt')
  f.writes.length = 0
  await f.manager.setReviewMode(false)
  assert.equal(f.manager._reviewMode, false)
  assert.equal(f.state.readOnly, false)
  assert.deepEqual(f.writes, [{ workspace: 'A', file: 'same.txt', content: 'PRIVATE DRAFT' }])
  await f.manager.openFile('same.txt')
  assert.equal(f.editor.get('same.txt'), 'PRIVATE DRAFT')
  assert.equal(f.disk.A['same.txt'], 'PRIVATE DRAFT')
  f.disk.A['other.txt'] = 'UPDATED BY PROVIDER'
  await f.manager.openFile('other.txt')
  assert.equal(f.editor.get('other.txt'), 'UPDATED BY PROVIDER', 'clean inactive sessions never mask accepted external writes')
})

test('Review exit retains all sessions on partial save failure and retries without undoing accepted saves', async () => {
  const f = fixture()
  await f.manager.openFile('same.txt')
  await f.manager.openFile('other.txt')
  f.buffers.set('same.txt', 'FIRST DRAFT')
  f.buffers.set('other.txt', 'SECOND DRAFT')
  f.manager.setReviewMode(true)
  const set = f.provider.set.bind(f.provider)
  let failing = true
  f.provider.set = (file, content, callback) => {
    if (failing && file === 'other.txt') { callback(new Error('disk full')); return false }
    return set(file, content, callback)
  }
  await assert.rejects(f.manager.setReviewMode(false), /disk full/)
  assert.equal(f.manager._reviewMode, true)
  assert.equal(f.manager._workspaceMutationOwner, null)
  assert.equal(f.manager._workspaceTransitionLock, false)
  assert.equal(f.editor.get('same.txt'), 'FIRST DRAFT')
  assert.equal(f.editor.get('other.txt'), 'SECOND DRAFT')
  assert.equal(f.disk.A['same.txt'], 'FIRST DRAFT', 'an accepted save is not falsely rolled back')
  assert.equal(f.disk.A['other.txt'], 'OTHER')
  f.editor.storagePaused = true
  failing = false
  f.writes.length = 0
  await f.manager.setReviewMode(false)
  assert.deepEqual(f.writes, [{ workspace: 'A', file: 'other.txt', content: 'SECOND DRAFT' }])
  assert.equal(f.manager._reviewMode, false)
  assert.equal(f.state.readOnly, true, 'lock release never overrides storagePaused')
})

test('Review exit rejects protected dirty files and read failures without writing or clearing buffers', async () => {
  for (const failure of ['readonly', 'read', 'pending-storage']) {
    const f = fixture()
    const file = failure === 'readonly' ? 'remote.txt' : 'same.txt'
    if (failure === 'readonly') await f.manager.openFile('same.txt')
    await f.manager.openFile(file)
    if (failure === 'readonly') f.buffers.set('same.txt', 'WRITABLE DRAFT')
    f.buffers.set(file, 'PRIVATE DRAFT')
    f.manager.setReviewMode(true)
    f.writes.length = 0
    if (failure === 'read') f.provider.get = (_file, callback) => callback(new Error('read failed'))
    if (failure === 'pending-storage') f.provider._workspaceStorage = () => ({ whenIdle: () => Promise.reject(new Error('storage failed')) })
    await assert.rejects(f.manager.setReviewMode(false), /unsaved changes|read failed|storage failed/)
    assert.equal(f.manager._reviewMode, true)
    assert.equal(f.state.readOnly, true)
    assert.equal(f.editor.get(file), 'PRIVATE DRAFT')
    assert.equal(f.manager._workspaceMutationOwner, null)
    assert.equal(Boolean(f.manager._workspaceTransitionLock), false)
    assert.deepEqual(f.writes, [])
  }
})

test('Review exit validates scope after lazy load and final save ACK while preserving later buffers', async () => {
  for (const change of ['workspace-before-load', 'late-buffer', 'late-generation']) {
    const f = fixture()
    await f.manager.openFile('same.txt')
    f.buffers.set('same.txt', 'PRIVATE DRAFT')
    f.manager.setReviewMode(true)
    f.state.hold = true
    const leaving = f.manager.setReviewMode(false)
    const rejected = assert.rejects(leaving, /changed.*Retry leaving Review mode/)
    if (change === 'workspace-before-load') f.provider.setWorkspace('B')
    else {
      await flush()
      assert.equal(f.state.readOnly, true, 'leaving Review remains read-only until durability ACK')
      assert.equal(f.manager.saveCurrentFile(), false)
      assert.equal(await f.manager.openFile('other.txt'), false)
      if (change === 'late-buffer') f.buffers.set('same.txt', 'LATER BUFFER')
      else f.state.generation++
      f.state.pending()
    }
    await rejected
    assert.equal(f.state.review.get('A'), true)
    assert.equal(f.manager._workspaceMutationOwner, null)
    assert.equal(Boolean(f.manager._workspaceTransitionLock), false)
    assert.equal(f.editor.get('same.txt'), change === 'late-buffer' ? 'LATER BUFFER' : 'PRIVATE DRAFT')
    assert.equal(f.disk.B['same.txt'], 'B SAVED')
    if (change === 'workspace-before-load') assert.deepEqual(f.writes, [])
  }
})

test('a failed first Review-exit chunk keeps protection and the same public retry succeeds', async () => {
  let available = false
  const stubs = {
    '@remixproject/engine': { Plugin: class {} },
    '../../../../../libs/remix-ui/i18n/react': {},
    'antd/lib/notification': {},
    '../../global/registry': {},
    '../ui/modal-dialog-custom': {},
    '../../lib/helper.js': {}
  }
  Object.defineProperty(stubs, '../../lib/workspace-editor-transition', {
    get () {
      if (!available) throw new Error('chunk offline')
      return require('../src/lib/workspace-editor-transition')
    }
  })
  const LoadedManager = loadSource('app/files/fileManager.js', stubs)
  const f = fixture(LoadedManager)
  await f.manager.openFile('same.txt')
  f.buffers.set('same.txt', 'PRIVATE DRAFT')
  f.manager.setReviewMode(true)
  await assert.rejects(f.manager.setReviewMode(false), /Could not load the save handler.*Retry leaving Review mode/)
  assert.equal(f.manager._reviewMode, true)
  assert.equal(f.editor.get('same.txt'), 'PRIVATE DRAFT')
  assert.equal(f.manager._workspaceMutationOwner, null)
  assert.deepEqual(f.writes, [])
  available = true
  await f.manager.setReviewMode(false)
  assert.equal(f.manager._reviewMode, false)
  assert.equal(f.disk.A['same.txt'], 'PRIVATE DRAFT')
})

test('actual RemixD source permissions remain separate from temporary Review session read-only', async () => {
  const f = localFixture()
  await f.manager.openFile('localhost/same.txt')
  f.buffers.set('localhost/same.txt', 'LOCAL DRAFT')
  f.manager.setReviewMode(true)
  f.local._readOnlyFiles['localhost/protected.txt'] = 1
  await f.manager.openFile('localhost/protected.txt')
  await f.manager.openFile('localhost/other.txt')
  assert.equal(f.editor.readOnlySessions['localhost/other.txt'], true, 'new local tabs inherit temporary Review readonly')
  assert.equal(f.local.isReadOnly('localhost/same.txt'), true)
  assert.equal(f.local.isSourceReadOnly('localhost/same.txt'), false)
  await f.manager.setReviewMode(false)
  assert.equal(f.saved['same.txt'], 'LOCAL DRAFT')
  assert.equal(f.local.filesContent['localhost/same.txt'], 'LOCAL DRAFT')
  assert.equal(f.manager._reviewMode, false)
  assert.equal(f.state.readOnly, false)
  assert.equal(f.editor.readOnlySessions['localhost/other.txt'], false)
  assert.equal(f.editor.readOnlySessions['localhost/protected.txt'], true, 'original source readonly stays protected')
  assert.deepEqual(f.rpc.calls.filter(method => method.startsWith('set')), ['setIfUnchanged'], 'exit uses daemon-side CAS, never a plain get/set overwrite')
})

test('actual RemixD readonly folder and file metadata reject Review-exit writes before any save', async () => {
  for (const protection of ['folder', 'file']) {
    const f = localFixture()
    await f.manager.openFile('localhost/same.txt')
    f.buffers.set('localhost/same.txt', 'LOCAL DRAFT')
    if (protection === 'folder') f.local._readOnlyMode = true
    else f.local._readOnlyFiles['localhost/same.txt'] = 1
    f.editor.readOnlySessions['localhost/same.txt'] = true
    f.manager.setReviewMode(true)
    await assert.rejects(f.manager.setReviewMode(false), /unsaved changes/)
    assert.equal(f.manager._reviewMode, true)
    assert.equal(f.local.isSourceReadOnly('localhost/same.txt'), true)
    assert.equal(f.editor.readOnlySessions['localhost/same.txt'], true)
    assert.equal(f.editor.get('localhost/same.txt'), 'LOCAL DRAFT')
    assert.equal(f.saved['same.txt'], 'LOCAL SAVED')
    assert.deepEqual(f.rpc.calls.filter(method => method.startsWith('set')), [])
  }
})

test('actual RemixD cached read, disconnect and unsupported CAS cannot overwrite external files on Review exit', async () => {
  for (const failure of ['external-change', 'external-visible', 'disconnect', 'unsupported']) {
    const f = localFixture()
    await f.manager.openFile('localhost/same.txt')
    f.buffers.set('localhost/same.txt', 'LOCAL DRAFT')
    f.manager.setReviewMode(true)
    if (failure === 'external-change') {
      f.saved['same.txt'] = 'EXTERNAL EDIT'
      f.rpc.failRead = true
    }
    if (failure === 'external-visible') f.saved['same.txt'] = 'EXTERNAL EDIT'
    if (failure === 'unsupported') f.rpc.unsupported = true
    if (failure === 'disconnect') f.rpc.holdCAS = true
    const leaving = f.manager.setReviewMode(false)
    const rejected = assert.rejects(leaving, /local file or connection changed|does not support safe formatting|workspace or editor changed|native read offline/)
    if (failure === 'disconnect') {
      await flush()
      assert.equal(typeof f.rpc.finishCAS, 'function')
      f.local.close(() => {})
      f.rpc.finishCAS(false)
    }
    await rejected
    assert.equal(f.manager._reviewMode, true)
    assert.equal(f.editor.get('localhost/same.txt'), 'LOCAL DRAFT')
    assert.equal(f.manager._workspaceMutationOwner, null)
    assert.equal(Boolean(f.manager._workspaceTransitionLock), false)
    assert.equal(f.saved['same.txt'], failure.startsWith('external-') ? 'EXTERNAL EDIT' : 'LOCAL SAVED')
    if (failure === 'external-visible') assert.equal(f.rpc.calls.includes('setIfUnchanged'), false, 'a known external third version is rejected before any write')
    assert.equal(f.rpc.calls.includes('set'), false)
  }
})

for (const boundary of ['root-change', 'replacement-connection']) {
  test(`Review exit never rebinds an old local draft after ${boundary} between get and fresh CAS context`, async (t) => {
    const f = localFixture()
    await f.manager.openFile('localhost/same.txt')
    f.buffers.set('localhost/same.txt', 'ORIGINAL ROOT DRAFT')
    f.manager.setReviewMode(true)
    const originalToken = f.rpc.token
    f.rpc.calls.length = 0
    f.rpc.afterRead = () => {
      f.rpc.token = 'replacement-root-context'
      // The new native root has an identical relative path and baseline. Byte
      // CAS alone must not authorize copying an old root's private draft here.
      f.saved['same.txt'] = 'LOCAL SAVED'
      if (boundary === 'replacement-connection') {
        f.local.close(() => {})
        f.local._isReady = true
      } else f.local._formatEpoch++
    }
    let failure
    try { await f.manager.setReviewMode(false) } catch (error) { failure = error }
    t.diagnostic(JSON.stringify({ boundary, originalToken, currentToken: f.rpc.token, nativeBytes: f.saved['same.txt'], buffer: f.editor.get('localhost/same.txt'), review: f.manager._reviewMode, calls: f.rpc.calls, failure: failure?.message }))
    assert.ok(failure, 'the pre-read daemon identity must remain authoritative after Review is disabled')
    assert.equal(f.saved['same.txt'], 'LOCAL SAVED', 'a same-byte file in the new root must remain untouched')
    assert.equal(f.editor.get('localhost/same.txt'), 'ORIGINAL ROOT DRAFT')
    assert.equal(f.manager._reviewMode, true)
    assert.equal(f.manager._workspaceMutationOwner, null)
  })
}

test('Review exit preserves its original daemon context while saving multiple local dirty sessions', async () => {
  const f = localFixture()
  await f.manager.openFile('localhost/same.txt')
  await f.manager.openFile('localhost/other.txt')
  f.buffers.set('localhost/same.txt', 'FIRST LOCAL DRAFT')
  f.buffers.set('localhost/other.txt', 'SECOND LOCAL DRAFT')
  f.manager.setReviewMode(true)
  const epoch = f.local._formatEpoch
  f.rpc.calls.length = 0
  await f.manager.setReviewMode(false)
  assert.equal(f.manager._reviewMode, false)
  assert.equal(f.state.readOnly, false)
  assert.equal(f.local._formatEpoch, epoch + 1)
  assert.equal(f.saved['same.txt'], 'FIRST LOCAL DRAFT')
  assert.equal(f.saved['other.txt'], 'SECOND LOCAL DRAFT')
  assert.deepEqual(f.rpc.calls.filter(method => method.startsWith('set')), ['setIfUnchanged', 'setIfUnchanged'])
})

for (const sourceReadOnly of [false, true]) {
  test(`clean legacy localhost Review exit needs no CAS capability (${sourceReadOnly ? 'readonly' : 'writable'} source)`, async () => {
    const f = localFixture()
    f.local._readOnlyMode = sourceReadOnly
    f.rpc.unsupported = true
    await f.manager.openFile('localhost/same.txt')
    f.manager.setReviewMode(true)
    f.rpc.calls.length = 0
    await f.manager.setReviewMode(false)
    assert.equal(f.manager._reviewMode, false)
    assert.equal(f.local.isSourceReadOnly('localhost/same.txt'), sourceReadOnly)
    assert.equal(f.state.readOnly, sourceReadOnly)
    assert.equal(f.editor.get('localhost/same.txt'), 'LOCAL SAVED')
    assert.equal(f.saved['same.txt'], 'LOCAL SAVED')
    assert.deepEqual(f.rpc.calls, ['get'], 'clean exit only reads; it does not require or call a CAS capability')
  })
}

// Use Editor.open itself: an unconditional Map assignment masks stale dirty
// sessions surviving a workspace switch or Git checkout.
function productionSessionFixture () {
  const f = fixture()
  const text = fs.readFileSync(path.join(__dirname, '../src/app/editor/editor.js'), 'utf8')
  const start = text.indexOf('  open (path, content) {')
  const end = text.indexOf('\n  }', start) + 4
  f.editor.unsavedSessions = new Set()
  f.editor.open = new Function('return ({' + text.slice(start, end) + '}).open')()
  f.editor._getMode = () => 'text'
  f.editor._createSession = content => { let value = content; return { getValue: () => value, setValue: next => { value = next } } }
  f.editor._switchSession = file => { f.state.editorFile = file }
  f.editor.get = file => f.editor.sessions[file || f.state.editorFile]?.getValue()
  f.edit = (file, value) => { f.editor.sessions[file].setValue(value); f.editor.unsavedSessions.add(file) }
  return f
}

for (const change of ['buffer', 'session']) {
  test(`QA251 #16 Review cannot clear an inactive dirty marker after its ${change} changes during another read`, async () => {
    const f = productionSessionFixture()
    await f.manager.openFile('same.txt'); await f.manager.openFile('other.txt')
    f.editor.unsavedSessions.add('same.txt')
    f.manager.setReviewMode(true)
    const previousWrites = f.writes.slice()
    const read = f.provider.get
    f.provider.get = (file, callback) => {
      if (file === 'other.txt') {
        if (change === 'buffer') f.edit('same.txt', 'LATE INACTIVE DRAFT')
        else f.editor.sessions['same.txt'] = f.editor._createSession('A SAVED')
      }
      return read(file, callback)
    }
    await assert.rejects(f.manager.prepareWorkspaceChange(), /file changed while saving/i)
    assert.equal(f.editor.unsavedSessions.has('same.txt'), true)
    assert.equal(f.disk.A['same.txt'], 'A SAVED')
    assert.deepEqual(f.writes, previousWrites)
    assert.equal(f.state.workspace, 'A')
  })
}

test('QA217 reverted edit in Review cannot transfer a dirty session to another workspace', async () => {
  const f = productionSessionFixture()
  await f.manager.openFile('same.txt')
  f.edit('same.txt', 'A SAVED!')
  f.edit('same.txt', 'A SAVED')
  f.manager.setReviewMode(true)
  const view = await mountWorkspace(f)
  try {
    await view.request.setWorkspace('B')
    await f.manager.openFile('same.txt')
    assert.equal(f.editor.get('same.txt'), 'B SAVED')
    await f.manager._saveCurrentFileChecked()
    assert.equal(f.disk.B['same.txt'], 'B SAVED')
    assert.equal(f.disk.A['same.txt'], 'A SAVED')
    assert.equal(f.editor.unsavedSessions.has('same.txt'), false)
  } finally { await view.close() }
})

for (const boundary of ['workspace', 'checkout']) test(`QA217 Review exit clears saved inactive draft ownership before ${boundary}`, async () => {
  const f = productionSessionFixture()
  await f.manager.openFile('same.txt')
  f.edit('same.txt', 'A REVIEW DRAFT')
  f.manager.setReviewMode(true)
  await f.manager.openFile('other.txt')
  await f.manager.setReviewMode(false)
  assert.equal(f.disk.A['same.txt'], 'A REVIEW DRAFT')
  assert.equal(f.editor.unsavedSessions.has('same.txt'), false, 'durably saved background session is no longer newer than disk')
  if (boundary === 'workspace') {
    const view = await mountWorkspace(f)
    try { await view.request.setWorkspace('B') } finally { await view.close() }
  } else {
    // Git owns the write barrier; this fixture represents its completed tree
    // replacement. The next public file open must use the branch bytes.
    f.disk.A['same.txt'] = 'B SAVED'
  }
  await f.manager.openFile('same.txt')
  assert.equal(f.editor.get('same.txt'), 'B SAVED')
  await f.manager.openFile(boundary === 'workspace' ? 'same.txt' : 'other.txt')
  assert.equal(f.disk[boundary === 'workspace' ? 'B' : 'A']['same.txt'], 'B SAVED', 'autosave never writes the prior workspace/branch buffer')
})

test('QA217 failed Review exit retains unsaved ownership until a durable retry', async () => {
  const f = productionSessionFixture()
  await f.manager.openFile('same.txt')
  f.edit('same.txt', 'RETRY DRAFT')
  f.manager.setReviewMode(true)
  const save = f.provider.set
  f.provider.set = (_file, _content, cb) => cb(new Error('synthetic save failure'))
  await assert.rejects(f.manager.setReviewMode(false), /synthetic save failure/)
  assert.equal(f.editor.unsavedSessions.has('same.txt'), true)
  assert.equal(f.disk.A['same.txt'], 'A SAVED')
  f.provider.set = save
  await f.manager.setReviewMode(false)
  assert.equal(f.editor.unsavedSessions.has('same.txt'), false)
  assert.equal(f.disk.A['same.txt'], 'RETRY DRAFT')
})

test('Review event correlation is scoped to its engine caller and survives async Review exit', async () => {
  const previousCustomEvent = global.CustomEvent
  global.CustomEvent = window.CustomEvent
  const events = []
  const listener = event => events.push(event.detail)
  window.addEventListener('tronideReviewModeChanged', listener)
  try {
    for (const caller of [null, 'externalPlugin', 'aiPanel']) {
      const f = fixture()
      f.manager.currentRequest = caller ? { from: caller } : null
      f.manager.askUserPermission = async () => true
      const setReview = f.provider.setReviewMode
      f.provider.setReviewMode = enabled => { setReview(enabled); f.manager._publishReviewModeState() }
      const beforeEvents = events.length
      await f.manager.setReviewMode(true, 'review-1')
      assert.equal(events.at(-1).enabled, true)
      assert.ok(events.length >= beforeEvents + 2)
      for (const event of events.slice(beforeEvents)) assert.equal(event.reviewTransitionId, caller === 'aiPanel' ? 'review-1' : null)
      await f.manager.setReviewMode(false, 'review-2')
      assert.equal(events.at(-1).enabled, false)
      assert.equal(events.at(-1).reviewTransitionId, caller === 'aiPanel' ? 'review-2' : null)
      f.manager._publishReviewModeState()
      assert.equal(events.at(-1).reviewTransitionId, null, 'a later unrelated publication inherits no correlation')
    }
  } finally {
    global.CustomEvent = previousCustomEvent
    window.removeEventListener('tronideReviewModeChanged', listener)
  }
})


test('FilePanel clone correlation is accepted only from the native Git panel and never reused', () => {
  const f = fixture(); const Panel = loadFilePanel(); const panel = Object.create(Panel.prototype)
  panel._deps = { fileManager: f.manager }
  for (const from of ['externalPlugin', 'aiPanel', 'gitPanel']) {
    panel.currentRequest = { from }
    const mutation = panel._workspaceMutation('create workspaces', undefined, 'clone-1')
    assert.deepEqual(f.manager._workspaceMutationSource, from === 'gitPanel' ? { from, cloneTransitionId: 'clone-1' } : from)
    f.manager.endWorkspaceMutation(mutation.token)
    assert.equal(f.manager._workspaceMutationSource, null)
  }
})

test('QA301 initial workspace recovers from a missing examples chunk only during bootstrap', async () => {
  const error = Object.assign(new Error('examples unavailable'), { name: 'ChunkLoadError' })
  const f = fixture()
  const FilePanel = loadFilePanelWithExamples(error)
  const panel = Object.create(FilePanel.prototype)
  const operations = []
  panel._deps = { fileManager: f.manager, fileProviders: { workspace: {} } }
  panel.askUserPermission = async () => true
  panel.workspaceExists = async () => false
  panel.processCreateWorkspace = async name => operations.push(['create', name])
  panel.request = { setWorkspace: async name => operations.push(['select', name]) }
  panel._creatingInitialWorkspace = true
  await assert.doesNotReject(panel.createWorkspace('default_workspace'))
  assert.deepEqual(operations, [['create', 'default_workspace'], ['select', 'default_workspace']])
  panel._creatingInitialWorkspace = false
  await assert.rejects(panel.createWorkspace('default_workspace'), error)
  assert.equal(operations.length, 2)
  assert.equal(f.manager._workspaceMutationOwner, null)
})

test('QA324 initial workspace recovers from non-ChunkLoadError example chunk failures during bootstrap only', async () => {
  const error = new TypeError("Cannot read properties of undefined (reading 'call')")
  const f = fixture()
  const FilePanel = loadFilePanelWithExamples(error)
  const panel = Object.create(FilePanel.prototype)
  const operations = []
  panel._deps = { fileManager: f.manager, fileProviders: { workspace: {} } }
  panel.askUserPermission = async () => true
  panel.workspaceExists = async () => false
  panel.processCreateWorkspace = async name => operations.push(['create', name])
  panel.request = { setWorkspace: async name => operations.push(['select', name]) }
  panel._creatingInitialWorkspace = true
  await assert.doesNotReject(panel.createWorkspace('default_workspace'))
  assert.deepEqual(operations, [['create', 'default_workspace'], ['select', 'default_workspace']])
  panel._creatingInitialWorkspace = false
  await assert.rejects(panel.createWorkspace('default_workspace'), error)
  assert.equal(operations.length, 2)
  assert.equal(f.manager._workspaceMutationOwner, null)
})
