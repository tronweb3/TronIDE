'use strict'

const test = require('tape')
const { bindEditorStorageProtection } = require('../src/lib/workspace-storage/editor-protection')

test('storage failures pause editing until recovery without removing other read-only policies', t => {
  let notify
  let readOnly = false
  const saves = []
  const editor = { editor: { setReadOnly: value => { readOnly = value } }, readOnlySessions: {}, currentSession: 'a.sol', triggerEvent: event => saves.push(event) }
  const unsubscribe = bindEditorStorageProtection(editor, { subscribe: listener => { notify = listener; listener({ state: 'idle' }); return () => { notify = null } } })
  notify({ state: 'failed' })
  t.equal(readOnly, true, 'failed persistence actually prevents typing')
  t.equal(editor._aiInlineSequence, 1, 'pending inline writes are invalidated')
  t.equal(editor._aiCompleteSeq, 1, 'pending completions are invalidated')
  notify({ state: 'saving' })
  t.equal(readOnly, true, 'retry keeps editing paused until the durable commit')
  t.equal(saves.length, 0, 'no premature save while persistence is recovering')
  notify({ state: 'idle' })
  t.equal(readOnly, false, 'successful retry restores editable sessions')
  t.deepEqual(saves, ['requiringToSaveCurrentfile'], 'the newest buffered contents are flushed on recovery')
  editor.workspaceReviewMode = true
  notify({ state: 'failed' }); notify({ state: 'idle' })
  t.equal(readOnly, true, 'storage recovery does not turn off workspace review mode')
  editor.workspaceReviewMode = false
  editor.readOnlySessions['a.sol'] = true
  notify({ state: 'failed' }); notify({ state: 'idle' })
  t.equal(readOnly, true, 'storage recovery does not unlock read-only provider sessions')
  unsubscribe()
  t.equal(notify, null, 'subscription can be released')
  t.end()
})

test('QA217 recovery flushes every dirty session, including an inactive draft', t => {
  let notify
  const saved = []
  const editor = {
    editor: { setReadOnly () {} },
    currentSession: 'b.sol',
    sessions: { 'a.sol': {}, 'b.sol': {}, 'readonly.sol': {} },
    readOnlySessions: { 'readonly.sol': true },
    unsavedSessions: new Set(['a.sol', 'b.sol', 'closed.sol', 'readonly.sol']),
    triggerEvent: (event, args) => saved.push([event, args])
  }
  bindEditorStorageProtection(editor, { subscribe: listener => { notify = listener; return () => {} } })
  notify({ state: 'failed' }); notify({ state: 'saving' })
  t.equal(saved.length, 0, 'never writes before the failed transaction recovers')
  notify({ state: 'idle' })
  t.deepEqual(saved, [['requiringToSaveCurrentfile', ['a.sol']], ['requiringToSaveCurrentfile', ['b.sol']]], 'both editable live drafts are flushed, not closed or read-only sessions')
  t.end()
})

test('QA217 returned: reopening a dirty session cannot replace its draft, but clean sessions refresh', t => {
  const fs = require('node:fs')
  const source = fs.readFileSync(require('node:path').join(__dirname, '../src/app/editor/editor.js'), 'utf8')
  const method = name => {
    const start = source.indexOf('  ' + name + ' (')
    const end = source.indexOf('\n  }', start) + 4
    return require('node:vm').runInNewContext('({' + source.slice(start, end) + '}).' + name)
  }
  const open = method('open')
  const values = { 'a.sol': 'pending draft', 'b.sol': 'old clean bytes' }
  const editor = {
    sessions: Object.fromEntries(Object.keys(values).map(path => [path, { getValue: () => values[path], setValue: value => { values[path] = value } }])),
    get: method('get'),
    editor: { getSession: () => editor.sessions[editor.currentSession] },
    unsavedSessions: new Set(['a.sol']),
    _switchSession: path => { editor.currentSession = path }
  }
  open.call(editor, 'b.sol', 'new clean bytes')
  open.call(editor, 'a.sol', 'old persisted bytes')
  t.equal(values['a.sol'], 'pending draft', 'switch-back preserves unsaved text')
  t.equal(values['b.sol'], 'new clean bytes', 'clean files still receive external updates')
  t.equal(editor.currentSession, 'a.sol')
  t.end()
})
