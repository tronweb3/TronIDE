/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const browserFS = require('../src/assets/js/browserfs.min.js')
const factory = require('../src/lib/workspace-storage/browserfs-factory')
const filename = path.resolve(__dirname, '../src/lib/workspace-storage/bootstrap.js')

// main.startWorkbench exposes this filesystem to plugins only after bootstrap
// resolves. Assert that public readiness boundary, not a private call count.
// FilePanel later prepares again; this does not claim a visible UI regression.
async function fixture (saved, names) {
  const backend = await factory.createInMemoryFileSystem(browserFS)
  const backing = factory.createDetachedFileSystem(browserFS, backend)
  backing.mkdirSync('/.workspaces')
  for (const name of names) {
    backing.mkdirSync('/.workspaces/' + name)
    backing.writeFileSync('/.workspaces/' + name + '/proof.txt', name + ' exact bytes\n')
  }
  const writes = []
  // Keep the backing-store reads asynchronous like IndexedDB; hydration must
  // not rely on an in-memory filesystem invoking its callbacks synchronously.
  for (const name of ['stat', 'readdir', 'readFile']) {
    const run = backend[name].bind(backend)
    backend[name] = (...args) => { const done = args.pop(); return run(...args, (...values) => queueMicrotask(() => done(...values))) }
  }
  for (const name of ['writeFile', 'mkdir', 'rename', 'unlink', 'rmdir']) {
    const run = backend[name].bind(backend)
    backend[name] = (...args) => { writes.push([name, args[0]]); return run(...args) }
  }
  const loaded = new Module(filename, module); loaded.filename = filename; loaded.paths = Module._nodeModulePaths(path.dirname(filename))
  const normal = loaded.require.bind(loaded)
  loaded.require = name => name === './migration'
    ? { ...normal(name), openOrMigrateWorkspaceStorage: async () => ({ fileSystem: backend, state: { phase: 'active' }, renamedPaths: [] }) }
    : normal(name)
  loaded._compile(fs.readFileSync(filename, 'utf8'), filename)
  const storage = { getItem: key => key === 'tronide.lastWorkspace' ? saved : null, setItem () {}, removeItem () {} }
  const targetWindow = { localStorage: storage, sessionStorage: storage }
  const service = await loaded.exports.bootstrapWorkspaceStorage({
    browserFS,
    targetWindow,
    storage,
    stateStore: { load: async () => ({ phase: 'active' }) },
    navigatorObject: { locks: { request: (_name, _options, fn) => Promise.resolve(fn({ name: 'isolated fixture lock' })) } }
  })
  return { service, filesystem: targetWindow.remixFileSystem, writes }
}
for (const saved of ['second', 'missing']) {
  test('QA251 #39 bootstrap publishes readable selected workspace before later panel preparation: ' + saved, async () => {
    const f = await fixture(saved, ['first', 'second'])
    try {
      const selected = saved === 'second' ? 'second' : 'first'
      const file = '/.workspaces/' + selected + '/proof.txt'
      let bytes
      assert.doesNotThrow(() => { bytes = f.filesystem.readFileSync(file, 'utf8') }, 'the public filesystem is ready when bootstrap resolves')
      assert.equal(bytes, selected + ' exact bytes\n')
      const inactive = selected === 'second' ? 'first' : 'second'
      assert.throws(() => f.filesystem.readFileSync('/.workspaces/' + inactive + '/proof.txt', 'utf8'), { code: 'TRONIDE_WORKSPACE_NOT_LOADED' })
      await f.service.prepareWorkspace(selected)
      assert.equal(f.filesystem.readFileSync(file, 'utf8'), bytes, 'later FilePanel preparation does not change content')
      assert.deepEqual(f.writes, [], 'readiness hydration must not rewrite the backing store')
    } finally { f.service.release() }
  })
}
test('QA251 #39 empty catalog remains available without inventing a selected workspace', async () => {
  const f = await fixture(null, [])
  try { assert.deepEqual(f.filesystem.readdirSync('/.workspaces'), []); assert.deepEqual(f.writes, []) } finally { f.service.release() }
})
