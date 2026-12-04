'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const Module = require('module')
const ts = require('typescript')
const EventEmitter = require('events')
// jsdom is already a workspace dependency, resolved from its installed owner.
const { JSDOM } = require(require.resolve('jsdom', { paths: [path.dirname(require.resolve('nightwatch/package.json'))] }))
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://qa.invalid/' })
for (const key of ['window', 'document', 'Element', 'Node', 'HTMLElement', 'HTMLButtonElement', 'MutationObserver']) global[key] = dom.window[key]
window.confirm = () => true
window.HTMLElement.prototype.getClientRects = function () { return this.isConnected && !this.hidden && this.style.display !== 'none' ? [{ width: 100, height: 20 }] : [] }
const i18n = require('../../../libs/remix-ui/i18n')
const { uiErrorMessage, englishMessage } = require('../../../libs/remix-ui/i18n/messages')
const { i18nText } = require('../../../libs/remix-ui/i18n/dom')

// Run the actual source, replacing only platform/plugin services. No copied
// business implementations or source-string assertions are used as evidence.
function loadSource (relative, stubs = {}) {
  const filename = path.resolve(__dirname, '../src', relative)
  const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { fileName: filename, compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React } }).outputText
  const loaded = new Module(filename, module)
  loaded.filename = filename
  loaded.paths = Module._nodeModulePaths(path.dirname(filename))
  const normalRequire = loaded.require.bind(loaded)
  loaded.require = name => Object.prototype.hasOwnProperty.call(stubs, name) ? stubs[name] : normalRequire(name)
  loaded._compile(source, filename)
  return loaded.exports
}
class Plugin { constructor (profile) { this.profile = profile } }
class Storage { constructor () { this.values = new Map() } get (key) { return this.values.get(key) } set (key, value) { this.values.set(key, value) } }
const { TabProxy } = loadSource('app/panels/tab-proxy.js', { '@remixproject/engine': { Plugin }, 'remix-tabs': {}, '../../global/registry': {}, '../../lib/helper': {}, '../ui/tooltip': () => {}, '../ui/modal-dialog-custom': {} })

const FileProvider = loadSource('app/files/fileProvider.js', {
  '@remix-project/core-plugin': {}, '@remix-project/remix-lib': { Storage }, '../ui/modal-dialog-custom': {}, '../ui/tooltip': () => {}
})
const WorkspaceFileProvider = loadSource('app/files/workspaceFileProvider.js', { './fileProvider': FileProvider, '../../lib/last-workspace': { set () {} } })
const FileManager = loadSource('app/files/fileManager.js', {
  '@remixproject/engine': { Plugin }, '../../../../../libs/remix-ui/i18n/react': {}, 'antd/lib/notification': {}, '../../global/registry': {}, '../ui/modal-dialog-custom': {}, '../../lib/helper.js': {}
})
const GlobalSearchPanel = require('../src/app/search/global-search-panel')
const { createWorkspaceReplacePreview, searchWorkspaceFiles, collectSearchableFiles } = require('../src/app/search/workspace-search')

function workspace (initial = { 'A.sol': 'needle A', 'B.sol': 'needle B' }) {
  const files = new Map(Object.entries(initial).map(([key, value]) => ['.workspaces/qa/' + key, value]))
  const writes = []
  window.tronideWorkspaceStorage = null
  window.remixFileSystem = {
    existsSync: key => files.has(key), readFileSync: key => files.get(key),
    readFile: (key, encoding, cb) => cb(null, files.get(key)),
    statSync: () => ({ isFile: () => true, isDirectory: () => false }),
    writeFileSync (key, value) { files.set(key, value); writes.push(key) }
  }
  const provider = new WorkspaceFileProvider()
  provider.setWorkspace('qa')
  let active = 'A.sol'
  let buffer = initial[active]
  const manager = Object.create(FileManager.prototype)
  manager.events = new EventEmitter()
  manager.fileProviderOf = () => provider
  manager.limitPluginScope = value => value
  manager.emit = () => {}
  manager._deps = { workspaceExplorer: provider, config: { get: () => active } }
  manager.editor = { current: () => active, currentContent: () => buffer, setText: value => { buffer = value } }
  const panel = new GlobalSearchPanel(manager, manager.editor)
  panel.query = 'needle'
  panel.showReplace = true
  panel.replacement = 'updated'
  panel.runSearchNow = async () => {}
  const refresh = () => {
    panel.replacePreview = createWorkspaceReplacePreview(Object.keys(initial).map(key => ({ path: key, content: key === active ? buffer : files.get(provider.removePrefix(key)) })), 'needle', 'updated')
    panel._replaceIdentity = { identity: panel._captureWorkspaceIdentity(), epoch: panel._workspaceEpoch }
  }
  refresh()
  return {
    files, writes, provider, manager, panel, refresh,
    read: key => files.get('.workspaces/qa/' + key),
    edit (key, value, saved = true) { if (key === active) buffer = value; if (saved) files.set('.workspaces/qa/' + key, value) },
    buffer: () => buffer,
    switch: () => { active = ''; provider.setWorkspace('other'); manager.events.emit('filesAllClosed') }
  }
}

// Keep shared harness declarations above the first test: sibling suites load that prelude.
test('QA212 replacement checks saved bytes for the entire batch before writing an earlier file', async () => {
  const fixture = workspace({ 'B.sol': 'needle B', 'A.sol': 'needle A' })
  fixture.edit('A.sol', 'needle A unsaved', false)
  fixture.refresh()
  await fixture.panel.applyReplace()
  assert.deepEqual(fixture.writes, [], 'a later unsaved file must not cause a partial replacement')
  assert.equal(fixture.buffer(), 'needle A unsaved')
  assert.equal(fixture.read('B.sol'), 'needle B')
  fixture.edit('A.sol', fixture.buffer(), true)
  fixture.refresh()
  await fixture.panel.applyReplace()
  assert.equal(fixture.read('B.sol'), 'updated B')
  assert.equal(fixture.read('A.sol'), 'updated A unsaved')
  await fixture.panel.undoReplace()
  assert.equal(fixture.read('B.sol'), 'needle B')
  assert.equal(fixture.read('A.sol'), 'needle A unsaved')
})

test('compiler selection retains prototype-looking Solidity names, duplicates and reset recovery', () => {
  const CompileTab = loadSource('app/tabs/compile-tab.js', {
    'react-dom': {},
    '@remixproject/engine-web': { ViewPlugin: Plugin },
    '@remix-ui/solidity-compiler': { parseContracts: (name, contract) => ({ name, metadata: contract.metadata }) },
    '@remix-project/remix-solidity': {},
    '../../lib/query-params': class {},
    '../ui/tooltip': () => {},
    '../../global/registry': { get: () => ({ api: { events: new EventEmitter() } }) },
    jquery: () => ({ on () {} })
  })
  const panel = Object.create(CompileTab.prototype)
  let contracts = []
  Object.assign(panel, {
    data: { eventHandlers: {} }, editor: { event: { register () {} } },
    compiler: { event: { register () {} }, visitContracts: visit => contracts.forEach(visit), getSource: file => file },
    compileTabLogic: { event: new EventEmitter(), compiler: { state: { currentVersion: '0.8.20' } }, invalidateCompilation () {} },
    fileManager: { events: new EventEmitter() }, emit () {}, on () {}, renderComponent () {}
  })
  panel.listenToEvents()
  const compile = names => {
    contracts = names.map(([name, file]) => ({ name, file, object: { metadata: `${file}:${name}` } }))
    panel.data.eventHandlers.onCompilationFinished(true, {}, { target: 'Main.sol' })
  }
  compile([['__proto__', 'Main.sol'], ['hasOwnProperty', 'Other.sol'], ['toString', 'Other.sol']])
  assert.deepEqual(Object.keys(panel.contractMap), ['__proto__', 'hasOwnProperty', 'toString'])
  assert.equal(panel.contractsDetails.__proto__.metadata, 'Main.sol:__proto__')
  assert.equal(Object.getPrototypeOf(panel.contractMap), null)
  assert.equal(Object.getPrototypeOf(panel.contractsDetails), null)
  compile([['__proto__', 'Main.sol'], ['__proto__', 'Other.sol']])
  assert.deepEqual(Object.keys(panel.contractMap), ['Main.sol:__proto__', 'Other.sol:__proto__'])
  assert.equal(panel.contractsDetails['Other.sol:__proto__'].metadata, 'Other.sol:__proto__')
  panel.data.eventHandlers.onCompilationFinished(false, { errors: [{ severity: 'error' }] }, { target: 'Main.sol' })
  assert.deepEqual(Object.keys(panel.contractMap), [], 'failed compilation clears selectable contracts')
  panel.resetResults()
  assert.deepEqual(Object.keys(panel.contractsDetails), [])
  compile([['__proto__', 'Recovery.sol']])
  assert.equal(panel.contractMap.__proto__.file, 'Recovery.sol')
})

test('theme and builtin compiler assets resolve at root, index and nested entry URLs without accumulating prefixes', () => {
  const { ThemeModule } = loadSource('app/tabs/theme-module.js', { '@remixproject/engine': { Plugin }, '../../lib/query-params': { default: class { get () { return {} } } } })
  const { urlFromVersion } = loadSource('../../../libs/remix-solidity/src/compiler/compiler-utils.ts')
  try {
    for (const entry of ['/', '/index.html', '/nested/', '/nested/index.html']) {
      dom.reconfigure({ url: `https://qa.invalid${entry}?theme=Light#version=builtin` })
      for (let i = 0; i < 2; i++) {
        const theme = new ThemeModule({ get: () => ({ api: { get: () => undefined } }) }).currentTheme()
        const base = entry.replace(/index.html$/, '')
        assert.equal(theme.url, `https://qa.invalid${base}assets/css/themes/remix-dark_tvx1s2.css`)
        assert.equal(urlFromVersion('builtin'), `https://qa.invalid${base}assets/js/soljson.js`)
      }
    }
  } finally { dom.reconfigure({ url: 'https://qa.invalid/' }) }
})

