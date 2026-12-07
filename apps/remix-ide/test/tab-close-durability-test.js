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
harness._compile(source.slice(0, source.indexOf('\ntest(')) + '\nmodule.exports = { loadSource };', native)
const { loadSource } = harness.exports
const flush = () => new Promise(resolve => setImmediate(resolve))

function fixture () {
  const errors = []
  const { TabProxy } = loadSource('app/panels/tab-proxy.js', {
    '@remixproject/engine': { Plugin: class {} },
    'remix-tabs': {},
    '../../global/registry': { get: () => ({ api: { events: new EventEmitter() } }) },
    '../../lib/helper': { getPathIcon: () => '' },
    '../ui/tooltip': () => {},
    '../ui/modal-dialog-custom': { alert: (title, body) => errors.push({ title, body: body.textContent || String(body) }) }
  })
  const state = { workspace: 'qa', generation: 1, current: 'only.txt', editorPath: 'only.txt', content: 'dirty text', savedContent: 'dirty text', otherContent: 'unrelated dirty text', review: false, readOnly: false }
  const provider = { isReadOnly: () => state.readOnly, captureMutationContext: () => ({ workspace: state.workspace, generation: state.generation }), get: (_path, callback) => callback(null, state.savedContent) }
  const saved = []; const closed = []; const opened = []; const discarded = []
  let finish
  const gate = new Promise((resolve, reject) => { finish = error => error ? reject(error) : resolve(true) })
  gate.catch(() => {})
  const editor = { current: () => state.editorPath, get: path => path === 'other.txt' ? state.otherContent : state.content, discard: path => discarded.push(path) }
  const manager = {
    events: new EventEmitter(),
    mode: 'browser',
    editor,
    currentWorkspace: () => state.workspace,
    currentFile: () => state.current,
    fileProviderOf: () => provider,
    getReviewMode: () => assert.fail('native close must not enter the engine permission wrapper'),
    _getReviewModeState: () => ({ enabled: state.review }),
    saveCurrentFileChecked: () => { saved.push(state.content); return gate },
    open: name => { opened.push(name); state.current = name; state.editorPath = name },
    closeFile: name => { closed.push(name); if (state.current === name) state.current = ''; manager.events.emit('fileClosed', name) }
  }
  const tabs = new TabProxy(manager, editor, { event: new EventEmitter(), profiles: {} })
  tabs.scheduleTabAlignmentStyles = tabs.updateImgStyles = tabs.updateTabsEmptyState = tabs.updateCompileButtonState = tabs.updateTabCountLabel = tabs.observeTabAlignment = tabs.keepActiveTabVisible = () => {}
  const view = tabs.renderTabsbar()
  document.body.appendChild(view)
  const filetabs = tabs._view.filetabs
  filetabs.tabs = []
  filetabs.activateTab = id => { filetabs.active = id }
  filetabs.removeTab = id => {
    filetabs.querySelectorAll('remix-tab').forEach(tab => { if (tab.id === id) tab.remove() })
    filetabs.tabs = filetabs.tabs.filter(tab => tab.id !== id)
    if (filetabs.active === id) filetabs.active = filetabs.tabs[filetabs.tabs.length - 1]?.id
  }
  filetabs.addTab = data => {
    filetabs.tabs.push(data); filetabs.active = data.id
    const tab = document.createElement('remix-tab')
    tab.id = data.id; tab.className = 'nav-link'; tab.setAttribute('active', '')
    tab.innerHTML = '<div title="source"><span class="title"></span><span class="close"></span></div>'
    tab.querySelector('.title').textContent = data.title
    // Match remix-tabs 1.1.3's actual public event order: non-bubbling
    // child `closed`, remove the tab, then emit `tabClosed` on its owner.
    tab.querySelector('.close').onclick = () => tab.dispatchEvent(new window.CustomEvent('closed', { detail: data.id }))
    tab.addEventListener('closed', () => {
      filetabs.removeTab(data.id)
      filetabs.dispatchEvent(new window.CustomEvent('tabClosed', { detail: data.id }))
    })
    filetabs.appendChild(tab)
  }
  tabs.addTab('home', 'Home', () => {}, () => { closed.push('home'); tabs.removeTab('home') })
  manager.events.emit('currentFileChanged', 'only.txt')
  tabs.applyTabAlignmentStyles()
  const click = (entry = 'pointer', name = 'qa/only.txt') => {
    if (entry === 'legacy') {
      const legacy = document.createElement('div')
      legacy.className = 'file'
      legacy.innerHTML = '<span class="name"></span><button class="remove">Close</button>'
      legacy.querySelector('.name').textContent = name
      filetabs.appendChild(legacy)
      legacy.querySelector('.remove').click()
      legacy.remove()
    } else {
      const close = [...filetabs.querySelectorAll('remix-tab')].find(tab => tab.id === name).querySelector('.close')
      if (entry === 'keyboard') close.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      else close.click()
    }
  }
  return { state, manager, tabs, filetabs, saved, closed, opened, discarded, errors, finish, click, cleanup: () => view.remove() }
}

