'use strict'
const test = require('tape')
const { WorkspaceEditorSessions } = require('../src/lib/workspace-editor-sessions')

test('workspace tab sessions isolate names, restore active files and skip missing files', async t => {
  const sessions = new WorkspaceEditorSessions()
  sessions.remember('A', { 'Alpha.sol': true, '中文.md': true, 'gone.sol': true }, 'Alpha.sol')
  sessions.remember('B', { 'Beta.sol': true }, 'Beta.sol')
  let current = ''; const opened = []
  const host = { isFile: async path => path !== 'gone.sol', openFile: async path => { opened.push(path); current = path; return true }, currentFile: () => current }
  await sessions.restore('A', host, () => true)
  t.deepEqual(opened, ['Alpha.sol', '中文.md', 'Alpha.sol'], 'original files and active file restored, missing file skipped')
  sessions.rename('A', 'Renamed')
  t.notOk(sessions.sessions.has('A'), 'rename removes the old session key')
  t.ok(sessions.sessions.has('Renamed'), 'rename retains the session')
  sessions.forget('Renamed')
  t.notOk(sessions.sessions.has('Renamed'), 'delete clears the remembered session')
  opened.length = 0
  await sessions.restore('B', host, () => true)
  t.deepEqual(opened, ['Beta.sol'], 'B never opens files remembered for A')
  sessions.remember('B', {}, '')
  opened.length = 0
  await sessions.restore('B', host, () => true)
  t.deepEqual(opened, [], 'manually closed tabs stay closed')
  t.end()
})

test('late tab restoration cannot open a file in a newer workspace', async t => {
  const sessions = new WorkspaceEditorSessions()
  sessions.remember('A', { 'same.sol': true }, 'same.sol')
  let current = true; let opens = 0
  await sessions.restore('A', { isFile: async () => { current = false; return true }, openFile: async () => { opens++ } }, () => current)
  t.equal(opens, 0, 'workspace identity checked again after async lookup')
  t.end()
})

test('workspace tabs survive reload within a tab without saving source text', async t => {
  const data = new Map()
  const storage = { getItem: key => data.get(key), setItem: (key, value) => data.set(key, value) }
  const sessions = new WorkspaceEditorSessions(storage)
  sessions.remember('A', { 'one.sol': 'PRIVATE SOURCE', 'two.sol': true }, 'one.sol')
  t.notOk([...data.values()].join('').includes('PRIVATE SOURCE'), 'only filenames are persisted')
  const reloaded = new WorkspaceEditorSessions(storage)
  t.deepEqual(reloaded.sessions.get('A'), { files: ['one.sol', 'two.sol'], active: 'one.sol' })
  reloaded.rename('A', 'Renamed')
  t.notOk(new WorkspaceEditorSessions(storage).sessions.has('A'), 'rename persists without old name')
  reloaded.forget('Renamed')
  t.equal(new WorkspaceEditorSessions(storage).sessions.size, 0, 'deleted/recreated workspaces cannot reopen stale tabs')
  const unavailable = new WorkspaceEditorSessions({ getItem () { throw new Error('Denied') }, setItem () { throw new Error('Quota') } })
  unavailable.remember('A', { 'one.sol': true }, 'one.sol')
  t.ok(unavailable.sessions.has('A'), 'storage errors retain the memory-only fallback')
  t.end()
})

test('reload does not reopen remote or traversal paths from stored navigation', t => {
  const data = new Map()
  const storage = { getItem: key => data.get(key), setItem: (key, value) => data.set(key, value) }
  const sessions = new WorkspaceEditorSessions(storage)
  sessions.remember('A', { 'contracts/ok.sol': true, '../outside.sol': true, 'localhost/private.sol': true, 'https://example.com/a.sol': true }, '../outside.sol')
  t.deepEqual(new WorkspaceEditorSessions(storage).sessions.get('A'), { files: ['contracts/ok.sol'], active: '' })
  t.end()
})
