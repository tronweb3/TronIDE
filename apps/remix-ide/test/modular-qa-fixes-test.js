'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'); const path = require('node:path'); const Module = require('node:module'); const { EventEmitter } = require('node:events')
const native = path.join(__dirname, 'frontend-incremental-fixes-test.js'); const source = fs.readFileSync(native, 'utf8')
const harness = new Module(native, module); harness.filename = native; harness.paths = Module._nodeModulePaths(path.dirname(native))
harness._compile(source.slice(0, source.indexOf('\ntest(')).replace('jsx: ts.JsxEmit.React }', 'jsx: ts.JsxEmit.React, esModuleInterop: true }') + '\nmodule.exports = { loadSource };', native)
const { loadSource } = harness.exports
const rootPath = path.resolve(__dirname, '../../..')
const load = (relative, stubs) => loadSource(path.join(rootPath, relative), stubs)
Object.defineProperty(global, 'navigator', { configurable: true, writable: true, value: window.navigator })
const React = require('react'); const ReactDOM = require('react-dom'); const { act } = require('react-dom/test-utils')
const i18n = require('../../../libs/remix-ui/i18n')
const i18nReact = load('libs/remix-ui/i18n/react.tsx')
const Workspace = load('libs/remix-ui/workspace/src/lib/remix-ui-workspace.tsx', {
  '../../../i18n/react': i18nReact, '@remix-ui/file-explorer': { FileExplorer: () => null }, './remix-ui-workspace.css': {},
  '@remix-ui/modal-dialog': { ModalDialog: () => null }, '@remix-ui/toaster': { Toaster: () => null },
  'antd/lib/tooltip': ({ children }) => children, '@remix-project/remix-lib': { workspace: {} }
}).Workspace

test('RemixD uses one workspace lease and restores the last browser workspace across reconnects', async () => {
  const root = document.createElement('div'); document.body.appendChild(root)
  let current = 'second'; let connected = false; let lease; let sequence = 0
  const published = []; const restored = []
  const workspace = { workspacesPath: '.workspaces', event: new EventEmitter(), getWorkspace: () => current, setWorkspace: name => { current = name }, clearWorkspace: () => { current = null } }
  const localhost = { event: new EventEmitter(), isConnected: () => connected, filesContent: { 'localhost/test.sol': 'saved' } }
  let file = ''; let buffer = 'saved'
  const fileManager = {
    mode: 'browser', setMode (mode) { this.mode = mode }, currentFile: () => file, getReviewMode: async () => ({ enabled: false }),
    editor: { get: () => buffer }, saveCurrentFileChecked: async () => { assert.ok(connected || !file.startsWith('localhost/')) },
    closeAllFiles: async () => { file = '' }, restoreWorkspaceTabs: async () => { restored.push(fileManager.mode === 'browser' ? current : 'localhost') },
    beginWorkspaceMutation () { assert.equal(lease, undefined, 'only one workspace switch at a time'); return (lease = ++sequence) },
    assertWorkspaceMutationToken: token => assert.equal(token, lease), endWorkspaceMutation: token => { assert.equal(token, lease); lease = undefined }
  }
  const request = {}
  const props = { workspace, localhost, request, fileManager, browser: {}, registry: {}, workspaces: ['first', 'second'], plugin: { getWorkspaces () {} }, registeredMenuItems: [], removedMenuItems: [],
    async setWorkspace (target, emit, _sync, token) {
      fileManager.assertWorkspaceMutationToken(token)
      if (target.isLocalhost && !connected) { connected = true; localhost.event.emit('connected') }
      if (!target.isLocalhost && connected) { connected = false; localhost.event.emit('disconnected') }
      if (emit) { fileManager.setMode(target.isLocalhost ? 'localhost' : 'browser'); published.push(target.name) }
    }
  }
  const LOCAL = ' - connect to localhost - '
  try {
    await act(async () => ReactDOM.render(React.createElement(Workspace, props), root))
    for (let cycle = 0; cycle < 2; cycle++) {
      await act(async () => request.setWorkspace(LOCAL))
      assert.equal(request.getCurrentWorkspace().name, LOCAL)
      assert.equal(root.querySelector('select[data-id="workspacesSelect"]').value, LOCAL)
      assert.equal(current, 'second', 'browser provider never becomes a null workspace')
      file = 'localhost/test.sol'
      await act(async () => { connected = false; localhost.event.emit('disconnected'); await new Promise(resolve => setImmediate(resolve)) })
      assert.equal(request.getCurrentWorkspace().name, 'second')
      assert.equal(root.querySelector('select[data-id="workspacesSelect"]').value, 'second')
      assert.equal(fileManager.mode, 'browser')
    }
    await act(async () => request.setWorkspace(LOCAL))
    await act(async () => request.setWorkspace('first'))
    assert.equal(request.getCurrentWorkspace().name, 'first', 'explicit selection wins over disconnect fallback')
    assert.deepEqual(published, [LOCAL, 'second', LOCAL, 'second', LOCAL, 'first'])
    assert.deepEqual(restored, ['localhost', 'second', 'localhost', 'second', 'localhost', 'first'])
    await act(async () => request.setWorkspace(LOCAL))
    file = 'localhost/test.sol'; buffer = 'unsaved change'; connected = false
    await assert.rejects(() => request.setWorkspace('first'), /unsaved edits/)
    assert.equal(request.getCurrentWorkspace().name, LOCAL)
    assert.equal(file, 'localhost/test.sol', 'unsaved local buffer is not closed')
    assert.equal(lease, undefined)
  } finally { await act(async () => ReactDOM.unmountComponentAtNode(root)); root.remove() }
  for (const name of ['connected', 'disconnected', 'loading']) assert.equal(localhost.event.listenerCount(name), 0)
  assert.equal(workspace.event.listenerCount('createWorkspace'), 0)
})
