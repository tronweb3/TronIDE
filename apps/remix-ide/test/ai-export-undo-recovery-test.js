/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')
const { canonicalizeAIToolExecutionResult } = require('../../../libs/remix-code-reader/src/services/aiToolExecutionResult')
const { uiMessage } = require('../../../libs/remix-ui/i18n/runtime')
const { englishMessage } = require('../../../libs/remix-ui/i18n/messages')

// Run the actual production Undo branch. The adapter models filesystem reads,
// accepted writes and failures; it does not reproduce the Undo implementation.
const chatFile = path.resolve(__dirname, '../../../libs/remix-code-reader/src/components/Chat/index.js')
const source = fs.readFileSync(chatFile, 'utf8')
const start = source.indexOf("    if (name === 'undo_last_change') {")
const end = source.indexOf("    if (name === 'run_tests') {", start)
assert.ok(start > 0 && end > start)
const loaded = new Module(chatFile, module)
loaded.filename = chatFile
loaded.paths = Module._nodeModulePaths(path.dirname(chatFile))
loaded._compile(ts.transpileModule('module.exports = async function (name, uiMessage, englishMessage) { const { plugin } = this.props;\n' + source.slice(start, end) + '\n}', { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText, chatFile)
const execute = loaded.exports

function fixture () {
  const files = new Map([['out/new.txt', 'GENERATED NEW'], ['out/old.txt', 'GENERATED OLD'], ['out/second.txt', 'GENERATED SECOND']])
  const entry = {
    op: 'exported',
    dir: 'out',
    workspace: 'qa',
    mutationContext: {},
    written: [...files.keys()],
    writtenContents: [...files].map(([path, content]) => ({ path, content })),
    prev: [{ path: 'out/old.txt', content: 'ORIGINAL OLD' }, { path: 'out/second.txt', content: 'ORIGINAL SECOND' }, { path: 'out/stale.txt', content: 'ORIGINAL STALE' }]
  }
  const calls = []
  let before = async () => {}
  let after = async () => {}
  let approved = true
  let workspace = 'qa'
  const chat = {
    _aiUndoStack: [entry],
    _wsName: async () => workspace,
    _workspaceScopeError: async expected => expected === workspace ? null : 'Workspace changed',
    _fileMutationScopeError: async () => null,
    _confirmToolAction: async () => approved,
    props: {
      plugin: {
        call: async (plugin, method, target, content) => {
          assert.equal(plugin, 'fileManager')
          if (method === 'exists') return files.has(target)
          if (method === 'readFile') return files.get(target)
          assert.ok(['remove', 'writeFile'].includes(method), method)
          calls.push({ method, path: target, content: method === 'writeFile' ? content : undefined })
          if (await before(method, target, content) === false) return false
          if (method === 'remove') files.delete(target)
          else files.set(target, content)
          await after(method, target, content)
          return true
        }
      }
    }
  }
  return {
    files,
    entry,
    calls,
    chat,
    before: callback => { before = callback },
    after: callback => { after = callback },
    approve: value => { approved = value },
    workspace: value => { workspace = value },
    run: async () => canonicalizeAIToolExecutionResult('undo_last_change', await execute.call(chat, 'undo_last_change', uiMessage, englishMessage))
  }
}

test('normal exported Undo removes generated files, restores originals and consumes its entry', async () => {
  const h = fixture()
  assert.equal((await h.run()).ok, true)
  assert.deepEqual([...h.files], [['out/old.txt', 'ORIGINAL OLD'], ['out/second.txt', 'ORIGINAL SECOND'], ['out/stale.txt', 'ORIGINAL STALE']])
  assert.equal(h.chat._aiUndoStack.length, 0)
})

test('partial restore failure retains only unresolved original bytes and does not replay completed files', async () => {
  const h = fixture()
  h.before(async (method, target) => { if (target === 'out/old.txt') throw new Error('one restore failed') })
  const first = await h.run()
  assert.equal(first.ok, false)
  assert.equal(h.files.get('out/old.txt'), 'GENERATED OLD')
  assert.equal(h.files.get('out/second.txt'), 'ORIGINAL SECOND')
  assert.equal(h.chat._aiUndoStack.length, 1)
  assert.deepEqual(h.entry.written, ['out/old.txt'])
  assert.deepEqual(h.entry.prev, [{ path: 'out/old.txt', content: 'ORIGINAL OLD' }])
  h.calls.length = 0
  h.before(async () => {})
  assert.equal((await h.run()).ok, true)
  assert.equal(h.files.get('out/old.txt'), 'ORIGINAL OLD')
  assert.deepEqual(h.calls.map(call => call.path), ['out/old.txt'])
  assert.equal(h.chat._aiUndoStack.length, 0)
})

test('explicit false remove and restore results retain recovery just like thrown provider failures', async () => {
  for (const target of ['out/new.txt', 'out/old.txt', 'out/stale.txt']) {
    const h = fixture()
    h.before(async (_method, path) => path === target ? false : undefined)
    assert.equal((await h.run()).ok, false)
    assert.equal(h.chat._aiUndoStack.length, 1)
    assert.deepEqual([...new Set([...h.entry.written, ...h.entry.prev.map(file => file.path)])], [target])
    h.calls.length = 0
    h.before(async () => {})
    assert.equal((await h.run()).ok, true)
    assert.deepEqual(h.calls.map(call => call.path), [target])
    assert.equal(h.chat._aiUndoStack.length, 0)
  }
})

test('later human changes block recovery without losing original bytes or altering completed files', async () => {
  const h = fixture()
  h.before(async (_method, path) => { if (path === 'out/old.txt') throw new Error('retry later') })
  assert.equal((await h.run()).ok, false)
  h.before(async () => {})
  h.files.set('out/old.txt', 'LATER HUMAN EDIT')
  h.calls.length = 0
  assert.equal((await h.run()).ok, false)
  assert.equal(h.calls.length, 0)
  assert.equal(h.files.get('out/old.txt'), 'LATER HUMAN EDIT')
  assert.equal(h.chat._aiUndoStack.length, 1)
  assert.equal(h.entry.prev[0].content, 'ORIGINAL OLD')
  h.files.set('out/old.txt', 'GENERATED OLD')
  assert.equal((await h.run()).ok, true)
  assert.equal(h.files.get('out/old.txt'), 'ORIGINAL OLD')
})

test('a file changed while earlier Undo mutations await is preserved and remains recorded', async () => {
  const h = fixture()
  h.after(async (_method, path) => { if (path === 'out/new.txt') h.files.set('out/old.txt', 'EDIT DURING UNDO') })
  const result = await h.run()
  assert.equal(result.ok, false)
  assert.equal(h.files.get('out/old.txt'), 'EDIT DURING UNDO')
  assert.equal(h.calls.some(call => call.path === 'out/old.txt'), false)
  assert.equal(h.chat._aiUndoStack.length, 1)
  assert.deepEqual(h.entry.written, ['out/old.txt'])
  assert.equal(h.entry.prev[0].content, 'ORIGINAL OLD')
})

test('uncertain accepted write failure keeps recovery data and does not blindly overwrite on retry', async () => {
  const h = fixture()
  h.after(async (_method, path) => { if (path === 'out/old.txt') throw new Error('durability acknowledgement failed') })
  assert.equal((await h.run()).ok, false)
  assert.equal(h.files.get('out/old.txt'), 'ORIGINAL OLD')
  assert.equal(h.chat._aiUndoStack.length, 1)
  h.after(async () => {})
  h.calls.length = 0
  assert.equal((await h.run()).ok, false)
  assert.equal(h.calls.length, 0)
  assert.equal(h.entry.prev[0].content, 'ORIGINAL OLD')
})

test('cancelled approval and a different workspace never consume remaining recovery', async () => {
  const h = fixture()
  h.before(async (_method, path) => { if (path === 'out/old.txt') throw new Error('one restore failed') })
  assert.equal((await h.run()).ok, false)
  h.before(async () => {})
  h.calls.length = 0
  h.approve(false)
  assert.equal((await h.run()).ok, false)
  assert.equal(h.calls.length, 0)
  assert.equal(h.chat._aiUndoStack.length, 1)
  h.approve(true); h.workspace('other')
  assert.equal((await h.run()).ok, false)
  assert.equal(h.calls.length, 0)
  assert.equal(h.chat._aiUndoStack.length, 1)
})
