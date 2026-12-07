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
harness.filename = native; harness.paths = Module._nodeModulePaths(path.dirname(native))
harness._compile(source.slice(0, source.indexOf('\ntest(')).replace('jsx: ts.JsxEmit.React }', 'jsx: ts.JsxEmit.React, esModuleInterop: true }') + '\nmodule.exports = { FileManager, WorkspaceFileProvider, GlobalSearchPanel, i18n, loadSource };', native)
const { FileManager, WorkspaceFileProvider, GlobalSearchPanel, i18n, loadSource } = harness.exports
const { searchWorkspaceFiles, createWorkspaceReplacePreview } = require('../src/app/search/workspace-search')

function panelFixture () {
  let workspace = 'source-qa'
  const events = new EventEmitter()
  const provider = { captureMutationContext: () => ({ workspace, generation: 1 }) }
  const manager = { events, fileProviderOf: () => provider }
  const panel = new GlobalSearchPanel(manager, {})
  return { panel, switchTo (name) { workspace = name; events.emit('workspaceChanged') } }
}

test('folder copy rejects self and descendants before traversal or writes', async () => {
  const manager = Object.create(FileManager.prototype)
  manager.limitPluginScope = value => value.replace(/^\/?browser\//, '')
  const calls = []
  manager._handleExists = manager._handleIsDir = async () => {}
  manager._inDepthCopy = async (...args) => { calls.push(args) }
  for (const [src, dest] of [['contracts', 'contracts'], ['contracts', 'contracts/child'], ['contracts/', '/contracts/child/grandchild'], ['contracts', 'other/../contracts/child'], ['browser/contracts', 'contracts/child'], ['', 'contracts']]) {
    await assert.rejects(manager._copyDir(src, dest), /Cannot copy a folder into itself/)
    await assert.rejects(manager.inDepthCopy(src, dest), /Cannot copy a folder into itself/)
  }
  assert.equal(calls.length, 0)
  for (const dest of ['other', 'contracts-other', '']) await manager._copyDir('contracts', dest, 'context')
  assert.equal(calls.length, 3, 'sibling, similar prefix and parent destinations still work')
  assert.ok(calls.every(call => call[3] === 'context'), 'mutation protection is preserved')
})

test('a disconnected local editor can be reselected without pretending other files exist', async () => {
  const manager = Object.create(FileManager.prototype)
  let connected = false
  let checked = 0
  const provider = { type: 'localhost', isConnected: () => connected }
  manager.fileProviderOf = () => provider
  manager.currentFile = () => 'README.md'
  manager.editor = { current: () => 'README.md' }
  manager._handleExists = async () => { checked++; if (!connected) throw new Error('provider not ready') }
  manager._handleIsFile = async () => {}
  manager.openFile = () => 'normal open'
  assert.equal(await manager._open('README.md'), true)
  assert.equal(checked, 0, 'the existing editor is retained without a daemon read')
  await assert.rejects(manager._open('other.md'), /provider not ready/)
  connected = true
  assert.equal(await manager._open('README.md'), 'normal open')
  assert.equal(checked, 2, 'unopened files and connected reads still use the normal checks')
})

test('shared copy feedback reflects clipboard success, failure and empty content', () => {
  const messages = []
  let result = false
  const copyToClipboard = loadSource('app/ui/copy-to-clipboard.js', {
    'copy-to-clipboard': () => result,
    './tooltip': message => messages.push(message)
  })
  copyToClipboard(() => 'address').click()
  const failed = messages.pop()
  assert.ok(i18n.isUiMessage(failed), 'failure is authored UI feedback, not opaque external data')
  assert.equal(i18n.t(failed), 'Copy failed. Select the text and copy it manually.')
  result = true
  copyToClipboard(() => 'address').click()
  const copied = messages.pop()
  assert.ok(i18n.isUiMessage(copied))
  assert.equal(i18n.t(copied), 'Copied value to clipboard.')
  copyToClipboard(() => '').click()
  const empty = messages.pop()
  assert.ok(i18n.isUiMessage(empty))
  assert.equal(i18n.t(empty), 'Cannot copy empty content!')
})

test('actual search panel renders one row per line and highlights every occurrence safely', () => {
  const { panel } = panelFixture()
  panel.query = 'needle'
  panel.applySearchResult(searchWorkspaceFiles([{ path: 'A.sol', content: ' needle <img src=x> NEEDLE\nneedle' }], panel.query))
  const view = panel.render()
  assert.equal(view.querySelectorAll('[data-id="globalSearchResultItem"]').length, 2)
  const first = view.querySelector('[data-id="globalSearchResultItem"]')
  const highlights = [...first.querySelectorAll('span[class*="highlight_"]')].map(node => node.textContent)
  assert.deepEqual(highlights, ['needle', 'NEEDLE'])
  assert.match(first.textContent, /<img src=x>/)
  assert.equal(view.querySelectorAll('img').length, 0, 'source markup remains inert')
})

test('highlight markup preserves spaces and tabs around matches exactly', () => {
  const { panel } = panelFixture()
  const content = ' \tneedle padded '
  for (const query of ['needle', 'needle ', ' \tneedle ']) {
    panel.query = query
    const result = searchWorkspaceFiles([{ path: 'notes.md', content }], query).groups[0].lines[0]
    const view = panel.renderHighlightedPreview(result)
    assert.equal(view.textContent, content, 'preview remains byte-for-byte readable around highlights')
    assert.equal(view.querySelector('span').textContent, query, 'only the matched text is highlighted')
  }
})

test('actual replace rows show before/after, translate labels, and disappear for stale previews', () => {
  const { panel } = panelFixture()
  panel.query = 'needle'; panel.showReplace = true
  const preview = createWorkspaceReplacePreview([{ path: 'notes.md', content: '  needle needle  ' }], panel.query, '<script>x</script>')
  panel.applySearchResult(preview); panel.replacePreview = preview
  const view = panel.render(); document.body.append(view)
  assert.equal(view.querySelectorAll('[data-id="globalSearchReplacementDiff"]').length, 1)
  assert.equal(view.querySelector('[title="Before replacement"]').textContent, '−   needle needle  ')
  assert.equal(view.querySelector('[title="After replacement"]').textContent, '+   <script>x</script> <script>x</script>  ')
  assert.equal(view.querySelectorAll('script').length, 0)
  i18n.setLocale('zh-CN')
  assert.ok(view.querySelector('[title="替换后"]'))
  i18n.setLocale('en')
  panel.cancelSearch()
  assert.equal(view.querySelectorAll('[data-id="globalSearchReplacementDiff"]').length, 0)
  view.remove()
})

test('history switches and clears only the active workspace, never legacy global history', () => {
  window.localStorage.clear()
  window.localStorage.setItem('tronide.globalSearch.history', '["old global query"]')
  const { panel, switchTo } = panelFixture()
  panel.saveHistory('A-only')
  switchTo('dest-qa')
  assert.deepEqual(panel.history, [])
  panel.saveHistory('B-only')
  switchTo('source-qa')
  assert.deepEqual(panel.history, ['A-only'])
  panel.clearHistory()
  switchTo('dest-qa')
  assert.deepEqual(panel.history, ['B-only'])
  assert.equal(window.localStorage.getItem('tronide.globalSearch.history'), '["old global query"]')
})

test('real FileManager open/close events retain browser-workspace sessions without mixing same-name sources', async () => {
  const disk = { A: { 'same.sol': 'A SOURCE', 'two.sol': 'TWO' }, B: { 'same.sol': 'B SOURCE' } }
  let name = 'A'; let active = ''; let buffer = ''
  const provider = {
    get workspace () { return name },
    getPathFromUrl: () => '',
    isReadOnly: () => false,
    captureMutationContext: () => ({ workspace: name, generation: name }),
    get: (file, callback) => callback(null, disk[name][file])
  }
  class Manager extends FileManager {
    init () { this._deps = { config: { get: () => active, set: (_, value) => { active = value } } } }
    emit () {}
    fileProviderOf () { return provider }
    saveCurrentFile () {}
    async isFile (file) { return Object.prototype.hasOwnProperty.call(disk[name], file) }
  }
  const manager = new Manager({ open: (_, content) => { buffer = content } }, {})
  await manager.openFile('same.sol'); await manager.openFile('two.sol'); await manager.openFile('same.sol')
  manager.closeAllFiles({ rememberWorkspaceTabs: true }); name = 'B'
  await manager.openFile('same.sol')
  assert.equal(buffer, 'B SOURCE')
  manager.closeAllFiles({ rememberWorkspaceTabs: true }); name = 'A'
  await manager.restoreWorkspaceTabs()
  assert.deepEqual(Object.keys(manager.openedFiles), ['same.sol', 'two.sol'])
  assert.equal(active, 'same.sol'); assert.equal(buffer, 'A SOURCE')
  manager.closeFile('two.sol')
  manager.closeAllFiles({ rememberWorkspaceTabs: true }); name = 'B'
  await manager.restoreWorkspaceTabs()
  assert.equal(buffer, 'B SOURCE')
  manager.closeAllFiles({ rememberWorkspaceTabs: true }); name = 'A'
  await manager.restoreWorkspaceTabs()
  assert.deepEqual(Object.keys(manager.openedFiles), ['same.sol'], 'closed tab stays closed')
})

test('workspace create and rename validate in place without losing the name or template', async () => {
  Object.defineProperty(global, 'navigator', { configurable: true, writable: true, value: window.navigator })
  global.getComputedStyle = window.getComputedStyle.bind(window)
  window.gtag = () => {}
  const React = require('react'); const ReactDOM = require('react-dom'); const { act } = require('react-dom/test-utils')
  const load = (file, stubs) => loadSource(path.resolve(__dirname, '../../../', file), stubs)
  const i18nReact = load('libs/remix-ui/i18n/react.tsx')
  const { ModalDialog } = load('libs/remix-ui/modal-dialog/src/lib/remix-ui-modal-dialog.tsx', { '../../../i18n/react': i18nReact, './remix-ui-modal-dialog.css': {} })
  const { Workspace } = load('libs/remix-ui/workspace/src/lib/remix-ui-workspace.tsx', {
    '../../../i18n/react': i18nReact,
    './remix-ui-workspace.css': {},
    '@remix-ui/file-explorer': { FileExplorer: () => null },
    '@remix-ui/modal-dialog': { ModalDialog },
    '@remix-ui/toaster': { Toaster: () => null },
    'antd/lib/tooltip': ({ children }) => children,
    '@remix-project/remix-lib': { workspace: { tronTemplates: { TRON_TEMPLATES: [{ id: 'trc20-minimal', name: 'TRC20 Minimal', path: 'contracts/TRC20Minimal.sol' }] } } }
  })
  const created = []; const renamed = []
  const props = {
    showError: () => {},
    workspaces: ['source-qa', 'existing-qa'],
    initialWorkspace: 'source-qa',
    request: {},
    plugin: { getWorkspaces () {} },
    workspace: { event: new EventEmitter(), getWorkspace: () => 'source-qa', setWorkspace: async () => {} },
    localhost: { event: new EventEmitter() },
    fileManager: { beginWorkspaceMutation: () => 1, endWorkspaceMutation () {}, assertWorkspaceMutationToken () {}, currentFile: () => '', closeAllFiles: async () => {}, restoreWorkspaceTabs: async () => {}, openFile: async () => {}, workspaceEditorSessions: { rename () {} } },
    setWorkspace: async () => {},
    createWorkspace: async (...args) => created.push(args),
    renameWorkspace: async (...args) => renamed.push(args),
    workspaceRenamed () {}
  }
  const root = document.createElement('div'); document.body.append(root)
  try {
    await act(async () => ReactDOM.render(React.createElement(Workspace, props), root))
    await act(async () => root.querySelector('[data-id="workspaceCreate"]').click())
    const input = root.querySelector('#workspaceCreateName')
    const template = root.querySelector('#wsTemplateSelect'); template.value = 'trc20-minimal'
    const confirm = () => root.querySelector('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
    for (const name of ['qa.name', 'qa?name', 'qa/name', 'qa:name', 'existing-qa', '   ']) {
      input.value = name
      await act(async () => confirm())
      assert.equal(root.querySelector('#workspaceCreateName'), input)
      assert.equal(input.value, name)
      assert.equal(input.getAttribute('aria-invalid'), 'true')
      assert.equal(template.value, 'trc20-minimal')
      assert.equal(created.length, 0)
    }
    input.value = '  示例 project  '
    await act(async () => confirm())
    assert.deepEqual(created[0], ['示例 project', 'trc20-minimal', 1])
    await act(async () => root.querySelector('[data-id="workspaceRename"]').click())
    const rename = root.querySelector('#workspaceRenameName'); rename.value = 'qa?rename'
    await act(async () => confirm())
    assert.equal(root.querySelector('#workspaceRenameName'), rename)
    assert.equal(rename.value, 'qa?rename')
    assert.equal(renamed.length, 0)
    rename.value = 'renamed-qa'
    await act(async () => confirm())
    assert.equal(renamed[0][1], 'renamed-qa')
  } finally { await act(async () => ReactDOM.unmountComponentAtNode(root)); root.remove() }
})

test('batch imports await durable writes and surface an IndexedDB failure', async () => {
  let finish
  const manager = Object.create(FileManager.prototype)
  manager._deps = { filesProviders: { browser: { set: (_path, _content, cb) => new Promise((resolve, reject) => { finish = error => { cb?.(error); error ? reject(error) : resolve(true) } }) } } }
  manager._syncEditor = async () => {}
  let called = false; let failure
  const { setBatchFiles } = loadSource('app/files/batch-import.js', { '../ui/modal-dialog-custom': {}, '../../lib/helper': {} })
  setBatchFiles(manager, { '/A.sol': { content: 'contract A {}' } }, 'browser', true).then(() => { called = true }, error => { called = true; failure = error })
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(called, false, 'success must wait until the browser storage checkpoint completes')
  finish(new Error('IndexedDB quota exceeded'))
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(called, true); assert.match(String(failure), /quota exceeded/)
})

test('Gist batch replacement uses one confirmation, preserves cancel and checks later edits', async () => {
  let choice = false; let requests = 0; let editAfterApproval = false
  const saved = new Map([['gist-id/A.sol', { exists: true, saved: 'local', buffer: null }]])
  const writes = []
  const manager = {
    _deps: { filesProviders: { workspace: {} } },
    _assertWorkspaceWriteProvider () {},
    beginWorkspaceMutation: () => 1, endWorkspaceMutation () {}, _getWorkspaceOperationJournal: () => null,
    _applyProjectBundleItems: async (items, { mutationContext, expectedStates }) => {
      for (const { path, content } of items) writes.push({ path, content, before: expectedStates.get(path), context: mutationContext })
      return { ok: true, written: items.map(item => item.path) }
    },
    _workspaceBundleFileState: path => saved.get(path) || { exists: false, saved: null, buffer: null },
    _applyWorkspaceBundleFile: async (path, content, before, context) => { writes.push({ path, content, before, context }) }
  }
  const { setBatchFiles } = loadSource('app/files/batch-import.js', {
    '../../lib/helper': {},
    '../ui/modal-dialog-custom': {
      confirm: (_title, body, ok, cancel) => {
        requests++; assert.match(body.textContent, /gist-id\/A.sol/)
        if (editAfterApproval) saved.set('gist-id/A.sol', { exists: true, saved: 'new edit', buffer: null })
        choice ? ok() : cancel()
      }
    }
  })
  const files = { '/gist-id/A.sol': { content: 'remote' }, '/gist-id/B.sol': { content: 'new' } }; const context = { workspace: 'qa' }
  assert.equal(await setBatchFiles(manager, files, 'workspace', true, context), false)
  assert.equal(writes.length, 0)
  choice = true; editAfterApproval = true
  await assert.rejects(setBatchFiles(manager, files, 'workspace', true, context), /Import target changed/)
  assert.equal(writes.length, 0)
  editAfterApproval = false
  assert.equal(await setBatchFiles(manager, files, 'workspace', true, context), true)
  assert.equal(writes.length, 2); assert.equal(requests, 3)
  assert.equal(writes[0].context, context)
})

test('directory listing rejects read errors and skips the not-yet-created test directory', async () => {
  const manager = Object.create(FileManager.prototype)
  manager.readdir = async () => { throw new Error('directory read failed') }
  await assert.rejects(manager.dirList('tests'), /directory read failed/)
  manager.readdir = async () => ({ 'tests/unit': { isDirectory: true }, 'tests/fixture.sol': { isDirectory: false } })
  assert.deepEqual(await manager.dirList('tests'), ['tests/unit'])
  const Logic = loadSource('app/tabs/testTab/testTab.js', { '../../../lib/helper.js': {}, '../../ui/modal-dialog-custom': {} })
  let reads = 0
  const logic = new Logic({ fileProviderOf: () => ({ exists: async () => false }), dirList: async () => { reads++; return [] } })
  assert.deepEqual(await logic.dirList('tests'), [])
  assert.equal(reads, 0, 'an absent optional directory does not enter the readdir error path')
})

for (const [source, isDirectory, active] of [['notes.txt', false, 'notes.txt'], ['contracts', true, 'contracts/notes.txt']]) {
  test(`rename ${isDirectory ? 'folder' : 'file'} waits for dirty bytes, rejects newer edits, and propagates save failure`, async () => {
    const manager = Object.create(FileManager.prototype)
    manager._assertNoWorkspaceRewrite = () => {}
    manager.limitPluginScope = value => value
    manager._captureWorkspaceMutationContext = () => 'rename-context'
    manager._handleExists = async () => {}
    manager.isFile = async () => !isDirectory
    manager._exists = async () => false
    manager._deps = { config: { get: () => active } }
    let buffer = 'saved snapshot'
    manager.editor = { current: () => active, get: () => buffer }
    const operations = []
    manager.fileProviderOf = () => ({ rename: async (...args) => { operations.push(['rename', ...args]); return true } })
    let release
    manager._saveCurrentFileChecked = () => new Promise(resolve => { release = () => { operations.push(['saved']); resolve(true) } })
    const renamed = manager.rename(source, 'renamed')
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(operations, [], 'moving must wait for the persistence checkpoint')
    release()
    assert.equal(await renamed, true)
    assert.deepEqual(operations, [['saved'], ['rename', source, 'renamed', isDirectory, 'rename-context']])
    operations.length = 0
    const stale = manager.rename(source, 'renamed')
    await new Promise(resolve => setImmediate(resolve))
    buffer = 'newer typing while save was pending'
    release()
    await assert.rejects(stale, /The file changed while saving. Retry the rename/)
    assert.deepEqual(operations, [['saved']], 'a stale save must not discard the newer session by renaming')
    assert.equal(manager.editor.get(active), buffer)
    operations.length = 0
    const retried = manager.rename(source, 'renamed')
    await new Promise(resolve => setImmediate(resolve))
    release()
    assert.equal(await retried, true, 'retry with the unchanged newer buffer can rename normally')
    assert.deepEqual(operations, [['saved'], ['rename', source, 'renamed', isDirectory, 'rename-context']])
    operations.length = 0
    manager._saveCurrentFileChecked = async () => { throw new Error('disk full') }
    await assert.rejects(manager.rename(source, 'renamed'), /disk full/)
    assert.deepEqual(operations, [], 'failed save must not move or discard the source')
  })
}

test('renaming an unrelated file does not flush the active editor', async () => {
  const manager = Object.create(FileManager.prototype)
  manager._assertNoWorkspaceRewrite = () => {}
  manager.limitPluginScope = value => value
  manager._captureWorkspaceMutationContext = () => 'context'
  manager._handleExists = async () => {}
  manager.isFile = async () => true
  manager._exists = async () => false
  manager._deps = { config: { get: () => 'unrelated.txt' } }
  manager.editor = { current: () => 'unrelated.txt' }
  manager._saveCurrentFileChecked = () => { throw new Error('should not save an unrelated editor') }
  manager.fileProviderOf = () => ({ rename: async () => true })
  assert.equal(await manager.rename('notes.txt', 'renamed.txt'), true)
})

test('rename events update the renamed tab without abandoning another active editor or Home', () => {
  for (const selected of ['notes.txt', 'other.txt', '']) {
    let current = selected
    const manager = Object.create(FileManager.prototype)
    const discarded = []; const opened = []
    manager._deps = { config: { get: () => current, set: (_key, value) => { current = value } } }
    manager.editor = { discard: path => discarded.push(path) }
    manager.openedFiles = { 'notes.txt': 'notes.txt', 'other.txt': 'other.txt' }
    manager.openFile = path => opened.push(path)
    manager.emit = () => {}; manager.events = { emit: () => {} }
    manager.fileRenamedEvent('notes.txt', 'renamed.txt', false)
    assert.deepEqual(discarded, ['notes.txt'])
    assert.equal(manager.openedFiles['notes.txt'], undefined)
    assert.equal(manager.openedFiles['renamed.txt'], 'renamed.txt')
    assert.equal(current, selected === 'notes.txt' ? '' : selected)
    assert.deepEqual(opened, selected === 'notes.txt' ? ['renamed.txt'] : [])
  }
})

test('tab rename events preserve inactive selections and only reopen an affected active path', () => {
  const { TabProxy } = loadSource('app/panels/tab-proxy.js', {
    '@remixproject/engine': { Plugin: class {} },
    'remix-tabs': {},
    '../../global/registry': { get: () => ({ api: { events: new EventEmitter() } }) },
    '../../lib/helper': { getPathIcon: () => '' },
    '../ui/tooltip': () => {},
    '../ui/modal-dialog-custom': {}
  })
  for (const folder of [false, true]) {
    for (const active of ['affected', 'other', 'home', 'unopened']) {
      const opened = []
      const manager = {
        events: new EventEmitter(),
        currentWorkspace: () => 'qa',
        mode: 'browser',
        open: path => opened.push(path)
      }
      const tabs = new TabProxy(manager, {}, { event: new EventEmitter() })
      const filetabs = {
        active: 'home',
        tabs: [],
        classList: document.createElement('div').classList,
        addTab (tab) { this.tabs.push(tab); this.active = tab.id },
        activateTab (id) { this.active = id },
        removeTab (id) {
          this.tabs = this.tabs.filter(tab => tab.id !== id)
          if (this.active === id) this.active = this.tabs[this.tabs.length - 1]?.id
        }
      }
      tabs._view = { filetabs }
      tabs.scheduleTabAlignmentStyles = tabs.updateImgStyles = tabs.updateTabCountLabel = () => {}
      tabs.addTab('home', 'Home', () => opened.push('home'), () => {})
      const source = folder ? 'folder/notes.txt' : 'notes.txt'
      const renamed = folder ? 'renamed/notes.txt' : 'renamed.txt'
      if (active !== 'unopened') {
        if (folder) manager.events.emit('currentFileChanged', 'folder/second.txt')
        manager.events.emit('currentFileChanged', source)
      }
      if (active === 'other' || active === 'unopened') manager.events.emit('currentFileChanged', 'other.txt')
      if (active === 'home') filetabs.activateTab('home')
      const selected = filetabs.active
      manager.events.emit('fileRenamed', folder ? 'folder' : source, folder ? 'renamed' : renamed, folder)
      assert.equal(filetabs.active, active === 'affected' ? 'qa/' + renamed : selected)
      assert.deepEqual(opened, active === 'affected' ? [renamed] : [], 'inactive rename must not read or select an editor')
      assert.equal(Boolean(tabs._handlers['qa/' + renamed]), active !== 'unopened')
      assert.equal(tabs._handlers['qa/' + source], undefined)
      if (folder && active !== 'unopened') assert.ok(tabs._handlers['qa/renamed/second.txt'])
    }
  }
})

test('a missing or failed search result shows refresh guidance without moving an unrelated editor', async () => {
  for (const rejected of [true, false]) {
    const { panel, switchTo } = panelFixture()
    let moved = 0; let refreshed = 0
    panel.query = 'needle'
    panel.editor.gotoLine = () => { moved++ }
    panel.fileManager.open = async () => { if (rejected) throw new Error('No such file'); return false }
    await panel.openResult({ path: 'deleted.txt', line: 1, column: 0 })
    assert.equal(panel.error.type, 'open')
    assert.equal(moved, 0)
    const rendered = panel.renderStateOrResults()
    assert.match(rendered.textContent, /Could not open deleted.txt. Refresh the search results and try again./)
    panel.runSearchNow = () => { refreshed++ }
    rendered.querySelector('[data-id="globalSearchRetry"]').click()
    assert.equal(refreshed, 1)
    panel.error = null
    panel.fileManager.open = async () => { switchTo('next'); throw new Error('late old-workspace failure') }
    await panel.openResult({ path: 'deleted.txt', line: 1, column: 0 })
    assert.equal(panel.error.type, 'workspace', 'a late open failure cannot replace the workspace-change state')
  }
})

function headerBackupFixture () {
  // Execute the production header action with only platform/plugin services
  // supplied here; UI download/restore coverage lives in Playwright.
  const header = fs.readFileSync(path.join(__dirname, '../../../libs/remix-ui/top-header/src/lib/top-header.js'), 'utf8')
  const action = header.slice(header.indexOf('  const backupWorkspace = async'), header.indexOf('  const renderWorkspaceLabel'))
  const JSZip = require('jszip')
  const { workspaceBackupName, populateWorkspaceBackup } = require('../src/lib/workspace-backup-name')
  const state = { workspace: 'qa', generation: 1, content: 'SAVED', reviewed: false, reads: 0, saves: 0, downloads: [] }
  const provider = {
    getWorkspace: () => state.workspace,
    captureMutationContext: () => ({ workspace: state.workspace, generation: state.generation }),
    isDirectory: () => true,
    removePrefix: value => value.replace(/^qa\//, ''),
    async copyFolderToJson (path, visit) { state.reads++; visit({ path: 'dirty.txt', content: state.content }) }
  }
  const manager = Object.create(FileManager.prototype)
  Object.assign(manager, {
    mode: 'browser',
    _fileReadEpoch: 0,
    _deps: { workspaceExplorer: provider },
    openedFiles: { 'dirty.txt': {} },
    editor: { get: () => 'VISIBLE' },
    currentFile: () => 'dirty.txt',
    fileProviderOf: () => provider,
    async _saveCurrentFileChecked () { state.saves++; await state.save?.(); state.content = 'VISIBLE' }
  })
  Object.defineProperty(manager, '_reviewMode', { get: () => state.reviewed })
  const plugin = { call: (name, method) => manager[method]() }
  const run = new Function('runWorkspaceAction', 'JSZip', '_deps', 'currentWorkspace', 'LOCALHOST_WORKSPACE', 'NO_WORKSPACE', 'plugin', 'populateWorkspaceBackup', 'workspaceBackupName', 'saveAs', 'setWorkspaceMenuOpen', action + '\nreturn backupWorkspace')(
    async fn => fn(), JSZip, { fileProviders: { workspace: provider } }, 'qa', 'localhost', 'none', plugin, populateWorkspaceBackup, workspaceBackupName,
    blob => { state.downloads.push(blob) }, () => {}
  )
  return { state, run }
}

test('header backup waits for a checked save and stops before download when persistence fails', async () => {
  const { state, run } = headerBackupFixture()
  let finish
  state.save = () => new Promise(resolve => { finish = resolve })
  const pending = run()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(state.saves, 1)
  assert.equal(state.reads, 0, 'the ZIP never reads the old disk bytes while save is pending')
  finish()
  await pending
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(await (await require('jszip').loadAsync(Buffer.from(await state.downloads[0].arrayBuffer()))).file('.workspaces/qa/dirty.txt').async('string'), 'VISIBLE')

  const failed = headerBackupFixture()
  failed.state.save = () => { throw new Error('quota exhausted') }
  await assert.rejects(failed.run(), /quota exhausted/)
  assert.equal(failed.state.reads, 0)
  assert.equal(failed.state.downloads.length, 0)
})

test('header backup keeps Review read-only while copying visible bytes', async () => {
  const { state, run } = headerBackupFixture()
  state.reviewed = true
  await run()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(state.saves, 0)
  assert.equal(state.content, 'SAVED', 'reviewed source is never mutated')
  assert.equal(await (await require('jszip').loadAsync(Buffer.from(await state.downloads[0].arrayBuffer()))).file('.workspaces/qa/dirty.txt').async('string'), 'VISIBLE')
})

test('header backup rejects a workspace switch while its save is pending', async () => {
  const { state, run } = headerBackupFixture()
  state.save = async () => { state.workspace = 'other'; state.generation++ }
  await assert.rejects(run(), /workspace.*changed.*backup/)
  assert.equal(state.reads, 0)
  assert.equal(state.downloads.length, 0)
})

function boundWriteFixture () {
  const workspace = new WorkspaceFileProvider()
  workspace.setWorkspace('restore-target')
  const context = workspace.captureMutationContext()
  const writes = []
  workspace.set = (path, content, callback) => { writes.push(path); callback() }
  workspace.createDir = path => { writes.push(path); return true }
  const localhost = { set: (path, content, callback) => { writes.push('localhost/' + path); callback() }, createDir: path => writes.push('localhost/' + path) }
  let selected = workspace
  const manager = Object.create(FileManager.prototype)
  manager.mode = 'browser'; manager._deps = { workspaceExplorer: workspace, config: { get: () => '' } }; manager._fileReadEpoch = 0
  manager.fileProviderOf = () => selected
  manager.limitPluginScope = path => path
  manager._exists = async () => false
  manager._syncEditor = async () => false; manager.emit = () => {}
  return { manager, workspace, context, writes, local: () => { selected = localhost; manager.mode = 'localhost' } }
}

test('bound writes never reach a different provider at the final file and directory mutation boundary', async () => {
  const h = boundWriteFixture()
  await h.manager._setFileInternal('normal.txt', 'SOURCE', h.context)
  await h.manager._mkdir('empty', h.context)
  assert.deepEqual(h.writes, ['normal.txt', 'empty'])
  h.local()
  assert.throws(() => h.manager._setFileInternal('late.txt', 'SOURCE', h.context), /workspace changed/)
  await assert.rejects(h.manager._mkdir('late-folder', h.context), /workspace changed/)
  assert.deepEqual(h.writes, ['normal.txt', 'empty'], 'no calls reached the synthetic local provider')
})

test('directory existence awaits cannot accept stale generations or reroute a pending mkdir', async () => {
  const h = boundWriteFixture()
  h.manager._exists = async () => { h.workspace.setWorkspace('other'); return true }
  await assert.rejects(h.manager._mkdir('.git', h.context), /workspace changed/, 'stale existing directories are not mistaken for successfully restored folders')
  h.workspace.setWorkspace('restore-target')
  const context = h.workspace.captureMutationContext()
  h.manager._exists = async () => { h.local(); return false }
  await assert.rejects(h.manager._mkdir('late-folder', context), /workspace changed/)
  assert.deepEqual(h.writes, [])
})

test('the actual writeFile permission await retains the supplied workspace and generation', async () => {
  for (const transition of ['workspace', 'round-trip', 'provider']) {
    const h = boundWriteFixture()
    let approve
    h.manager.currentRequest = { from: 'restorebackupzip' }
    h.manager.askUserPermission = () => new Promise(resolve => { approve = resolve })
    // Derived artifact paths avoid notification rendering in this source-layer
    // test; the actual permission and mutation implementations are unchanged.
    const pending = h.manager.writeFile('contracts/artifacts/late.txt', 'SOURCE', h.context)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(typeof approve, 'function')
    if (transition === 'provider') h.local()
    else {
      h.workspace.setWorkspace('other')
      if (transition === 'round-trip') h.workspace.setWorkspace('restore-target')
    }
    approve(true)
    await assert.rejects(pending, /workspace changed/)
    assert.deepEqual(h.writes, [], transition + ' stays protected after late approval')
  }
})

test('File Explorer clipboard expires on workspace/provider changes but survives same-context renders', async () => {
  Object.defineProperty(global, 'navigator', { configurable: true, writable: true, value: window.navigator })
  const React = require('react'); const ReactDOM = require('react-dom'); const { act } = require('react-dom/test-utils')
  const load = (file, stubs) => loadSource(path.resolve(__dirname, '../../../', file), stubs)
  const i18nReact = load('libs/remix-ui/i18n/react.tsx')
  const { FileExplorerContextMenu } = load('libs/remix-ui/file-explorer/src/lib/file-explorer-context-menu.tsx', {
    '../../../i18n/react': i18nReact, './css/file-explorer-context-menu.css': {}
  })
  const blankState = { files: { files: {}, expandPath: [] }, provider: { provider: null }, notification: {} }
  const calls = []
  const manager = { copyFile: async (...args) => calls.push(['file', ...args]), copyDir: async (...args) => calls.push(['folder', ...args]) }
  const registry = { get: () => ({ api: manager }) }
  const plugin = { resetFocus () {} }
  const makeProvider = () => ({ isReadOnly: () => false })
  const { FileExplorer } = load('libs/remix-ui/file-explorer/src/lib/file-explorer.tsx', {
    '../../../i18n/react': i18nReact,
    '@remix-ui/tree-view': {
      TreeView: ({ children }) => React.createElement('div', null, children),
      TreeViewItem: ({ id, label, children, onContextMenu }) => React.createElement('div', { 'data-test-row': id, onContextMenu }, label, children)
    },
    '@remix-ui/modal-dialog': { ModalDialog: () => null }, '@remix-ui/toaster': { Toaster: () => null },
    './file-explorer-menu': { FileExplorerMenu: () => null }, './file-explorer-context-menu': { FileExplorerContextMenu },
    './utils': {}, './css/file-explorer.css': {},
    './reducers/fileSystem': { fileSystemInitialState: blankState, fileSystemReducer: (state, action) => ({ ...state, ...action }) },
    './actions/fileSystem': {
      init: provider => dispatch => { dispatch({ provider: { provider } }); return () => {} },
      fetchDirectory: (_provider, name) => dispatch => dispatch({ files: { expandPath: [], files: { [name]: {
        'same.txt': { path: 'same.txt', name: 'same.txt', type: 'file', isDirectory: false },
        docs: { path: 'docs', name: 'docs', type: 'folder', isDirectory: true }
      } } } })
    },
    '../../../../../apps/remix-ide/src/lib/helper': { getPathIcon: () => '' },
    '../../../../../apps/remix-ide/src/lib/query-params': class { get () { return {} } },
    '../../../../../apps/remix-ide/src/lib/github-auth': {}, '../../../../../apps/remix-ide/src/lib/github-bff': {},
    '../../../../../apps/remix-ide/src/lib/gist-publish-policy': {}
  })
  const root = document.createElement('div'); document.body.appendChild(root)
  const render = (name, provider) => act(async () => { ReactDOM.render(React.createElement(FileExplorer, { name, filesProvider: provider, registry, plugin }), root) })
  const menu = async row => act(async () => {
    root.querySelector(`[data-test-row="treeViewItem${row}"] [data-path]`).dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
  })
  const click = async id => act(async () => { root.querySelector('#menuitem' + id).click() })
  try {
    let provider = makeProvider()
    await render('A', provider); await menu('same.txt'); await click('copy')
    await render('A', provider); await menu('same.txt')
    assert.ok(root.querySelector('#menuitempaste'), 'ordinary same-context rerender keeps Paste')
    await click('paste')
    assert.deepEqual(calls.pop(), ['file', 'same.txt', 'A'])
    await render('B', provider); await menu('same.txt')
    assert.equal(root.querySelector('#menuitempaste'), null, 'same relative name in another workspace is not the copied source')
    await click('copy'); await menu('same.txt')
    assert.ok(root.querySelector('#menuitempaste'), 'a fresh copy in the new workspace works')
    provider = makeProvider(); await render('B', provider); await menu('same.txt')
    assert.equal(root.querySelector('#menuitempaste'), null, 'replacing the provider also expires the clipboard')
    await click('copy'); await menu('same.txt'); await click('paste')
    assert.deepEqual(calls.pop(), ['file', 'same.txt', 'B'])
    await menu('docs'); await click('copy'); await render('B', provider); await menu('same.txt'); await click('paste')
    assert.deepEqual(calls.pop(), ['folder', 'docs', 'B'], 'same-workspace directory copying remains enabled')
  } finally { await act(async () => ReactDOM.unmountComponentAtNode(root)); root.remove() }
})

test('File Explorer deletes overlapping selections once while retaining cancellation and real failure feedback', async () => {
  Object.defineProperty(global, 'navigator', { configurable: true, writable: true, value: window.navigator })
  const React = require('react'); const ReactDOM = require('react-dom'); const { act } = require('react-dom/test-utils')
  const load = (file, stubs) => loadSource(path.resolve(__dirname, '../../../', file), stubs)
  const i18nReact = load('libs/remix-ui/i18n/react.tsx')
  for (const scenario of ['parent-first', 'child-first', 'failed-parent', 'readonly-child']) {
    const selected = ['owned', 'owned/child.txt', 'owned/deep/nested.txt', 'owned-more/file.txt']
    if (scenario === 'child-first') selected.reverse()
    const context = { workspace: 'qa', generation: 5 }
    const remaining = new Set(selected)
    const removed = []; const notices = []
    let confirmation
    const provider = { isReadOnly: path => scenario === 'readonly-child' && path === 'owned/child.txt', captureMutationContext: () => context }
    const manager = {
      isDirectory: async path => path === 'owned',
      remove: async (path, captured) => {
        assert.equal(captured, context)
        removed.push(path)
        if ((scenario === 'failed-parent' && path === 'owned') || !remaining.has(path)) throw new Error('Removal failed')
        for (const key of remaining) if (key === path || key.startsWith(path + '/')) remaining.delete(key)
        return true
      }
    }
    const blankState = { files: { files: {}, expandPath: [] }, provider: { provider: null }, notification: {} }
    const { FileExplorer } = load('libs/remix-ui/file-explorer/src/lib/file-explorer.tsx', {
      '../../../i18n/react': i18nReact,
      '@remix-ui/tree-view': {
        TreeView: ({ children }) => React.createElement('div', null, children),
        TreeViewItem: ({ id, label, children, onContextMenu }) => React.createElement('div', { 'data-test-row': id, onContextMenu }, label, children)
      },
      '@remix-ui/modal-dialog': {
        ModalDialog: props => {
          if (props.hide || !props.title) return null
          confirmation = props
          return React.createElement('div', { 'data-test-confirmation': true }, props.message)
        }
      },
      '@remix-ui/toaster': { Toaster: ({ message }) => { if (message) notices.push(message); return null } },
      './file-explorer-menu': { FileExplorerMenu: () => null },
      './file-explorer-context-menu': { FileExplorerContextMenu: ({ deletePath }) => React.createElement('button', { id: 'delete-selection', onClick: () => deletePath(selected) }, 'Delete All') },
      './utils': {},
      './css/file-explorer.css': {},
      './reducers/fileSystem': { fileSystemInitialState: blankState, fileSystemReducer: (state, action) => ({ ...state, ...action }) },
      './actions/fileSystem': {
        init: provider => dispatch => { dispatch({ provider: { provider } }); return () => {} },
        fetchDirectory: (_provider, name) => dispatch => dispatch({
          files: {
            expandPath: [],
            files: {
              [name]: { owned: { path: 'owned', name: 'owned', type: 'folder', isDirectory: true } }
            }
          }
        })
      },
      '../../../../../apps/remix-ide/src/lib/helper': { getPathIcon: () => '' },
      '../../../../../apps/remix-ide/src/lib/query-params': class { get () { return {} } },
      '../../../../../apps/remix-ide/src/lib/github-auth': {},
      '../../../../../apps/remix-ide/src/lib/github-bff': {},
      '../../../../../apps/remix-ide/src/lib/gist-publish-policy': {}
    })
    const root = document.createElement('div'); document.body.appendChild(root)
    try {
      await act(async () => ReactDOM.render(React.createElement(FileExplorer, { name: 'qa', filesProvider: provider, registry: { get: () => ({ api: manager }) }, plugin: { resetFocus () {} } }), root))
      await act(async () => root.querySelector('[data-test-row="treeViewItemowned"] [data-path]').dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true })))
      await act(async () => root.querySelector('#delete-selection').click())
      if (scenario === 'readonly-child') {
        assert.equal(confirmation, undefined, 'pruning a child must not bypass its prior read-only check')
        assert.deepEqual(removed, [])
        assert.ok(notices.some(message => String(message).includes('read only explorer')))
        continue
      }
      assert.deepEqual([...root.querySelectorAll('[data-test-confirmation] li')].map(node => node.textContent).sort(), ['owned', 'owned-more/file.txt'], 'confirmation and writes share the same nonoverlapping plan')
      await act(async () => confirmation.cancelFn())
      assert.deepEqual(removed, [], 'Cancel never starts deletion')
      await act(async () => confirmation.okFn())
      assert.deepEqual(removed.slice().sort(), ['owned', 'owned-more/file.txt'], 'a similar prefix is not an ancestor')
      if (scenario === 'failed-parent') {
        assert.ok(notices.some(message => String(message).includes('Failed to remove folder owned.')))
        assert.equal(remaining.has('owned/child.txt'), true)
        assert.equal(remaining.has('owned-more/file.txt'), false, 'an independent selected item still proceeds')
      } else {
        assert.equal(remaining.size, 0)
        assert.ok(notices.every(message => !String(message).includes('Failed to remove')))
      }
    } finally { await act(async () => ReactDOM.unmountComponentAtNode(root)); root.remove() }
  }
})
