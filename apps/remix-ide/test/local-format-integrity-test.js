/* Copyright 2026 [TronIDE]. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const Module = require('node:module')
// Reuse the native platform harness, not copied production implementations.
const native = path.join(__dirname, 'frontend-incremental-fixes-test.js')
const source = fs.readFileSync(native, 'utf8')
const harness = new Module(native, module)
harness.filename = native; harness.paths = Module._nodeModulePaths(path.dirname(native))
harness._compile(source.slice(0, source.indexOf('\ntest(')) + '\nmodule.exports = {loadSource,FileProvider,FileManager};', native)
const { loadSource, FileProvider, FileManager } = harness.exports
const root = path.resolve(__dirname, '../../..')
const recovery = loadSource(path.join(root, 'libs/remixd/src/staging-recovery.ts'))
const utils = loadSource(path.join(root, 'libs/remixd/src/utils.ts'), { './staging-recovery': recovery })
const atomicWrite = loadSource(path.join(root, 'libs/remixd/src/atomic-write.ts'), { './staging-recovery': recovery })
const { RemixdClient } = loadSource(path.join(root, 'libs/remixd/src/services/remixdClient.ts'), { '../utils': utils, '../atomic-write': atomicWrite, '../staging-recovery': recovery })
const RemixDProvider = loadSource('app/files/remixDProvider.js', { './fileProvider': FileProvider })
const { formatSource } = loadSource(path.join(root, 'libs/remix-ui/file-explorer/src/lib/code-formatter.ts'))

async function localFixture (run) {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tronide-format-test-')))
  const client = new RemixdClient()
  client.sharedFolder(directory); client.emit = () => {}
  const methods = []; const events = new Map()
  const appManager = { on: (_, name, fn) => events.set(name, fn), call: async (_, method, ...args) => { methods.push(method); return client[method](...args) } }
  const provider = new RemixDProvider(appManager)
  await new Promise((resolve, reject) => provider.init(error => error ? reject(error) : resolve()))
  const manager = Object.create(FileManager.prototype)
  let buffer
  manager.fileProviderOf = () => provider
  manager.limitPluginScope = value => value
  manager.currentFile = () => 'localhost/A.sol'
  manager.emit = () => {}
  manager.editor = { currentContent: () => buffer, setText: value => { buffer = value } }
  const fixture = { directory, client, provider, manager, methods, events, appManager, edit: value => { buffer = value }, buffer: () => buffer }
  try { await run(fixture) } finally {
    // Only owned fixture files; never recursively remove a user directory.
    for (const file of fs.readdirSync(directory)) fs.unlinkSync(path.join(directory, file))
    fs.rmdirSync(directory)
  }
}

for (const [ext, input, marker] of [
  ['sol', 'pragma solidity ^0.8.6; contract A{uint256 x;}', 'contract A {'],
  ['js', 'const x={answer:42};', 'const x ='], ['ts', 'const x:number=42;', 'x: number'], ['json', '{"answer":42}', '"answer": 42']
]) {
  test(`R3-04: real daemon ${ext} compare/write formats disk and live buffer`, async () => {
    await localFixture(async h => {
      const name = `A.${ext}`; const filename = path.join(h.directory, name)
      fs.writeFileSync(filename, input); h.edit(input); h.manager.currentFile = () => `localhost/${name}`
      const context = await h.provider.captureFormatContext()
      const formatted = await formatSource(name, input)
      await h.manager._writeFileIfUnchanged(`localhost/${name}`, formatted, input, context)
      assert.ok(fs.readFileSync(filename, 'utf8').includes(marker))
      assert.equal(h.buffer(), formatted)
      assert.ok(!h.methods.includes('set'), 'format never falls back to an unconditional write')
    })
  })
}

test('R3-04: external edits, stale connection and legacy daemon fail closed', async () => {
  await localFixture(async h => {
    const file = path.join(h.directory, 'A.sol'); fs.writeFileSync(file, 'original'); h.edit('original')
    let context = await h.provider.captureFormatContext()
    fs.writeFileSync(file, 'external edit')
    await assert.rejects(h.manager._writeFileIfUnchanged('localhost/A.sol', 'formatted', 'original', context), error => error.code === 'AI_FILE_CHANGED')
    assert.equal(fs.readFileSync(file, 'utf8'), 'external edit'); assert.equal(h.buffer(), 'original')
    fs.writeFileSync(file, 'original'); context = await h.provider.captureFormatContext(); h.events.get('rootFolderChanged')()
    await assert.rejects(h.manager._writeFileIfUnchanged('localhost/A.sol', 'formatted', 'original', context), error => error.code === 'AI_FILE_CHANGED')
    assert.equal(fs.readFileSync(file, 'utf8'), 'original')
    h.appManager.call = async () => { throw new Error('unknown method') }
    await assert.rejects(h.provider.captureFormatContext(), error => error.code === 'FORMAT_PROVIDER_UNSUPPORTED')
  })
})

test('R3-04: late editor edits survive an asynchronous daemon acknowledgement', async () => {
  await localFixture(async h => {
    fs.writeFileSync(path.join(h.directory, 'A.sol'), 'original'); h.edit('original')
    const context = await h.provider.captureFormatContext()
    const call = h.appManager.call
    let release; let received
    const waiting = new Promise(resolve => { received = resolve })
    h.appManager.call = async (...args) => {
      const result = await call(...args)
      if (args[1] === 'setIfUnchanged') { received(); await new Promise(resolve => { release = resolve }) }
      return result
    }
    const pending = h.manager._writeFileIfUnchanged('localhost/A.sol', 'formatted', 'original', context)
    await waiting; h.edit('later editor changes'); release()
    await assert.rejects(pending, error => error.code === 'AI_FILE_CHANGED' && error.fileWritten)
    assert.equal(h.buffer(), 'later editor changes')
  })
})

test('R3-04: daemon rejects old root tokens, read-only mode, symlinks and out-of-root paths', async () => {
  await localFixture(async h => {
    const file = path.join(h.directory, 'A.sol'); fs.writeFileSync(file, 'original')
    const args = { path: 'A.sol', content: 'formatted', expectedContent: 'original', mutationToken: h.client.getMutationContext() }
    h.client.sharedFolder(h.directory)
    assert.equal(await h.client.setIfUnchanged(args), false)
    args.mutationToken = h.client.getMutationContext()
    h.client.readOnly = true; await assert.rejects(h.client.setIfUnchanged(args), /read-only/); h.client.readOnly = false
    await assert.rejects(h.client.setIfUnchanged({ ...args, path: '../outside.sol' }), /outside/)
    fs.symlinkSync(file, path.join(h.directory, 'link.sol'))
    await assert.rejects(h.client.setIfUnchanged({ ...args, path: 'link.sol' }), /Symbolic/)
    assert.equal(fs.readFileSync(file, 'utf8'), 'original')
  })
})

test('R3-04: queued ordinary saves cannot be overwritten by an older format', async () => {
  await localFixture(async h => {
    const file = path.join(h.directory, 'A.sol'); fs.writeFileSync(file, 'original')
    const saved = h.client.set({ path: 'A.sol', content: 'newer save' })
    const formatted = h.client.setIfUnchanged({ path: 'A.sol', expectedContent: 'original', content: 'formatted', mutationToken: h.client.getMutationContext() })
    await saved; assert.equal(await formatted, false)
    assert.equal(fs.readFileSync(file, 'utf8'), 'newer save')
  })
})
