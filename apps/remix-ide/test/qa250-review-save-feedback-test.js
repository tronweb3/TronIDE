/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const { compileFunction } = require('node:vm')
const ts = require('typescript')
const native = path.join(__dirname, 'workspace-navigation-durability-test.js')
const harness = new Module(native, module)
harness.filename = native; harness.paths = Module._nodeModulePaths(path.dirname(native))
harness._compile(fs.readFileSync(native, 'utf8').split('\ntest(')[0] + '\nmodule.exports = { fixture, loadSource };', native)
const { fixture, loadSource } = harness.exports
const i18n = require('../../../libs/remix-ui/i18n')
const { uiErrorMessage } = require('../../../libs/remix-ui/i18n/messages')
const tick = () => new Promise(resolve => setImmediate(resolve))
const saveHint = 'Could not load the save handler. Retry saving the file.'
const reviewHint = 'Cannot save files while Review mode is enabled. Copy the workspace or turn Review mode off to save your edits.'

async function setup (review = true, dirty = false) {
  let available = false
  const stubs = { '@remixproject/engine': { Plugin: class {} }, '../../../../../libs/remix-ui/i18n/react': {}, 'antd/lib/notification': {}, '../../global/registry': {}, '../ui/modal-dialog-custom': {}, '../../lib/helper.js': {} }
  Object.defineProperty(stubs, '../../lib/workspace-editor-transition', {
    get () {
      if (!available) throw Object.assign(new Error('Loading chunk 999 failed: https://synthetic.invalid/secret.js'), { name: 'ChunkLoadError' })
      return require('../src/lib/workspace-editor-transition')
    }
  })
  const f = fixture(loadSource('app/files/fileManager.js', stubs))
  await f.manager.openFile('same.txt')
  if (dirty) f.buffers.set('same.txt', 'PRIVATE DRAFT')
  if (review) f.manager.setReviewMode(true)
  return { ...f, available: () => { available = true } }
}

for (const [locale, expected] of [['en', saveHint], ['zh-CN', '无法加载保存功能，请重试保存文件。'], ['zh-TW', '無法載入儲存功能，請重試儲存檔案。']]) {
  test('QA250 #62 missing Review save chunk gives localized retry guidance: ' + locale, async () => {
    const f = await setup(); const translator = i18n.createI18n(); translator.setLocale(locale)
    await assert.rejects(f.manager.saveCurrentFileChecked(), error => {
      assert.equal(error.message, saveHint)
      assert.equal(translator.t(uiErrorMessage(error)), expected)
      return true
    })
    assert.equal(f.manager._reviewMode, true); assert.equal(f.state.workspace, 'A')
    assert.equal(f.editor.get('same.txt'), 'A SAVED'); assert.equal(f.disk.A['same.txt'], 'A SAVED'); assert.deepEqual(f.writes, [])
    f.available(); assert.equal(await f.manager.saveCurrentFileChecked(), true)
    assert.deepEqual(f.writes, [])
  })
}

test('QA250 #62 retry preserves dirty Review refusal and original handler failures', async () => {
  const f = await setup(true, true); f.available()
  await assert.rejects(f.manager.saveCurrentFileChecked(), error => error.code === 'REVIEW_MODE' && error.message === reviewHint)
  const original = new Error('synthetic provider read failure')
  f.provider.get = (_, callback) => callback(original)
  await assert.rejects(f.manager.saveCurrentFileChecked(), error => error === original)
  assert.equal(f.editor.get('same.txt'), 'PRIVATE DRAFT'); assert.equal(f.disk.A['same.txt'], 'A SAVED'); assert.deepEqual(f.writes, [])
})

