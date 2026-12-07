'use strict'
const test = require('node:test'); const assert = require('node:assert/strict'); const fs = require('node:fs'); const path = require('node:path'); const Module = require('node:module'); const { EventEmitter } = require('node:events')
const native = path.join(__dirname, 'frontend-incremental-fixes-test.js'); const source = fs.readFileSync(native, 'utf8'); const harness = new Module(native, module); harness.filename = native; harness.paths = Module._nodeModulePaths(path.dirname(native))
harness._compile(source.slice(0, source.indexOf('\ntest(')).replace('jsx: ts.JsxEmit.React }', 'jsx: ts.JsxEmit.React, esModuleInterop: true }') + '\nmodule.exports = { loadSource };', native)
const load = (file, stubs) => harness.exports.loadSource(path.resolve(__dirname, '../../../', file), stubs)
Object.defineProperty(global, 'navigator', { configurable: true, writable: true, value: window.navigator })
const React = require('react'); const ReactDOM = require('react-dom'); const { act } = require('react-dom/test-utils'); const i18n = require('../../../libs/remix-ui/i18n'); const i18nReact = load('libs/remix-ui/i18n/react.tsx')
const modal = { ModalDialog: () => null }
const { Toaster } = load('libs/remix-ui/toaster/src/lib/toaster.tsx', { '../../../i18n/react': i18nReact, '@remix-ui/modal-dialog': modal, './toaster.css': {} })
const { Workspace } = load('libs/remix-ui/workspace/src/lib/remix-ui-workspace.tsx', { '../../../i18n/react': i18nReact, '@remix-ui/file-explorer': { FileExplorer: () => null }, './remix-ui-workspace.css': {}, '@remix-ui/modal-dialog': modal, '@remix-ui/toaster': { Toaster }, 'antd/lib/tooltip': ({ children }) => children, '@remix-project/remix-lib': { workspace: {} } })

test('QA213 returned default workspace toast translates in place when language changes', async () => {
  const root = document.createElement('div'); document.body.append(root); let current = null; let created = 0; const request = {}
  const workspace = { event: new EventEmitter(), getWorkspace: () => current, setWorkspace: name => { current = name }, prepareWorkspace: async () => {}, workspacesPath: '.workspaces' }
  const fileManager = { mode: 'browser', beginWorkspaceMutation: () => 1, assertWorkspaceMutationToken () {}, endWorkspaceMutation () {}, currentFile: () => '', closeAllFiles: async () => {}, restoreWorkspaceTabs: async () => {} }
  const props = { workspace, localhost: { event: new EventEmitter(), isConnected: () => false }, request, fileManager, browser: {}, registry: {}, workspaces: [], plugin: { getWorkspaces () {} }, registeredMenuItems: [], removedMenuItems: [], createWorkspace: async () => { created++ }, setWorkspace: async () => {} }
  try {
    i18n.setLocale('zh-CN'); await act(async () => ReactDOM.render(React.createElement(Workspace, props), root))
    await act(async () => request.createNewFile())
    assert.equal(created, 1); const notice = root.querySelector('[data-shared="tooltipPopup"]'); assert.ok(notice)
    assert.match(notice.textContent, /已创建新的默认工作区/)
    await act(async () => i18n.setLocale('zh-TW')); assert.match(notice.textContent, /已建立新的預設工作區/); assert.equal(created, 1)
    await act(async () => i18n.setLocale('en')); assert.match(notice.textContent, /New default workspace has been created/)
  } finally { await act(async () => ReactDOM.unmountComponentAtNode(root)); root.remove(); i18n.setLocale('en') }
})
