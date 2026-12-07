/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')
const filename = require.resolve('./workspace-bundle-integrity-test.js')
const source = fs.readFileSync(filename, 'utf8')
const ast = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true)
const helper = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name.text === 'fixture')
assert.ok(helper)
const harness = new Module(filename, module)
harness.filename = filename; harness.paths = Module._nodeModulePaths(path.dirname(filename))
harness._compile(source.slice(0, source.indexOf('\ntest(')) + '\n' + helper.getText(ast) + '\nmodule.exports = { fixture, loadSource };', filename)
const { fixture: workspaceFixture, loadSource: baseLoadSource } = harness.exports
function loadSource (relative, stubs) {
  if (!process.env.TRONIDE_QA_GIST_SOURCE || relative !== process.env.TRONIDE_QA_GIST_TARGET) return baseLoadSource(relative, stubs)
  const filename = path.resolve(__dirname, '../src', relative)
  const loaded = new Module(filename, module); loaded.filename = filename; loaded.paths = Module._nodeModulePaths(path.dirname(filename))
  const normal = loaded.require.bind(loaded)
  loaded.require = name => Object.hasOwn(stubs, name) ? stubs[name] : normal(name)
  loaded._compile(ts.transpileModule(fs.readFileSync(process.env.TRONIDE_QA_GIST_SOURCE, 'utf8'), { fileName: filename, compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React } }).outputText, filename)
  return loaded.exports
}
function deferred () { let finish, fail; const promise = new Promise((resolve, reject) => { finish = resolve; fail = reject }); return { promise, resolve: finish, reject: fail } }
function fixture ({ confirm = true, pause = false, reject = false, unsavedOnly = false } = {}) {
  const h = workspaceFixture()
  const confirmations = []; const callbacks = []
  const batch = loadSource('app/files/batch-import.js', {
    '../ui/modal-dialog-custom': { confirm: (title, body, ok, cancel) => { confirmations.push(body.textContent); confirm ? ok() : cancel() } },
    '../../lib/helper': {}
  })
  const FileManager = loadSource('app/files/fileManager.js', {
    '@remixproject/engine': { Plugin: class {} },
    '../../../../../libs/remix-ui/i18n/react': {},
    'antd/lib/notification': {},
    '../../global/registry': {},
    '../ui/modal-dialog-custom': {},
    '../../lib/helper.js': {},
    './batch-import': batch
  })
  Object.setPrototypeOf(h.manager, FileManager.prototype)
  h.manager._deps.filesProviders = { workspace: h.provider }
  h.manager._getWorkspaceOperationJournal = () => null
  const applyPromises = []
  const apply = h.manager._applyProjectBundleItems.bind(h.manager)
  h.manager._applyProjectBundleItems = (...args) => {
    const pending = apply(...args)
    // Observe a rejected actual writer without changing its returned promise.
    // Otherwise a dropped-await mutant dies by unhandled rejection before the
    // caller's durability-ordering assertion can run after the lazy boundary.
    pending.catch(() => {})
    applyPromises.push(pending)
    return pending
  }
  const begun = deferred(); const durability = deferred(); let flushes = 0
  // Prevent a deliberately failed checkpoint from becoming an unobserved test rejection.
  durability.promise.catch(() => {})
  window.tronideWorkspaceStorage = {
    mode: 'indexeddb-mirror',
    assertWritable () {},
    checkpoint: h.checkpoint,
    whenDurable: async () => {
      if (++flushes === 1) {
        begun.resolve()
        if (pause) await durability.promise
        if (reject) throw new Error('synthetic IndexedDB quota failure')
      }
    }
  }
  if (unsavedOnly) h.edit('only unsaved edit')
  const content = unsavedOnly ? 'original A' : 'imported A'
  const start = (overrideContent = content) => h.manager.setBatchFiles({ '/A.sol': { content: overrideContent } }, 'workspace', true, (...args) => callbacks.push(args))
  return { ...h, start, callbacks, confirmations, begun: begun.promise, durability, applyPromises, flushes: () => flushes }
}

