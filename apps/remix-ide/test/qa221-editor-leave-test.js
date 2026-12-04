'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { bindEditorStorageProtection } = require('../src/lib/workspace-storage/editor-protection')
const { createStorageService } = require('../src/lib/workspace-storage/bootstrap')

function fixture ({ legacy = false } = {}) {
  const targetWindow = new EventTarget()
  const targetDocument = new EventTarget()
  targetDocument.visibilityState = 'visible'
  let state = 'idle'
  let notify = () => {}
  const controller = { getStatus: () => ({ state }), subscribe: fn => { notify = fn; return () => {} } }
  const storage = createStorageService({ mode: legacy ? 'legacy-localstorage' : 'indexeddb-mirror', controller: legacy ? null : controller })
  const saved = []
  const editor = {
    currentSession: 'a.txt',
    sessions: { 'a.txt': {}, 'b.txt': {}, 'readonly.txt': {} },
    readOnlySessions: { 'readonly.txt': true },
    unsavedSessions: new Set(),
    editor: { setReadOnly () {} },
    triggerEvent: (name, args) => { saved.push(args[0]); editor.unsavedSessions.delete(args[0]) }
  }
  const detach = bindEditorStorageProtection(editor, storage, { targetWindow, targetDocument })
  return { editor, storage, saved, targetWindow, targetDocument, detach, setState: value => { state = value; notify({ state }) } }
}

for (const event of ['pagehide', 'hidden', 'visible']) {
  test(`QA221 #6: ${event} flushes only eligible drafts, not a clean or read-only file`, () => {
    const f = fixture()
    f.editor.unsavedSessions = new Set(['a.txt', 'b.txt', 'closed.txt', 'readonly.txt'])
    if (event === 'pagehide') f.targetWindow.dispatchEvent(new Event('pagehide'))
    else { f.targetDocument.visibilityState = event; f.targetDocument.dispatchEvent(new Event('visibilitychange')) }
    assert.deepEqual(f.saved, event === 'visible' ? [] : ['a.txt', 'b.txt'])
    f.detach()
    f.editor.unsavedSessions.add('a.txt')
    f.targetWindow.dispatchEvent(new Event('pagehide'))
    assert.deepEqual(f.saved, event === 'visible' ? [] : ['a.txt', 'b.txt'])
  })
}

for (const legacy of [false, true]) {
  test(`QA221 #6: ${legacy ? 'legacy' : 'IndexedDB'} unload warning covers unsaved editor bytes`, () => {
    const f = fixture({ legacy })
    assert.equal(f.storage.shouldWarnBeforeUnload(), false)
    f.editor.unsavedSessions.add('a.txt')
    assert.equal(f.storage.shouldWarnBeforeUnload(), true)
    f.editor.unsavedSessions.clear()
    assert.equal(f.storage.shouldWarnBeforeUnload(), false)
    if (!legacy) {
      f.setState('saving'); assert.equal(f.storage.shouldWarnBeforeUnload(), true)
      f.setState('failed'); assert.equal(f.storage.shouldWarnBeforeUnload(), true)
      f.setState('idle'); assert.equal(f.storage.shouldWarnBeforeUnload(), false)
    }
    f.detach()
    f.editor.unsavedSessions.add('a.txt')
    assert.equal(f.storage.shouldWarnBeforeUnload(), false)
  })
}

test('QA221 #6: save failure preserves warning, does not stop other drafts, and retry uses latest content', () => {
  const f = fixture()
  f.editor.unsavedSessions = new Set(['a.txt', 'b.txt'])
  const persisted = {}; const input = { 'a.txt': 'before', 'b.txt': 'other' }
  f.editor.get = path => input[path]
  f.editor.triggerEvent = (_, [path]) => {
    if (path === 'a.txt') throw new Error('save refused')
    persisted[path] = input[path]; f.editor.unsavedSessions.delete(path)
  }
  f.targetWindow.dispatchEvent(new Event('pagehide'))
  assert.deepEqual(persisted, { 'b.txt': 'other' })
  assert.equal(f.storage.shouldWarnBeforeUnload(), true)
  input['a.txt'] = 'newest'
  f.editor.triggerEvent = (_, [path]) => { persisted[path] = input[path]; f.editor.unsavedSessions.delete(path) }
  f.targetWindow.dispatchEvent(new Event('pagehide'))
  assert.equal(persisted['a.txt'], 'newest')
  assert.equal(f.storage.shouldWarnBeforeUnload(), false)
  f.detach()
})

