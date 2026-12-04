'use strict'
const test = require('node:test'); const assert = require('node:assert/strict'); const fs = require('node:fs'); const path = require('node:path'); const Module = require('node:module')
const native = path.join(__dirname, 'qa250-workspace-orphan-review-test.js'); const source = fs.readFileSync(native, 'utf8'); const m = new Module(native, module); m.filename = native; m.paths = Module._nodeModulePaths(path.dirname(native)); m._compile(source.slice(0, source.indexOf("\ntest('QA262")) + '\nmodule.exports = { setup, recoveryReviewEntries, acknowledgeRecoveryReview }', native)
const { setup, recoveryReviewEntries, acknowledgeRecoveryReview } = m.exports
const { JSDOM } = require(require.resolve('jsdom', { paths: [path.dirname(require.resolve('nightwatch/package.json'))] }))
const dom = new JSDOM('<body></body>'); global.document = dom.window.document
const { html: yo, i18nText } = require('../../../libs/remix-ui/i18n/dom')
const { uiMessage } = require('../../../libs/remix-ui/i18n/runtime'); const { uiErrorMessage } = require('../../../libs/remix-ui/i18n/messages')
const landingFile = path.join(__dirname, '../src/app/ui/landing-page/landing-page.js')
const landing = fs.readFileSync(landingFile, 'utf8')
const begin = landing.indexOf('    let recoveryReviewOpen = false'); const end = landing.indexOf('\n    const checkTronLinkReadiness', begin); assert.ok(begin > 0 && end > begin)
// Execute the actual local Home callback body; no copied product implementation.
const callbackSource = require('typescript').transpileModule(landing.slice(begin, end), { compilerOptions: { module: 1, target: 7 } }).outputText
const render = require('node:vm').compileFunction(callbackSource + '\nreturn openWorkspaceRecovery', ['fileManager', 'getCurrentWorkspaceName', 'recoveryReviewEntries', 'acknowledgeRecoveryReview', 'workspaceStatus', 'refreshWorkspaceStatus', 'yo', 'i18nText', 'uiMessage', 'uiErrorMessage', 'modalDialog', 'tooltip', 'require', 'homeActionErrorMessage'])
async function home ({ owned = false, failChunk = false, retained = false, pathsCount, error } = {}) {
  const h = setup(); const cause = 'The workspace changed while preparing the import preview.'
  let first
  if (owned || retained) {
    first = h.journal.begin({ operation: 'import project bundle', operationCode: 'project-import', workspace: "qa'orphan", paths: pathsCount == null ? ['keep.sol'] : Array.from({ length: pathsCount }, (_, i) => `Settings-${i}.sol`), summary: retained ? { previousWorkspace: 'qa' } : {} })
    h.journal.fail(first.id, error || require('../../../libs/remix-ui/i18n/messages').uiError(cause))
    const foreign = h.journal.begin({ operation: 'import project bundle', workspace: 'another-orphan' }); h.journal.fail(foreign.id, new Error(cause))
  } else { first = h.add("qa'orphan"); h.add('another-orphan') }
  if (retained) { h.dirs.add(".workspaces/qa'orphan"); h.files.set(".workspaces/qa'orphan/keep.sol", 'retained independent file') }
  const original = h.journal.list(); let dialog; const tips = []; const options = { failChunk }
  const load = require('node:module').createRequire(landingFile)
  const loadChunk = name => { if (options.failChunk) throw Object.assign(new Error('Loading chunk recovery failed'), { name: 'ChunkLoadError' }); return load(name) }
  const open = render(h.manager, () => h.provider.getWorkspace(), recoveryReviewEntries, acknowledgeRecoveryReview, {}, async () => {}, yo, i18nText, uiMessage, uiErrorMessage, (_title, body, close) => { dialog = { body, close: close.fn } }, message => tips.push(message), loadChunk, require('../src/lib/home-notification').homeActionErrorMessage)
  await open(); if (!failChunk) assert.equal(dialog.body.querySelectorAll('[data-id="landingWorkspaceRecoveryEntry"]').length, 2); assert.deepEqual(h.journal.list(), original)
  return { ...h, first, original, open, tips, options, dialog: () => dialog, button: () => dialog.body.querySelector('[data-id="landingWorkspaceRecoveryAcknowledge"]') }
}
for (const fault of ['none', 'stale', 'switched', 'busy', 'appeared']) {
  test('QA262 actual Home review callback preserves snapshot and visible evidence ' + fault, async () => {
    const h = await home(); const files = [...h.files]; const dirs = [...h.dirs]
    if (fault === 'stale') h.journal.record(h.first.id, 'newer operation evidence')
    if (fault === 'switched') h.provider.setWorkspace('other')
    if (fault === 'busy') h.manager._workspaceMutationOwner = 9
    if (fault === 'appeared') h.dirs.add(".workspaces/qa'orphan")
    const before = h.journal.list(); await h.button().onclick()
    assert.deepEqual([...h.files], files); assert.deepEqual([...h.dirs], fault === 'appeared' ? [...dirs, ".workspaces/qa'orphan"] : dirs)
    if (fault === 'none') { assert.deepEqual(h.journal.list(), before.slice(1)); assert.equal(h.dialog().body.querySelectorAll('[data-id="landingWorkspaceRecoveryEntry"]').length, 1) } else {
      assert.deepEqual(h.journal.list(), before); assert.equal(h.button().disabled, false)
      assert.match(h.dialog().body.querySelector('[data-id="landingWorkspaceRecoveryError"]').textContent, /changed|in progress/)
      assert.equal(h.dialog().body.querySelectorAll('[data-id="landingWorkspaceRecoveryEntry"]').length, 2)
      if (fault === 'stale') { h.dialog().close(); await h.open(); await h.button().onclick(); assert.deepEqual(h.journal.list(), before.slice(1)) }
    }
  })
}
test('QA250 #265 actual Home callback updates owned labels/errors across locales and preserves foreign lookalikes', async () => {
  const runtime = require('../../../libs/remix-ui/i18n'); runtime.setLocale('en')
  const h = await home({ owned: true }); document.body.appendChild(h.dialog().body)
  const rows = h.dialog().body.querySelectorAll('[data-id="landingWorkspaceRecoveryEntry"]')
  for (const [locale, operation, cause] of [['en', 'Import project bundle', 'The workspace changed while preparing the import preview.'], ['zh-CN', '导入项目交接包', '准备导入预览时工作区已更改。请重新预览。'], ['zh-TW', '匯入專案交接包', '準備匯入預覽時工作區已變更。請重新預覽。']]) {
    runtime.setLocale(locale)
    assert.equal(rows[0].querySelector('strong').textContent, operation)
    assert.ok(rows[0].textContent.includes(cause), rows[0].textContent)
    assert.ok(rows[1].textContent.includes('The workspace changed while preparing the import preview.'))
    assert.ok(rows[0].textContent.includes("qa'orphan")); assert.equal(rows.length, 2)
  }
  assert.deepEqual(h.journal.list(), h.original); h.dialog().body.remove(); runtime.setLocale('en')
})
test('QA250 #265 actual Home failed copy chunk preserves recovery and permits retry', async () => {
  const h = await home({ failChunk: true }); assert.equal(h.dialog(), undefined); assert.equal(h.tips.length, 1)
  assert.deepEqual(h.journal.list(), h.original)
  h.options.failChunk = false; await h.open(); assert.equal(h.dialog().body.querySelectorAll('[data-id="landingWorkspaceRecoveryEntry"]').length, 2)
})
for (const disappeared of [false, true]) {
  test(`QA250 #264 actual Home retained destination acknowledgement preserves files, disappeared=${disappeared}`, async () => {
    const runtime = require('../../../libs/remix-ui/i18n'); runtime.setLocale('en')
    const h = await home({ retained: true }); const before = h.journal.list()
    if (disappeared) h.dirs.delete(".workspaces/qa'orphan")
    const files = [...h.files]; const dirs = [...h.dirs]
    await h.button().onclick()
    assert.deepEqual([...h.files], files); assert.deepEqual([...h.dirs], dirs)
    if (disappeared) { assert.deepEqual(h.journal.list(), before); assert.equal(h.button().disabled, false) } else { assert.deepEqual(h.journal.list(), before.slice(1)); assert.equal(h.files.get(".workspaces/qa'orphan/keep.sol"), 'retained independent file') }
  })
}
for (const count of [0, 11, 12, 13]) {
  test(`QA250 #265 Home path metadata stays reactive at display boundary ${count}`, async () => {
    const runtime = require('../../../libs/remix-ui/i18n'); runtime.setLocale('en')
    const h = await home({ owned: true, pathsCount: count }); const paths = h.dialog().body.querySelector('[data-id="landingWorkspaceRecoveryPaths"]')
    for (const [locale, empty, suffix] of [['en', 'No path metadata', ' (+1 more)'], ['zh-CN', '无路径信息', '（另有 1 项）'], ['zh-TW', '無路徑資訊', '（另有 1 項）']]) {
      runtime.setLocale(locale)
      if (!count) assert.ok(paths.textContent.includes(empty))
      else { assert.ok(paths.textContent.includes('Settings-0.sol')); assert.equal(paths.textContent.includes('Settings-12.sol'), false); assert.equal(paths.textContent.includes(suffix), count === 13) }
    }
    runtime.setLocale('en'); assert.deepEqual(h.journal.list(), h.original)
  })
}
test.after(() => dom.window.close())

