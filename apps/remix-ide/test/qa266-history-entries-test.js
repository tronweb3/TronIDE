/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const filename = path.join(__dirname, 'contract-verification-regression-test.js')
const source = fs.readFileSync(filename, 'utf8')
const harness = new Module(filename, module)
harness.filename = filename
harness.paths = Module._nodeModulePaths(path.dirname(filename))
harness._compile(source.slice(0, source.indexOf('\ntest(')) + '\nmodule.exports = { fixture, history };', filename)
const { fixture: baseFixture, history } = harness.exports
const KEY = 'tronide.contractVerification.history'
const valid = name => ({ contractName: name, network: 'nile', contractAddress: 'synthetic-address', compilerVersion: '0.8.20', generatedAt: '2026-10-27T00:00:00Z' })
function fixture (entries) {
  window.localStorage.clear()
  window.localStorage.setItem(KEY, JSON.stringify(entries))
  const result = baseFixture(); result.compilation.choices = []
  return result.tab
}
function view (tab) { return tab.render() }
for (const bad of [null, 'invalid', 1, false, []]) {
  test(`QA266 ignores ${JSON.stringify(bad)} history members without rewriting bytes and retains Clear`, () => {
    const tab = fixture([bad]); const raw = window.localStorage.getItem(KEY)
    assert.deepEqual(tab.getPackageHistory(), [])
    const rendered = view(tab)
    assert.ok(rendered.matches('[data-id="contractVerificationPlugin"]'))
    assert.ok(rendered.querySelector('[data-id="contractVerificationClearPackageHistory"]'))
    assert.equal(window.localStorage.getItem(KEY), raw)
  })
}
for (const entries of [[], [{}], [valid('Kept')]]) {
  test(`QA266 valid history ${JSON.stringify(entries)} is unchanged and has no corruption warning`, () => {
    const tab = fixture(entries)
    assert.deepEqual(tab.getPackageHistory(), entries)
    assert.equal(view(tab).querySelector('[data-id="contractVerificationHistoryWarning"]'), null)
    assert.equal(window.localStorage.getItem(KEY), JSON.stringify(entries))
  })
}
for (const field of ['contractName', 'network', 'contractAddress', 'generatedAt']) {
  test(`QA266 ignores object-valued ${field} metadata instead of letting it break rendering`, () => {
    const entries = [{ ...valid('Unsafe'), [field]: { toString: null } }, valid('Kept')]
    const tab = fixture(entries)
    assert.deepEqual(tab.getPackageHistory(), [valid('Kept')])
    assert.equal(view(tab).querySelectorAll('[data-id="contractVerificationPackageHistory"] li').length, 1)
    assert.equal(window.localStorage.getItem(KEY), JSON.stringify(entries))
  })
}
test('QA266 legacy scalar metadata remains visible without new schema restrictions', () => {
  const entries = [{ contractName: 123, network: false, contractAddress: 456, generatedAt: 0 }]
  const tab = fixture(entries)
  assert.deepEqual(tab.getPackageHistory(), entries)
  assert.match(view(tab).querySelector('[data-id="contractVerificationPackageHistory"]').textContent, /123/)
})
for (const [generatedAt, expected] of [
  ['2026-09-09T09:09:09Z', '2026-09-09 09:09:09 UTC'],
  ['2026-10-10T10:10:10Z', '2026-10-10 10:10:10 UTC'],
  ['2026-11-11T11:11:11Z', '2026-11-11 11:11:11 UTC'],
  ['invalid-date', 'Unknown time']
]) {
  test(`QA266 history timestamp keeps UTC padding and invalid fallback for ${generatedAt}`, () => {
    const tab = fixture([{ ...valid('Kept'), generatedAt }])
    assert.equal(view(tab).querySelector('[data-id="contractVerificationPackageHistory"] time').textContent, expected)
  })
}
test('QA266 mixed history retains two valid records in order and renders only their metadata', () => {
  const a = valid('First-kept'); const b = valid('Second-kept')
  const entries = [null, a, 42, false, [], 'bad', b]; const tab = fixture(entries)
  assert.deepEqual(tab.getPackageHistory(), [a, b])
  const rendered = view(tab); const rows = rendered.querySelectorAll('[data-id="contractVerificationPackageHistory"] li')
  assert.equal(rows.length, 2)
  assert.match(rows[0].textContent, /First-kept/); assert.match(rows[1].textContent, /Second-kept/)
  assert.equal(window.localStorage.getItem(KEY), JSON.stringify(entries))
})
test('QA266 corrupt-only Clear honors cancel then acceptance without changing the other store', () => {
  const tab = fixture([null]); window.localStorage.setItem(history.STORAGE_KEY, '[]')
  const original = window.confirm
  try {
    assert.ok(view(tab).querySelector('[data-id="contractVerificationClearPackageHistory"]'))
    window.confirm = () => false; assert.equal(tab.clearPackageHistory(), false)
    assert.equal(window.localStorage.getItem(KEY), '[null]')
    window.confirm = () => true; assert.equal(tab.clearPackageHistory(), true)
    assert.equal(window.localStorage.getItem(KEY), null)
    assert.equal(window.localStorage.getItem(history.STORAGE_KEY), '[]')
    assert.equal(view(tab).querySelector('[data-id="contractVerificationHistoryWarning"]'), null)
  } finally { window.confirm = original }
})
test('QA266 denied removal remains recoverable without claiming the corrupt history was cleared', () => {
  const tab = fixture([null]); const originalRemove = window.Storage.prototype.removeItem; const originalConfirm = window.confirm
  try {
    window.confirm = () => true
    window.Storage.prototype.removeItem = function (key) { if (key === KEY) throw new Error('synthetic denied removal'); return originalRemove.call(this, key) }
    assert.equal(tab.clearPackageHistory(), false)
    assert.equal(window.localStorage.getItem(KEY), '[null]')
    assert.ok(view(tab).querySelector('[data-id="contractVerificationClearPackageHistory"]'))
    window.Storage.prototype.removeItem = originalRemove
    assert.equal(tab.clearPackageHistory(), true)
    assert.equal(window.localStorage.getItem(KEY), null)
  } finally { window.Storage.prototype.removeItem = originalRemove; window.confirm = originalConfirm }
})

