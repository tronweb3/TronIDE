/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')
const file = require.resolve('./workspace-bundle-integrity-test.js')
const source = fs.readFileSync(file, 'utf8')
const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
const declarations = ast.statements.filter(n => ts.isFunctionDeclaration(n) && ['fixture', 'apply', 'preview'].includes(n.name.text)).map(n => n.getText(ast)).join('\n')
const harness = new Module(file, module); harness.filename = file; harness.paths = Module._nodeModulePaths(path.dirname(file))
harness._compile(source.slice(0, source.indexOf('\ntest(')) + '\n' + declarations + '\nmodule.exports={fixture,apply,preview};', file)
const { fixture, apply, preview } = harness.exports
const { WorkspaceOperationJournal, importFailureMessage } = require('../src/lib/workspace-storage/workspace-operation-journal')
const i18n = require('../../../libs/remix-ui/i18n')
const { i18nText } = require('../../../libs/remix-ui/i18n/dom')
const summaries = {
  workspace: ['Workspace import failed; all accepted file changes were rolled back.', '工作区导入失败，所有已接受的文件更改均已回滚。', '工作區匯入失敗，所有已接受的檔案變更均已還原。'],
  project: ['Project import failed; all accepted source and layer changes were rolled back.', '项目导入失败，所有已接受的源码及项目层更改均已回滚。', '專案匯入失敗，所有已接受的原始碼及專案層變更均已還原。'],
  checkpoint: ['Project import journal failed; all accepted source and layer changes were rolled back.', '项目导入日志保存失败，所有已接受的源码及项目层更改均已回滚。', '專案匯入日誌儲存失敗，所有已接受的原始碼及專案層變更均已還原。']
}
for (const kind of ['workspace', 'project']) {
  for (const phase of ['staging', 'second file', 'completed']) {
    test('QA250 #263 actual ' + kind + ' late journal quota ' + phase + ' localizes the complete rollback summary', async () => {
      const h = fixture(); const values = new Map(); let injected = false; let full = false
      h.manager._workspaceOperationJournal = new WorkspaceOperationJournal({
        storage: {
          getItem: key => values.get(key) || null,
          setItem: (key, value) => {
            const event = JSON.parse(value).at(-1)?.history.at(-1)
            if (!injected && (event?.stage === phase || (phase === 'second file' && event?.stage === 'writing' && event?.count === 2))) full = injected = true
            if (full) throw Object.assign(Error('foreign quota diagnostic'), { name: 'QuotaExceededError' })
            values.set(key, value)
          }
        }
      })
      let result
      if (kind === 'workspace') result = await apply(h, await preview(h))
      else {
        const { createTronProjectBundle } = require('../../../libs/remix-code-reader/src/services/tron-project-bundle.js')
        const bundle = createTronProjectBundle({ workspace: h.bundle })
        result = await h.manager.importProjectBundle(bundle, { destination: 'active', conflict: 'replace', previewId: (await h.manager.previewProjectBundle(bundle)).previewId })
      }
      assert.ok(injected); assert.equal(result.ok, false); assert.equal(result.storageFull, true)
      assert.equal(h.read('A.sol'), 'original A'); assert.equal(h.read('B.sol'), 'original B'); assert.equal(h.buffer(), 'original A')
      assert.equal(h.manager._workspaceMutationOwner, null)
      const expected = summaries[kind === 'project' && phase === 'completed' ? 'checkpoint' : kind]
      assert.equal(result.message, expected[0], 'canonical/model-facing message stays English')
      const body = document.createElement('div'); body.append(i18nText(importFailureMessage(result))); document.body.append(body)
      try {
        for (const [index, locale] of ['en', 'zh-CN', 'zh-TW'].entries()) {
          i18n.setLocale(locale)
          assert.ok(body.textContent.startsWith(expected[index]), body.textContent)
          assert.equal(result.message, expected[0])
        }
      } finally { body.remove(); i18n.setLocale('en') }
      // A copied/foreign result with identical English is not an owned producer.
      const foreign = JSON.parse(JSON.stringify(result))
      i18n.setLocale('zh-CN')
      try { assert.ok(i18n.t(importFailureMessage(foreign)).startsWith(expected[0])) } finally { i18n.setLocale('en') }
    })
  }
}
for (const [kind, phase, expected] of [
  ['workspace', 'second file', ['Workspace import stopped. 1 path(s) could not be safely rolled back; later edits were preserved. Inspect the recovery details before retrying.', '工作区导入已停止，有 1 个路径无法安全回滚，后续编辑已保留。请先检查恢复详情再重试。', '工作區匯入已停止，有 1 個路徑無法安全還原，後續編輯已保留。請先檢查復原詳細資料再重試。']],
  ['project', 'second file', ['Project import stopped and some paths could not be safely rolled back; inspect the recovery journal before retrying.', '项目导入已停止，部分路径无法安全回滚，请先检查恢复日志再重试。', '專案匯入已停止，部分路徑無法安全還原，請先檢查復原日誌再重試。']],
  ['project', 'completed', ['Project import journal failed and some paths could not be safely rolled back; inspect the recovery journal.', '项目导入日志保存失败，部分路径无法安全回滚，请检查恢复日志。', '專案匯入日誌儲存失敗，部分路徑無法安全還原，請檢查復原日誌。']]
]) {
  test('QA250 #263 partial ' + kind + '/' + phase + ' translates owned summary without falsely claiming all files restored', async () => {
    const h = fixture(); const values = new Map(); let full = false; let injected = false
    h.manager._workspaceOperationJournal = new WorkspaceOperationJournal({
      storage: {
        getItem: key => values.get(key) || null,
        setItem: (key, value) => {
          const event = JSON.parse(value).at(-1)?.history.at(-1)
          if (!injected && (event?.stage === phase || (phase === 'second file' && event?.stage === 'writing' && event?.count === 2))) full = injected = true
          if (full) throw Object.assign(Error('foreign diagnostic'), { name: 'QuotaExceededError' })
          values.set(key, value)
        }
      }
    })
    const writer = h.manager._applyWorkspaceBundleFile.bind(h.manager)
    h.manager._applyWorkspaceBundleFile = async (...args) => { const result = await writer(...args); if (args[0] === 'A.sol') h.edit('later user draft'); return result }
    let result
    if (kind === 'workspace') result = await apply(h, await preview(h))
    else {
      const { createTronProjectBundle } = require('../../../libs/remix-code-reader/src/services/tron-project-bundle.js')
      const bundle = createTronProjectBundle({ workspace: h.bundle })
      result = await h.manager.importProjectBundle(bundle, { destination: 'active', conflict: 'replace', previewId: (await h.manager.previewProjectBundle(bundle)).previewId })
    }
    assert.ok(injected); assert.equal(result.ok, false); assert.equal(result.storageFull, true)
    assert.equal(result.code, 'IMPORT_PARTIAL'); assert.deepEqual(result.rollbackErrors, ['A.sol'])
    assert.equal(h.buffer(), 'later user draft'); assert.equal(h.read('A.sol'), 'imported A'); assert.equal(h.read('B.sol'), 'original B')
    assert.equal(h.manager._workspaceMutationOwner, null); assert.equal(result.message, expected[0])
    try { for (const [index, locale] of ['en', 'zh-CN', 'zh-TW'].entries()) { i18n.setLocale(locale); assert.ok(i18n.t(importFailureMessage(result)).startsWith(expected[index])) } } finally { i18n.setLocale('en') }
  })
}

