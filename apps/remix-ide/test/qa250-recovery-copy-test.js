/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test'); const assert = require('node:assert/strict')
const { WorkspaceOperationJournal } = require('../src/lib/workspace-storage/workspace-operation-journal')
const { uiError } = require('../../../libs/remix-ui/i18n/messages')
function fixture () {
  const values = new Map(); const storage = { getItem: k => values.get(k) || null, setItem: (k, v) => values.set(k, v) }
  return { journal: new WorkspaceOperationJournal({ storage }), storage }
}
test('QA250 #265 journal persists owned labels and owned error provenance, not a foreign matching string', () => {
  const { journal, storage } = fixture()
  const owned = journal.begin({ operation: 'import project bundle', operationCode: 'project-import', workspace: 'qa' })
  const cause = 'The workspace changed while preparing the import preview.'
  journal.fail(owned.id, uiError(cause))
  const other = journal.begin({ operation: 'import project bundle', workspace: 'qa' }); journal.fail(other.id, new Error(cause))
  const [first, foreign] = new WorkspaceOperationJournal({ storage }).recover()
  assert.equal(first.operationCode, 'project-import'); assert.equal(first.history.at(-1).errorMessageKey, cause)
  assert.equal(foreign.operationCode, undefined); assert.equal(foreign.history.at(-1).errorMessageKey, undefined)
  assert.equal(foreign.history.at(-1).error, cause)
})

const copy = require('../src/app/ui/landing-page/workspace-recovery-copy')
const runtime = require('../../../libs/remix-ui/i18n')
for (const locale of ['en', 'zh-CN', 'zh-TW']) {
  test(`QA250 #265 recovery metadata/error descriptors are localized with literal legacy/provider text in ${locale}`, () => {
    const i18n = runtime; i18n.setLocale(locale)
    const { journal } = fixture(); const entry = journal.begin({ operation: 'import project bundle', operationCode: 'project-import', workspace: 'Name remains literal' })
    journal.fail(entry.id, uiError('The workspace changed while preparing the import preview.'))
    const recovered = journal.recover()[0]; const event = recovered.history.at(-1)
    const header = [copy.recoveryOperation(recovered), copy.recoveryStage(recovered.state), copy.recoveryStage(recovered.stage)].map(d => i18n.t(d)).join(' · ')
    assert.equal(header, locale === 'en' ? 'Import project bundle · Recovery failed · Recovery failed' : locale === 'zh-CN' ? '导入项目交接包 · 未完成 · 未完成' : '匯入專案交接包 · 未完成 · 未完成')
    assert.equal(copy.hasOwnedError(event), true); assert.equal(copy.hasOwnedOperation(recovered), true)
    assert.equal(i18n.t(copy.recoveryError(event)), i18n.t(event.errorMessageKey))
    const foreign = { error: event.error }; assert.equal(copy.hasOwnedError(foreign), false); assert.equal(i18n.t(copy.recoveryError(foreign)), event.error)
    assert.equal(copy.hasOwnedOperation({ operation: 'import project bundle' }), false)
    assert.equal(recovered.workspace, 'Name remains literal')
    for (const value of ['constructor', '__proto__', 'toString', 'provider stage']) {
      assert.equal(i18n.t(copy.recoveryStage(value)), value)
      assert.equal(copy.hasOwnedOperation({ operationCode: value }), false)
      assert.equal(i18n.t(copy.recoveryOperation({ operationCode: value })), i18n.t('Workspace operation'))
    }
  })
}

