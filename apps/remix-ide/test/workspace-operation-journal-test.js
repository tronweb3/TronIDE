'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { WorkspaceOperationJournal, WORKSPACE_OPERATION_JOURNAL_KEY } = require('../src/lib/workspace-storage/workspace-operation-journal')

function storage () {
  const values = new Map()
  return {
    getItem: key => values.get(key) || null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: key => values.delete(key),
    values
  }
}

test('journal survives a new controller and exposes only resumable metadata', () => {
  const shared = storage()
  let clock = 100
  const first = new WorkspaceOperationJournal({ storage: shared, now: () => ++clock })
  const entry = first.begin({ operation: 'import project', workspace: 'qa', generation: 4, paths: ['contracts/A.sol'], summary: { count: 1 } })
  assert.ok(entry.id)
  first.record(entry.id, 'writing', { path: 'contracts/A.sol', count: 1 })
  const reopened = new WorkspaceOperationJournal({ storage: shared, now: () => ++clock })
  const recovered = reopened.recover({ workspace: 'qa', generation: 4 })
  assert.equal(recovered.length, 1)
  assert.equal(recovered[0].stage, 'writing')
  assert.equal(recovered[0].recovery, 'manual-review-required')
  assert.equal(JSON.stringify(recovered).includes('source bytes'), false)
  assert.equal(shared.values.has(WORKSPACE_OPERATION_JOURNAL_KEY), true)
  reopened.complete(entry.id, { count: 1 })
  assert.equal(reopened.list({ workspace: 'qa' }).length, 0)
  assert.equal(reopened.list({ workspace: 'qa', includeCompleted: true })[0].state, 'completed')
})

test('journal rejects unsafe path metadata and reports a concurrent write conflict', () => {
  const shared = storage()
  const journal = new WorkspaceOperationJournal({ storage: shared })
  const entry = journal.begin({ operation: 'import', workspace: 'qa', paths: ['../secret'] })
  assert.deepEqual(entry.paths, [])
  const conflicting = {
    getItem: shared.getItem,
    setItem: (key, value) => {
      shared.setItem(key, value)
      if (key === WORKSPACE_OPERATION_JOURNAL_KEY) {
        const parsed = JSON.parse(value)
        parsed.push({ schemaVersion: 1, id: 'other-tab', revision: 999, state: 'pending' })
        shared.setItem(key, JSON.stringify(parsed))
      }
    }
  }
  const other = new WorkspaceOperationJournal({ storage: conflicting })
  assert.throws(() => other.begin({ operation: 'import', workspace: 'qa' }), /journal changed|conflict/i)
})

test('QA221 failed operations survive reload and the next operation until explicitly acknowledged', () => {
  const shared = storage()
  const journal = new WorkspaceOperationJournal({ storage: shared })
  const failed = journal.begin({ operation: 'import', workspace: 'qa', paths: ['A.sol'] })
  journal.fail(failed.id, new Error('original import failure'))
  const pending = journal.begin({ operation: 'rename', workspace: 'qa' })
  const done = journal.begin({ operation: 'export', workspace: 'qa' })
  journal.complete(done.id)
  const reopened = new WorkspaceOperationJournal({ storage: shared })
  const entries = reopened.recover({ workspace: 'qa' })
  assert.deepEqual(entries.map(entry => [entry.id, entry.state]), [[failed.id, 'failed'], [pending.id, 'pending']])
  assert.equal(entries[0].history.at(-1).error, 'original import failure')
  assert.equal(reopened.clear(failed.id, { revision: entries[0].revision, workspace: 'qa' }), true)
  assert.deepEqual(reopened.recover({ workspace: 'qa' }).map(entry => entry.id), [pending.id])
})

test('QA221 acknowledgement refuses a stale revision or a different workspace', () => {
  const shared = storage()
  const journal = new WorkspaceOperationJournal({ storage: shared })
  const entry = journal.begin({ operation: 'import', workspace: 'qa' })
  journal.record(entry.id, 'writing')
  const before = shared.getItem(WORKSPACE_OPERATION_JOURNAL_KEY)
  for (const expected of [{ revision: entry.revision, workspace: 'qa' }, { revision: entry.revision + 1, workspace: 'other' }]) {
    assert.equal(journal.clear(entry.id, expected), false)
    assert.equal(shared.getItem(WORKSPACE_OPERATION_JOURNAL_KEY), before)
  }
  assert.equal(journal.clear('not-present', { revision: 1, workspace: 'qa' }), false)
  assert.equal(journal.clear(entry.id, { revision: entry.revision + 1, workspace: 'qa' }), true)
})