for (const store of ['packages', 'tasks']) {
  for (const failOn of ['primary', 'backup']) {
    test(`QA250 #178 ${store} ${failOn} removal failure retains recovery data and supports explicit retry`, () => {
      const tab = fixture([null]); const key = store === 'packages' ? KEY : history.STORAGE_KEY
      const backup = key + '.corrupt-backup'; const raw = store === 'packages' ? '[null]' : '{invalid tasks'; const originalBytes = '{original recovery data'
      window.localStorage.setItem(key, raw); window.localStorage.setItem(backup, originalBytes)
      window.localStorage.setItem('qa250-unrelated-history', 'unchanged')
      const originalRemove = window.Storage.prototype.removeItem; const originalConfirm = window.confirm
      const clear = () => store === 'packages' ? tab.clearPackageHistory() : tab._clearVerificationHistory()
      try {
        assert.ok(view(tab).querySelector(`[data-id="${store === 'packages' ? 'contractVerificationClearPackageHistory' : 'contractVerificationClearHistory'}"]`), 'the failing Clear must be an initially reachable action')
        window.confirm = () => true
        window.Storage.prototype.removeItem = function (name) {
          if (name === (failOn === 'primary' ? key : backup)) throw new Error('synthetic denied removal')
          return originalRemove.call(this, name)
        }
        assert.equal(clear(), false)
        if (failOn === 'primary') assert.equal(window.localStorage.getItem(key), raw)
        assert.equal(window.localStorage.getItem(backup), originalBytes, 'failed Clear must not destroy its recovery copy')
        assert.ok(view(tab).querySelector(`[data-id="${store === 'packages' ? 'contractVerificationClearPackageHistory' : 'contractVerificationClearHistory'}"]`))
        const fresh = baseFixture(); fresh.compilation.choices = []
        assert.ok(view(fresh.tab).querySelector(`[data-id="${store === 'packages' ? 'contractVerificationClearPackageHistory' : 'contractVerificationClearHistory'}"]`), 'reopening the panel must retain recovery access')
        window.Storage.prototype.removeItem = originalRemove
        assert.equal(clear(), true)
        assert.equal(window.localStorage.getItem(key), null); assert.equal(window.localStorage.getItem(backup), null)
        assert.equal(window.localStorage.getItem('qa250-unrelated-history'), 'unchanged')
      } finally { window.Storage.prototype.removeItem = originalRemove; window.confirm = originalConfirm }
    })
  }
  test(`QA250 #178 ${store} orphaned empty backup is diagnosed and can be explicitly cleared`, () => {
    const tab = fixture([]); const key = store === 'packages' ? KEY : history.STORAGE_KEY
    window.localStorage.removeItem(key); window.localStorage.setItem(key + '.corrupt-backup', '')
    const rendered = view(tab)
    assert.ok(rendered.querySelector(`[data-id="${store === 'packages' ? 'contractVerificationClearPackageHistory' : 'contractVerificationClearHistory'}"]`))
    assert.ok(rendered.querySelector('[data-id="contractVerificationHistoryWarning"]'))
    assert.equal(window.localStorage.getItem(key + '.corrupt-backup'), '')
    const saved = store === 'packages' ? tab.savePackageHistory(JSON.stringify(valid('New export'))) : history.upsertTronVerificationHistory(history.createTronVerificationHistoryEntry({ network: 'nile', address: 'synthetic', status: 'unknown' }))
    assert.equal(saved, false, 'a new save must not overwrite the retained orphan')
    assert.equal(window.localStorage.getItem(key), null)
    assert.equal(window.localStorage.getItem(key + '.corrupt-backup'), '')
    const confirm = window.confirm
    try {
      window.confirm = () => true
      assert.equal(store === 'packages' ? tab.clearPackageHistory() : tab._clearVerificationHistory(), true)
      assert.equal(window.localStorage.getItem(key + '.corrupt-backup'), null)
    } finally { window.confirm = confirm }
  })
}