test('QA221 #6: storage-paused and review-mode buffers remain dirty and are not flushed by lifecycle events', () => {
  const f = fixture()
  f.editor.unsavedSessions.add('a.txt')
  f.editor.storagePaused = true
  f.targetWindow.dispatchEvent(new Event('pagehide'))
  assert.deepEqual(f.saved, [])
  assert.equal(f.storage.shouldWarnBeforeUnload(), true)
  f.editor.storagePaused = false; f.editor.workspaceReviewMode = true
  f.targetWindow.dispatchEvent(new Event('pagehide'))
  assert.deepEqual(f.saved, [])
  assert.equal(f.storage.shouldWarnBeforeUnload(), true)
  f.editor.workspaceReviewMode = false
  f.targetWindow.dispatchEvent(new Event('pagehide'))
  assert.deepEqual(f.saved, ['a.txt'])
  assert.equal(f.storage.shouldWarnBeforeUnload(), false)
  f.detach()
})

// Run the production editor debounce and FileManager save callback, not a
// duplicate implementation of their dirty-state transitions.
const fs = require('node:fs')
const path = require('node:path')
function method (file, name, bindings = {}) {
  const source = fs.readFileSync(path.join(__dirname, file), 'utf8')
  const start = source.indexOf(`  ${name} (`)
  assert.ok(start >= 0)
  const text = source.slice(start, source.indexOf('\n  }', start) + 4)
  // eslint-disable-next-line no-new-func -- Execute the trusted repository method unchanged in a deterministic fixture.
  return new Function(...Object.keys(bindings), `return ({${text}}).${name}`)(...Object.values(bindings))
}
for (const at of [4999, 5000, 5001]) {
  test(`QA221 #6: actual debounce at ${at}ms protects drafts until the real save callback and durability finish`, () => {
    const f = fixture()
    let timer; let input = 'NEWEST'; let persisted = 'BASELINE'
    const callbacks = []; const writes = []
    f.targetWindow.setTimeout = (fn, delay) => { timer = { fn, delay }; return 1 }
    f.targetWindow.clearTimeout = () => { timer = null }
    const config = { get: () => 'a.txt' }
    Object.assign(f.editor, { get: () => input, current: () => 'a.txt', _deps: { config }, previousInput: persisted })
    const save = method('../src/app/files/fileManager.js', 'saveCurrentFile')
    const manager = {
      editor: f.editor,
      _deps: { config },
      emit () {},
      fileProviderOf: () => ({ set: (_, value, done) => { writes.push(value); callbacks.push(() => { persisted = value; done() }) } })
    }
    f.editor.triggerEvent = (_, args) => save.call(manager, args[0])
    const change = method('../src/app/editor/editor.js', '_onChange', { window: f.targetWindow })
    change.call(f.editor)
    assert.equal(timer.delay, 5000)
    if (at >= timer.delay) timer.fn()
    assert.equal(writes.length, at < 5000 ? 0 : 1)
    assert.equal(persisted, 'BASELINE')
    assert.equal(f.storage.shouldWarnBeforeUnload(), true)
    f.targetWindow.dispatchEvent(new Event('pagehide'))
    assert.ok(writes.length > 0)
    assert.ok(writes.every(value => value === 'NEWEST'))
    assert.equal(f.storage.shouldWarnBeforeUnload(), true)
    f.setState('saving')
    callbacks.splice(0).forEach(done => done())
    assert.equal(persisted, 'NEWEST')
    assert.equal(f.editor.unsavedSessions.size, 0)
    assert.equal(f.storage.shouldWarnBeforeUnload(), true)
    f.setState('idle')
    assert.equal(f.storage.shouldWarnBeforeUnload(), false)
    input = 'LATER'; change.call(f.editor)
    manager._workspaceRewriteLock = true
    const before = writes.length
    f.targetWindow.dispatchEvent(new Event('pagehide'))
    assert.equal(writes.length, before)
    assert.equal(f.storage.shouldWarnBeforeUnload(), true)
    manager._workspaceRewriteLock = false
    manager._workspaceTransitionLock = true
    f.targetWindow.dispatchEvent(new Event('pagehide'))
    assert.equal(writes.length, before)
    manager._workspaceTransitionLock = false
    f.targetWindow.dispatchEvent(new Event('pagehide'))
    assert.equal(writes.at(-1), 'LATER')
    callbacks.splice(0).forEach(done => done())
    assert.equal(persisted, 'LATER')
    assert.equal(f.storage.shouldWarnBeforeUnload(), false)
    f.detach()
  })
}

test('QA221 #6: multiple dirty sources are independently removable and a failed check warns safely', () => {
  const storage = createStorageService({ mode: 'legacy-localstorage' })
  assert.throws(() => storage.registerUnsavedChanges(null), TypeError)
  const removeClean = storage.registerUnsavedChanges(() => false)
  const removeDirty = storage.registerUnsavedChanges(() => true)
  assert.equal(storage.shouldWarnBeforeUnload(), true)
  removeClean(); assert.equal(storage.shouldWarnBeforeUnload(), true)
  removeDirty(); assert.equal(storage.shouldWarnBeforeUnload(), false)
  const removeError = storage.registerUnsavedChanges(() => { throw new Error('check failed') })
  assert.equal(storage.shouldWarnBeforeUnload(), true)
  removeError(); assert.equal(storage.shouldWarnBeforeUnload(), false)
})
