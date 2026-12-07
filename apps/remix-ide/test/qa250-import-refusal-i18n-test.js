'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const { execFileSync } = require('node:child_process')
const ts = require('typescript')
const native = require.resolve('./workspace-bundle-integrity-test.js')
const source = fs.readFileSync(native, 'utf8')
const ast = ts.createSourceFile(native, source, ts.ScriptTarget.Latest, true)
const helper = ast.statements.find(n => ts.isFunctionDeclaration(n) && n.name.text === 'fixture')
const harness = new Module(native, module)
harness.filename = native; harness.paths = Module._nodeModulePaths(path.dirname(native))
harness._compile(source.slice(0, source.indexOf('\ntest(')) + '\n' + helper.getText(ast) + '\nmodule.exports = { fixture };', native)
const { fixture } = harness.exports
const { isUiError } = require('../../../libs/remix-ui/i18n/messages')
const { WorkspaceOperationJournal } = require('../src/lib/workspace-storage/workspace-operation-journal')
const copy = require('../src/app/ui/landing-page/workspace-recovery-copy')
const i18n = require('../../../libs/remix-ui/i18n')

for (const kind of ['changed', 'directory']) {
  test(`QA250 #265 actual ${kind} refusal remains localized after journal reload`, async () => {
    const h = fixture(); let failure
    if (kind === 'changed') {
      const preview = await h.manager.previewWorkspaceBundle(h.bundle)
      h.edit('newer local edit')
      try { await h.manager.importWorkspaceBundle(h.bundle, { conflict: 'replace', previewId: preview.previewId }) } catch (error) { failure = error }
      assert.equal(h.buffer(), 'newer local edit'); assert.equal(h.read('B.sol'), 'original B')
    } else {
      h.dirs.add('.workspaces/qa/folder')
      try { h.manager._workspaceBundleFileState('folder') } catch (error) { failure = error }
    }
    assert.ok(failure); assert.equal(isUiError(failure), true)
    const values = new Map(); const storage = { getItem: k => values.get(k) || null, setItem: (k, v) => values.set(k, v) }
    const journal = new WorkspaceOperationJournal({ storage })
    const entry = journal.begin({ workspace: 'qa', operationCode: 'workspace-import' }); journal.fail(entry.id, failure)
    const event = new WorkspaceOperationJournal({ storage }).recover()[0].history.at(-1)
    assert.equal(copy.hasOwnedError(event), true)
    const expected = kind === 'changed'
      ? ['Import target changed after preview: A.sol. No files were imported.', '导入目标在预览后发生变化：A.sol。未导入任何文件。', '匯入目標在預覽後發生變更：A.sol。未匯入任何檔案。']
      : ['Import target is not a file: folder', '导入目标不是文件：folder', '匯入目標不是檔案：folder']
    for (const [index, locale] of ['en', 'zh-CN', 'zh-TW'].entries()) {
      i18n.setLocale(locale)
      assert.equal(i18n.t(copy.recoveryError(event)), expected[index])
      assert.equal(i18n.t(copy.recoveryError({ error: failure.message })), failure.message, 'external same-text diagnostic remains literal')
    }
    // A fresh recovery page must translate the actual persisted refusal even
    // when no bundle service has been loaded in that process.
    execFileSync(process.execPath, ['-e', `
      const assert = require('node:assert/strict')
      const i18n = require('./libs/remix-ui/i18n')
      const copy = require('./apps/remix-ide/src/app/ui/landing-page/workspace-recovery-copy')
      assert.equal(require.cache[require.resolve('./libs/remix-code-reader/src/services/tron-workspace-bundle.js')], undefined)
      const [event, expected] = JSON.parse(process.argv[1])
      for (const [index, locale] of ['en', 'zh-CN', 'zh-TW'].entries()) {
        i18n.setLocale(locale)
        assert.equal(i18n.t(copy.recoveryError(event)), expected[index])
      }
    `, JSON.stringify([event, expected])], { cwd: path.resolve(__dirname, '../../..') })
    i18n.setLocale('en')
  })
}
