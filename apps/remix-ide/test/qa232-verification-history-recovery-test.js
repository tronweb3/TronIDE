'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
// Reuse only the existing test setup; load the complete production class/library.
const filename = path.join(__dirname, 'contract-verification-regression-test.js')
const source = fs.readFileSync(filename, 'utf8')
const harness = new Module(filename, module)
harness.filename = filename
harness.paths = Module._nodeModulePaths(path.dirname(filename))
harness._compile(source.slice(0, source.indexOf('\ntest(')) + '\nmodule.exports = { fixture, history, ADDRESS };', filename)
const { fixture: baseFixture, history, ADDRESS } = harness.exports
function fixture () {
  const result = baseFixture()
  result.compilation.choices = []
  return result
}
const TASKS = history.STORAGE_KEY
const PACKAGES = 'tronide.contractVerification.history'
const packageText = index => JSON.stringify({ network: 'nile', contractAddress: ADDRESS, contractName: 'Probe-' + index, compilerVersion: '0.8.20', generatedAt: '2026-10-24T00:00:00Z' })
const record = index => history.createTronVerificationHistoryEntry({ address: ADDRESS, network: 'nile', workspace: 'qa', sourceFingerprint: 'build-' + index, status: 'verified' })
const archivedRaw = (key, raw) => Object.keys(window.localStorage).some(name => name !== key && window.localStorage.getItem(name) === raw)

for (const raw of ['{broken', '{}', 'null']) {
  test('QA232 I-2 task history corruption ' + raw + ' is diagnosed, recoverable and retained before new saves', async () => {
    window.localStorage.clear()
    window.localStorage.setItem(TASKS, raw)
    const { tab } = fixture()
    const result = await tab.aiListVerificationHistory()
    assert.equal(result.ok, false, 'corruption is not successful empty history')
    const view = tab.render()
    assert.ok(view.querySelector('[data-id="contractVerificationClearHistory"]'), 'reset is available without rows')
    assert.match(view.querySelector('[data-id="contractVerificationHistoryWarning"]').textContent, /invalid|corrupt/i)
    assert.equal(history.upsertTronVerificationHistory(record(1)), true)
    assert.ok(archivedRaw(TASKS, raw), 'original raw data survives recovery')
    assert.equal((await tab.aiListVerificationHistory()).ok, true)
    assert.equal(history.listTronVerificationHistory()[0].sourceFingerprint, 'build-1')
  })

  test('QA232 I-2 package history corruption ' + raw + ' preserves the original and accepts the next export', () => {
    window.localStorage.clear()
    window.localStorage.setItem(PACKAGES, raw)
    const { tab } = fixture()
    tab.savePackageHistory(packageText(1))
    assert.ok(archivedRaw(PACKAGES, raw), 'package metadata raw value is retained')
    assert.equal(JSON.parse(window.localStorage.getItem(PACKAGES))[0].contractName, 'Probe-1')
    assert.equal(tab.getPackageHistory().length, 1)
  })
}

test('QA232 I-2 unreadable task history returns failure, never resets or archives the original', async () => {
  window.localStorage.clear()
  const prior = JSON.stringify([record(1)])
  window.localStorage.setItem(TASKS, prior)
  const { tab } = fixture()
  const originalGet = window.Storage.prototype.getItem
  window.Storage.prototype.getItem = function (key) { if (key === TASKS) throw new Error('synthetic unreadable'); return originalGet.call(this, key) }
  try {
    assert.equal((await tab.aiListVerificationHistory()).ok, false)
    assert.equal(history.upsertTronVerificationHistory(record(2)), false)
  } finally { window.Storage.prototype.getItem = originalGet }
  assert.equal(window.localStorage.getItem(TASKS), prior)
  assert.deepEqual(Object.keys(window.localStorage), [TASKS])
})

