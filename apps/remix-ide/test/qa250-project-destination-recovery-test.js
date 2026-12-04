/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test'); const assert = require('node:assert/strict'); const fs = require('node:fs'); const path = require('node:path'); const Module = require('node:module'); const EventEmitter = require('node:events')
const native = path.join(__dirname, 'frontend-incremental-fixes-test.js'); const source = fs.readFileSync(native, 'utf8'); const harness = new Module(native, module)
harness.filename = native; harness.paths = Module._nodeModulePaths(path.dirname(native)); harness._compile(source.slice(0, source.indexOf('\ntest(')) + '\nmodule.exports={loadSource,FileProvider};', native)
const { FileProvider } = harness.exports
const BrowserFS = require('../src/assets/js/browserfs.min.js')
const nativeRemove = BrowserFS.BFSRequire('fs').rmdirSync
const recovery = require('../src/lib/project-import-workspace')
const { recoveryReviewEntries } = require('../src/app/ui/landing-page/workspace-recovery-review')
async function fixture () {
  await new Promise((resolve, reject) => BrowserFS.configure({ fs: 'InMemory' }, error => error ? reject(error) : resolve()))
  const disk = BrowserFS.BFSRequire('fs'); disk.rmdirSync = nativeRemove; window.remixFileSystem = disk; window.tronideWorkspaceStorage = null
  disk.mkdirSync('/.workspaces'); disk.mkdirSync('/.workspaces/previous'); disk.writeFileSync('/.workspaces/previous/keep.txt', 'original source')
  const browser = new FileProvider('browser'); let selected = 'previous'; let valid = true; let commits = 0
  browser._completeStorageMutation = async () => { commits++ }
  const workspace = { workspacesPath: '.workspaces', getWorkspace: () => selected }
  const manager = { _deps: { workspaceExplorer: workspace }, assertWorkspaceMutationToken: token => { assert.equal(token, 214); if (!valid) throw new Error('stale lease') }, call: async (plugin, method, name, event, sync, token) => { assert.equal(plugin, 'filePanel'); if (method === 'getWorkspaces') return []; assert.equal(method, 'setWorkspace'); assert.equal(event, true); assert.equal(sync, true); manager.assertWorkspaceMutationToken(token); selected = name } }
  const panel = { _deps: { fileManager: manager, fileProviders: { browser, workspace } } }
  return { disk, manager, panel, browser, select: value => { selected = value }, selected: () => selected, invalidate: () => { valid = false }, commits: () => commits }
}
for (const mode of ['empty', 'late-file', 'failed-allocation-commit', 'failed-cleanup-commit', 'stale-lease', 'changed-filesystem', 'no-previous', 'success']) {
  test(`QA250 #264 native empty-only project destination recovery: ${mode}`, async () => {
    const h = await fixture()
    if (mode === 'failed-allocation-commit') h.browser._completeStorageMutation = async () => { throw new Error('allocation quota') }
    if (mode === 'failed-allocation-commit') await assert.rejects(recovery.allocate(h.panel, 'destination', 214), /allocation quota/)
    else await recovery.allocate(h.panel, 'destination', 214)
    h.select('destination')
    if (mode === 'late-file') {
      const remove = h.disk.rmdirSync.bind(h.disk)
      h.disk.rmdirSync = directory => { h.disk.writeFileSync(directory + '/late.txt', 'new independent edit'); return remove(directory) }
    }
    if (mode === 'failed-cleanup-commit') h.browser._completeStorageMutation = async () => { throw new Error('cleanup quota') }
    if (mode === 'stale-lease') h.invalidate()
    if (mode === 'changed-filesystem') window.remixFileSystem = {}
    const result = await recovery.finish(h.manager, 214, mode === 'no-previous' ? null : 'previous', mode === 'success')
    assert.equal(h.disk.readFileSync('/.workspaces/previous/keep.txt', 'utf8'), 'original source')
    if (mode === 'empty') { assert.equal(result.removed, true); assert.equal(h.selected(), 'previous'); assert.equal(h.disk.existsSync('/.workspaces/destination'), false); assert.deepEqual(result.messages, []) } else if (mode === 'success') { assert.equal(result.completed, true); assert.equal(h.selected(), 'destination'); assert.equal(h.disk.existsSync('/.workspaces/destination'), true) } else {
      assert.equal(result.removed, false); assert.ok(result.messages.length)
      assert.equal(h.disk.existsSync('/.workspaces/destination'), mode !== 'failed-cleanup-commit')
      if (mode === 'late-file') assert.equal(h.disk.readFileSync('/.workspaces/destination/late.txt', 'utf8'), 'new independent edit')
      if (['late-file', 'failed-allocation-commit', 'failed-cleanup-commit'].includes(mode)) assert.equal(h.selected(), 'previous')
      if (mode === 'stale-lease' || mode === 'changed-filesystem' || mode === 'no-previous') assert.equal(h.selected(), 'destination')
    }
    assert.equal(await recovery.finish(h.manager, 214, 'previous', false), null, 'receipts cannot be replayed')
  })
}
test('QA250 #264 actual native mkdir collision cannot acquire cleanup ownership', async () => {
  const h = await fixture(); h.disk.mkdirSync('/.workspaces/destination'); h.disk.writeFileSync('/.workspaces/destination/late.txt', 'existing destination')
  await assert.rejects(recovery.allocate(h.panel, 'destination', 214), /already exists/)
  assert.equal(await recovery.finish(h.manager, 214, 'previous', false), null)
  assert.equal(h.disk.readFileSync('/.workspaces/destination/late.txt', 'utf8'), 'existing destination'); assert.equal(h.selected(), 'previous')
})
test('QA250 #264 restored previous workspace can review both retained and missing import destinations', async () => {
  const h = await fixture(); h.disk.mkdirSync('/.workspaces/destination')
  const entries = [{ workspace: 'destination', summary: { previousWorkspace: 'previous' } }, { workspace: 'missing', summary: { previousWorkspace: 'previous' } }, { workspace: 'unrelated', summary: {} }]
  h.manager.getWorkspaceRecoveryState = () => entries
  // Unrelated existing workspace is excluded, not mistaken for a missing import.
  h.disk.mkdirSync('/.workspaces/unrelated')
  const rows = recoveryReviewEntries(h.manager, 'previous')
  assert.deepEqual(rows.map(row => [row.workspace, row.destinationMissing]), [['destination', false], ['missing', true]])
})