test('theme loading preserves the working stylesheet, rolls back failures and ignores stale requests', () => {
  const saved = []; const notices = []
  const { ThemeModule } = loadSource('app/tabs/theme-module.js', {
    '@remixproject/engine': { Plugin },
    '../../lib/query-params': { default: class { get () { return {} } } },
    '../ui/tooltip': message => notices.push(englishMessage(message))
  })
  const theme = new ThemeModule({ get: () => ({ api: { get: () => 'Dark', set: (...args) => saved.push(args) } }) })
  theme.emit = () => {}
  const old = document.createElement('link'); old.id = 'theme-link'; old.href = theme.themes.Dark.url
  Object.defineProperty(old, 'sheet', { value: {} })
  document.head.appendChild(old)
  const pending = () => document.head.querySelector('link[media="not all"]')
  try {
    theme.switchTheme('Light')
    const abandoned = pending()
    theme.switchTheme('Black')
    pending().dispatchEvent(new window.Event('error'))
    abandoned.dispatchEvent(new window.Event('load'))
    assert.equal(theme.active, 'Dark', 'two failed initial choices must restore the actual working theme')
    assert.equal(document.getElementById('theme-link'), old)
    assert.equal(saved.length, 0)

    theme.switchTheme('Light')
    assert.equal(document.getElementById('theme-link'), old)
    assert.equal(saved.length, 0, 'do not persist an unloaded theme')
    pending().dispatchEvent(new window.Event('error'))
    assert.equal(document.getElementById('theme-link'), old)
    assert.equal(theme.active, 'Dark')
    assert.equal(pending(), null)
    assert.match(notices[0], /previous theme was kept/)

    theme.switchTheme('Light')
    const stale = pending()
    theme.switchTheme('Black')
    assert.equal(stale.isConnected, false)
    stale.dispatchEvent(new window.Event('load'))
    assert.equal(document.getElementById('theme-link'), old)
    const next = pending()
    next.dispatchEvent(new window.Event('load'))
    assert.equal(document.getElementById('theme-link'), next)
    assert.equal(next.media, 'all')
    assert.equal(old.isConnected, false)
    assert.equal(theme.active, 'Black')
    assert.deepEqual(saved, [['settings/theme', 'Black']])
    assert.equal(theme._pendingThemeUrl, null)
  } finally {
    theme._cancelThemeLoad?.()
    document.getElementById('theme-link')?.remove()
  }
})

test('01: Apply/Undo preserve later saved and unsaved edits; a fresh preview succeeds', async () => {
  for (const saved of [true, false]) {
    const w = workspace()
    w.edit('A.sol', 'needle A plus later edits', saved)
    await w.panel.applyReplace()
    assert.equal(w.writes.length, 0)
    assert.equal(w.buffer(), 'needle A plus later edits')
    assert.match(englishMessage(w.panel.replaceNotice), /No files changed/)
    w.edit('A.sol', 'needle A plus later edits')
    w.refresh()
    await w.panel.applyReplace()
    assert.equal(w.read('A.sol'), 'updated A plus later edits')
    assert.equal(w.panel.lastReplaceUndo.length, 2)
    w.edit('A.sol', 'updated A plus a newer edit', saved)
    await w.panel.undoReplace()
    assert.equal(w.buffer(), 'updated A plus a newer edit')
    assert.equal(w.panel.lastReplaceUndo.length, 2)
    assert.match(englishMessage(w.panel.replaceNotice), /Undo did not overwrite/)
  }
})

test('01: the conditional writer rechecks after permission and fails closed on deletion', async () => {
  const w = workspace()
  w.manager.currentRequest = { from: 'qa-plugin' }
  w.manager.askUserPermission = async method => { if (method === 'writeFile') w.edit('A.sol', 'late permission edit'); return true }
  await w.panel.applyReplace()
  assert.equal(w.writes.length, 0)
  assert.equal(w.read('A.sol'), 'late permission edit')
  const w2 = workspace()
  w2.manager.currentRequest = { from: 'qa-plugin' }
  w2.manager.askUserPermission = async method => { if (method === 'writeFile') w2.files.delete('.workspaces/qa/A.sol'); return true }
  await w2.panel.applyReplace()
  assert.equal(w2.writes.length, 0)
  assert.equal(w2.read('A.sol'), undefined)
})

test('01: unsaved previews require a save, and providers without atomic writes fail closed', async () => {
  const w = workspace()
  w.edit('A.sol', 'needle unsaved preview', false)
  w.refresh()
  await w.panel.applyReplace()
  assert.equal(w.writes.length, 0)
  assert.equal(w.buffer(), 'needle unsaved preview')
  assert.match(englishMessage(w.panel.replaceNotice), /Save your edits/)
  const remote = workspace()
  remote.provider.setIfUnchanged = undefined
  await remote.panel.applyReplace()
  assert.equal(remote.writes.length, 0)
  assert.match(englishMessage(remote.panel.replaceNotice), /Safe replacement is unavailable/)
})

test('R2-01: formatting accepts the captured unsaved buffer without requiring a save', async () => {
  const w = workspace({ 'A.sol': 'saved source' })
  w.edit('A.sol', 'unsaved source', false)
  await w.manager._writeFileIfUnchanged('A.sol', 'formatted source', 'unsaved source', undefined, 'saved source')
  assert.equal(w.read('A.sol'), 'formatted source')
  assert.equal(w.buffer(), 'formatted source')
})

test('R2-01: autosave of the captured buffer is harmless, but later edits are never overwritten', async () => {
  for (const later of ['unsaved source', 'newer source']) {
    const w = workspace({ 'A.sol': 'saved source' })
    w.edit('A.sol', 'unsaved source', false)
    w.manager.currentRequest = { from: 'qa-plugin' }
    w.manager.askUserPermission = async () => { w.edit('A.sol', later); return true }
    const operation = w.manager._writeFileIfUnchanged('A.sol', 'formatted source', 'unsaved source', undefined, 'saved source')
    if (later === 'unsaved source') {
      await operation
      assert.equal(w.read('A.sol'), 'formatted source')
    } else {
      await assert.rejects(operation, { code: 'AI_FILE_CHANGED' })
      assert.equal(w.read('A.sol'), later)
      assert.equal(w.buffer(), later)
      assert.equal(w.writes.length, 0)
    }
  }
})

test('R2-01: a hidden editor buffer is checked and updated without switching the active tab', async () => {
  const w = workspace({ 'A.sol': 'active', 'B.sol': 'original' })
  let hidden = 'newer unsaved'
  w.manager.editor.get = name => name === 'B.sol' ? hidden : w.buffer()
  w.manager.editor.setText = (value, name) => { assert.equal(name, 'B.sol'); hidden = value }
  await assert.rejects(w.manager._writeFileIfUnchanged('B.sol', 'formatted', 'original'), { code: 'AI_FILE_CHANGED' })
  assert.equal(hidden, 'newer unsaved')
  assert.equal(w.read('B.sol'), 'original')
  hidden = 'original'
  await w.manager._writeFileIfUnchanged('B.sol', 'formatted', 'original')
  assert.equal(hidden, 'formatted')
  assert.equal(w.buffer(), 'active')
})

test('R2-01: formatting cannot cross a workspace switch even when both files contain identical text', async () => {
  const w = workspace({ 'A.sol': 'original' })
  const context = w.provider.captureMutationContext()
  w.files.set('.workspaces/other/A.sol', 'original')
  w.manager.currentRequest = { from: 'qa-plugin' }
  w.manager.askUserPermission = async () => { w.switch(); return true }
  await assert.rejects(w.manager._writeFileIfUnchanged('A.sol', 'formatted', 'original', context))
  assert.equal(w.files.get('.workspaces/qa/A.sol'), 'original')
  assert.equal(w.files.get('.workspaces/other/A.sol'), 'original')
  assert.equal(w.writes.length, 0)
})

test('01/02: an in-flight write cannot erase a later Ace edit or admit double Apply/Undo', async () => {
  const w = workspace({ 'A.sol': 'needle A' })
  let durable
  window.tronideWorkspaceStorage = { mode: 'indexeddb-mirror', preparePath: async () => {}, assertWorkspaceReady () {}, assertWritable () {}, checkpoint: () => 1, whenDurable: () => new Promise(resolve => { durable = resolve }) }
  const pending = w.panel.applyReplace()
  for (let turn = 0; turn < 100; turn++) {
    if (durable) break
    await Promise.resolve()
  }
  assert.equal(typeof durable, 'function', 'the loaded in-memory fixture reaches its durability boundary')
  assert.equal(w.buffer(), 'updated A', 'Ace changes at the synchronous mirror boundary')
  await w.panel.applyReplace()
  await w.panel.undoReplace()
  w.edit('A.sol', 'updated A plus typing during save', false)
  durable()
  await pending
  assert.equal(w.writes.length, 1)
  assert.equal(w.buffer(), 'updated A plus typing during save')
  window.tronideWorkspaceStorage = null
  await w.panel.undoReplace()
  assert.equal(w.writes.length, 1)
})