test('QA221 at 31/32/33 unresolved records no existing recovery evidence is discarded', () => {
  const shared = storage()
  const journal = new WorkspaceOperationJournal({ storage: shared })
  const ids = []
  for (let index = 0; index < 32; index++) {
    const entry = journal.begin({ operation: 'import', workspace: 'qa' })
    ids.push(entry.id)
    if (index === 0) journal.fail(entry.id, 'failed first import')
    if (index === 30) assert.equal(journal.recover().length, 31)
  }
  assert.deepEqual(journal.recover().map(entry => entry.id), ids)
  const before = shared.getItem(WORKSPACE_OPERATION_JOURNAL_KEY)
  assert.throws(() => journal.begin({ operation: '33rd import', workspace: 'qa' }), /journal.*full/i)
  assert.equal(shared.getItem(WORKSPACE_OPERATION_JOURNAL_KEY), before)
  const oldest = journal.recover()[0]
  journal.clear(oldest.id, { revision: oldest.revision, workspace: 'qa' })
  journal.begin({ operation: 'after acknowledgement', workspace: 'qa' })
  assert.equal(journal.recover().length, 32)
})

test('QA221 acknowledgement storage failures do not claim success or hide unrelated records', () => {
  const shared = storage()
  const writer = new WorkspaceOperationJournal({ storage: shared })
  const first = writer.begin({ operation: 'first', workspace: 'qa' })
  writer.begin({ operation: 'second', workspace: 'qa' })
  const before = shared.getItem(WORKSPACE_OPERATION_JOURNAL_KEY)
  const journal = new WorkspaceOperationJournal({ storage: { getItem: shared.getItem, setItem: () => { throw new Error('quota denied') } } })
  assert.throws(() => journal.clear(first.id, { revision: first.revision, workspace: 'qa' }), /quota denied/)
  assert.equal(shared.getItem(WORKSPACE_OPERATION_JOURNAL_KEY), before)
  const dropped = new WorkspaceOperationJournal({ storage: { getItem: shared.getItem, setItem: () => {} } })
  assert.throws(() => dropped.clear(first.id, { revision: first.revision, workspace: 'qa' }), /changed|conflict/i)
  assert.equal(shared.getItem(WORKSPACE_OPERATION_JOURNAL_KEY), before)
})

test('journal caps metadata at the documented exact boundaries without storing source bytes', () => {
  for (const delta of [-1, 0, 1]) {
    const journal = new WorkspaceOperationJournal({ storage: storage() })
    const entry = journal.begin({ operation: 'o'.repeat(120 + delta), workspace: 'w'.repeat(160 + delta), paths: Array.from({ length: 256 + delta }, () => 'p'.repeat(300 + delta)) })
    assert.equal(entry.operation.length, Math.min(120 + delta, 120))
    assert.equal(entry.workspace.length, Math.min(160 + delta, 160))
    assert.equal(entry.paths.length, Math.min(256 + delta, 256))
    assert.equal(entry.paths[0].length, Math.min(300 + delta, 300))
    // There is already one started event; these additions put the count at 63/64/65.
    for (let index = 0; index < 63 + delta; index++) journal.record(entry.id, 's'.repeat(80 + delta), { count: index })
    const updated = journal.list()[0]
    assert.equal(updated.history.length, Math.min(64 + delta, 64))
    assert.equal(updated.stage.length, Math.min(80 + delta, 80))
    assert.equal(updated.history.at(-1).count, 62 + delta)
    journal.fail(entry.id, 'e'.repeat(400 + delta), { rollbackErrors: Array.from({ length: 256 + delta }, () => 'r'.repeat(300 + delta)) })
    const failure = journal.list({ includeCompleted: true })[0].history.at(-1)
    assert.equal(failure.error.length, Math.min(400 + delta, 400))
    assert.equal(failure.rollbackErrors.length, Math.min(256 + delta, 256))
    assert.equal(failure.rollbackErrors[0].length, Math.min(300 + delta, 300))
  }
})