// QA270: same recovery surface, different persisted store (verification tasks).
function validTask (name) {
  return history.createTronVerificationHistoryEntry({ workspace: 'qa', network: 'nile', address: 'TSyntheticTaskAddress', sourceFingerprint: 'build-' + name, contractName: name, status: 'verified', updatedAt: 1793062800000 })
}
function taskFixture (entries) {
  const tab = fixture([])
  window.localStorage.setItem(history.STORAGE_KEY, JSON.stringify(entries))
  return tab
}
for (const bad of [5, {}, [], true, { toString: null }]) {
  test(`QA270 malformed address ${JSON.stringify(bad)} cannot break actual rendering or hide Clear`, () => {
    const kept = validTask('Kept'); const entries = [{ ...validTask('Bad'), address: bad }, kept]
    const tab = taskFixture(entries); const raw = window.localStorage.getItem(history.STORAGE_KEY)
    assert.doesNotThrow(() => view(tab))
    assert.deepEqual(tab.getVerificationHistory(), [kept])
    const rendered = view(tab)
    assert.ok(rendered.querySelector('[data-id="contractVerificationHistoryWarning"]'))
    assert.ok(rendered.querySelector('[data-id="contractVerificationClearHistory"]'))
    assert.equal(window.localStorage.getItem(history.STORAGE_KEY), raw)
  })
}
test('QA270 sparse and safe legacy scalar task metadata remain unchanged', () => {
  const entries = [{}, ...[null, '', 0, false, 'TSyntheticTaskAddress'].map((address, i) => ({ ...validTask('Safe' + i), address, contractName: 123, compilerVersion: false }))]
  const tab = taskFixture(entries); const raw = window.localStorage.getItem(history.STORAGE_KEY)
  assert.deepEqual(tab.getVerificationHistory(), entries)
  assert.equal(view(tab).querySelector('[data-id="contractVerificationHistoryWarning"]'), null)
  assert.equal(window.localStorage.getItem(history.STORAGE_KEY), raw)
})
for (const field of ['workspace', 'contractName', 'network', 'status', 'sourceFile', 'compilerVersion', 'statusMessage', 'sourceFingerprint', 'updatedAt', 'lastCheckedAt']) {
  for (const value of [{ toString: null }, []]) {
    test(`QA270 malformed ${field} ${Array.isArray(value) ? 'array' : 'object'} cannot enter the display model`, () => {
      const kept = validTask('Kept'); const entries = [{ ...validTask('Bad'), [field]: value }, kept]
      const tab = taskFixture(entries); const raw = window.localStorage.getItem(history.STORAGE_KEY)
      assert.doesNotThrow(() => view(tab))
      assert.deepEqual(tab.getVerificationHistory(), [kept])
      assert.ok(view(tab).querySelector('[data-id="contractVerificationHistoryWarning"]'))
      assert.equal(window.localStorage.getItem(history.STORAGE_KEY), raw)
    })
  }
}
for (const bad of [5, 'invalid', true, []]) {
  test(`QA270 malformed task member ${JSON.stringify(bad)} is omitted and recoverable`, () => {
    const tab = taskFixture([bad]); const raw = window.localStorage.getItem(history.STORAGE_KEY)
    assert.doesNotThrow(() => view(tab)); assert.deepEqual(tab.getVerificationHistory(), [])
    assert.ok(view(tab).querySelector('[data-id="contractVerificationClearHistory"]'))
    assert.equal(window.localStorage.getItem(history.STORAGE_KEY), raw)
  })
}
test('QA270 an empty task history remains a normal empty view', () => {
  const tab = taskFixture([]); assert.deepEqual(tab.getVerificationHistory(), [])
  assert.equal(view(tab).querySelector('[data-id="contractVerificationHistoryWarning"]'), null)
})
for (const [limit, expected] of [[0, 1], [1, 1], [2, 2], [49, 49], [50, 50], [51, 50]]) {
  test(`QA270 valid task list preserves existing maximum boundary limit=${limit}`, () => {
    const entries = Array.from({ length: 51 }, (_, i) => validTask('Task' + i)); const tab = taskFixture(entries)
    assert.deepEqual(tab.getVerificationHistory({ limit }), entries.slice(0, expected))
    assert.equal(window.localStorage.getItem(history.STORAGE_KEY), JSON.stringify(entries))
  })
}
for (const count of [7, 8, 9]) {
  test(`QA270 valid task pagination preserves initial eight-record boundary count=${count}`, () => {
    const tab = taskFixture(Array.from({ length: count }, (_, i) => validTask('Task' + i)))
    const rendered = view(tab)
    assert.equal(rendered.querySelectorAll('[data-id="contractVerificationTaskHistoryEntry"]').length, Math.min(count, 8))
    assert.equal(Boolean(rendered.querySelector('[data-id="contractVerificationShowOlder"]')), count > 8)
  })
}
test('QA270 mixed history preserves valid order and exact formatted storage bytes', () => {
  const first = validTask('First'); const second = validTask('Second')
  const entries = [{ ...validTask('Bad'), address: 5 }, first, true, second]; const raw = '  ' + JSON.stringify(entries) + '\n'
  const tab = taskFixture([]); window.localStorage.setItem(history.STORAGE_KEY, raw)
  assert.deepEqual(tab.getVerificationHistory(), [first, second]); assert.equal(window.localStorage.getItem(history.STORAGE_KEY), raw)
  const rendered = view(tab); const rows = rendered.querySelectorAll('[data-id="contractVerificationTaskHistoryEntry"]')
  assert.equal(rows.length, 2); assert.match(rows[0].textContent, /First/); assert.match(rows[1].textContent, /Second/)
})
test('QA270 string metadata remains text rather than injected markup', () => {
  const tab = taskFixture([{ ...validTask('Text'), address: '<img src=x onerror=alert(1)>' }]); const rendered = view(tab)
  assert.equal(rendered.querySelector('[data-id="contractVerificationTaskHistory"] img'), null)
  assert.equal(tab.getVerificationHistory()[0].address, '<img src=x onerror=alert(1)>')
})
test('QA270 malformed-only history Clear is cancellable and affects no other store', () => {
  const tab = taskFixture([{ ...validTask('Bad'), address: 5 }]); const raw = window.localStorage.getItem(history.STORAGE_KEY)
  const confirm = window.confirm
  try {
    assert.doesNotThrow(() => view(tab)); assert.ok(view(tab).querySelector('[data-id="contractVerificationClearHistory"]'))
    window.confirm = () => false; assert.equal(tab.clearVerificationHistory(), false)
    assert.equal(window.localStorage.getItem(history.STORAGE_KEY), raw)
    window.confirm = () => true; assert.equal(tab.clearVerificationHistory(), true)
    assert.equal(window.localStorage.getItem(history.STORAGE_KEY), null)
    assert.equal(window.localStorage.getItem(KEY), '[]')
    assert.equal(view(tab).querySelector('[data-id="contractVerificationHistoryWarning"]'), null)
  } finally { window.confirm = confirm }
})
test('QA270 denied Clear preserves malformed task bytes and recovery backup for retry', () => {
  const tab = taskFixture([{ ...validTask('Bad'), address: {} }]); const raw = window.localStorage.getItem(history.STORAGE_KEY)
  const backup = history.STORAGE_KEY + '.corrupt-backup'; window.localStorage.setItem(backup, 'original recovery data')
  const remove = window.Storage.prototype.removeItem; const confirm = window.confirm
  try {
    window.confirm = () => true
    window.Storage.prototype.removeItem = function (key) { if (key === history.STORAGE_KEY) throw new Error('synthetic denied removal'); return remove.call(this, key) }
    assert.doesNotThrow(() => view(tab)); assert.equal(tab.clearVerificationHistory(), false)
    assert.equal(window.localStorage.getItem(history.STORAGE_KEY), raw)
    assert.equal(window.localStorage.getItem(backup), 'original recovery data')
    assert.ok(view(tab).querySelector('[data-id="contractVerificationClearHistory"]'))
    window.Storage.prototype.removeItem = remove; assert.equal(tab.clearVerificationHistory(), true)
    assert.equal(window.localStorage.getItem(history.STORAGE_KEY), null); assert.equal(window.localStorage.getItem(backup), null)
    assert.equal(window.localStorage.getItem(KEY), '[]')
  } finally { window.Storage.prototype.removeItem = remove; window.confirm = confirm }
})