test('QA250 #265 actual Home parameterized error is reactive and renders markup parameters as text', async () => {
  const runtime = require('../../../libs/remix-ui/i18n'); runtime.setLocale('en')
  const path = '中文/{value}/<img src=x>.sol'
  const error = require('../../../libs/remix-ui/i18n/messages').uiError('Import target changed after preview: {path}. Start the import again.', { path })
  const h = await home({ owned: true, error }); document.body.appendChild(h.dialog().body)
  const row = h.dialog().body.querySelector('[data-id="landingWorkspaceRecoveryEntry"]')
  for (const [locale, expected] of [['en', `Import target changed after preview: ${path}. Start the import again.`], ['zh-CN', `导入目标在预览后发生变化：${path}。请重新开始导入。`], ['zh-TW', `匯入目標在預覽後發生變更：${path}。請重新開始匯入。`]]) {
    runtime.setLocale(locale); assert.ok(row.textContent.includes(expected), row.textContent)
    assert.equal(row.querySelector('img'), null); assert.equal(row.textContent.includes('原始诊断'), false); assert.equal(row.textContent.includes('原始診斷'), false)
  }
  assert.deepEqual(h.journal.list(), h.original); h.dialog().body.remove(); runtime.setLocale('en')
})

for (const kind of ['Project', 'Workspace']) {
  for (const outcome of ['failure', 'throw', 'success']) {
    test(`QA250 #265 actual Home ${kind} import refreshes recovery only after ${outcome} settles`, async () => {
      const ts = require('typescript'); const tree = ts.createSourceFile(landingFile, fs.readFileSync(landingFile, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
      const controllers = []
      function visit (node) { if (ts.isVariableDeclaration(node) && node.name.getText(tree) === `import${kind}Bundle`) controllers.push(node); ts.forEachChild(node, visit) }
      visit(tree); assert.equal(controllers.length, 1)
      const callbacks = []
      function modal (node) {
        if (ts.isCallExpression(node) && node.expression.getText(tree) === 'modalDialog') callbacks.push(node.arguments[2].properties.find(p => p.name.getText(tree) === 'fn').initializer.getText(tree))
        ts.forEachChild(node, modal)
      }
      modal(controllers[0]); assert.equal(callbacks.length, 1)
      let refreshes = 0; let finish
      const waiting = new Promise(resolve => { finish = resolve }); const alerts = []
      const deps = {
        fileManager: { [`import${kind}Bundle`]: async () => { await waiting; if (outcome === 'throw') throw Error('failure'); return { ok: outcome === 'success', message: 'failure', written: [] } }, refresh: async () => {} },
        destinationSelect: { value: 'active' },
        conflictSelect: { value: 'replace' },
        preview: { previewId: 'qa' },
        bundle: {},
        restoreArtifacts: {},
        restoreComponents: {},
        workspaceNameInput: {},
        modalDialogCustom: { alert: (...args) => alerts.push(args) },
        tooltip: () => {},
        addNotification: () => {},
        projectImportMessage: () => 'done',
        i18nText,
        uiMessage,
        uiErrorMessage,
        scheduleWorkspaceStatusRefresh: () => { refreshes++ }
      }
      const invoke = require('node:vm').compileFunction('return (' + callbacks[0] + ')', Object.keys(deps)).call({ verticalIcons: { select: () => {} } }, ...Object.values(deps))
      const pending = invoke(); await Promise.resolve(); assert.equal(refreshes, 0)
      finish(); await pending; assert.equal(refreshes, 1); assert.equal(alerts.length, outcome === 'success' ? 0 : 1)
    })
  }
}
