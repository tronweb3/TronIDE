/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test'); const assert = require('node:assert/strict'); const fs = require('node:fs'); const path = require('node:path'); const Module = require('node:module'); const ts = require('typescript')
const file = require.resolve('./workspace-bundle-integrity-test.js'); const source = fs.readFileSync(file, 'utf8'); const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
const fixtureNode = ast.statements.find(n => ts.isFunctionDeclaration(n) && n.name.text === 'fixture')
const host = new Module(file, module); host.filename = file; host.paths = Module._nodeModulePaths(path.dirname(file)); host._compile(source.slice(0, source.indexOf('\ntest(')) + '\n' + fixtureNode.getText(ast) + '\nmodule.exports={fixture};', file)
const { uiErrorMessage } = require('../../../libs/remix-ui/i18n/messages'); const i18n = require('../../../libs/remix-ui/i18n'); const { i18nText } = require('../../../libs/remix-ui/i18n/dom')
const changed = 'The workspace changed while preparing the import preview.'; const browser = 'Safe bundle imports require a browser workspace.'
const expected = { [changed]: { en: changed, 'zh-CN': '准备导入预览时工作区已更改。请重新预览。', 'zh-TW': '準備匯入預覽時工作區已變更。請重新預覽。' }, [browser]: { en: browser, 'zh-CN': '安全导入备份需要使用浏览器工作区。', 'zh-TW': '安全匯入備份需要使用瀏覽器工作區。' } }
function checkCopy (error, key) { assert.equal(error.message, key); const node = document.createElement('div'); document.body.append(node); node.replaceChildren(i18nText(uiErrorMessage(error))); try { for (const locale of ['en', 'zh-CN', 'zh-TW']) { i18n.setLocale(locale); assert.equal(node.textContent, expected[key][locale], locale) } } finally { node.remove(); i18n.setLocale('en') } }
for (const kind of ['mode', 'provider', 'compare-and-set']) {
  test('QA250254 browser guard ' + kind + ' retains no-read safety and owned copy', () => {
    const h = host.exports.fixture(); let reads = 0; const old = window.remixFileSystem.existsSync; window.remixFileSystem.existsSync = () => { reads++; throw Error('must not read') }
    if (kind === 'mode')h.manager.mode = 'localhost'; if (kind === 'provider')h.manager.fileProviderOf = () => ({}); if (kind === 'compare-and-set')h.provider.setIfUnchanged = undefined
    let error; try { h.manager._workspaceBundleFileState('A.sol') } catch (e) { error = e } finally { window.remixFileSystem.existsSync = old }
    assert.ok(error); assert.equal(reads, 0); assert.equal(h.checkpoint(), 0); checkCopy(error, browser)
  })
}
for (const phase of ['load-context', 'load-caller', 'state-context']) {
  test('QA250254 ' + phase + ' invalidates preview before token and writes with owned copy', async () => {
    const h = host.exports.fixture(); let reads = 0; const state = h.manager._workspaceBundleFileState.bind(h.manager); h.manager._workspaceBundleFileState = p => { reads++; const value = state(p); if (phase === 'state-context')h.provider.setWorkspace('other'); return value }
    const bundle = require('../../../libs/remix-code-reader/src/services/tron-workspace-bundle.js'); h.manager._loadWorkspaceBundleValidation = async () => { if (phase === 'load-context')h.provider.setWorkspace('other'); if (phase === 'load-caller')h.manager.currentRequest = { from: 'other' }; return bundle }
    let error; try { await h.manager.previewWorkspaceBundle(h.bundle) } catch (e) { error = e }
    assert.ok(error); assert.equal(h.checkpoint(), 0); assert.equal(h.manager._workspaceBundlePreviews?.size || 0, 0); if (phase !== 'state-context')assert.equal(reads, 0); checkCopy(error, changed)
  })
}
test('QA250254 valid preview and import retain actual saved bytes', async () => { const h = host.exports.fixture(); const p = await h.manager.previewWorkspaceBundle(h.bundle); assert.equal(p.ok, true); assert.equal(h.checkpoint(), 0); const r = await h.manager.importWorkspaceBundle(h.bundle, { previewId: p.previewId, conflict: 'replace' }); assert.equal(r.ok, true); assert.equal(h.read('A.sol'), 'imported A'); assert.equal(h.read('B.sol'), 'imported B') })
for (const key of [changed, browser])test('QA250254 foreign same-text error remains literal ' + key, () => { const node = document.createElement('div'); document.body.append(node); node.replaceChildren(i18nText(uiErrorMessage(new Error(key)))); try { for (const locale of ['en', 'zh-CN', 'zh-TW']) { i18n.setLocale(locale); assert.equal(node.textContent, key) } } finally { node.remove(); i18n.setLocale('en') } })