// Preserve the existing history display contract while reducing its cold bytes.
for (const [value, expected] of [
  [null, 'Unknown time'], [false, 'Unknown time'], ['', 'Unknown time'], [0, 'Unknown time'],
  ['not-a-date', 'Unknown time'], [true, '1970-01-01 00:00:00 UTC'],
  ['-000001-01-01T00:00:00.000Z', '-1-01-01 00:00:00 UTC'],
  ['0000-01-01T00:00:00.000Z', '0-01-01 00:00:00 UTC'],
  ['0001-01-01T00:00:00.000Z', '1-01-01 00:00:00 UTC'],
  ['9998-01-01T00:00:00.000Z', '9998-01-01 00:00:00 UTC'],
  ['9999-01-01T00:00:00.000Z', '9999-01-01 00:00:00 UTC'],
  ['+010000-01-01T00:00:00.000Z', '10000-01-01 00:00:00 UTC'],
  [-8640000000000001, 'Unknown time'],
  [-8640000000000000, '-271821-04-20 00:00:00 UTC'],
  [-8639999999999999, '-271821-04-20 00:00:00 UTC'],
  [8639999999999999, '275760-09-12 23:59:59 UTC'],
  [8640000000000000, '275760-09-13 00:00:00 UTC'],
  [8640000000000001, 'Unknown time'],
  ['2024-02-28T23:59:59.999Z', '2024-02-28 23:59:59 UTC'],
  ['2024-02-29T00:00:00.000Z', '2024-02-29 00:00:00 UTC'],
  ['2024-02-29T00:00:00.001Z', '2024-02-29 00:00:00 UTC'],
  ['2024-03-01T00:00:00+08:00', '2024-02-29 16:00:00 UTC']
]) {
  test(`QA270 UTC display compatibility for ${JSON.stringify(value)}`, () => {
    const tab = fixture([{ ...valid('Timestamp'), generatedAt: value }])
    assert.equal(view(tab).querySelector('[data-id="contractVerificationPackageHistory"] time').textContent, expected)
  })
}