test('02: partial Apply and Undo failures retain exactly the remaining recovery journal', async () => {
  const w = workspace()
  const write = window.remixFileSystem.writeFileSync
  window.remixFileSystem.writeFileSync = (key, content) => { if (key.endsWith('B.sol')) throw new Error('quota'); write(key, content) }
  await w.panel.applyReplace()
  assert.equal(w.read('A.sol'), 'updated A')
  assert.equal(w.read('B.sol'), 'needle B')
  assert.deepEqual(w.panel.lastReplaceUndo.map(item => item.path), ['A.sol'])
  assert.match(englishMessage(w.panel.replaceNotice), /1 files changed/)
  assert.equal(w.panel.renderControls().querySelector('[data-id="globalSearchUndoReplace"]').disabled, false)
  window.remixFileSystem.writeFileSync = write
  await w.panel.undoReplace()
  assert.equal(w.read('A.sol'), 'needle A')
  assert.equal(w.panel.lastReplaceUndo.length, 0)
  w.refresh()
  await w.panel.applyReplace()
  window.remixFileSystem.writeFileSync = (key, content) => { if (key.endsWith('B.sol')) throw new Error('quota'); write(key, content) }
  await w.panel.undoReplace()
  assert.deepEqual(w.panel.lastReplaceUndo.map(item => item.path), ['B.sol'])
  assert.match(englishMessage(w.panel.replaceNotice), /1 files restored; 1 files remain/)
  window.remixFileSystem.writeFileSync = write
  await w.panel.undoReplace()
  assert.equal(w.read('B.sol'), 'needle B')
  assert.equal(w.panel.lastReplaceUndo.length, 0)
})

test('02: failed durability still journals the changed mirror; workspace switches cannot reuse Undo', async () => {
  const w = workspace()
  window.tronideWorkspaceStorage = { mode: 'indexeddb-mirror', preparePath: async () => {}, assertWorkspaceReady () {}, assertWritable () {}, checkpoint: () => 1, whenDurable: async () => { throw new Error('disk failure') } }
  await w.panel.applyReplace()
  assert.equal(w.read('A.sol'), 'updated A')
  assert.equal(w.read('B.sol'), 'needle B')
  assert.equal(w.panel.lastReplaceUndo.length, 1)
  window.tronideWorkspaceStorage = null
  w.switch()
  await w.panel.undoReplace()
  assert.equal(w.writes.length, 1)
  assert.equal(w.panel.lastReplaceUndo.length, 0)
})

test('03: the actual modal leaves body controls, multiline input and IME Enter alone', () => {
  const modal = require('../src/app/ui/modaldialog')
  for (const markup of ['<a href="#doc">docs</a>', '<button type="button">Set</button>', '<textarea></textarea>', '<select><option>one</option></select>', '<input type="checkbox">', '<div contenteditable="true" tabindex="0">code</div>']) {
    const body = document.createElement('div'); body.innerHTML = markup
    let confirmed = 0
    const request = modal('Confirm', body, { label: 'OK', fn: () => confirmed++ })
    const event = new window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter', keyCode: 13 })
    body.firstElementChild.dispatchEvent(event)
    assert.equal(confirmed, 0, markup)
    assert.equal(event.defaultPrevented, false, markup)
    assert.equal(request.container.isConnected, true, markup)
    request.hide()
  }
  const input = document.createElement('input')
  let confirmed = 0
  const request = modal('Confirm', input, { label: 'OK', fn: () => confirmed++ })
  input.dispatchEvent(new window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, keyCode: 13, isComposing: true }))
  assert.equal(confirmed, 0)
  // TRONIDE-301: the Enter presses above arm this dialog's 500 ms handoff; a
  // deliberate Enter arrives after it.
  const now = Date.now
  Date.now = () => now() + 1000
  try { input.dispatchEvent(new window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, keyCode: 13 })) } finally { Date.now = now }
  assert.equal(confirmed, 1)
  assert.equal(request.container.isConnected, false)
})

test('04: worker startup and unknown failures never render empty success or stale hits', async () => {
  const w = workspace()
  for (const type of ['worker-startup', 'worker', 'timeout', 'future-error']) {
    w.panel.error = { type, message: 'synthetic failure' }
    w.panel.groups = [{ path: 'A.sol', matches: [], matchCount: 1 }]
    w.panel.useRegex = true
    assert.match(w.panel.renderMeta().textContent, /Search stopped/)
    const state = w.panel.renderStateOrResults()
    assert.doesNotMatch(state.textContent, /No results matched|0 results|A.sol/)
    assert.ok(state.querySelector('[data-id="globalSearchRetry"]'))
  }
  const { runWorkspaceSearch } = require('../src/app/search/workspace-search-runner')
  const worker = { terminate () { this.terminated = true }, postMessage () {} }
  const timer = global.setTimeout
  global.setTimeout = (fn, ms) => timer(fn, Math.min(ms, 1))
  try {
    await assert.rejects(runWorkspaceSearch([{ path: 'A.sol', content: 'needle' }], { query: 'needle', useRegex: true }, { workerFactory: () => worker }), error => {
      assert.equal(error.type, 'worker-startup')
      const node = i18nText(uiErrorMessage(error)); document.body.append(node)
      for (const locale of ['zh-CN', 'zh-TW']) { i18n.setLocale(locale); assert.match(node.textContent, /10 秒/); assert.doesNotMatch(node.textContent, /could not load/) }
      node.remove()
      return true
    })
    assert.equal(worker.terminated, true)
  } finally { global.setTimeout = timer; i18n.setLocale('en') }
})

const PluginManager = loadSource('app/components/plugin-manager-component.js', {
  '@remixproject/engine-web': { ViewPlugin: Plugin }, './secure-iframe-plugin': {}, './secure-websocket-plugin': {},
  './plugin-manager-settings': { PluginManagerSettings: class { render () { return document.createElement('div') } } },
  './local-plugin': class {}, '../ui/tooltip': () => {}
})
test('05: localized plugin names are searchable; English/ID lookup and live filtering stay valid', () => {
  const profiles = [{ name: 'contractVerification', displayName: 'Contract Verification' }, { name: 'external', displayName: 'Contract Verification' }]
  const manager = new PluginManager({ event: new EventEmitter(), actives: [], getAll: () => profiles, isRequired: () => false, isDependent: () => false }, { event: new EventEmitter() })
  document.body.append(manager.render())
  for (const [locale, name] of [['zh-CN', '合约验证'], ['zh-TW', '合約驗證']]) {
    i18n.setLocale(locale)
    manager.filterPlugins({ target: { value: name } })
    assert.ok(manager.views.root.querySelector('#remixPluginManagerListItem_contractVerification'))
    assert.equal(manager.views.root.querySelector('#remixPluginManagerListItem_external'), null)
    i18n.setLocale('en')
    assert.equal(manager.views.root.querySelector('#remixPluginManagerListItem_contractVerification'), null)
    assert.equal(manager.views.root.querySelector('input').value, name)
    i18n.setLocale(locale)
    assert.ok(manager.views.root.querySelector('#remixPluginManagerListItem_contractVerification'))
    for (const query of ['Contract Verification', 'contractVerification', '  CONTRACT verification  ']) {
      manager.filterPlugins({ target: { value: query } })
      assert.ok(manager.views.root.querySelector('#remixPluginManagerListItem_contractVerification'))
    }
  }
  manager.views.root.remove(); i18n.setLocale('en')
})

const { ContractVerificationTab } = loadSource('app/tabs/contract-verification-tab.js', { '@remixproject/engine-web': { ViewPlugin: Plugin }, '../../global/registry': {}, '../ui/tooltip': () => {} })
test('06: actual non-Solidity compile and overwrite confirmation translate while paths remain opaque', async () => {
  const tab = new ContractVerificationTab()
  tab.update = () => {}
  tab.state.workspaceReady = true
  tab._active = true
  const filename = 'Settings <img src=x> {file}.txt'
  tab.call = async () => filename
  await tab.compileCurrentFile()
  const status = i18nText(tab.state.status); document.body.append(status)
  for (const locale of ['zh-CN', 'zh-TW']) { i18n.setLocale(locale); assert.ok(status.textContent.endsWith(filename)); assert.doesNotMatch(status.textContent, /The current file/) }
  assert.equal(document.querySelectorAll('img[src="x"]').length, 0)
  tab.state.compileNeedsSuccess = false
  tab.state.flattenText = 'flattened source'
  tab.state.flattenName = 'Settings.sol'
  tab.state.flattenFingerprint = 'fingerprint'
  tab.getCompilationFingerprint = () => 'fingerprint'
  tab.getLatestCompilation = () => ({ fileName: 'A.sol' })
  tab.getCurrentWorkspaceName = async () => 'qa'
  const calls = []
  tab.call = async (_, method) => {
    calls.push(method)
    if (method === 'captureWorkspaceMutationContext') return { workspace: 'qa', generation: 1 }
    if (method === 'exists') return true
    if (method === 'readFile') return 'existing edited source'
  }
  await tab.saveFlatten()
  const modal = document.getElementById('modal-dialog')
  assert.ok(modal)
  for (const locale of ['zh-CN', 'zh-TW', 'en']) {
    i18n.setLocale(locale)
    assert.equal(modal.querySelector('h6').textContent, i18n.t('Overwrite {path}?', { path: 'flattened/Settings.sol' }))
    assert.equal(modal.querySelector('[data-id="contractVerificationOverwriteBody"]').textContent, i18n.t('{path} already exists and differs from the freshly flattened source. Overwrite it?', { path: 'flattened/Settings.sol' }))
  }
  modal.querySelector('#modal-footer-cancel').click()
  assert.equal(calls.includes('writeFile'), false)
  status.remove()
})