test('QA232 I-2 failed recovery-copy write preserves corrupt data and a retry recovers', () => {
  window.localStorage.clear()
  window.localStorage.setItem(TASKS, '{corrupt')
  const originalSet = window.Storage.prototype.setItem
  window.Storage.prototype.setItem = function () { throw new Error('synthetic quota') }
  try { assert.equal(history.upsertTronVerificationHistory(record(1)), false) } finally { window.Storage.prototype.setItem = originalSet }
  assert.equal(window.localStorage.getItem(TASKS), '{corrupt')
  assert.equal(history.upsertTronVerificationHistory(record(1)), true)
  assert.ok(archivedRaw(TASKS, '{corrupt'))
})

test('QA232 I-3 successful package export clears its stale warning but not a different store failure', () => {
  window.localStorage.clear()
  const { tab } = fixture()
  const originalSet = window.Storage.prototype.setItem
  window.Storage.prototype.setItem = function (key, value) { if (key === PACKAGES) throw new Error('synthetic quota'); return originalSet.call(this, key, value) }
  try { tab.savePackageHistory(packageText(1)) } finally { window.Storage.prototype.setItem = originalSet }
  assert.ok(tab.render().querySelector('[data-id="contractVerificationHistoryWarning"]'))
  tab.savePackageHistory(packageText(1))
  tab.update()
  assert.equal(tab.render().querySelector('[data-id="contractVerificationHistoryWarning"]'), null)
  window.localStorage.setItem(TASKS, '{unreadable format')
  tab.getVerificationHistory()
  tab.savePackageHistory(packageText(2))
  tab.update()
  assert.ok(tab.render().querySelector('[data-id="contractVerificationHistoryWarning"]'), 'task corruption remains visible')
})

test('QA232 I-3 exporting an existing build retries its failed history operation after reads recover', async () => {
  window.localStorage.clear()
  const { tab, compilation } = fixture()
  tab._recordVerificationHistory({ compilation, sourceFingerprint: tab.getCompilationFingerprint(compilation), status: 'verified', lastCheckedAt: 1234 })
  const previous = history.listTronVerificationHistory()[0]
  tab.render()
  const get = window.Storage.prototype.getItem
  window.Storage.prototype.getItem = function (key) { if (key === TASKS) throw new Error('synthetic task read failure'); return get.call(this, key) }
  try { await tab.generatePackage() } finally { window.Storage.prototype.getItem = get }
  assert.ok(tab.render().querySelector('[data-id="contractVerificationHistoryWarning"]'))
  await tab.generatePackage()
  assert.equal(tab.render().querySelector('[data-id="contractVerificationHistoryWarning"]'), null)
  assert.deepEqual(history.listTronVerificationHistory()[0], previous, 'retry does not replace the original checked result or time with pending')
})

test('QA232 II-5 AI clear removes live rendered rows and resets the count without another confirm', async () => {
  window.localStorage.clear()
  history.upsertTronVerificationHistory(record(1))
  const { tab } = fixture()
  const el = tab.render(); document.body.append(el)
  tab._historyVisibleCount = 24
  const confirm = window.confirm
  window.confirm = () => { throw new Error('AI already approved; do not confirm again') }
  try {
    assert.equal(el.querySelectorAll('[data-id="contractVerificationTaskHistoryEntry"]').length, 1)
    assert.equal((await tab.aiClearVerificationHistory()).ok, true)
    assert.equal(el.querySelectorAll('[data-id="contractVerificationTaskHistoryEntry"]').length, 0)
    assert.equal(tab._historyVisibleCount, 8)
    assert.equal(window.localStorage.getItem(TASKS), null)
  } finally { window.confirm = confirm; el.remove() }
})

test('QA232 II-5 failed AI clear reports failure rather than claiming cleared, retains rows and retries', async () => {
  window.localStorage.clear()
  history.upsertTronVerificationHistory(record(1))
  const { tab } = fixture()
  const el = tab.render(); document.body.append(el)
  const remove = window.Storage.prototype.removeItem
  window.Storage.prototype.removeItem = function (key) { if (key === TASKS) throw new Error('synthetic remove failure'); return remove.call(this, key) }
  try {
    const result = await tab.aiClearVerificationHistory()
    assert.equal(result.ok, false)
    assert.doesNotMatch(result.message, /history cleared/i)
    assert.equal(el.querySelectorAll('[data-id="contractVerificationTaskHistoryEntry"]').length, 1)
  } finally { window.Storage.prototype.removeItem = remove }
  try { assert.equal((await tab.aiClearVerificationHistory()).ok, true) } finally { el.remove() }
})