const templates = [
  ['Import target changed after preview: {path}. Start the import again.', '导入目标在预览后发生变化：{path}。请重新开始导入。', '匯入目標在預覽後發生變更：{path}。請重新開始匯入。'],
  ['Import target changed after preview: {path}. Preview the bundle again.', '预览后导入目标已更改：{path}。请重新预览文件包。', '預覽後匯入目標已變更：{path}。請重新預覽檔案包。']
]
for (const [message] of templates) {
  test('QA250 #265 parameterized owned error survives journal reload: ' + message, () => {
    const { journal, storage } = fixture(); const entry = journal.begin({ workspace: 'qa', operationCode: 'project-import' })
    const path = '中文 🌊/{value}/<img src=x>.sol'
    journal.fail(entry.id, uiError(message, { path }))
    const event = new WorkspaceOperationJournal({ storage }).recover()[0].history.at(-1)
    assert.equal(copy.hasOwnedError(event), true)
    for (const locale of ['en', 'zh-CN', 'zh-TW']) {
      runtime.setLocale(locale)
      const expected = locale === 'en' ? message.replace('{path}', path) : locale === 'zh-CN'
        ? (message.includes('Start') ? `导入目标在预览后发生变化：${path}。请重新开始导入。` : `预览后导入目标已更改：${path}。请重新预览文件包。`)
        : (message.includes('Start') ? `匯入目標在預覽後發生變更：${path}。請重新開始匯入。` : `預覽後匯入目標已變更：${path}。請重新預覽檔案包。`)
      assert.equal(runtime.t(copy.recoveryError(event)), expected)
    }
    runtime.setLocale('en')
  })
}
for (const value of ['literal {count} 中文', 0, 1, true, false, null, { message: 'owned?', values: {} }, Infinity, NaN]) {
  test('QA250 #265 journal descriptor scalar boundary ' + String(value), () => {
    const { journal, storage } = fixture(); const entry = journal.begin({ workspace: 'qa' })
    journal.fail(entry.id, uiError('Import target changed after preview: {path}. Start the import again.', { path: value }))
    const event = new WorkspaceOperationJournal({ storage }).recover()[0].history.at(-1)
    const supported = value === null || typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value)
    assert.equal(copy.hasOwnedError(event), supported)
    assert.equal(runtime.t(copy.recoveryError(event)), event.error)
  })
}
for (const size of [399, 400, 401]) {
  test('QA250 #265 bounded raw diagnostic length ' + size, () => {
    const { journal } = fixture(); const entry = journal.begin({ workspace: 'qa' })
    journal.fail(entry.id, uiError('{path}', { path: 'x'.repeat(size) }))
    const event = journal.recover()[0].history.at(-1)
    assert.equal(event.error.length, Math.min(size, 400))
    assert.equal(copy.hasOwnedError(event), size <= 400)
    assert.equal(event.errorMessageKey, size <= 400 ? '{path}' : undefined)
  })
}
test('QA250 #265 JSON escaping cannot reject an otherwise bounded owned path', () => {
  const { journal, storage } = fixture(); const entry = journal.begin({ workspace: 'qa' })
  const path = '"'.repeat(280)
  journal.fail(entry.id, uiError(templates[0][0], { path }))
  const event = new WorkspaceOperationJournal({ storage }).recover()[0].history.at(-1)
  assert.equal(copy.hasOwnedError(event), true); assert.equal(event.errorMessageValues.path, path)
  runtime.setLocale('zh-CN'); assert.equal(runtime.t(copy.recoveryError(event)), `导入目标在预览后发生变化：${path}。请重新开始导入。`); runtime.setLocale('en')
})
test('QA250 #265 unused descriptor parameters are not persisted as hidden metadata', () => {
  const { journal } = fixture(); const entry = journal.begin({ workspace: 'qa' })
  journal.fail(entry.id, uiError(templates[0][0], { path: 'A.sol', unused: 'must not store' }))
  const event = journal.recover()[0].history.at(-1)
  assert.equal(event.errorMessageValues, undefined); assert.equal(event.errorMessageKey, undefined)
  assert.equal(copy.hasOwnedError({ error: 'A.sol', errorMessageKey: '{path}', errorMessageValues: { path: 'A.sol', unused: 'must not trust' } }), false)
})
test('QA250 #265 malformed persisted descriptors never replace literal diagnostic', () => {
  const { journal } = fixture(); const entry = journal.begin({ workspace: 'qa' }); const message = templates[0][0]
  journal.fail(entry.id, uiError(message, { path: 'A.sol' }))
  const event = journal.recover()[0].history.at(-1)
  assert.equal(copy.hasOwnedError(event), true)
  for (const change of [{ errorMessageValues: { path: 'B.sol' } }, { errorMessageValues: [] }, { errorMessageValues: null }, { errorMessageValues: { path: { message: 'A.sol', values: {} } } }, { errorMessageKey: {} }, { error: 'changed' }]) {
    const malformed = { ...event, ...change }
    assert.equal(copy.hasOwnedError(malformed), false)
    assert.equal(runtime.t(copy.recoveryError(malformed)), malformed.error)
  }
  for (const error of [new Error(event.error), Object.assign(new Error(event.error), { message: event.error, values: { path: 'A.sol' }, errorMessageKey: message })]) {
    const next = journal.begin({ workspace: 'qa' }); journal.fail(next.id, error)
    assert.equal(copy.hasOwnedError(journal.recover().at(-1).history.at(-1)), false)
  }
})

for (const size of [399, 400, 401]) {
  test('QA250 #265 bounded descriptor template length ' + size, () => {
    const { journal } = fixture(); const entry = journal.begin({ workspace: 'qa' })
    const message = 'x'.repeat(size - 6) + '{path}'
    journal.fail(entry.id, uiError(message, { path: '' }))
    const event = journal.recover()[0].history.at(-1)
    assert.equal(event.error.length, size - 6); assert.equal(copy.hasOwnedError(event), size <= 400)
    assert.equal(event.errorMessageKey, size <= 400 ? message : undefined)
  })
}
test('QA250 #265 non-placeholder keys cannot smuggle unused values through a matching template', () => {
  const { journal } = fixture(); const entry = journal.begin({ workspace: 'qa' })
  journal.fail(entry.id, uiError('{not-a-placeholder}', { 'not-a-placeholder': 'do not retain' }))
  const event = journal.recover()[0].history.at(-1)
  assert.equal(event.errorMessageValues, undefined); assert.equal(event.errorMessageKey, undefined)
  assert.equal(copy.hasOwnedError({ error: '{not-a-placeholder}', errorMessageKey: '{not-a-placeholder}', errorMessageValues: { 'not-a-placeholder': 'do not retain' } }), false)
})
