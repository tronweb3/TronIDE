'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const { EventEmitter } = require('node:events')
const ts = require('typescript')
const { JSDOM } = require(require.resolve('jsdom', { paths: [path.dirname(require.resolve('nightwatch/package.json'))] }))
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://qa.invalid/' })
for (const key of ['window', 'document', 'Element', 'Node', 'HTMLElement']) global[key] = dom.window[key]
Object.defineProperty(global, 'navigator', { configurable: true, writable: true, value: window.navigator })
window.gtag = () => {}
const React = require('react')
const { createRoot } = require('react-dom/client')
const { act } = React
global.IS_REACT_ACT_ENVIRONMENT = true
const flush = () => new Promise(resolve => setImmediate(resolve))

async function mount () {
  let resolveLoad; let rejectLoad; let modalState
  let mounted = true
  const updatesAfterUnmount = []
  const language = new Promise((resolve, reject) => { resolveLoad = resolve; rejectLoad = reject })
  // Keep the transpiled import asynchronous. Only the chunk transport is
  // synthetic; the complete Workspace component and its handlers run below.
  language.__esModule = true
  const filename = path.resolve(__dirname, '../../../libs/remix-ui/workspace/src/lib/remix-ui-workspace.tsx')
  const stubs = {
    react: {
      ...React,
      useState: initial => {
        const [value, setValue] = React.useState(initial)
        const trackedSetter = React.useCallback(next => {
          if (!mounted) updatesAfterUnmount.push(next)
          setValue(next)
        }, [setValue])
        return [value, trackedSetter]
      }
    },
    './template-locales.cjs': language,
    './remix-ui-workspace.css': {},
    '../../../i18n/react': {
      I18nText: ({ message }) => typeof message === 'string' ? message : '',
      I18nElement: ({ as, i18nAttrs, i18nValues, ...props }) => React.createElement(as, props)
    },
    '@remix-ui/file-explorer': { FileExplorer: () => null },
    '@remix-ui/modal-dialog': { ModalDialog: props => { modalState = props; return props.hide ? null : React.createElement('section', { 'data-dialog': props.title }, props.message) } },
    '@remix-ui/toaster': { Toaster: () => null },
    'antd/lib/tooltip': ({ children }) => children,
    '@remix-project/remix-lib': { workspace: {} }
  }
  const loaded = new Module(filename, module)
  loaded.filename = filename; loaded.paths = Module._nodeModulePaths(path.dirname(filename))
  const original = loaded.require.bind(loaded)
  loaded.require = name => name in stubs ? stubs[name] : original(name)
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { fileName: filename, compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true } }).outputText, filename)
  const request = {}; const mutations = []; const root = document.createElement('div')
  document.body.append(root)
  let workspace = 'source'
  const reactRoot = createRoot(root)
  await act(async () => reactRoot.render(React.createElement(loaded.exports.Workspace, {
    request,
    workspaces: ['source'],
    initialWorkspace: 'source',
    workspace: { event: new EventEmitter(), getWorkspace: () => workspace, prepareWorkspace: async () => {}, setWorkspace: name => { workspace = name }, workspacesPath: '.workspaces' },
    localhost: { event: new EventEmitter(), isConnected: () => false },
    plugin: {},
    fileManager: {},
    createWorkspace: (...args) => mutations.push(args),
    renameWorkspace: (...args) => mutations.push(args)
  })))
  return {
    root,
    request,
    mutations,
    updatesAfterUnmount,
    modal: () => modalState,
    click: async id => act(async () => { root.querySelector('[data-id="' + id + '"]').click(); await flush() }),
    finish: async (fail = false) => act(async () => { fail ? rejectLoad(new Error('synthetic language chunk failure')) : resolveLoad({}); await flush() }),
    close: async () => { if (mounted) { mounted = false; await act(async () => reactRoot.unmount()); root.remove() } }
  }
}

test('QA232 I-10 pending create reports busy, blocks duplicate clicks and opens only after language completion', async () => {
  const f = await mount()
  try {
    await f.click('workspaceCreate')
    const button = f.root.querySelector('[data-id="workspaceCreate"]')
    assert.equal(button.disabled, true)
    assert.equal(button.getAttribute('aria-busy'), 'true')
    assert.equal(f.modal().hide, true)
    await f.finish()
    assert.equal(f.modal().title, 'Create Workspace')
    assert.equal(f.modal().hide, false)
    assert.ok(f.root.querySelector('#workspaceCreateName'))
    assert.equal(button.disabled, false)
    assert.deepEqual(f.mutations, [])
  } finally { await f.finish(); await f.close() }
})

for (const action of ['workspaceRename', 'workspaceDelete']) {
  test('QA232 I-10 newer ' + action + ' is never replaced by a delayed create request', async () => {
    const f = await mount()
    try {
      await f.click('workspaceCreate')
      await f.click(action)
      const title = f.modal().title
      if (action === 'workspaceRename') f.root.querySelector('#workspaceRenameName').value = 'keep-this-draft'
      await f.finish()
      assert.equal(f.modal().title, title)
      assert.equal(f.modal().hide, false)
      assert.equal(f.root.querySelector('#workspaceCreateName'), null)
      if (action === 'workspaceRename') assert.equal(f.root.querySelector('#workspaceRenameName').value, 'keep-this-draft')
      assert.deepEqual(f.mutations, [])
    } finally { await f.finish(); await f.close() }
  })
}

test('QA232 I-10 canceling a newer dialog prevents the previous create request from reopening it', async () => {
  const f = await mount()
  try {
    await f.click('workspaceCreate'); await f.click('workspaceRename')
    await act(async () => f.modal().handleHide())
    await f.finish()
    assert.equal(f.modal().hide, true)
    assert.equal(f.root.querySelector('#workspaceCreateName'), null)
    assert.equal(f.root.querySelector('[data-id="workspaceCreate"]').disabled, false)
    assert.deepEqual(f.mutations, [])
  } finally { await f.finish(); await f.close() }
})

test('QA232 I-10 optional chunk failure keeps English create fallback usable and releases busy state', async () => {
  const f = await mount()
  try {
    await f.click('workspaceCreate'); await f.finish(true)
    assert.equal(f.modal().title, 'Create Workspace')
    assert.equal(f.modal().hide, false)
    assert.ok(f.root.querySelector('#workspaceCreateName'))
    assert.equal(f.root.querySelector('[data-id="workspaceCreate"]').disabled, false)
    await act(async () => f.modal().handleHide())
    await f.click('workspaceCreate')
    assert.equal(f.modal().hide, false)
    assert.deepEqual(f.mutations, [])
  } finally { await f.finish(); await f.close() }
})

test('QA232 I-10 unmount ignores a delayed create completion', async () => {
  const f = await mount()
  try {
    await f.click('workspaceCreate')
    await f.close()
    await f.finish()
    assert.deepEqual(f.updatesAfterUnmount, [])
    assert.deepEqual(f.mutations, [])
  } finally { await f.finish(); await f.close() }
})