test('real tab-close events and legacy close controls wait for the durable save before removing a source tab', async () => {
  for (const entry of ['pointer', 'keyboard', 'legacy']) {
    const f = fixture()
    try {
      f.click(entry)
      await flush()
      assert.deepEqual(f.saved, ['dirty text'], entry + ' reaches checked persistence')
      assert.deepEqual(f.closed, [], entry + ' has not removed the source while persistence is pending')
      assert.ok(f.filetabs.querySelector('remix-tab[id="qa/only.txt"]'))
      f.click(entry); await flush()
      assert.equal(f.saved.length, 1, 'a repeated close does not create a second pending save')
      f.finish(); await flush()
      assert.deepEqual(f.closed, ['only.txt'])
      assert.deepEqual(f.discarded, ['only.txt'], 'only a durably closed session is discarded')
      assert.equal(f.filetabs.querySelector('remix-tab[id="qa/only.txt"]'), null)
      assert.deepEqual(f.errors, [])
    } finally { f.cleanup() }
  }
})

test('failed save, later typing and changed editor or workspace identities keep the tab and current bytes', async () => {
  for (const scenario of ['save-error', 'typing', 'workspace', 'generation', 'session', 'handler']) {
    const f = fixture()
    try {
      f.click(); await flush()
      if (scenario === 'typing') f.state.content = 'newer typed bytes'
      if (scenario === 'workspace') f.state.workspace = 'B'
      if (scenario === 'generation') f.state.generation++
      if (scenario === 'session') f.state.current = f.state.editorPath = 'other.txt'
      if (scenario === 'handler') f.tabs._handlers['qa/only.txt'] = { close: () => assert.fail('must not close a replacement tab') }
      const retained = f.state.content
      f.finish(scenario === 'save-error' ? new Error('native save failed') : undefined)
      await flush()
      assert.deepEqual(f.closed, [], scenario)
      assert.deepEqual(f.discarded, [], scenario + ' retains the editor session')
      assert.ok(f.filetabs.querySelector('remix-tab[id="qa/only.txt"]'), scenario)
      assert.equal(f.state.content, retained, scenario)
      assert.equal(f.errors.length, 1, scenario + ' supplies actionable feedback')
      assert.match(f.errors[0].body, /Save or retry, then close the tab again/)
    } finally { f.cleanup() }
  }
})

test('inactive, read-only, Review and plugin tab closes retain their ordinary behavior', async () => {
  for (const scenario of ['inactive', 'read-only', 'review', 'plugin']) {
    const f = fixture()
    try {
      if (scenario === 'inactive') {
        f.state.current = f.state.editorPath = 'other.txt'
        f.manager.events.emit('currentFileChanged', 'other.txt')
      }
      if (scenario === 'read-only') f.state.readOnly = true
      if (scenario === 'review') f.state.review = true
      f.click('pointer', scenario === 'plugin' ? 'home' : 'qa/only.txt')
      await flush()
      assert.deepEqual(f.saved, [], scenario + ' does not write unrelated/read-only bytes')
      assert.deepEqual(f.closed, [scenario === 'plugin' ? 'home' : 'only.txt'])
      assert.deepEqual(f.discarded, scenario === 'plugin' ? [] : ['only.txt'])
      assert.equal(f.state.content, 'dirty text', scenario)
      assert.deepEqual(f.errors, [], scenario)
      if (scenario === 'inactive') {
        assert.deepEqual(f.opened, [], 'inactive close never rereads the unrelated current editor')
        assert.equal(f.state.otherContent, 'unrelated dirty text')
      }
    } finally { f.cleanup() }
  }
})

test('Review, read-only and inactive dirty sessions are compared with provider bytes and never discarded or written', async () => {
  for (const scenario of ['review', 'read-only', 'inactive']) {
    const f = fixture()
    try {
      f.state.savedContent = 'older saved bytes'
      if (scenario === 'review') f.state.review = true
      if (scenario === 'read-only') f.state.readOnly = true
      if (scenario === 'inactive') {
        f.state.current = f.state.editorPath = 'other.txt'
        f.manager.events.emit('currentFileChanged', 'other.txt')
      }
      f.click(); await flush()
      assert.deepEqual(f.saved, [], scenario + ' never writes protected or unrelated content')
      assert.deepEqual(f.closed, [], scenario + ' keeps the dirty source tab')
      assert.deepEqual(f.discarded, [], scenario + ' retains the draft session')
      assert.ok(f.filetabs.querySelector('remix-tab[id="qa/only.txt"]'))
      assert.equal(f.state.content, 'dirty text')
      assert.deepEqual(f.opened, [], 'must not reread another current editor')
      assert.equal(f.errors.length, 1)
      assert.match(f.errors[0].body, /This file has unsaved changes/)
    } finally { f.cleanup() }
  }
})