test('QA250 #62 context drift during a Review read remains a context error, not a chunk error', async () => {
  const f = await setup(); f.available(); let finish
  f.provider.get = (_, callback) => { finish = callback }
  const saving = f.manager.saveCurrentFileChecked(); await tick()
  assert.equal(typeof finish, 'function')
  f.provider.setWorkspace('B'); finish(null, 'A SAVED')
  await assert.rejects(saving, /file changed while saving/)
  assert.deepEqual(f.writes, []); assert.equal(f.disk.B['same.txt'], 'B SAVED')
})

test('QA250 #62 ordinary writable save still retries after its missing handler', async () => {
  const f = await setup(false, true)
  await assert.rejects(f.manager.saveCurrentFileChecked(), { message: saveHint })
  assert.deepEqual(f.writes, []); f.available(); await f.manager.saveCurrentFileChecked()
  assert.equal(f.disk.A['same.txt'], 'PRIVATE DRAFT')
})

const headerFile = path.join(__dirname, '../../../libs/remix-ui/top-header/src/lib/top-header.js')
const ast = ts.createSourceFile(headerFile, fs.readFileSync(headerFile, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.JSX)
let handler
function visit (node) {
  if (ts.isVariableDeclaration(node) && node.name.getText(ast) === 'reloadForWallet') handler = node.initializer.getText(ast)
  ts.forEachChild(node, visit)
}
visit(ast)
function reloadFixture (save) {
  assert.ok(handler, 'execute the actual header handler, not a copied implementation')
  const notices = []; const busy = []; let reloads = 0; let saves = 0
  const ref = { current: false }
  const context = { walletConnectInFlightRef: ref, setWalletConnectInFlight: value => busy.push(value), plugin: { call: async (name, method) => { assert.equal(name, 'fileManager'); assert.equal(method, 'saveCurrentFileChecked'); saves++; return save() } }, window: { location: { reload: () => { reloads++ } } }, message: { error: element => notices.push(element.props.message) }, I18nText: () => {}, React: require('react') }
  const compiled = ts.transpileModule('const invoke = ' + handler, { compilerOptions: { target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React } }).outputText
  return { invoke: compileFunction(compiled + '; return invoke;', Object.keys(context))(...Object.values(context)), notices, busy, ref, reloads: () => reloads, saves: () => saves }
}

test('QA250 #63 actual dirty Review refusal reaches actionable header guidance without saving or reloading', async () => {
  const f = await setup(true, true); f.available()
  const header = reloadFixture(() => f.manager.saveCurrentFileChecked()); await header.invoke()
  assert.deepEqual(header.notices, [reviewHint]); assert.equal(header.reloads(), 0); assert.equal(header.saves(), 1)
  assert.equal(f.manager._reviewMode, true); assert.equal(f.editor.get('same.txt'), 'PRIVATE DRAFT'); assert.deepEqual(f.writes, [])
  assert.equal(header.ref.current, false); assert.deepEqual(header.busy, [true, false])
})

test('QA250 #63 unknown save failures retain the safe generic message, not raw provider diagnostics', async () => {
  const header = reloadFixture(() => { throw new Error('RAW_PRIVATE_PROVIDER_URL') }); await header.invoke()
  assert.deepEqual(header.notices, ['Could not save the current file. Save your changes before reloading.'])
  assert.equal(header.reloads(), 0); assert.equal(header.ref.current, false)
})

test('QA250 #63 clean Review and no selection may reload while duplicate clicks stay guarded', async () => {
  for (const noFile of [false, true]) {
    const f = await setup(); f.available(); if (noFile) f.state.file = ''
    const header = reloadFixture(() => f.manager.saveCurrentFileChecked()); await header.invoke()
    assert.equal(header.reloads(), 1); assert.deepEqual(header.notices, []); assert.deepEqual(f.writes, [])
  }
  let finish
  const header = reloadFixture(() => new Promise(resolve => { finish = resolve }))
  const first = header.invoke(); await tick(); await header.invoke(); assert.equal(header.saves(), 1)
  assert.equal(header.reloads(), 0); finish(true); await first
  assert.equal(header.reloads(), 1); assert.equal(header.ref.current, false)
})