test('06: flatten warnings and search diagnostics localize without changing service strings or user data', async () => {
  const tab = new ContractVerificationTab()
  tab.getLatestCompilation = () => ({ fileName: 'Main.sol', contractName: 'Main', source: { sources: { 'Main.sol': { content: 'import "missing/Shared.sol";\ncontract Main {}' }, 'a/Shared.sol': { content: 'contract Shared {}' }, 'b/Shared.sol': { content: 'contract Shared {}' } } } })
  const flattened = await tab.flattenSources()
  assert.match(flattened.warnings[0], /^Ambiguous import/)
  assert.equal(JSON.stringify(flattened).includes('warningMessages'), false)
  i18n.setLocale('zh-CN')
  assert.match(i18n.t(flattened.warningMessages[0]), /有歧义/)
  assert.match(flattened.content, /contract Main/)
  const result = searchWorkspaceFiles([{ path: 'Settings <img>.sol', content: 'x'.repeat(50) }], { query: 'x', limits: { maxFileSize: 10 } })
  assert.equal(result.warnings[0], 'Skipped Settings <img>.sol: file is larger than 10 bytes.')
  const panel = workspace().panel
  panel.applySearchResult(result)
  const warning = panel.renderWarnings(); document.body.append(warning)
  assert.match(warning.textContent, /已跳过 Settings <img>.sol/)
  i18n.setLocale('zh-TW')
  assert.match(warning.textContent, /已略過 Settings <img>.sol/)
  assert.equal(warning.querySelectorAll('img').length, 0)
  const unreadable = await collectSearchableFiles({ readdir: async () => ({ 'Settings.sol': {} }), readFile: async () => { throw new Error('Settings {error} <img>') } })
  panel.applySearchResult(unreadable)
  assert.match(panel.renderWarnings().textContent, /Settings \{error\} <img>/)
  assert.equal(i18n.t(uiErrorMessage(new Error('Settings'))), 'Settings', 'external errors are not dictionary-translated')
  warning.remove(); i18n.setLocale('en')
})

test('07: startup status, Retry and ARIA live-switch without changing state or issuing recovery', () => {
  document.body.innerHTML = '<div id="tronide-initial-splash"><span id="tronide-initial-status"></span><button data-id="workspaceStorageRetry" disabled></button></div>'
  const { createStartupStatus } = require('../src/lib/workspace-storage/startup-status')
  const status = createStartupStatus(document, i18n)
  const retry = document.querySelector('button')
  let retries = 0
  retry.onclick = () => retries++
  const messages = ['TRON IDE is already open in another tab. Close that tab, then retry.', 'TRON IDE could not open its local workspace safely. Your previous browser data was not deleted.', i18n.uiMessage('Migrating workspace files ({completed}/{total})…', { completed: 3, total: 9 })]
  for (const message of messages) {
    status.set(message, true)
    for (const locale of ['zh-CN', 'zh-TW', 'en']) {
      window.dispatchEvent(new window.StorageEvent('storage', { key: i18n.STORAGE_KEY, newValue: locale }))
      assert.equal(document.getElementById('tronide-initial-status').textContent, i18n.t(message))
      assert.equal(document.getElementById('tronide-initial-splash').getAttribute('aria-label'), i18n.t('Loading TRON IDE'))
      assert.equal(retry.textContent, i18n.t('Retry'))
      assert.equal(retry.disabled, true)
      assert.equal(document.getElementById('tronide-initial-splash').classList.contains('tronide-splash-error'), true)
      assert.equal(retries, 0)
    }
  }
  status.dispose(); document.body.innerHTML = ''
})

function sourceMethods (relative, names, bindings) {
  const filename = path.resolve(__dirname, '../src', relative)
  const source = fs.readFileSync(filename, 'utf8')
  const ast = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JSX)
  const methods = []
  function visit (node) {
    if (ts.isMethodDeclaration(node) && names.includes(node.name.getText(ast))) methods.push(node.getText(ast))
    ts.forEachChild(node, visit)
  }
  visit(ast)
  assert.equal(methods.length, names.length)
  return new Function(...Object.keys(bindings), 'return ({' + methods.join(',') + '})')(...Object.values(bindings))
}

test('06: the actual deployment gate keeps English callback errors and status enums while localizing display', async () => {
  const compatibility = require('../src/app/lib/prague-osaka-compatibility')
  const { joinUiMessages, uiError, uiErrorMessage } = require('../../../libs/remix-ui/i18n/messages')
  const toasts = []
  const bindings = { ...compatibility, uiMessage: i18n.uiMessage, joinUiMessages, uiError, uiErrorMessage, loadProtocolConfirmation: async () => ({ confirmIncompleteDeployment: async () => { throw uiError('Deployment cancelled. Nothing was sent.') } }), toaster: message => toasts.push(message) }
  bindings.loadDeploymentCompatibility = async () => require('./helpers/deployment-compatibility-fixture').deploymentCompatibilityFixture(bindings)
  const methods = sourceMethods('app/udapp/run-tab.js', ['_protocolCapabilityStatusLabel', '_validateDeploymentCompatibility'], bindings)
  const scan = compatibility.scanCompilationArtifacts({ creationBytecode: '5f1e' })
  let requests = 0
  let display
  const runTab = Object.assign({}, methods, {
    _deploymentBytecodeScan: () => scan,
    _deploymentCompatibilityContext: () => 'same-attempt',
    blockchain: { web3: () => null },
    _requestProtocolCapabilities: async () => { requests++; return compatibility.createProtocolCapabilitySnapshot({ provider: 'vm' }) },
    _setProtocolCompatibilityMessage: message => { display = message }
  })
  const error = await new Promise(resolve => runTab._validateDeploymentCompatibility({}, resolve))
  assert.equal(error.message, 'Deployment blocked: CLZ opcode requires OSAKA, but the current environment reports unsupported.')
  const node = i18nText(display); document.body.append(node)
  for (const locale of ['zh-CN', 'zh-TW', 'en']) {
    i18n.setLocale(locale)
    assert.ok(node.textContent.includes('OSAKA'))
    assert.ok(node.textContent.includes(i18n.t('CLZ opcode')))
    assert.ok(node.textContent.includes(i18n.t('Unsupported')))
    assert.equal(requests, 1)
    assert.equal(toasts.length, 1)
    assert.equal(error.message.includes('unsupported'), true)
  }
  runTab._requestProtocolCapabilities = async () => { throw new Error('Settings {error} <img>') }
  const failure = await new Promise(resolve => runTab._validateDeploymentCompatibility({}, resolve))
  i18n.setLocale('zh-CN')
  assert.equal(failure.message, 'Deployment blocked: compatibility check failed (Settings {error} <img>).')
  assert.match(i18n.t(display), /Settings \{error\} <img>/)
  const incomplete = compatibility.scanCompilationArtifacts({ runtimeBytecode: '5b'.repeat(50001) })
  runTab._deploymentBytecodeScan = () => incomplete
  runTab._requestProtocolCapabilities = async () => compatibility.createProtocolCapabilitySnapshot({ provider: 'vm' })
  const limited = await new Promise(resolve => runTab._validateDeploymentCompatibility({}, resolve))
  assert.match(limited.message, /Deployment cancelled. Nothing was sent/)
  for (const locale of ['zh-CN', 'zh-TW']) {
    i18n.setLocale(locale)
    assert.ok(!i18n.t(display).includes('Compatibility analysis'))
    assert.match(i18n.t(display), /取消/)
  }
  node.remove(); i18n.setLocale('en')
})

test('06: unread terminal counts update in place on locale changes', () => {
  const filename = path.resolve(__dirname, '../src/app/panels/terminal.js')
  const source = fs.readFileSync(filename, 'utf8')
  const ast = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JSX)
  let reattachSource
  function visit (node) { if (ts.isFunctionDeclaration(node) && node.name?.text === 'reattach') reattachSource = node.getText(ast); ts.forEachChild(node, visit) }
  visit(ast)
  assert.ok(reattachSource)
  const journal = document.createElement('div'), placeholder = document.createElement('div'), text = document.createElement('div')
  placeholder.append(text); document.body.append(journal)
  const self = { _view: { journal }, _INDEX: { all: [] } }
  const reattach = new Function('self', 'placeholder', 'text', 'background', 'check', 'i18nText', 'let inserted = false; ' + reattachSource + '; return reattach')(self, placeholder, text, {}, () => {}, i18nText)
  reattach({ currentTarget: { scrollHeight: 1000, scrollTop: 0, clientHeight: 100 } })
  for (let i = 0; i < 3; i++) journal.append(document.createElement('div'))
  self.scroll2bottom()
  for (const [locale, expected] of [['zh-CN', '3 条新日志未读'], ['zh-TW', '3 筆新日誌未讀'], ['en', '3 new unread log entries']]) {
    i18n.setLocale(locale)
    assert.equal(text.textContent, expected)
    assert.equal(journal.children.length, 4)
  }
  journal.remove()
})