test('QA250 #265 actual project conflict journals parameterized cause without overwriting later edits', async () => {
  const h = fixture(); const values = new Map(); let injected = false
  const storage = {
    getItem: key => values.get(key) || null,
    setItem: (key, value) => {
      values.set(key, value)
      if (!injected && JSON.parse(value).at(-1)?.history.at(-1)?.stage === 'staging') { injected = true; h.edit('later independent draft') }
    }
  }
  h.manager._workspaceOperationJournal = new WorkspaceOperationJournal({ storage })
  const { createTronProjectBundle } = require('../../../libs/remix-code-reader/src/services/tron-project-bundle.js')
  const bundle = createTronProjectBundle({ workspace: h.bundle })
  const result = await h.manager.importProjectBundle(bundle, { destination: 'active', conflict: 'replace', previewId: (await h.manager.previewProjectBundle(bundle)).previewId })
  assert.equal(injected, true); assert.equal(result.ok, false); assert.equal(h.buffer(), 'later independent draft')
  assert.equal(h.read('A.sol'), 'original A'); assert.equal(h.read('B.sol'), 'original B'); assert.equal(h.manager._workspaceMutationOwner, null)
  const event = new WorkspaceOperationJournal({ storage }).recover()[0].history.at(-1)
  const copy = require('../src/app/ui/landing-page/workspace-recovery-copy')
  assert.equal(copy.hasOwnedError(event), true); assert.equal(event.errorMessageValues.path, 'A.sol')
  i18n.setLocale('zh-CN'); assert.equal(i18n.t(copy.recoveryError(event)), '导入目标在预览后发生变化：A.sol。请重新开始导入。'); i18n.setLocale('en')
})