test('QA233 #3 workspace Gist callback and promise wait for the real durable CAS writer', async () => {
  const h = fixture({ pause: true }); let settled = false
  const pending = h.start().then(value => { settled = true; return value })
  try {
    await Promise.race([h.begun, pending])
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(settled, false, 'Gist must remain pending until the real durable writer acknowledges it')
    assert.equal(h.read('A.sol'), 'imported A', 'mirror write already happened')
    assert.deepEqual(h.callbacks, [])
    assert.ok(h.manager._workspaceMutationOwner, 'workspace lock held throughout durability')
    h.durability.resolve()
    assert.equal(await pending, true)
    assert.deepEqual(h.callbacks, [[null, true]])
    assert.equal(h.buffer(), 'imported A'); assert.equal(h.manager._workspaceMutationOwner, null)
  } finally { h.durability.resolve(); await Promise.allSettled([pending, ...h.applyPromises]) }
})
test('QA233 #3 failed persistence rolls back disk and buffer and never calls success', async () => {
  const h = fixture({ reject: true })
  await h.start()
  assert.equal(h.callbacks.length, 1)
  assert.ok(h.callbacks[0][0] instanceof Error)
  assert.match(h.callbacks[0][0].message, /import failed|restored/i)
  assert.equal(h.read('A.sol'), 'original A'); assert.equal(h.buffer(), 'original A')
  assert.equal(h.manager._workspaceMutationOwner, null)
})
for (const confirm of [false, true]) {
  test(`QA233 #4/#8b unsaved-only Gist conflict propagates explicit ${confirm ? 'approval' : 'cancellation'}`, async () => {
    const h = fixture({ confirm, unsavedOnly: true })
    assert.equal(await h.start(), confirm)
    assert.equal(h.confirmations.length, 1)
    assert.match(h.confirmations[0], /A.sol/)
    assert.deepEqual(h.callbacks, [[null, confirm]])
    assert.equal(h.buffer(), confirm ? 'original A' : 'only unsaved edit')
    assert.equal(h.read('A.sol'), 'original A')
    assert.equal(h.flushes(), confirm ? 1 : 0)
  })
}
test('QA233 #8b identical disk and buffer do not request replacement confirmation', async () => {
  const h = fixture()
  assert.equal(await h.start('original A'), true)
  assert.deepEqual(h.confirmations, [])
  assert.deepEqual(h.callbacks, [[null, true]])
  assert.equal(h.read('A.sol'), 'original A'); assert.equal(h.buffer(), 'original A')
})
for (const confirm of [false, true]) {
  test('QA251 #31 remote-only Gist change explains the differing versions: approval=' + confirm, async () => {
    const h = fixture({ confirm })
    assert.equal(h.read('A.sol'), 'original A'); assert.equal(h.buffer(), 'original A', 'no local unsaved edit caused this conflict')
    assert.equal(await h.start('remote changed A'), confirm)
    assert.equal(h.confirmations.length, 1)
    assert.match(h.confirmations[0], /The local and Gist versions differ\. Replace the local files with the Gist versions\?/)
    assert.doesNotMatch(h.confirmations[0], /These files have local changes/)
    assert.match(h.confirmations[0], /A\.sol/)
    assert.equal(h.read('A.sol'), confirm ? 'remote changed A' : 'original A')
    assert.equal(h.buffer(), confirm ? 'remote changed A' : 'original A')
  })
}

test('QA250 #265 actual Gist conflict journals owned cause rather than flattening it', async () => {
  const h = fixture(); const values = new Map(); let injected = false
  const { WorkspaceOperationJournal } = require('../src/lib/workspace-storage/workspace-operation-journal')
  const storage = {
    getItem: key => values.get(key) || null,
    setItem: (key, value) => {
      values.set(key, value)
      if (!injected && JSON.parse(value).at(-1)?.history.at(-1)?.stage === 'staging') { injected = true; h.edit('later independent draft') }
    }
  }
  h.manager._getWorkspaceOperationJournal = () => new WorkspaceOperationJournal({ storage })
  await h.start(); assert.equal(h.callbacks.length, 1); assert.match(h.callbacks[0][0].message, /Gist import failed/)
  assert.equal(injected, true); assert.equal(h.buffer(), 'later independent draft'); assert.equal(h.read('A.sol'), 'original A'); assert.equal(h.manager._workspaceMutationOwner, null)
  const event = new WorkspaceOperationJournal({ storage }).recover()[0].history.at(-1)
  const copy = require('../src/app/ui/landing-page/workspace-recovery-copy'); const i18n = require('../../../libs/remix-ui/i18n')
  assert.equal(copy.hasOwnedError(event), true); assert.equal(event.errorMessageValues.path, 'A.sol')
  i18n.setLocale('zh-TW'); assert.equal(i18n.t(copy.recoveryError(event)), '匯入目標在預覽後發生變更：A.sol。請重新開始匯入。'); i18n.setLocale('en')
})