test('06: every literal authored diagnostic in the affected modules is catalogued in both Chinese locales', () => {
  const messages = new Set(Object.values(require('../src/app/search/workspace-search-messages').SEARCH_WARNING_MESSAGES))
  for (const relative of ['app/search/global-search-panel.js', 'app/search/workspace-search-runner.js', 'app/tabs/contract-verification-tab.js', 'app/udapp/run-tab.js', 'app/udapp/dapp-workbench-ui.js', 'app/panels/terminal.js']) {
    const filename = path.resolve(__dirname, '../src', relative)
    const ast = ts.createSourceFile(filename, fs.readFileSync(filename, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.JSX)
    function visit (node) {
      if (ts.isCallExpression(node) && ['uiMessage', 'uiError', 'i18nText', 'searchError'].includes(node.expression.getText(ast)) && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) messages.add(node.arguments[0].text)
      ts.forEachChild(node, visit)
    }
    visit(ast)
  }
  messages.add('Workspace upgrade failed; continuing with the unchanged legacy storage.')
  for (const feature of Object.values(require('../src/app/lib/prague-osaka-compatibility').FEATURE_DEFINITIONS)) messages.add(feature.label)
  let dappCatalogs
  loadSource('app/udapp/dapp-workbench-locales.js', {
    '../../../../../libs/remix-ui/i18n/runtime': { registerMessages: messages => { dappCatalogs = messages } }
  })
  let fileReviewCatalogs
  loadSource('../../../libs/remix-code-reader/src/services/fileReviewCopy.js', {
    '../../../remix-ui/i18n/runtime.js': { default: { registerMessages: messages => { fileReviewCatalogs = messages } } }
  })
  for (const locale of ['zh-CN', 'zh-TW']) {
    const catalog = { ...require('../../../libs/remix-ui/i18n/locales/' + locale + '.json'), ...dappCatalogs[locale], ...fileReviewCatalogs[locale] }
    for (const message of messages) assert.ok(Object.prototype.hasOwnProperty.call(catalog, message), locale + ': ' + message)
  }
})

test('quick compile follows only the active source tab, never a closed file or another workspace', async () => {
  const tabs = Object.create(TabProxy.prototype)
  let workspace = 'qa'
  tabs.fileManager = { currentWorkspace: () => workspace, mode: 'browser', saveCurrentFileChecked: async () => true }
  tabs._view = { filetabs: { active: 'qa/Storage.sol' }, compileButton: document.createElement('button') }
  tabs.activeFile = 'Storage.sol' // stale legacy cache must not be used
  const compiled = []
  tabs.appManager = { activatePlugin: async () => {} }
  tabs.call = async (_, method, file) => { compiled.push(file) }
  for (const active of ['qa/Storage.sol', 'home', '', null, 'solidity', 'qa/readme.md', 'other/Storage.sol', 'browser/Storage.sol', 'qa/nested/Token.SOL']) {
    tabs._view.filetabs.active = active
    tabs.updateCompileButtonState()
    const expected = active === 'qa/Storage.sol' || active === 'qa/nested/Token.SOL'
    assert.equal(tabs._view.compileButton.disabled, !expected, String(active))
    await tabs.onCompileCurrentFile()
  }
  workspace = null
  tabs._view.filetabs.active = 'browser/External.sol'
  await tabs.onCompileCurrentFile()
  assert.deepEqual(compiled, ['Storage.sol', 'nested/Token.SOL', 'External.sol'])
})

test('restoring a workspace refreshes quick compile after reselecting an already-open tab', async () => {
  const { WorkspaceEditorSessions } = require('../src/lib/workspace-editor-sessions')
  const { TabProxy: RestoredTabProxy } = loadSource('app/panels/tab-proxy.js', {
    '@remixproject/engine': { Plugin }, 'remix-tabs': {},
    '../../global/registry': { get: () => ({ api: { events: new EventEmitter() } }) },
    '../../lib/helper': { getPathIcon: () => '' }, '../ui/tooltip': () => {}, '../ui/modal-dialog-custom': {}
  })
  for (const active of ['contracts/Storage.sol', 'notes.json']) {
    let current = ''
    const manager = { events: new EventEmitter(), currentWorkspace: () => 'A', mode: 'browser' }
    const tabs = new RestoredTabProxy(manager, {}, { event: new EventEmitter() })
    // remix-tabs programmatic activation does not emit tabActivated. Only its
    // user-click entry point does; workspace restoration goes through openFile.
    const filetabs = {
      active: 'home', tabs: [{ id: 'home' }], classList: document.createElement('div').classList,
      addTab (tab) { this.tabs.push(tab); this.active = tab.id },
      activateTab (id) { this.active = id }
    }
    tabs._view = { filetabs, compileButton: document.createElement('button') }
    tabs.scheduleTabAlignmentStyles = tabs.updateImgStyles = tabs.updateTabCountLabel = () => {}
    const sessions = new WorkspaceEditorSessions(null)
    const other = active.endsWith('.sol') ? 'notes.json' : 'contracts/Storage.sol'
    sessions.remember('A', { [active]: true, [other]: true }, active)
    await sessions.restore('A', {
      isFile: async () => true,
      openFile: async file => { current = file; manager.events.emit('currentFileChanged', file); return true },
      currentFile: () => current
    }, () => true)
    assert.equal(filetabs.active, 'A/' + active)
    assert.equal(tabs._view.compileButton.disabled, !active.endsWith('.sol'), active)
    assert.equal(tabs._view.compileButton.getAttribute('aria-disabled'), active.endsWith('.sol') ? 'false' : 'true')

    // The same programmatic-selection boundary exists without a workspace.
    manager.currentWorkspace = () => null
    tabs._handlers['browser/External.sol'] = {}
    tabs._handlers['browser/notes.json'] = {}
    manager.events.emit('currentFileChanged', 'External.sol')
    assert.equal(tabs._view.compileButton.disabled, false)
    manager.events.emit('currentFileChanged', 'notes.json')
    assert.equal(tabs._view.compileButton.disabled, true)
  }
})

test('quick compile awaits the saved buffer and aborts on save failure or a context change', async () => {
  const tabs = Object.create(TabProxy.prototype)
  let workspace = 'qa'
  let saved = 'old source'
  let finishSave
  tabs._view = { filetabs: { active: 'qa/Storage.sol' } }
  tabs.fileManager = { currentWorkspace: () => workspace, mode: 'browser', saveCurrentFileChecked: () => new Promise(resolve => { finishSave = () => { saved = 'new source'; resolve(true) } }) }
  tabs.appManager = { activatePlugin: async () => {} }
  const compiled = []
  tabs.call = async () => { compiled.push(saved) }
  const pending = tabs.onCompileCurrentFile()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(compiled, [])
  finishSave(); await pending
  assert.deepEqual(compiled, ['new source'])
  tabs.fileManager.saveCurrentFileChecked = async () => { throw new Error('Storage full') }
  await assert.rejects(tabs.onCompileCurrentFile(), /Storage full/)
  tabs.fileManager.saveCurrentFileChecked = async () => { workspace = 'other' }
  await assert.rejects(tabs.onCompileCurrentFile(), /workspace changed/)
  assert.deepEqual(compiled, ['new source'])
  workspace = 'qa'
  tabs.appManager.activatePlugin = async () => { tabs._view.filetabs.active = 'qa/Other.sol' }
  await assert.rejects(tabs.onCompileCurrentFile(), /workspace changed/)
  assert.deepEqual(compiled, ['new source'])
})

test('unit-test result headers keep colliding filenames and suite names separate across reruns', () => {
  const TestTab = loadSource('app/tabs/test-tab.js', {
    '@remixproject/engine-web': { ViewPlugin: Plugin }, '@remix-project/remix-solidity': {},
    '../../lib/helper': {}, '../ui/tooltip': () => {}, '../ui/renderer': class {}, './styles/test-tab-styles': {}, './testTab/testTab': class {}
  })
  const tab = Object.create(TestTab.prototype)
  tab.updateRunProgress = () => {}
  tab.createResultLabel = () => document.createElement('div')
  tab.testsOutput = document.createElement('div')
  tab.resultStatistics = document.createElement('div')
  tab.runningTestsNumber = 100
  tab.readyTestsNumber = 0
  document.body.replaceChildren(tab.testsOutput, tab.resultStatistics)
  const names = ['qa-tests/a.b_test.sol', 'qa-tests/a_b_test.sol', '中文/特殊_test.sol']
  for (let run = 0; run < 2; run++) {
    tab.testsOutput.replaceChildren(); tab.testSuites = []
    names.forEach((filename, index) => {
      tab.testCallback({ type: 'contract', value: 'CollisionSuite', filename })
      if (index === 0) tab.testCallback({ type: 'testPass', value: 'Check', filename })
      tab.updateFinalResult(null, { totalPassing: index === 0 ? 1 : 0, totalFailing: index === 0 ? 0 : 1, totalTime: 1, errors: index === 0 ? [] : [{ context: 'CollisionSuite' }] }, filename)
    })
    const headers = [...tab.testsOutput.querySelectorAll('[data-id="testTabSolidityUnitTestsOutputheader"]')]
    assert.equal(headers.length, 3)
    headers.forEach((header, index) => { assert.ok(header.textContent.includes(names[index])); assert.match(header.textContent, index === 0 ? /PASS/ : /FAIL/) })
    const ids = [...tab.testsOutput.querySelectorAll('[id]')].map(node => node.id)
    assert.equal(new Set(ids).size, ids.length)
  }
})

test('Git collapses only generated unstaged files while leaving source and staged entries actionable', () => {
  const { GitPanelTab } = loadSource('app/tabs/git-panel-tab.js', { '@remixproject/engine-web': { ViewPlugin: Plugin }, '../../lib/github-auth': { getLogin: () => '', getUser: () => null } })
  const tab = new GitPanelTab()
  const source = { filepath: 'contracts/Source.sol', code: 'M' }
  const generated = Array.from({ length: 205 }, (_, i) => ({ filepath: `artifacts/${i}.json`, code: '?' }))
  Object.assign(tab.state, { initialized: true, loading: false, unstaged: [source, ...generated], staged: [{ filepath: 'artifacts/pinned.json', code: 'A' }] })
  let staged = ''
  tab.stage = path => { staged = path }
  const root = tab.renderInitialized()
  document.body.replaceChildren(root)
  const group = root.querySelector('[data-id="gitGeneratedFiles"]')
  assert.equal(group.open, false)
  assert.equal(group.querySelectorAll('[data-id="gitFileRow"]').length, 205)
  assert.equal([...root.querySelectorAll('[data-id="gitFileRow"]')].filter(row => !row.closest('details')).length, 2)
  group.open = true; group.dispatchEvent(new window.Event('toggle'))
  group.querySelector('[data-id="gitStageFile"]').click()
  assert.equal(staged, 'artifacts/0.json')
  assert.equal(tab.renderInitialized().querySelector('[data-id="gitGeneratedFiles"]').open, true, 'refresh preserves the user disclosure choice')
})

test('empty Git commits show localized guidance, keep the draft and never call commit', async () => {
  const { doCommit } = loadSource('app/tabs/git-review-ui.js', { '../ui/modaldialog': () => {}, '../../lib/github-auth': { getLogin: () => 'fixture' } })
  let status; let commits = 0
  const tab = { state: { commitMsg: 'test: keep my draft', staged: [] }, setStatus: value => { status = value },
    _runOp: async (_, fn) => fn(), _gitMutationContext: async () => ({}), _requireRenderedGitContext: () => true, _git: () => { commits++ } }
  await doCommit.call(tab, {})
  const node = i18nText(status); document.body.replaceChildren(node)
  try {
    for (const [locale, expected] of [['zh-CN', '请先暂存'], ['zh-TW', '請先暫存'], ['en', 'Stage at least']]) {
      i18n.setLocale(locale)
      assert.ok(document.body.textContent.startsWith(expected))
    }
    assert.equal(commits, 0)
    assert.equal(tab.state.commitMsg, 'test: keep my draft')
  } finally { i18n.setLocale('en') }
})

test('persisted notifications translate only authored fields and preserve upstream/user values', () => {
  const { notificationFields, notificationMessage } = require('../src/lib/home-notification')
  const { uiError, uiErrorMessage } = require('../../../libs/remix-ui/i18n/messages')
  const owned = JSON.parse(JSON.stringify(notificationFields('GitHub repository access required', uiErrorMessage(uiError('Grant TronIDE access to this repository, then try again.')))))
  const raw = JSON.parse(JSON.stringify(notificationFields('GitHub file imported', 'Settings')))
  const upstream = JSON.parse(JSON.stringify(notificationFields('GitHub connection failed', uiErrorMessage(new Error('Settings')))))
  try {
    i18n.setLocale('zh-CN')
    assert.equal(i18n.t(owned.title), '需要 GitHub 仓库访问权限')
    assert.match(i18n.t(notificationMessage(owned)), /请先授权/)
    i18n.setLocale('zh-TW')
    assert.match(i18n.t(notificationMessage(owned)), /請先授權/)
    assert.equal(i18n.t(notificationMessage(raw)), 'Settings')
    assert.equal(i18n.t(notificationMessage(upstream)), 'Settings')
    assert.equal(owned.message, 'Grant TronIDE access to this repository, then try again.', 'legacy text and dedupe key stay stable')
  } finally { i18n.setLocale('en') }
})


test('GitHub import retries keep the failed URL in memory until success or explicit cancellation', async () => {
  const source = fs.readFileSync(path.resolve(__dirname, '../src/app/ui/landing-page/landing-page.js'), 'utf8')
  const start = source.indexOf('    const importGithubFileWithToken = () => {')
  const end = source.indexOf('    const commitCurrentFileToGithub', start)
  let dialog; let failed = true; let errors = 0; let captures = 0
  const writes = []; const instance = {}
  const bindings = {
    yo: require('../../../libs/remix-ui/i18n/dom').html, i18nText,
    githubSessionState: { connected: true }, tooltip: () => {},
    fileManager: { captureWorkspaceMutationContext: () => ({ workspace: ++captures }), _workspaceBundleFileState: () => ({ exists: false, saved: null, buffer: null }), _applyWorkspaceBundleFile: async (path, content, expected, context) => writes.push([path, content, context]), open: async () => {} },
    modalDialogCustom: { prompt: (...args) => { dialog = { value: args[2], submit: args[3], cancel: args[4] } } },
    resolveGithubUrl: async url => ({ owner: 'fixture', repo: 'repo', branch: 'main', path: url.split('/').pop() }),
    encodeGithubPath: x => x, assertSafeGithubRepoPath: x => x, decodeBase64Utf8: x => Buffer.from(x, 'base64').toString('utf8'),
    githubRequest: async () => { if (failed) throw new Error('synthetic unavailable'); return { type: 'file', encoding: 'base64', content: Buffer.from('safe content').toString('base64') } },
    showGithubRequestError: () => { errors++ }, addNotification: () => {}, uiError: require('../../../libs/remix-ui/i18n/messages').uiError
  }
  bindings.loadGithubFileTools = async () => bindings
  const open = new Function(...Object.keys(bindings), source.slice(start, end) + '; return importGithubFileWithToken').call(instance, ...Object.values(bindings))
  const url = 'https://github.com/fixture/repo/blob/main/file.sol'
  open(); assert.equal(dialog.value, '')
  await dialog.submit(url)
  assert.equal(errors, 1); assert.equal(writes.length, 0)
  open(); assert.equal(dialog.value, url)
  failed = false; await dialog.submit(url)
  assert.deepEqual(writes[0], ['github/fixture/repo/file.sol', 'safe content', { workspace: 2 }], 'retry captures a fresh workspace context')
  open(); assert.equal(dialog.value, '')
  failed = true; await dialog.submit(url)
  open(); assert.equal(dialog.value, url)
  dialog.cancel()
  open(); assert.equal(dialog.value, '')
})

test('commit details lazily expand local line diffs in place and reject late workspace results', async () => {
  let body; let requests = 0; let current = true; let finish
  const { reviewCommit } = loadSource('app/tabs/git-review-ui.js', { '../../lib/github-auth': {}, '../ui/modaldialog': (_, content) => { body = content; document.body.replaceChildren(content) } })
  const oid = 'a'.repeat(40)
  const tab = { _runOp: async (_, fn) => fn(), _gitMutationContext: async () => ({ workspace: 'A' }),
    _requireRenderedGitContext: () => current, _withGitContext: (args, context) => ({ ...args, expectedWorkspace: context.workspace }), _remoteUrl: () => '',
    _git: async (method, args) => {
      if (method === 'commitDetails') return { commit: { message: '<safe text>', author: { name: 'QA', email: 'qa@example.com', timestamp: 1 } }, files: [{ code: 'M', filepath: 'first.sol' }, { code: 'A', filepath: 'second.sol' }] }
      requests++; assert.equal(args.oid, oid); assert.equal(args.expectedWorkspace, 'A')
      if (args.filepath === 'second.sol') return new Promise(resolve => { finish = resolve })
      return { before: 'old', after: '<new>' }
    } }
  await reviewCommit.call(tab, {}, oid)
  assert.equal(requests, 0, 'opening metadata does not load every file')
  const rows = body.querySelectorAll('[data-id="gitCommitFile"]')
  rows[0].open = true; await rows[0].ontoggle()
  assert.match(rows[0].textContent, /-old\+<new>/)
  assert.equal(rows[0].querySelector('new'), null, 'source is rendered as text, never HTML')
  rows[0].open = false; await rows[0].ontoggle(); rows[0].open = true; await rows[0].ontoggle()
  assert.equal(requests, 1, 'an already loaded immutable diff is reused')
  rows[1].open = true; const pending = rows[1].ontoggle()
  current = false; finish({ before: '', after: 'stale source' }); await pending
  assert.match(rows[1].textContent, /Workspace or branch changed/)
  assert.doesNotMatch(rows[1].textContent, /stale source/)
})

test('zero-width replacement applies the reviewed insertions and Undo restores exact CRLF content', async () => {
  const original = { 'A.sol': 'café caf\r\n🙂\r\n', 'B.sol': '' }
  const w = workspace(original)
  w.panel.query = '^'; w.panel.useRegex = true; w.panel.replacement = '// '
  w.panel.replacePreview = createWorkspaceReplacePreview(Object.entries(original).map(([path, content]) => ({ path, content })), { query: '^', useRegex: true }, '// ')
  assert.equal(w.panel.replacePreview.totalMatches, 4)
  await w.panel.applyReplace()
  assert.equal(w.read('A.sol'), '// café caf\r\n// 🙂\r\n// ')
  assert.equal(w.read('B.sol'), '// ')
  await w.panel.undoReplace()
  assert.equal(w.read('A.sol'), original['A.sol'])
  assert.equal(w.read('B.sol'), '')
  assert.equal(w.buffer(), original['A.sol'])
})

function dappWriteFixture () {
  const source = fs.readFileSync(path.resolve(__dirname, '../src/app/udapp/run-tab.js'), 'utf8')
  const stubs = {}
  for (const match of source.matchAll(/(?:from\s+|require\()['"]([^'"]+)['"]/g)) stubs[match[1]] = {}
  Object.assign(stubs, {
    '@remixproject/engine-web': { ViewPlugin: class {} },
    '@remix-project/remix-lib': { execution: {}, util: {} },
    '../ui/permission-security': { requireUserPermission: async () => {} },
    '../../../../../libs/remix-ui/i18n/dom': require('../../../libs/remix-ui/i18n/dom'),
    '../../../../../libs/remix-ui/i18n': i18n
  })
  const { RunTab } = loadSource('app/udapp/run-tab.js', stubs)
  const { buildDappProject } = loadSource('../../../libs/remix-code-reader/src/services/tron-dapp-workbench.js')
  const project = buildDappProject({ address: 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb', network: 'nile', contractName: 'Storage', abi: [{ type: 'function', name: 'get', inputs: [], outputs: [{ type: 'uint256', name: '' }], stateMutability: 'view' }] })
  const names = Object.keys(project.files)
  const w = workspace(Object.fromEntries(names.map(name => ['qa-dapp/' + name, 'A ORIGINAL ' + name])))
  for (const name of names) w.files.set('.workspaces/B/qa-dapp/' + name, 'B ORIGINAL ' + name)
  Object.assign(w.manager, { mode: 'browser', _workspaceMutationOwner: null, _workspaceMutationSequence: 0, _fileReadEpoch: 0, openedFiles: {}, open: async () => {} })
  w.manager._deps.config.get = () => ''
  const host = Object.create(RunTab.prototype)
  Object.assign(host, { fileManager: w.manager, _activeWorkspaceName: () => w.provider.getWorkspace(), _createCollapsibleModule: ({ content }) => content, aiBuildDappProject: async () => ({ project }) })
  return { ...w, host, project, names }
}

test('DApp generation keeps the six-file batch in its original workspace across durable waits', async () => {
  for (const destination of [null, 'B', 'round-trip']) {
    const w = dappWriteFixture()
    const { renderDappWorkbench } = loadSource('app/udapp/dapp-workbench-ui.js')
    const card = renderDappWorkbench.call(w.host)
    document.body.replaceChildren(card)
    card.querySelector('[data-id="dappDirectory"]').value = 'qa-dapp'
    let pending; let durable; let calls = 0
    const started = new Promise(resolve => { pending = resolve })
    window.tronideWorkspaceStorage = {
      mode: 'indexeddb-mirror',
      preparePath: async () => {},
      assertWorkspaceReady () {},
      assertWritable () {},
      checkpoint: () => 1,
      whenDurable () {
        if (++calls === 1) { pending(); return new Promise(resolve => { durable = resolve }) }
        return Promise.resolve()
      }
    }
    const generation = card.querySelector('[data-id="dappGenerate"]').onclick()
    await started
    if (destination) {
      await new Promise(resolve => setImmediate(resolve))
      const token = w.manager.beginWorkspaceMutation('switch workspaces')
      w.manager.closeAllFiles()
      w.provider.setWorkspace('B'); card.resetProject()
      if (destination === 'round-trip') { w.provider.setWorkspace('qa'); card.resetProject() }
      w.manager.endWorkspaceMutation(token)
    }
    durable(); await generation
    for (const name of w.names) {
      assert.equal(w.files.get('.workspaces/B/qa-dapp/' + name), 'B ORIGINAL ' + name, 'never modify workspace B')
      assert.equal(w.read('qa-dapp/' + name), !destination || name === w.names[0] ? w.project.files[name] : 'A ORIGINAL ' + name)
    }
    assert.match(card.querySelector('[data-id="dappWorkbenchStatus"]').textContent, destination ? /Workspace changed/ : /Generated 6 files/)
  }
})

test('DApp baseline is invalid after a workspace switch even when the destination bytes match', async () => {
  const w = dappWriteFixture()
  const expected = await w.host._captureDappProjectWriteBaseline('qa-dapp', w.project.files)
  for (const name of w.names) w.files.set('.workspaces/B/qa-dapp/' + name, 'A ORIGINAL ' + name)
  w.provider.setWorkspace('B')
  await assert.rejects(w.host._writeDappProjectFiles('qa-dapp', w.project.files, { expected }), /settings changed/i)
  assert.equal(w.writes.length, 0)
})

test('DApp rollback handles failed durability but preserves newer edits and unwritten files', async () => {
  for (const laterEdit of [false, true]) {
    const w = dappWriteFixture()
    const expected = await w.host._captureDappProjectWriteBaseline('qa-dapp', w.project.files)
    let calls = 0
    window.tronideWorkspaceStorage = {
      mode: 'indexeddb-mirror',
      preparePath: async () => {},
      assertWorkspaceReady () {},
      assertWritable () {},
      checkpoint: () => 1,
      whenDurable () {
        if (++calls === 2) {
          if (laterEdit) w.files.set('.workspaces/qa/qa-dapp/' + w.names[0], 'newer user edit')
          return Promise.reject(new Error('synthetic durability failure'))
        }
        return Promise.resolve()
      }
    }
    await assert.rejects(w.host._writeDappProjectFiles('qa-dapp', w.project.files, { expected }), /synthetic durability failure/)
    for (const name of w.names) {
      assert.equal(w.read('qa-dapp/' + name), laterEdit && name === w.names[0] ? 'newer user edit' : 'A ORIGINAL ' + name)
      assert.equal(w.files.get('.workspaces/B/qa-dapp/' + name), 'B ORIGINAL ' + name)
    }
    assert.ok(w.writes.every(key => w.names.slice(0, 2).some(name => key.endsWith('/' + name))))
  }
})

test('DApp conditional writes reject a workspace change or later edit during permission', async () => {
  for (const change of ['workspace', 'edit']) {
    const w = dappWriteFixture()
    const expected = await w.host._captureDappProjectWriteBaseline('qa-dapp', w.project.files)
    w.manager.currentRequest = { from: 'qa-plugin' }
    w.manager.askUserPermission = async () => {
      if (change === 'workspace') w.provider.setWorkspace('B')
      else w.files.set('.workspaces/qa/qa-dapp/' + w.names[0], 'newer user edit')
      return true
    }
    await assert.rejects(w.host._writeDappProjectFiles('qa-dapp', w.project.files, { expected }))
    assert.equal(w.writes.length, 0)
    assert.equal(w.files.get('.workspaces/B/qa-dapp/' + w.names[0]), 'B ORIGINAL ' + w.names[0])
    if (change === 'edit') assert.equal(w.read('qa-dapp/' + w.names[0]), 'newer user edit')
  }
})

test('DApp generation creates missing files, removes only its failed new writes, and respects cancellation', async () => {
  for (const fail of [false, true]) {
    const w = dappWriteFixture()
    for (const name of w.names) w.files.delete('.workspaces/qa/qa-dapp/' + name)
    window.remixFileSystem.mkdirSync = () => {}
    window.remixFileSystem.unlinkSync = key => w.files.delete(key)
    const expected = await w.host._captureDappProjectWriteBaseline('qa-dapp', w.project.files)
    let writes = 0
    const write = window.remixFileSystem.writeFileSync
    window.remixFileSystem.writeFileSync = (key, value) => {
      if (fail && ++writes === 2) throw new Error('synthetic write failure')
      write(key, value)
    }
    const operation = w.host._writeDappProjectFiles('qa-dapp', w.project.files, { expected })
    if (fail) await assert.rejects(operation, /synthetic write failure/)
    else await operation
    for (const name of w.names) assert.equal(w.read('qa-dapp/' + name), fail ? undefined : w.project.files[name])
  }
  const w = dappWriteFixture()
  const { renderDappWorkbench } = loadSource('app/udapp/dapp-workbench-ui.js')
  const card = renderDappWorkbench.call(w.host)
  card.querySelector('[data-id="dappDirectory"]').value = 'qa-dapp'
  window.confirm = () => false
  try { await card.querySelector('[data-id="dappGenerate"]').onclick() } finally { window.confirm = () => true }
  assert.equal(w.writes.length, 0)
  assert.match(card.querySelector('[data-id="dappWorkbenchStatus"]').textContent, /Generation cancelled/)
})

function githubFileDialog (response, { commit = false, before = { exists: false, saved: null, buffer: null }, replace = false } = {}) {
  const source = fs.readFileSync(path.resolve(__dirname, '../src/app/ui/landing-page/landing-page.js'), 'utf8')
  const start = source.indexOf('    const importGithubFileWithToken =')
  const end = source.indexOf('    const readWorkspaceDirectory =', start)
  const parserStart = source.indexOf('    const assertSafeGithubRepoPath =')
  const parserEnd = source.indexOf('    const sanitizeGithubError =', parserStart)
  // Before extraction run the original parser too: no URL-normalizing mock.
  const parser = parserStart < 0 ? '' : source.slice(parserStart, parserEnd)
  const helpers = parser ? {} : require('../src/lib/github-file-url')
  let dialog; let dialogOpened
  const ready = new Promise(resolve => { dialogOpened = resolve })
  const requests = []; const writes = []; const errors = []; const confirmations = []
  const bindings = {
    ...helpers,
    yo: require('../../../libs/remix-ui/i18n/dom').html,
    i18nText,
    githubAuth: { getSession: () => 'synthetic-session' },
    githubSessionState: { connected: true },
    tooltip: () => {},
    modalDialogCustom: { prompt: (...args) => { dialog = { submit: args[3], cancel: args[4] }; dialogOpened() } },
    fileManager: { captureWorkspaceMutationContext: () => ({ workspace: 'qa', generation: 1 }), _workspaceBundleFileState: () => before, _applyWorkspaceBundleFile: async (path, content, expected, context) => writes.push([path, content, context]), open: async () => {}, currentFile: () => 'A.sol', getOpenedFiles: async () => ({ 'A.sol': {} }), readFile: async () => 'contract A {}' },
    modalDialog: (title, body, ok, cancel) => { confirmations.push({ title, body: body.textContent }); (replace ? ok : cancel).fn() },
    githubRequest: async (path, options = {}) => {
      if (typeof response !== 'function' && /\/contents\?ref=/.test(path)) throw Object.assign(new Error('No such ref'), { status: 404 })
      requests.push({ path, options }); return typeof response === 'function' ? response(path, options) : response
    },
    decodeBase64Utf8: require('../src/lib/url-base64').decodeBase64Utf8,
    encodeBase64Utf8: require('../src/lib/url-base64').encodeBase64Utf8,
    showGithubRequestError: error => errors.push(error),
    addNotification: () => {},
    uiError: require('../../../libs/remix-ui/i18n/messages').uiError
  }
  bindings.loadGithubFileTools = async () => helpers
  // eslint-disable-next-line no-new-func -- Execute this repository's trusted UI callback in the isolated test harness.
  const open = new Function(...Object.keys(bindings), parser + source.slice(start, end) + '; return ' + (commit ? 'commitCurrentFileToGithub' : 'importGithubFileWithToken')).call({}, ...Object.values(bindings))
  return { requests, writes, errors, confirmations, async submit (url) { const operation = open(); await ready; await dialog.submit(url); await operation } }
}

test('GitHub file URL import and commit preserve decoded path identity and ignore view suffixes', async () => {
  const payload = { type: 'file', encoding: 'base64', content: 'c2FmZSBjb250ZW50', sha: 'fixture-sha', commit: { sha: 'confirmed-fixture-commit' } }
  for (const [input, name] of [['plain.sol', 'plain.sol'], ['%5B%20%5D.sol', '[ ].sol'], ['Hello%20World.sol', 'Hello World.sol'], ['%E4%B8%AD%E6%96%87.sol', '中文.sol'], ['README.md#L1-L2', 'README.md'], ['README.md?plain=1#L1', 'README.md'], ['literal%2520.sol', 'literal%20.sol'], ['hash%23name.sol', 'hash#name.sol']]) {
    for (const commit of [false, true]) {
      const f = githubFileDialog(payload, { commit })
      await f.submit('https://github.com/example/repo/blob/main/contracts/' + input)
      assert.deepEqual(f.errors, [])
      const target = '/repos/example/repo/contents/contracts/' + encodeURIComponent(name)
      assert.equal(f.requests[0].path, target + '?ref=refs%2Fheads%2Fmain')
      if (commit) {
        assert.equal(f.requests[1].path, target)
        assert.equal(f.requests[1].options.method, 'PUT')
        assert.equal(JSON.parse(f.requests[1].options.body).sha, 'fixture-sha')
      } else assert.deepEqual(f.writes[0], ['github/example/repo/contracts/' + name, 'safe content', { workspace: 'qa', generation: 1 }])
    }
  }
})

test('GitHub file URLs reject path traversal, encoded separators, credentials and foreign origins', async () => {
  const prefix = 'https://github.com/example/repo/blob/main/'
  for (const url of [prefix + '../secret.sol', prefix + '%2e%2e/secret.sol', prefix + 'a%2fb.sol', prefix + 'a%5cb.sol', prefix + 'a%00b.sol', prefix + '%FF.sol', prefix + 'a//b.sol', 'https://github.com.evil.test/example/repo/blob/main/a.sol', 'https://user:pass@github.com/example/repo/blob/main/a.sol', 'http://github.com/example/repo/blob/main/a.sol']) {
    const f = githubFileDialog({})
    await f.submit(url)
    assert.equal(f.requests.length, 0, url)
    assert.equal(f.writes.length, 0)
    assert.equal(f.errors.length, 1)
  }
})

test('GitHub import accepts a genuine empty base64 file without accepting absent or unsupported content', async () => {
  // Shape captured from GitHub Contents GET for PhysiCell-Tools/PhysiCell-Jupyter-GUI,
  // examples/empty.txt, blob e69de29bb2d1d6434b8b29ae775ad8c2e48c5391 (2026-10-10).
  const empty = { type: 'file', encoding: 'base64', size: 0, content: '', sha: 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391' }
  const url = 'https://github.com/example/repo/blob/main/empty.txt'
  const f = githubFileDialog(empty)
  await f.submit(url)
  assert.deepEqual(f.errors, [])
  assert.deepEqual(f.writes, [['github/example/repo/empty.txt', '', { workspace: 'qa', generation: 1 }]])
  for (const payload of [null, [], { ...empty, size: 1 }, { ...empty, type: 'dir' }, { ...empty, content: null }, { type: 'file', encoding: 'base64' }, { ...empty, encoding: 'none', size: 2000000 }, { ...empty, encoding: undefined }, { ...empty, content: '!!!' }]) {
    const invalid = githubFileDialog(payload)
    await invalid.submit(url)
    assert.equal(invalid.writes.length, 0)
    assert.equal(invalid.errors.length, 1)
  }
})


test('GitHub browser file URLs resolve slash refs for imports and commits without changing the file path', async () => {
  for (const commit of [false, true]) {
    const f = githubFileDialog(async (path, options) => {
      if (path.endsWith('?ref=codex') || path.endsWith('?ref=refs%2Fheads%2Fcodex') || path.endsWith('/contents?ref=refs%2Fheads%2Fcodex%2Fqa%2Fcontracts')) throw Object.assign(new Error('No such ref'), { status: 404 })
      if (path.endsWith('/contents?ref=refs%2Fheads%2Fcodex%2Fqa')) return []
      return { type: 'file', encoding: 'base64', content: 'c2FmZSBjb250ZW50', sha: 'fixture-sha', commit: { sha: 'confirmed-fixture-commit' } }
    }, { commit })
    await f.submit('https://github.com/example/repo/blob/codex/qa/contracts/Hello%20World.sol#L1')
    assert.deepEqual(f.errors, [])
    assert.equal(f.requests[4].path, '/repos/example/repo/contents/contracts/Hello%20World.sol?ref=refs%2Fheads%2Fcodex%2Fqa')
    if (commit) {
      assert.equal(f.requests[5].path, '/repos/example/repo/contents/contracts/Hello%20World.sol')
      assert.equal(JSON.parse(f.requests[5].options.body).branch, 'codex/qa')
    } else assert.equal(f.writes[0][0], 'github/example/repo/contracts/Hello World.sol')
  }
})

test('GitHub ref resolution tries the ordinary file before slash refs and never falls through on access or network errors', async () => {
  const { resolveGithubUrl } = require('../src/lib/github-file-url')
  const url = 'https://github.com/example/repo/blob/release/v2/contracts/A.sol'
  const calls = []
  const result = await resolveGithubUrl(url, async path => { calls.push(path); if (path.includes('/contents/') || path.endsWith('ref=refs%2Fheads%2Frelease')) throw Object.assign(new Error('missing'), { status: 404 }); return [] })
  assert.equal(result.branch, 'release/v2/contracts')
  assert.equal(result.path, 'A.sol')
  assert.equal(calls.length, 3)
  for (const details of [{ status: 401 }, { status: 403 }, { status: 429 }, { status: 500 }, {}, { status: 404, code: 'repository_not_selected' }, { status: 404, code: 'installation_required' }]) {
    let count = 0
    const failure = Object.assign(new Error('stop'), details)
    await assert.rejects(resolveGithubUrl(url, async () => { count++; throw failure }), error => error === failure)
    assert.equal(count, 1)
  }
  let probes = 0
  const pinned = await resolveGithubUrl('https://github.com/example/repo/blob/' + 'a'.repeat(40) + '/contracts/A.sol', async () => { probes++; return [] })
  assert.equal(pinned.branch, 'a'.repeat(40))
  assert.equal(probes, 0)
})


test('GitHub imports require explicit replacement for saved or unsaved local changes', async () => {
  const response = { type: 'file', encoding: 'base64', content: 'c2FmZSBjb250ZW50' }
  for (const before of [{ exists: true, saved: 'local edit', buffer: null }, { exists: true, saved: 'safe content', buffer: 'unsaved edit' }]) {
    for (const replace of [false, true]) {
      const f = githubFileDialog(response, { before, replace })
      await f.submit('https://github.com/example/repo/blob/main/A.sol')
      assert.deepEqual(f.errors, [])
      assert.equal(f.confirmations.length, 1)
      assert.match(f.confirmations[0].body, /github\/example\/repo\/A.sol/)
      assert.equal(f.writes.length, replace ? 1 : 0)
    }
  }
  const unchanged = githubFileDialog(response, { before: { exists: true, saved: 'safe content', buffer: 'safe content' } })
  await unchanged.submit('https://github.com/example/repo/blob/main/A.sol')
  assert.equal(unchanged.confirmations.length, 0)
})

test('GitHub commits only create a new file after a confirmed 404, not an unknown failed lookup', async () => {
  for (const details of [{}, { status: 401 }, { status: 403 }, { status: 429 }, { status: 503 }, { status: 404, code: 'repository_not_selected' }, { status: 404, code: 'installation_required' }, { status: 404 }]) {
    const f = githubFileDialog(async (path, options) => {
      if (!options.method) throw Object.assign(new Error('synthetic lookup failure'), details)
      return { commit: { sha: 'created' } }
    }, { commit: true })
    await f.submit('https://github.com/example/repo/blob/main/A.sol')
    const canCreate = details.status === 404 && !details.code
    assert.equal(f.requests.filter(r => r.options.method === 'PUT').length, canCreate ? 1 : 0)
    assert.equal(f.errors.length, canCreate ? 0 : 1)
  }
})

test('GitHub text imports reject lossy binary decoding and preserve UTF-8 including BOM', async () => {
  for (const bytes of [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0xff]), Buffer.from('a\0b'), Buffer.from([0xc3, 0x28])]) {
    const f = githubFileDialog({ type: 'file', encoding: 'base64', content: bytes.toString('base64') })
    await f.submit('https://github.com/example/repo/blob/main/file.bin')
    assert.equal(f.writes.length, 0)
    assert.match(f.errors[0].message, /UTF-8 text files only/)
  }
  for (const content of ['中文 ✓\n', '\ufeffpragma solidity ^0.8.0;\r\n', '']) {
    const bytes = Buffer.from(content)
    const f = githubFileDialog({ type: 'file', encoding: 'base64', size: bytes.length, content: bytes.toString('base64') })
    await f.submit('https://github.com/example/repo/blob/main/file.txt')
    assert.deepEqual(f.errors, [])
    assert.deepEqual(Buffer.from(f.writes[0][1]), bytes)
  }
})

test('Git branch creation renders translated field labels and action copy in both Chinese locales', async () => {
  const i18n = require('../../../libs/remix-ui/i18n')
  let dialog
  const { createBranch } = loadSource('app/tabs/git-review-ui.js', {
    '../../lib/github-auth': {},
    '../ui/modaldialog': (title, body, ok, cancel) => {
      dialog = { title: i18n.t(title), body, ok: i18n.t(ok.label), cancel: i18n.t(cancel.label) }
      return { container: body, hide: () => {} }
    }
  })
  try {
    for (const [locale, title, label] of [['zh-CN', '新建分支', '分支名称'], ['zh-TW', '建立分支', '分支名稱']]) {
      i18n.setLocale(locale)
      await createBranch.call({ state: { hasHead: true }, _gitMutationContext: async () => ({}), _requireRenderedGitContext: () => true }, {})
      assert.equal(dialog.title, title)
      assert.equal(dialog.body.querySelector('label').textContent, label)
      assert.equal(dialog.body.querySelector('label').htmlFor, dialog.body.querySelector('input').id)
      assert.notEqual(dialog.ok, 'Create branch')
      for (const message of ['Choose the GitHub account and repositories TronIDE may access, then return here.', 'Import a file from an authorized GitHub repository.', 'Commit the open file to an authorized GitHub repository.']) assert.notEqual(i18n.t(message), message)
    }
  } finally { i18n.setLocale('en') }
})