for (const value of [{ note: 'nested' }, ['nested']]) {
  test(`QA270 non-displayed nested metadata ${Array.isArray(value) ? 'array' : 'object'} is diagnosed without rewriting recovery bytes`, () => {
    const kept = validTask('Kept'); const entries = [{ ...validTask('Invalid-schema'), extension: value }, kept]
    const tab = taskFixture(entries); const raw = window.localStorage.getItem(history.STORAGE_KEY)
    assert.deepEqual(tab.getVerificationHistory(), [kept])
    assert.ok(view(tab).querySelector('[data-id="contractVerificationHistoryWarning"]'))
    assert.equal(window.localStorage.getItem(history.STORAGE_KEY), raw)
  })
}
test('QA270 extra scalar metadata stays visible without a fixed field-name whitelist', () => {
  const entries = [{ ...validTask('Legacy'), extension: 'scalar', extraFlag: false, counter: 3, nullable: null }]
  const tab = taskFixture(entries)
  assert.deepEqual(tab.getVerificationHistory(), entries)
  assert.equal(view(tab).querySelector('[data-id="contractVerificationHistoryWarning"]'), null)
})

for (const [status, label] of [
  [history.VERIFICATION_STATUS.PENDING, 'Package ready'],
  [history.VERIFICATION_STATUS.SUBMITTED, 'Comparison requested'],
  [history.VERIFICATION_STATUS.VERIFIED, 'Verified'],
  [history.VERIFICATION_STATUS.FAILED, 'Failed or not found'],
  [history.VERIFICATION_STATUS.METADATA, 'Metadata differs'],
  [history.VERIFICATION_STATUS.UNKNOWN, 'Unknown'],
  ['not-a-status', 'Unknown'], ['constructor', 'Unknown'], ['toString', 'Unknown'], ['__proto__', 'Unknown']
]) {
  test(`QA270 scalar status ${status} uses its own label or safe Unknown fallback`, () => {
    const tab = taskFixture([{ ...validTask('Label'), status }])
    const rendered = view(tab)
    assert.ok(rendered.querySelector('[data-id="contractVerificationClearHistory"]'))
    assert.ok(rendered.querySelector('[data-id="contractVerificationTaskHistoryEntry"] summary').textContent.includes(' · ' + label))
  })
}