let renderer
function restoreRenderer () {
  if (renderer) return renderer
  const file = require.resolve('./local-tools-qa-test.js'); const source = fs.readFileSync(file, 'utf8'); const m = new Module(file, module); m.filename = file; m.paths = Module._nodeModulePaths(path.dirname(file))
  m._compile(source.slice(0, source.indexOf('\ntest(')) + '\nmodule.exports={load,mount,byId,tick};', file)
  renderer = m.exports
  return renderer
}
for (const kind of ['browser', 'changed', 'foreign']) {
  test('QA250254 encrypted restore consumer preserves actual preview refusal ' + kind, async () => {
    const { load, mount, byId, tick } = restoreRenderer(); const h = host.exports.fixture(); const sync = require('../../../libs/remix-code-reader/src/services/tron-encrypted-sync.js')
    let previews = 0; let imports = 0; let confirmations = 0
    if (kind === 'browser') h.manager.mode = 'localhost'
    if (kind === 'changed') h.manager._loadWorkspaceBundleValidation = async () => { h.provider.setWorkspace('other'); return require('../../../libs/remix-code-reader/src/services/tron-workspace-bundle.js') }
    const controller = { outbox: { list: () => [] }, status: () => ({ hasKey: true, status: 'unlocked' }), restore: async () => h.bundle }
    const ui = load('app/udapp/execution-tools-ui.js', {
      './vm-snapshot-storage.js': {},
      '../tabs/styles/run-tab-styles': {},
      '../ui/tooltip': () => {},
      './workspace-restore-preview': {
        confirmWorkspaceRestore: () => { confirmations++; assert.fail('failed preview cannot request confirmation') },
        selectEncryptedRestoreEntry: () => assert.fail('single entry has no selector'),
        requestRecoveryPassphrase: () => assert.fail('already unlocked synthetic key')
      }
    })
    const instance = mount({
      _encryptedSyncController: controller,
      _getEncryptedSyncController: async () => controller,
      _activeWorkspaceName: () => 'qa',
      fileManager: {
        previewWorkspaceBundle: async bundle => { previews++; if (kind === 'foreign') throw new Error(changed); return h.manager.previewWorkspaceBundle(bundle) },
        importWorkspaceBundle: async () => { imports++; assert.fail('preview failure cannot write') }
      }
    })
    ui.renderEncryptedSync.call(instance, { loadEncryptedSyncModule: async () => sync }); await tick()
    let picker; const create = document.createElement.bind(document)
    document.createElement = (tag, ...args) => { const node = create(tag, ...args); if (tag === 'input') { picker = node; node.click = () => {} } return node }
    try {
      await byId('encryptedSyncRestore').onclick()
      const text = JSON.stringify([{ envelope: { salt: '', iterations: sync.TRON_SYNC_DEFAULT_ITERATIONS } }])
      Object.defineProperty(picker, 'files', { value: [{ size: text.length, text: async () => text }] }); await picker.onchange()
      assert.equal(previews, 1); assert.equal(imports, 0); assert.equal(confirmations, 0); assert.equal(h.checkpoint(), 0); assert.equal(h.manager._workspaceBundlePreviews?.size || 0, 0); assert.equal(controller.status().hasKey, true)
      const key = kind === 'browser' ? browser : changed
      for (const locale of ['en', 'zh-CN', 'zh-TW']) { i18n.setLocale(locale); assert.equal(byId('encryptedSyncStatus').textContent, kind === 'foreign' ? changed : expected[key][locale], locale) }
    } finally { document.createElement = create; document.body.replaceChildren(); i18n.setLocale('en') }
  })
}

function homeProjectImport (fileManager, alert) {
  const filename = require.resolve('../src/app/ui/landing-page/landing-page.js')
  const tree = ts.createSourceFile(filename, fs.readFileSync(filename, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
  const candidates = []
  function visit (node) { if (ts.isVariableDeclaration(node) && node.name.getText(tree) === 'importProjectBundle') candidates.push(node.initializer.getText(tree)); ts.forEachChild(node, visit) }
  visit(tree); assert.equal(candidates.length, 1, 'execute the actual production Home import controller')
  let reader
  class FileReader { constructor () { reader = this } readAsText (file) { this.result = file.text } }
  const run = require('node:vm').runInNewContext('(' + candidates[0] + ')', {
    fileManager,
    document,
    FileReader,
    modalDialogCustom: { alert },
    i18nText,
    uiErrorMessage,
    tooltip: () => assert.fail('preview errors must reach the modal'),
    homeActionErrorMessage: error => error,
    modalDialog: () => assert.fail('refused preview must not ask to import')
  })
  return { run, reader: () => reader }
}
for (const kind of ['browser', 'changed', 'foreign']) {
  test('QA250254 complete project Home consumer preserves actual preview refusal ' + kind, async () => {
    const h = host.exports.fixture(); const { createTronProjectBundle } = require('../../../libs/remix-code-reader/src/services/tron-project-bundle')
    const bundle = createTronProjectBundle({ workspace: h.bundle }); const before = [...h.files]
    if (kind === 'browser') h.manager.mode = 'localhost'
    if (kind === 'changed') h.manager._loadWorkspaceBundleValidation = async () => { h.provider.setWorkspace('other'); return require('../../../libs/remix-code-reader/src/services/tron-workspace-bundle.js') }
    if (kind === 'foreign') h.manager.previewProjectBundle = async () => { throw new Error(changed) }
    let alerts = 0; const body = document.createElement('div'); document.body.append(body)
    const controller = homeProjectImport(h.manager, (title, content) => { alerts++; assert.equal(title, 'Project hand-off import failed'); body.replaceChildren(content) })
    let picker; const create = document.createElement.bind(document)
    document.createElement = (tag, ...args) => { const node = create(tag, ...args); if (tag === 'input') { picker = node; node.click = () => {} } return node }
    try {
      await controller.run(); const text = JSON.stringify(bundle)
      Object.defineProperty(picker, 'files', { value: [{ size: text.length, text }] }); picker.onchange(); await controller.reader().onload()
      assert.equal(alerts, 1); assert.equal(picker.isConnected, false); assert.equal(h.checkpoint(), 0); assert.deepEqual([...h.files], before)
      assert.equal(h.manager._workspaceBundlePreviews?.size || 0, 0); assert.equal(h.manager._projectBundlePreviews?.size || 0, 0)
      const key = kind === 'browser' ? browser : changed
      for (const locale of ['en', 'zh-CN', 'zh-TW']) { i18n.setLocale(locale); assert.equal(body.textContent, kind === 'foreign' ? changed : expected[key][locale], locale) }
    } finally { document.createElement = create; document.body.replaceChildren(); i18n.setLocale('en') }
  })
}
