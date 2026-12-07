/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const native = path.join(__dirname, 'workspace-navigation-durability-test.js')
const prelude = fs.readFileSync(native, 'utf8').split('\ntest(')[0]
const harness = new Module(native, module)
harness.filename = native; harness.paths = Module._nodeModulePaths(path.dirname(native))
harness._compile(prelude + '\nmodule.exports = { fixture, mountWorkspace };', native)
const { fixture, mountWorkspace } = harness.exports
const tick = () => new Promise(resolve => setImmediate(resolve))
const deadline = 30000
async function setup () {
  const f = fixture()
  await f.manager.openFile('same.txt')
  f.editor.unsavedSessions = new Set(['same.txt'])
  f.manager.setReviewMode(true)
  return f
}
for (const change of ['buffer', 'review']) {
  test(`QA251 #28 checked Review save revalidates ${change} after its durable wait`, async () => {
    const f = await setup()
    let finish; let entered
    const waiting = new Promise(resolve => { entered = resolve })
    f.provider._workspaceStorage = () => ({ whenIdle: () => { entered(); return new Promise(resolve => { finish = resolve }) } })
    const pending = f.manager.saveCurrentFileChecked()
    const result = pending.then(value => ({ value }), error => ({ error }))
    await waiting
    let reads = 0
    const read = f.provider.get
    f.provider.get = (...args) => { reads++; return read(...args) }
    if (change === 'buffer') f.buffers.set('same.txt', 'LATE REVIEW INPUT')
    else f.manager._reviewMode = false // The real setter also invalidates the captured generation.
    finish()
    const outcome = await result
    assert.match(outcome.error?.message || '', /file changed while saving/i)
    assert.equal(reads, 0, 'do not read the stale snapshot after the durability boundary')
    assert.deepEqual(f.writes, [])
    assert.equal(f.editor.unsavedSessions.has('same.txt'), true)
  })
}
test('QA251 #28 local Review save rejects a mode change even without a browser generation', { timeout: 2000 }, async () => {
  const f = fixture()
  await f.manager.openFile('same.txt')
  // RemixD uses setWorkspaceReviewMode rather than the browser provider's
  // captureMutationContext/setReviewMode generation pair.
  f.manager.setMode('localhost')
  f.provider.type = 'localhost'
  delete f.provider.captureMutationContext
  f.manager._reviewMode = true
  let finish; let entered
  const reading = new Promise(resolve => { entered = resolve })
  f.provider.get = (_file, callback) => { finish = callback; entered() }
  const result = f.manager.saveCurrentFileChecked().then(value => ({ value }), error => ({ error }))
  await reading
  f.manager._reviewMode = false
  finish(null, 'A SAVED')
  const outcome = await result
  assert.match(outcome.error?.message || '', /file changed while saving/i)
  assert.deepEqual(f.writes, [])
  assert.equal(f.editor.get('same.txt'), 'A SAVED')
})
test('QA250 #52 Review navigation bounds storage before a cold destination can wait on it', async t => {
  const f = await setup()
  const view = await mountWorkspace(f)
  let finish
  const durability = new Promise(resolve => { finish = resolve })
  let targetReads = 0
  f.provider._workspaceStorage = () => ({ whenIdle: () => durability })
  f.provider.prepareWorkspace = async () => { targetReads++; await durability }
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let outcome
  const pending = view.request.setWorkspace('B').then(value => { outcome = { value } }, error => { outcome = { error } })
  try {
    await tick(); t.mock.timers.tick(deadline); await tick()
    assert.equal(outcome?.error?.code, 'WORKSPACE_STORAGE_WAIT_TIMEOUT')
    assert.equal(targetReads, 0, 'an earlier cold-load durability wait cannot bypass the deadline')
    assertPreserved(f)
    finish(); await pending; await tick()
    assertPreserved(f)
    await view.request.setWorkspace('B')
    assert.equal(f.state.workspace, 'B')
    assert.equal(targetReads, 1)
  } finally { finish(); await pending; await view.close() }
})
const entryPoints = {
  navigation: f => f.manager.prepareWorkspaceChange(),
  checkedSave: f => f.manager.saveCurrentFileChecked(),
  reviewExit: f => f.manager.setReviewMode(false)
}
function assertPreserved (f) {
  assert.equal(f.state.workspace, 'A')
  assert.equal(f.manager._reviewMode, true)
  assert.equal(f.editor.get('same.txt'), 'A SAVED')
  assert.equal(f.editor.unsavedSessions.has('same.txt'), true)
  assert.ok(f.manager.openedFiles['same.txt'])
  assert.deepEqual(f.writes, [])
  assert.equal(Boolean(f.manager._workspaceTransitionLock), false)
  assert.equal(f.manager._workspaceMutationOwner == null, true)
}
for (const [name, invoke] of Object.entries(entryPoints)) {
  test(`QA250 #52 ${name}: storage rejection is actionable and preserves buffers`, async () => {
    const f = await setup()
    const original = new Error('RAW_SYNTHETIC_STORAGE_DIAGNOSTIC')
    f.provider._workspaceStorage = () => ({ whenIdle: () => Promise.reject(original) })
    await assert.rejects(invoke(f), error => {
      assert.equal(error.code, 'WORKSPACE_STORAGE_WAIT_FAILED')
      assert.equal(error.cause, original)
      assert.match(error.message, /Retry local save/)
      assert.doesNotMatch(error.message, /RAW_SYNTHETIC/)
      return true
    })
    assertPreserved(f)
    f.provider._workspaceStorage = () => ({ whenIdle: async () => {} })
    await invoke(f)
    assert.deepEqual(f.writes, [])
  })
  for (const completedAt of [deadline - 1, deadline, deadline + 1]) {
    test(`QA250 #52 ${name}: durable completion at ${completedAt}ms respects the navigation deadline`, async t => {
      const f = await setup()
      let finish
      const durability = new Promise(resolve => { finish = resolve })
      f.provider._workspaceStorage = () => ({ whenIdle: () => durability })
      t.mock.timers.enable({ apis: ['setTimeout'] })
      let outcome
      const pending = invoke(f).then(value => { outcome = { value } }, error => { outcome = { error } })
      await tick()
      t.mock.timers.tick(deadline - 1); await tick()
      assert.equal(outcome, undefined, 'must wait for durability, not the synchronous mirror')
      if (completedAt < deadline) {
        finish(); await pending
        assert.equal(outcome.error, undefined)
      } else {
        t.mock.timers.tick(1); await tick()
        assert.ok(outcome?.error, 'pending storage must not strand the UI at the deadline')
        assert.equal(outcome.error.code, 'WORKSPACE_STORAGE_WAIT_TIMEOUT')
        assert.match(outcome.error.message, /still saving|timed out/)
        assertPreserved(f)
        if (completedAt > deadline) t.mock.timers.tick(1)
        finish(); await pending; await tick()
        assertPreserved(f)
        await invoke(f)
      }
      assert.deepEqual(f.writes, [])
      t.mock.timers.tick(deadline + 1); await tick()
      assert.equal(f.state.workspace, 'A', 'the old timeout cannot trigger a later switch')
    })
  }
}
