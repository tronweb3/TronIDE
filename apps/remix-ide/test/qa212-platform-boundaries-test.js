/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')
const { JSDOM } = require(require.resolve('jsdom', { paths: [path.dirname(require.resolve('nightwatch/package.json'))] }))
const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://qa.invalid' })
for (const key of ['window', 'document', 'Node', 'Element', 'HTMLElement', 'MutationObserver', 'navigator']) Object.defineProperty(global, key, { configurable: true, writable: true, value: dom.window[key] })
const root = path.resolve(__dirname, '../../..')
const { EventEmitter } = require('node:events')
function load (relative, stubs = {}, expose = '') {
  const file = path.join(root, relative)
  const m = new Module(file, module); m.filename = file; m.paths = Module._nodeModulePaths(path.dirname(file))
  const normal = m.require.bind(m); m.require = name => Object.hasOwn(stubs, name) ? stubs[name] : normal(name)
  m._compile(ts.transpileModule(fs.readFileSync(file, 'utf8') + expose, { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, esModuleInterop: true, jsx: ts.JsxEmit.React } }).outputText, file)
  return m.exports
}

test('QA212 localhost search Apply and Undo use real provider CAS; old daemon and later edits fail closed', async () => {
  const GlobalSearchPanel = require('../src/app/search/global-search-panel')
  const { createWorkspaceReplacePreview } = require('../src/app/search/workspace-search')
  const FileManager = load('apps/remix-ide/src/app/files/fileManager.js', {
    '@remixproject/engine': { Plugin: class {} },
    '../../../../../libs/remix-ui/i18n/react': {},
    'antd/lib/notification': {},
    '../../global/registry': {},
    '../ui/modal-dialog-custom': {},
    '../../lib/helper.js': {}
  })
  const RemixDProvider = load('apps/remix-ide/src/app/files/remixDProvider.js', {
    './fileProvider': class { constructor () { this.type = 'localhost'; this.event = new EventEmitter() } removePrefix (p) { return p.replace(/^localhost\//, '') } }
  })
  let bytes = 'needle'; let oldDaemon = false; let casCalls = 0
  const provider = new RemixDProvider({
    call: async (_, method, args) => {
      if (method === 'getMutationContext') { if (oldDaemon) throw new Error('missing method'); return 'root-token' }
      if (method === 'get') return { content: bytes }
      if (method === 'setIfUnchanged') { casCalls++; assert.equal(args.mutationToken, 'root-token'); if (bytes !== args.expectedContent) return false; bytes = args.content; return true }
      throw new Error('unexpected method: ' + method)
    }
  })
  provider._isReady = true
  const fm = Object.create(FileManager.prototype); fm.events = new EventEmitter(); fm.emit = () => {}
  fm.limitPluginScope = p => p; fm.fileProviderOf = () => provider; fm.readFile = async () => bytes
  fm._deps = { config: { get: () => '' } }; fm.editor = { get: () => undefined }
  const panel = new GlobalSearchPanel(fm, fm.editor); panel.runSearchNow = async () => {}
  const preview = () => {
    panel.replacePreview = createWorkspaceReplacePreview([{ path: 'localhost/A.sol', content: bytes }], 'needle', 'changed')
    panel._replaceIdentity = { identity: panel._captureWorkspaceIdentity(), epoch: panel._workspaceEpoch }
  }
  window.confirm = () => true
  preview(); await panel.applyReplace(); assert.equal(bytes, 'changed'); assert.equal(casCalls, 1)
  await panel.undoReplace(); assert.equal(bytes, 'needle'); assert.equal(casCalls, 2)
  oldDaemon = true; preview(); await panel.applyReplace(); assert.equal(bytes, 'needle'); assert.equal(casCalls, 2)
  oldDaemon = false; preview(); bytes = 'later user edit'; await panel.applyReplace(); assert.equal(bytes, 'later user edit'); assert.equal(casCalls, 2)
  bytes = 'needle'; preview(); provider._formatEpoch++; await panel.applyReplace(); assert.equal(bytes, 'needle'); assert.equal(casCalls, 2)
})

test('QA212 console repeats shared objects but marks only ancestor cycles', () => {
  const { consoleValue } = require('../src/assets/plugins/scriptRunner/console-bridge')
  const shared = { value: 7 }; const cycle = { shared }; cycle.self = cycle
  assert.deepEqual(consoleValue({ p: shared, q: shared }), { p: { value: 7 }, q: { value: 7 } })
  assert.deepEqual(consoleValue([shared, shared, cycle]), [{ value: 7 }, { value: 7 }, { shared: { value: 7 }, self: '[Circular]' }])
  assert.deepEqual(consoleValue({ zero: 0n, empty: undefined }), { zero: '0n', empty: 'undefined' })
})

test('QA212 search prioritizes contracts before the file cap and prunes nested dependencies by default', async () => {
  const { collectSearchableFiles } = require('../src/app/search/workspace-search')
  const reads = []
  const fm = {
    readdir: async dir => {
      if (dir === '/') return { client: { path: 'client', isDirectory: true }, contracts: { path: 'contracts', isDirectory: true } }
      if (dir === 'client') return { deps: { path: 'client/node_modules', isDirectory: true }, build: { path: 'client/build', isDirectory: true }, other: { path: 'client/other', isDirectory: true } }
      if (dir === 'contracts') return { main: { path: 'contracts/Main.sol' } }
      return Object.fromEntries(Array.from({ length: 250 }, (_, i) => [String(i), { path: dir + '/' + i + '.js' }]))
    },
    readFile: async p => { reads.push(p); return 'needle' }
  }
  const result = await collectSearchableFiles(fm)
  assert.equal(result.files[0].path, 'contracts/Main.sol')
  assert.ok(!reads.some(p => p.includes('/node_modules/') || p.includes('/build/')))
  assert.equal(result.files.length, 200); assert.equal(result.truncated, true)
  reads.length = 0
  const explicit = await collectSearchableFiles(fm, { maxFiles: 800 }, { excludePattern: '' })
  assert.equal(explicit.files.length, 751, 'explicit opt-in retains dependency search')
})

test('QA212 localhost collection starts inside the daemon root rather than its virtual provider label', async () => {
  const { collectSearchableFiles } = require('../src/app/search/workspace-search')
  const visited = []
  const fm = {
    mode: 'localhost',
    readdir: async dir => { visited.push(dir); return dir === 'localhost' ? { 'Search212.txt': { isDirectory: false } } : { localhost: {} } },
    readFile: async file => { assert.equal(file, 'Search212.txt'); return 'needle' }
  }
  assert.deepEqual((await collectSearchableFiles(fm)).files, [{ path: 'Search212.txt', content: 'needle' }])
  assert.deepEqual(visited, ['localhost'])
})

test('QA212 resource display distinguishes omitted protobuf zeros from absent or malformed replies', () => {
  const { accountResourceSummary } = require('../src/app/lib/wallet-account-summary')
  assert.deepEqual(accountResourceSummary({ freeNetLimit: 600, freeNetUsed: 10, TotalNetLimit: 43200000000 }), { energy: '0', bandwidth: '590' })
  assert.deepEqual(accountResourceSummary({ EnergyLimit: 900, EnergyUsed: 100, freeNetLimit: 600 }), { energy: '800', bandwidth: '600' })
  for (const reply of [null, undefined, { nonsense: 1 }]) assert.deepEqual(accountResourceSummary(reply), { energy: '—', bandwidth: '—' })
  assert.deepEqual(accountResourceSummary({ freeNetLimit: 600, NetLimit: null, EnergyLimit: 'bad' }), { energy: '—', bandwidth: '—' })
})

test('QA212 legacy migration rejects refused, thrown and asynchronous writes before publishing a fingerprint', async () => {
  const { migrateToWorkspace } = load('apps/remix-ide/src/migrateFileSystem.js', {
    '@remix-project/remix-lib': {},
    './lib/helper': { joinPath: (...p) => p.join('/').replace(/\/+/g, '/') },
    './app/ui/modal-dialog-custom': { alert () {} }
  })
  let mode = 'false'; let selected = 0; const writes = []
  const directories = new Set(); const priorFileSystem = window.remixFileSystem
  window.remixFileSystem = { mkdirSync: p => { if (directories.has(p)) throw new Error('exists'); directories.add(p) }, rmdirSync: p => directories.delete(p), existsSync: p => directories.has(p) }
  const browser = {
    copyFolderToJson: async () => ({ 'a.sol': { content: 'contract A {}' } }),
    createDir: (_p, cb) => { cb(); return true },
    removePrefix: p => p.replace(/^browser/, ''),
    _assertStorageWritable: () => {},
    _completeStorageMutation: cb => { cb(); return true },
    _normalizePath: p => 'browser' + p,
    event: { emit () {} },
    set: (p, value, cb) => {
      if (mode === 'throw') throw new Error('sync failed')
      if (mode === 'false') { cb(new Error('refused')); return false }
      if (mode === 'async') return new Promise(resolve => setImmediate(() => { cb(new Error('durability failed')); resolve(false) }))
      writes.push(value); cb(null); return true
    }
  }
  const fm = { getProvider: name => name === 'browser' ? browser : { workspacesPath: '.workspaces' }, beginWorkspaceMutation: () => 1, assertWorkspaceMutationToken: token => assert.equal(token, 1), endWorkspaceMutation: () => {} }
  const panel = { processCreateWorkspace: async () => {}, getWorkspaces: async () => {}, setWorkspace: async () => { selected++ } }
  try {
    for (mode of ['false', 'throw', 'async']) await assert.rejects(migrateToWorkspace(fm, panel), /refused|sync failed|durability failed/)
    assert.equal(selected, 0); assert.deepEqual(writes, [])
    mode = 'ok'; const result = await migrateToWorkspace(fm, panel)
    assert.equal(selected, 1); assert.equal(result.sourceFingerprint.length, 64)
    await assert.rejects(migrateToWorkspace(fm, panel, { previousFingerprint: result.sourceFingerprint }), e => e.code === 'MIGRATION_ALREADY_CURRENT')
    assert.deepEqual(writes, ['contract A {}'])
  } finally { window.remixFileSystem = priorFileSystem }
})

test('QA212 all legacy dialog types render descriptor messages, including after locale changes', () => {
  const i18n = require('../../../libs/remix-ui/i18n')
  let content
  const dialogs = load('apps/remix-ide/src/app/ui/modal-dialog-custom.js', {
    './modaldialog.js': (_, body) => { content = body }, '../../lib/helper.js': {}, '@remix-project/remix-lib': {}
  })
  for (const kind of ['alert', 'confirm', 'prompt', 'promptMulti']) {
    const message = i18n.uiMessage('Could not write {path}: {error}', { path: 'A.sol', error: 'disk failed' })
    if (kind === 'promptMulti') dialogs[kind]({ title: 'QA', text: message })
    else dialogs[kind]('QA', message)
    assert.match(content.textContent, /A\.sol.*disk failed/, kind)
    i18n.setLocale('zh-CN'); assert.match(content.textContent, /A\.sol.*disk failed/, kind + ' translated')
    i18n.setLocale('en')
  }
})

test('QA212 local plugin null title markers do not replace the user supplied title', () => {
  const i18n = require('../../../libs/remix-ui/i18n')
  const { html } = require('../../../libs/remix-ui/i18n/dom')
  const article = html`<article title="My plugin" data-i18n-title="null">local plugin</article>`
  assert.equal(article.title, 'My plugin')
  i18n.setLocale('zh-CN'); assert.equal(article.title, 'My plugin'); i18n.setLocale('en')
  const builtin = html`<article title="Settings" data-i18n-title="Settings"></article>`
  i18n.setLocale('zh-CN'); assert.notEqual(builtin.title, 'Settings'); i18n.setLocale('en')
})

test('QA212 i18n dead references are reclaimed without a locale switch', () => {
  const NativeWeakRef = global.WeakRef; const NativeFinalizer = global.FinalizationRegistry
  let finalize; const nodes = []
  global.WeakRef = class { constructor (node) { this.node = node; nodes.push(this) } deref () { return this.node } }
  global.FinalizationRegistry = class { constructor (callback) { finalize = callback } register (node, reference) { assert.equal(node, reference.node) } }
  try {
    const { i18nText } = load('libs/remix-ui/i18n/dom.js')
    for (let i = 0; i < 300; i++) i18nText('Settings')
    assert.equal(typeof finalize, 'function', 'GC finalizer owns dead-reference cleanup')
    for (const reference of nodes) { reference.node = undefined; assert.doesNotThrow(() => finalize(reference)) }
  } finally { global.WeakRef = NativeWeakRef; global.FinalizationRegistry = NativeFinalizer }
})

test('QA212 lazy history failure preserves surrounding chat and a fresh lazy retry recovers', async () => {
  const React = require('react'); const ReactDOM = require('react-dom'); const { act } = require('react-dom/test-utils')
  let attempts = 0
  const Boundary = load('libs/remix-code-reader/src/components/Chat/AITaskHistoryBoundary.jsx', {
    '../../../../remix-ui/i18n/react': load('libs/remix-ui/i18n/react.tsx'),
    './AITaskTimeline': new Proxy({ __esModule: true, default: () => React.createElement('div', null, 'history recovered') }, {
      get (target, key) {
        if (++attempts === 1) throw new Error('synthetic history chunk unavailable')
        return Reflect.get(target, key)
      }
    })
  }).default
  // Simulate an import transport failure, not an error in a copied boundary.
  const container = document.createElement('div'); document.body.append(container)
  const oldError = console.error; console.error = () => {}
  try {
    await act(async () => { ReactDOM.render(React.createElement('div', null, React.createElement('textarea', { defaultValue: 'draft remains' }), React.createElement(Boundary)), container); await new Promise(resolve => setImmediate(resolve)) })
    assert.match(container.textContent, /Task history could not load/)
    assert.equal(container.querySelector('textarea').value, 'draft remains')
    await act(async () => { container.querySelector('button').click(); await new Promise(resolve => setImmediate(resolve)) })
    assert.match(container.textContent, /history recovered/)
    assert.equal(container.querySelector('textarea').value, 'draft remains')
  } finally { console.error = oldError; ReactDOM.unmountComponentAtNode(container); container.remove() }
})

test('QA212 missing source IDs during the initial breakpoint jump do not discard a valid trace', async () => {
  const { BreakpointManager } = load('libs/remix-debug/src/code/breakpointManager.ts', {
    '../eventManager': { EventManager: class { trigger (name, args) { events.push([name, args]) } } },
    '../trace/traceHelper': { isJumpDestInstruction: () => false }
  })
  const events = []
  const manager = new BreakpointManager({ traceManager: { trace: [{}, {}, {}] }, callTree: { extractValidSourceLocation: async step => ({ file: step }) }, solidityProxy: {}, locationToRowConverter: async () => { throw new Error('unknown generated source id') } })
  await manager.jumpNextBreakpoint(0, true)
  assert.deepEqual(events, [['NoBreakpointHit', []], ['breakpointStep', [2]]])
})

const Terminal = load('apps/remix-ide/src/app/panels/terminal.js', {
  '@remixproject/engine': { Plugin: class {} },
  '../../lib/events': class {},
  '../../lib/cmdInterpreterAPI': {},
  '../ui/auto-complete-popup': {},
  '../../app/ui/txLogger': {},
  '../../lib/helper': { find: (values, query) => values.some(value => value?.includes(query)) }
})
test('QA212 terminal refresh keeps the unread boundary, old scroll position and filtering', () => {
  const terminal = Object.create(Terminal.prototype)
  terminal._activeWorkspace = 'qa'
  const element = value => { const el = document.createElement('div'); el.textContent = value; return el }
  const old = { gidx: 0, cmd: 'log', workspace: 'qa', el: element('old'), args: ['old'] }
  const other = { gidx: 1, cmd: 'log', workspace: 'other', el: element('other'), args: ['other'] }
  const fresh = { gidx: 2, cmd: 'log', workspace: 'qa', el: element('new'), args: ['new'] }
  const marker = element('unread'); const journal = element(''); journal.append(old.el, marker)
  terminal._JOURNAL = [old, other, fresh]; terminal._unreadStartIndex = 1; terminal._unreadPlaceholder = marker
  terminal._view = { journal, term: { scrollTop: 12 } }
  // JSDOM has no layout. Emulate the browser's scroll reset when detaching
  // journal children, then require the real renderer to restore the offset.
  const innerHTML = Object.getOwnPropertyDescriptor(window.Element.prototype, 'innerHTML')
  Object.defineProperty(journal, 'innerHTML', { get: () => innerHTML.get.call(journal), set: value => { terminal._view.term.scrollTop = 0; innerHTML.set.call(journal, value) } })
  terminal.data = { activeFilters: { commands: { log: true }, input: '' }, filterFns: {} }
  terminal.updateJournal({ type: 'refresh' })
  assert.deepEqual([...journal.childNodes].map(node => node.textContent), ['old', 'unread', 'new'])
  assert.equal(terminal._view.term.scrollTop, 12)
  terminal.updateJournal({ type: 'search', value: 'new' })
  assert.deepEqual([...journal.childNodes].map(node => node.textContent), ['unread', 'new'])
  terminal._unreadStartIndex = undefined
  terminal.updateJournal({ type: 'refresh' })
  assert.equal(journal.textContent, 'new')
})

test('QA212 terminal rename updates existing scoped output and retained async command roots', () => {
  const terminal = Object.create(Terminal.prototype)
  const root = { workspace: 'old' }
  terminal._JOURNAL = [{ workspace: 'old', root }, { workspace: 'other', root: { workspace: 'other' } }]
  terminal._activeWorkspace = 'new'; let rendered = 0
  terminal._renderActiveWorkspaceJournal = () => { rendered++ }
  terminal._renameWorkspaceOutput({ previousName: 'old', name: 'new' })
  assert.deepEqual(terminal._JOURNAL.map(item => item.workspace), ['new', 'other'])
  assert.equal(root.workspace, 'new'); assert.equal(rendered, 1)
})

test('QA212 terminal plugin links cannot replace the IDE or target another named frame', () => {
  const terminal = Object.create(Terminal.prototype); let rendered
  terminal.currentRequest = { from: 'qaPlugin' }; terminal.commands = { html: value => { rendered = value } }
  terminal.log({ type: 'html', value: '<a href="https://example.com" target="_self">one</a><a href="https://example.com" target="plugin">two</a>' })
  assert.equal(rendered.querySelectorAll('a').length, 2)
  for (const anchor of rendered.querySelectorAll('a')) { assert.equal(anchor.target, '_blank'); assert.match(anchor.rel, /noopener noreferrer/) }
})

test('QA250-91 Foundry source roots precede dependency budgets; dependency opt-in remains explicit', async () => {
  const { collectSearchableFiles } = require('../src/app/search/workspace-search')
  for (const dependencies of [199, 200, 201, 249, 250, 251]) {
    const reads = []
    const fm = {
      readdir: async dir => dir === '/' ? { lib: { path: 'lib', isDirectory: true }, src: { path: 'src', isDirectory: true }, library: { path: 'library', isDirectory: true } }
        : dir === 'src' ? { token: { path: 'src/Token.sol' } }
          : dir === 'library' ? { own: { path: 'library/Own.sol' } }
            : Object.fromEntries(Array.from({ length: dependencies }, (_, n) => [n, { path: 'lib/dep/contracts/' + n + '.sol' }])),
      readFile: async path => { reads.push(path); return 'needle' }
    }
    const actual = await collectSearchableFiles(fm)
    assert.deepEqual(actual.files.map(f => f.path), ['src/Token.sol', 'library/Own.sol'])
    assert.equal(actual.truncated, false)
    assert.equal(reads.some(p => p.startsWith('lib/')), false)
    const explicit = await collectSearchableFiles(fm, { maxFiles: 800 }, { excludePattern: '' })
    assert.equal(explicit.files.length, dependencies + 2)
    assert.equal(explicit.files[0].path, 'src/Token.sol')
  }
})

test('QA250-92 successful empty protobuf resources are zero; unavailable replies stay unknown', () => {
  const { accountResourceSummary } = require('../src/app/lib/wallet-account-summary')
  assert.deepEqual(accountResourceSummary({}), { energy: '0', bandwidth: '0' })
  for (const resources of [null, undefined, [], { EnergyLimit: 'bad' }]) assert.deepEqual(accountResourceSummary(resources), { energy: '—', bandwidth: '—' })
  for (const value of [0, 1, 2]) assert.deepEqual(accountResourceSummary({ EnergyLimit: value, NetLimit: value, freeNetLimit: value }), { energy: String(value), bandwidth: String(2 * value) })
})

test('QA251-32 Apply rejects a later unsaved preview before mutating any earlier saved file', async () => {
  const GlobalSearchPanel = require('../src/app/search/global-search-panel')
  const { createWorkspaceReplacePreview } = require('../src/app/search/workspace-search')
  const saved = { 'A.sol': 'needle', 'B.sol': 'needle' }
  const visible = { ...saved, 'B.sol': 'needle UNSAVED' }
  const provider = { get: (path, cb) => cb(null, saved[path]), captureMutationContext: () => ({ workspace: 'qa251', generation: 1 }) }
  let writes = 0
  const fm = {
    events: new EventEmitter(),
    fileProviderOf: () => provider,
    readFile: async path => visible[path],
    _writeFileIfUnchanged: async (path, content, previous) => {
      writes++
      if (saved[path] !== previous) throw Object.assign(new Error('changed'), { code: 'AI_FILE_CHANGED' })
      saved[path] = visible[path] = content
    }
  }
  const panel = new GlobalSearchPanel(fm, { get: () => undefined })
  panel.runSearchNow = async () => {}
  panel.replacePreview = createWorkspaceReplacePreview(Object.entries(visible).map(([path, content]) => ({ path, content })), 'needle', 'changed')
  panel._replaceIdentity = { identity: panel._captureWorkspaceIdentity(), epoch: panel._workspaceEpoch }
  window.confirm = () => true
  await panel.applyReplace()
  assert.equal(writes, 0)
  assert.deepEqual(saved, { 'A.sol': 'needle', 'B.sol': 'needle' })
  assert.equal(visible['B.sol'], 'needle UNSAVED')
  assert.match(require('../../../libs/remix-ui/i18n/messages').englishMessage(panel.replaceNotice), /No files changed/)
})

test('QA250-94 Home chunk failures use actionable authored copy without rewriting ordinary upstream errors', () => {
  const { homeActionErrorMessage } = require('../src/lib/home-notification')
  const { englishMessage } = require('../../../libs/remix-ui/i18n/messages')
  for (const error of [Object.assign(new Error('download failed'), { name: 'ChunkLoadError' }), new Error('Loading chunk 8222 failed. (error: https://qa.invalid/8222.js)'), new Error('Loading CSS chunk 7 failed.')]) {
    const text = englishMessage(homeActionErrorMessage(error))
    assert.match(text, /could not load.*connection.*try again.*refresh/)
    assert.doesNotMatch(text, /8222|https:|Loading chunk/)
  }
  assert.equal(englishMessage(homeActionErrorMessage(new Error('RPC 503 QA detail'))), 'RPC 503 QA detail')
})

test('QA251-33 terminal workspace switch clears the previous unread marker', () => {
  const terminal = Object.create(Terminal.prototype)
  terminal._activeWorkspace = 'old'; terminal._view = {}; terminal._renderActiveWorkspaceJournal = () => {}
  const marker = document.createElement('div'); document.body.append(marker)
  terminal._unreadStartIndex = 12
  terminal._resetUnread = () => { terminal._unreadStartIndex = undefined; marker.remove() }
  terminal._setWorkspaceScope('new')
  assert.equal(terminal._activeWorkspace, 'new')
  assert.equal(terminal._unreadStartIndex, undefined)
  assert.equal(marker.isConnected, false)
})

test('QA251-33 terminal activation actually subscribes to workspace rename', () => {
  const terminal = Object.create(Terminal.prototype)
  const events = new EventEmitter()
  terminal.on = (plugin, name, callback) => events.on(plugin + ':' + name, callback)
  terminal.startPendingTxCountPolling = () => {}; terminal._startWorkspaceSync = () => {}; terminal._onWorkspaceChanged = () => {}
  terminal._renderActiveWorkspaceJournal = () => {}
  const root = { workspace: 'old' }
  terminal._JOURNAL = [{ workspace: 'old', root }]
  terminal.onActivation()
  events.emit('filePanel:renameWorkspace', { previousName: 'old', name: 'new' })
  assert.equal(root.workspace, 'new')
  assert.equal(terminal._JOURNAL[0].workspace, 'new')
})

test('QA212 in-flight scoped console output follows renames, including cold activation, without leaking to a reused name', async () => {
  const { createScopedConsole } = require('../src/assets/plugins/scriptRunner/console-bridge')
  for (const cold of [false, true]) {
    const original = 'pending-script-' + cold; const renamed = original + '-renamed'
    const output = []; const consoles = []
    const terminal = Object.create(Terminal.prototype)
    terminal._JOURNAL = []; terminal._renderActiveWorkspaceJournal = () => {}
    let activate; let activations = 0
    terminal._opts = { appManager: { activatePlugin: () => cold && activations++ === 0 ? new Promise(resolve => { activate = resolve }) : Promise.resolve() } }
    terminal.commands = { log: (...data) => output.push({ workspace: 'current', data }) }
    terminal.commands.log.forWorkspace = (workspace, ...data) => output.push({ workspace, data })
    terminal.call = async (_plugin, _method, _script, _path, workspace) => {
      consoles.push(createScopedConsole({}, { emit: (level, msg) => terminal._scriptRunnerMessage(level, msg) }, workspace))
    }
    const pending = terminal._shell('setTimeout(() => console.log("late"), 5000)', {}, error => { assert.equal(error, undefined) }, original)
    if (!cold) await pending
    terminal._renameWorkspaceOutput({ previousName: original, name: renamed })
    if (cold) { activate(); await pending }
    consoles[0].log('after-first-rename')
    assert.equal(output.at(-1).workspace, renamed, 'late output is visible under the renamed workspace')
    terminal._renameWorkspaceOutput({ previousName: renamed, name: renamed + '-again' })
    consoles[0].log('after-second-rename')
    assert.equal(output.at(-1).workspace, renamed + '-again')
    await terminal._shell('console.log("new independent run")', {}, error => { assert.equal(error, undefined) }, original)
    consoles[1].log('new-old-name')
    consoles[0].log('old-run-late')
    assert.deepEqual(output.slice(-2).map(item => item.workspace), [original, renamed + '-again'], 'new execution with the reused old name stays distinct from the old in-flight execution')
  }
})

test('QA212 actual Blockchain and copied TxListener snapshots route decoded receipts after rename and old-name reuse', async () => {
  require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'CommonJS', target: 'ES2020', esModuleInterop: true } })
  const { EventManager } = require('../../../libs/remix-lib/src/eventManager.ts')
  const { TxListener } = require('../../../libs/remix-lib/src/execution/txListener.ts')
  const source = fs.readFileSync(path.join(root, 'apps/remix-ide/src/blockchain/blockchain.js'), 'utf8')
  const stubs = {}
  for (const match of source.matchAll(/(?:from\s+|require\()['"]([^'"]+)['"]/g)) { if (!match[1].endsWith('workspace-output-scopes')) stubs[match[1]] = {} }
  stubs['ethereumjs-util'] = require('ethereumjs-util'); stubs.async = require('async')
  stubs['./transaction-network-security'] = require('../src/blockchain/transaction-network-security')
  stubs['@remix-project/remix-lib'] = { execution: { runtimeFacade: { createRuntimeFacade: () => ({ validateTransaction: () => ({ ok: true }), createTransactionSummary: () => ({}), createTransactionSnapshot: () => ({}), normalizeReceipt: receipt => receipt }) } }, helpers: {} }
  const Blockchain = load('apps/remix-ide/src/blockchain/blockchain.js', stubs)
  const logger = load('apps/remix-ide/src/app/ui/txLogger.js', { '@remix-project/remix-lib': { execution: {} }, '../../lib/events': class {}, '../../lib/helper': {}, './transaction-display': {}, './copy-to-clipboard': () => {}, './modal-dialog-custom': {}, '../../global/registry': {} }, '\nmodule.exports.testingLog = log').testingLog
  const origin = 'pending-receipt'; const renamed = origin + '-renamed'
  const terminal = Object.create(Terminal.prototype); terminal._JOURNAL = []; terminal._renderActiveWorkspaceJournal = () => {}
  const chain = Object.create(Blockchain.prototype); chain.event = new EventManager()
  chain.getAccounts = cb => cb(null, ['sender']); chain._bindReviewCancellation = value => value
  chain.executionContext = { event: new EventManager(), getProvider: () => 'injected', getProviderContextEpoch: () => 1, isVM: () => false, web3: () => ({}) }
  chain.web3 = () => ({}); chain.networkStatus = { network: { name: 'TRON', id: 'nile' } }
  chain.transactionContextAPI = { getReviewContext: () => ({ workspace: origin }) }
  let complete; let captured; let decode; let reached
  chain.txRunner = { rawRun: (tx, _confirmation, _continue, _prompt, done) => { captured = tx; complete = done; reached() } }
  const initiatingContracts = { 'Original.sol': {} }; let activeContracts = initiatingContracts
  const listener = new TxListener({ event: { udapp: chain.event }, api: { contracts: () => activeContracts } }, chain.executionContext)
  const output = []; const known = data => output.push({ workspace: 'current', data })
  known.forWorkspace = (workspace, data) => output.push({ workspace, data })
  const sink = { txListener: { resolvedTransaction: () => ({ contractName: 'Storage' }) }, _deps: { compilersArtefacts: {} }, eventsDecoder: { parseLogs: (_tx, _name, contracts, done) => { assert.equal(contracts, initiatingContracts, 'original ABI context reaches the event decoder after current compiler clear'); decode = done } }, logKnownTX: known }
  listener._resolve = (transactions, done, contracts) => { for (const tx of transactions) logger(sink, tx, { status: '0x1', blockNumber: 7000 }, contracts); done() }
  listener.startListening()
  try {
    for (const fresh of [false, true]) {
      activeContracts = initiatingContracts
      const entered = new Promise(resolve => { reached = resolve })
      const finished = new Promise(resolve => chain.runTx({ from: 'sender', value: 0, gasLimit: 400000000, useCall: false, data: { dataHex: '00' } }, () => {}, () => {}, () => {}, error => { assert.ifError(error); resolve() }))
      await entered
      assert.ok(captured, 'actual producer reaches the runner')
      activeContracts = null
      if (!fresh) terminal._renameWorkspaceOutput({ previousName: origin, name: renamed })
      await complete(null, { tx: { hash: fresh ? 'new-transaction' : 'old-transaction' }, receipt: { status: '0x1', blockNumber: 7000 } })
      await finished
      if (!fresh) terminal._renameWorkspaceOutput({ previousName: renamed, name: renamed + '-again' })
      decode(null, [{ event: 'ReceiptLog' }])
      assert.equal(output.at(-1).workspace, fresh ? origin : renamed + '-again', 'decoder completion uses the current name of its originating identity, not a name alias')
      assert.equal(output.at(-1).data.logs[0].event, 'ReceiptLog')
      assert.equal(output.at(-1).data.tx.pendingTransactionSnapshot.workspace, origin, 'immutable request audit name is retained')
    }
  } finally { listener.stopListening() }
})

test('QA212 legacy string-scoped and unscoped ScriptRunner messages remain compatible', () => {
  const output = []
  const terminal = Object.create(Terminal.prototype)
  terminal.commands = { log: (...data) => output.push(['current', data]) }
  terminal.commands.log.forWorkspace = (workspace, ...data) => output.push([workspace, data])
  terminal._scriptRunnerMessage('log', { workspace: 'legacy-name', data: ['legacy'] })
  terminal._scriptRunnerMessage('log', { data: ['unscoped'] })
  terminal._scriptRunnerMessage('log', { workspace: { name: 'unknown-identity-name', outputId: 'unknown' }, data: ['fallback'] })
  assert.deepEqual(output, [['legacy-name', ['legacy']], ['current', ['unscoped']], ['unknown-identity-name', ['fallback']]])
})