test('QA250 #264 a foreign token cannot consume a native allocation receipt', async () => {
  const h = await fixture(); await recovery.allocate(h.panel, 'destination', 214); h.select('destination')
  assert.equal(await recovery.finish(h.manager, 999, 'previous', false), null)
  assert.equal(h.disk.existsSync('/.workspaces/destination'), true)
  const result = await recovery.finish(h.manager, 214, 'previous', false)
  assert.equal(result.removed, true); assert.equal(h.selected(), 'previous')
})

test('QA250 #264 a second allocation cannot replace the active receipt', async () => {
  const h = await fixture(); await recovery.allocate(h.panel, 'destination', 214)
  await assert.rejects(recovery.allocate(h.panel, 'other', 214), /already allocated/)
  assert.equal(h.disk.existsSync('/.workspaces/other'), false)
  h.select('destination'); assert.equal((await recovery.finish(h.manager, 214, 'previous', false)).removed, true)
})
test('QA250 #264 a missing previous workspace is not silently recreated', async () => {
  const h = await fixture(); await recovery.allocate(h.panel, 'destination', 214); h.select('destination')
  h.disk.renameSync('/.workspaces/previous', '/.workspaces/moved')
  const result = await recovery.finish(h.manager, 214, 'previous', false)
  assert.equal(result.removed, false); assert.equal(result.restored, false); assert.equal(h.selected(), 'destination')
  assert.equal(h.disk.existsSync('/.workspaces/previous'), false); assert.equal(h.disk.readFileSync('/.workspaces/moved/keep.txt', 'utf8'), 'original source')
})
