'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { installAtomicIndexedDbWrites } = require('../src/lib/workspace-storage/indexeddb-atomic')

for (const eventBeforeCallback of [false, true]) test(`QA251 native IndexedDB abort preserves quota identity (${eventBeforeCallback ? 'early' : 'late'} event)`, () => {
  const listeners = {}
  const tx = { error: new DOMException('Synthetic storage quota reached', 'QuotaExceededError'), addEventListener: (event, callback) => { listeners[event] = callback } }
  const native = { tx }
  const fs = { store: { beginTransaction: () => native }, writeFile () {} }
  installAtomicIndexedDbWrites(fs, { BFSRequire: name => require(name), Errors: { ApiError: {} } })
  const wrapper = fs.store.beginTransaction('readwrite')
  const results = []
  if (eventBeforeCallback) listeners.abort()
  wrapper.commit(error => results.push(error))
  if (!eventBeforeCallback) {
    assert.equal(results.length, 0, 'request completion alone never acknowledges durable storage')
    listeners.abort()
  }
  assert.equal(results.length, 1)
  assert.equal(results[0].name, 'QuotaExceededError')
  assert.equal(results[0].message, 'Synthetic storage quota reached')
  results[0].code = 'STORAGE_UNAVAILABLE'
  assert.equal(results[0].code, 'STORAGE_UNAVAILABLE', 'controller can attach its stable code without changing a readonly DOMException')
})

test('QA251 native IndexedDB success waits for complete and does not modify readonly transactions', () => {
  const listeners = {}; const native = { tx: { addEventListener: (event, callback) => { listeners[event] = callback } }, commit: () => 'readonly-native' }
  const fs = { store: { beginTransaction: () => native }, writeFile () {} }
  installAtomicIndexedDbWrites(fs, { BFSRequire: name => require(name), Errors: { ApiError: {} } })
  assert.equal(fs.store.beginTransaction('readonly').commit(), 'readonly-native')
  const wrapper = fs.store.beginTransaction('readwrite'); const results = []
  wrapper.commit(error => results.push(error)); assert.deepEqual(results, [])
  listeners.complete(); assert.deepEqual(results, [null])
})