for (const size of [49, 50, 51]) {
  test('QA232 preserves task history capacity for ' + size + ' entries', () => {
    window.localStorage.clear()
    for (let index = 0; index < size; index++) assert.equal(history.upsertTronVerificationHistory(record(index)), true)
    assert.equal(history.listTronVerificationHistory({ limit: 50 }).length, Math.min(size, 50))
  })
}
for (const size of [4, 5, 6]) {
  test('QA232 preserves package history capacity for ' + size + ' exports', () => {
    window.localStorage.clear()
    const { tab } = fixture()
    for (let index = 0; index < size; index++) tab.savePackageHistory(packageText(index))
    assert.equal(tab.getPackageHistory().length, Math.min(size, 5))
  })
}

for (const raw of ['{broken', '{}', 'null']) {
  test('QA232 I-2 actual task writer archives corrupt raw data before replacing ' + raw, () => {
    window.localStorage.clear()
    window.localStorage.setItem(TASKS, raw)
    assert.equal(history.upsertTronVerificationHistory(record(1)), true)
    assert.ok(archivedRaw(TASKS, raw))
    assert.equal(history.listTronVerificationHistory()[0].sourceFingerprint, 'build-1')
  })
}

test('QA232 I-2 failed new history write keeps the original and its recovery copy until retry', () => {
  window.localStorage.clear()
  window.localStorage.setItem(TASKS, '{original')
  const set = window.Storage.prototype.setItem
  window.Storage.prototype.setItem = function (key, value) { if (key === TASKS) throw new Error('synthetic history write failure'); return set.call(this, key, value) }
  try { assert.equal(history.upsertTronVerificationHistory(record(1)), false) } finally { window.Storage.prototype.setItem = set }
  assert.equal(window.localStorage.getItem(TASKS), '{original')
  assert.ok(archivedRaw(TASKS, '{original'))
  assert.equal(history.upsertTronVerificationHistory(record(1)), true)
})

test('QA232 I-2 another corrupt value never overwrites the retained original recovery copy', () => {
  window.localStorage.clear()
  window.localStorage.setItem(TASKS, '{first')
  assert.equal(history.upsertTronVerificationHistory(record(1)), true)
  window.localStorage.setItem(TASKS, '{second')
  assert.equal(history.upsertTronVerificationHistory(record(2)), false)
  assert.equal(window.localStorage.getItem(TASKS), '{second')
  assert.ok(archivedRaw(TASKS, '{first'))
  assert.equal(history.clearTronVerificationHistory(), true)
  assert.deepEqual(Object.keys(window.localStorage), [], 'explicit clear also clears retained history metadata')
  assert.equal(history.upsertTronVerificationHistory(record(3)), true)
})

test('QA232 I-2 package reset is available without rows, cancel preserves data and confirm allows new exports', () => {
  window.localStorage.clear()
  window.localStorage.setItem(PACKAGES, '{broken exports')
  const { tab } = fixture()
  const el = tab.render(); document.body.append(el)
  const confirm = window.confirm
  try {
    assert.ok(el.querySelector('[data-id="contractVerificationClearPackageHistory"]'))
    window.confirm = () => false
    el.querySelector('[data-id="contractVerificationClearPackageHistory"]').click()
    assert.equal(window.localStorage.getItem(PACKAGES), '{broken exports')
    window.confirm = () => true
    el.querySelector('[data-id="contractVerificationClearPackageHistory"]').click()
    assert.equal(window.localStorage.getItem(PACKAGES), null)
    tab.savePackageHistory(packageText(1))
    assert.equal(tab.getPackageHistory().length, 1)
  } finally { window.confirm = confirm; el.remove() }
})