test('journal encoded storage bound accepts N-1/N characters and rejects N+1 without writing', () => {
  for (const length of [262143, 262144, 262145]) {
    const shared = storage()
    const journal = new WorkspaceOperationJournal({ storage: shared })
    const entries = [{ schemaVersion: 1, id: 'exact-boundary', revision: 1, summary: '' }]
    entries[0].summary = 'a'.repeat(length - JSON.stringify(entries).length)
    assert.equal(JSON.stringify(entries).length, length)
    if (length > 262144) {
      assert.throws(() => journal._write(entries), /storage limit/)
      assert.equal(shared.getItem(WORKSPACE_OPERATION_JOURNAL_KEY), null)
    } else {
      assert.equal(journal._write(entries), true)
      assert.equal(shared.getItem(WORKSPACE_OPERATION_JOURNAL_KEY).length, length)
    }
  }
})

test('QA269 journal begin reports real browser quota without exposing raw errors; other failures are unchanged', () => {
  const { uiErrorMessage, isUiError } = require('../../../libs/remix-ui/i18n/messages')
  const { createI18n } = require('../../../libs/remix-ui/i18n')
  const original = new Map([['existing', 'untouched']])
  const fail = error => ({ getItem: key => original.get(key) || null, setItem: () => { throw error } })
  const quota = Object.assign(new Error("raw journal key and browser diagnostic"), { name: 'QuotaExceededError' })
  const journal = new WorkspaceOperationJournal({ storage: fail(quota) })
  assert.throws(() => journal.begin({ operation: 'import', workspace: 'qa' }), error => {
    assert.equal(isUiError(error), true)
    assert.doesNotMatch(error.message, /raw journal/)
    for (const [locale, fragment] of [['en', 'Browser storage is full'], ['zh-CN', '浏览器存储空间已满'], ['zh-TW', '瀏覽器儲存空間已滿']]) {
      const i18n = createI18n(); i18n.setLocale(locale)
      assert.match(i18n.t(uiErrorMessage(error)), new RegExp(fragment))
    }
    return true
  })
  assert.deepEqual([...original], [['existing', 'untouched']])
  const other = new Error('remote service quota exceeded')
  assert.throws(() => new WorkspaceOperationJournal({ storage: fail(other) }).begin({ operation: 'import' }), error => error === other)
})

for (const phase of ['record', 'complete', 'fail', 'clear']) {
  test(`QA269 later journal quota at ${phase} preserves checkpoint and actionable cause`, () => {
    const store = storage(); let full = false
    const quota = Object.assign(new Error('later quota'), { name: 'QuotaExceededError' })
    const journal = new WorkspaceOperationJournal({ storage: { getItem: store.getItem, setItem: (key, value) => {
      if (full) throw quota
      store.setItem(key, value)
    } } })
    const entry = journal.begin({ operation: 'import Gist', workspace: 'qa' })
    const before = store.getItem(WORKSPACE_OPERATION_JOURNAL_KEY)
    full = true
    assert.throws(() => journal[phase](entry.id, phase === 'clear' ? undefined : 'writing'), error => {
      const { uiErrorMessage } = require('../../../libs/remix-ui/i18n/messages')
      const { createI18n } = require('../../../libs/remix-ui/i18n')
      assert.equal(error.code, 'WORKSPACE_JOURNAL_QUOTA')
      for (const [locale, fragment] of [['en', 'The recovery journal could not be saved'], ['zh-CN', '无法保存恢复日志'], ['zh-TW', '無法儲存復原日誌']]) {
        const i18n = createI18n(); i18n.setLocale(locale)
        assert.ok(i18n.t(uiErrorMessage(error)).includes(fragment))
      }
      assert.doesNotMatch(error.message, /later quota|could not start/)
      return true
    })
    assert.equal(store.getItem(WORKSPACE_OPERATION_JOURNAL_KEY), before)
    assert.equal(journal.recover()[0].stage, 'started')
    full = false
    assert.equal(journal.record(entry.id, 'writing', { path: 'A.sol' }), true)
  })
}
