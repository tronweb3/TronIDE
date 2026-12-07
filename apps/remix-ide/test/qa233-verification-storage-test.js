/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const filename = require.resolve('./contract-verification-regression-test.js')
const source = fs.readFileSync(filename, 'utf8')
const harness = new Module(filename, module); harness.filename = filename; harness.paths = Module._nodeModulePaths(path.dirname(filename))
harness._compile(source.slice(0, source.indexOf('\ntest(')) + '\nmodule.exports = { fixture, ADDRESS };', filename)
const { fixture: baseFixture, ADDRESS } = harness.exports
const key = 'tronide.contractVerification.history'
const warning = '[data-id="contractVerificationHistoryWarning"]'
const packageText = JSON.stringify({ network: 'nile', contractAddress: ADDRESS, contractName: 'Probe', compilerVersion: '0.8.20', generatedAt: '2026-10-25T00:00:00Z' })
function fixture () {
  const { tab, compilation } = baseFixture()
  compilation.choices = []
  return tab
}
test('QA233 #6 localStorage getter failure cannot crash the verification panel and read recovery clears warning', () => {
  window.localStorage.clear()
  const tab = fixture()
  const descriptor = Object.getOwnPropertyDescriptor(window, 'localStorage')
  let root
  Object.defineProperty(window, 'localStorage', { configurable: true, get () { throw new Error('synthetic storage access denied') } })
  try {
    assert.doesNotThrow(() => { root = tab.render(); document.body.appendChild(root) })
    assert.ok(root.querySelector(warning))
    assert.ok(root.querySelector('[data-id="contractVerificationClearPackageHistory"]'))
  } finally { Object.defineProperty(window, 'localStorage', descriptor) }
  try {
    tab.update()
    assert.equal(root.querySelector(warning), null)
  } finally { root?.remove() }
})
test('QA233 #6 malformed package history stays renderable and explicit Clear clears its warning', () => {
  window.localStorage.clear(); window.localStorage.setItem(key, '{bad JSON')
  const tab = fixture(); const root = tab.render(); document.body.appendChild(root)
  const confirm = window.confirm; window.confirm = () => true
  try {
    assert.ok(root.querySelector(warning))
    assert.equal(window.localStorage.getItem(key), '{bad JSON')
    assert.equal(tab.clearPackageHistory(), true)
    assert.equal(window.localStorage.getItem(key), null)
    assert.equal(root.querySelector(warning), null)
  } finally { window.confirm = confirm; root.remove() }
})
test('QA233 #6 package quota failure stays visible until a successful write and readback', () => {
  window.localStorage.clear()
  const tab = fixture(); const root = tab.render(); document.body.appendChild(root)
  const set = window.Storage.prototype.setItem
  window.Storage.prototype.setItem = function (name, value) { if (name === key) throw new Error('synthetic quota'); return set.call(this, name, value) }
  try {
    assert.equal(tab.savePackageHistory(packageText), false)
    tab.update()
    assert.ok(root.querySelector(warning))
  } finally { window.Storage.prototype.setItem = set }
  try {
    assert.equal(tab.savePackageHistory(packageText), true)
    tab.update()
    assert.equal(root.querySelector(warning), null)
    assert.equal(JSON.parse(window.localStorage.getItem(key))[0].contractName, 'Probe')
  } finally { root.remove() }
})

const tasksKey = 'tronide.contractVerification.tasks.v1'
const clearTasks = '[data-id="contractVerificationClearHistory"]'
const taskRecord = { id: 'qa233-kept-task', key: 'qa233-kept-task', workspace: 'qa', network: 'nile', address: ADDRESS, contractName: 'KeptTask233', status: 'unknown', updatedAt: 1 }
const packageRaw = JSON.stringify([JSON.parse(packageText)])
const invalidCopy = 'Local verification history contains invalid data. Clear the affected history to restart, or retry saving to retain a recovery copy.'
const unavailableCopy = 'Local verification history is unavailable or could not be saved. Keep the exported package and retry after freeing browser storage.'
for (const failure of ['malformed JSON', 'denied read']) {
  test(`QA233 #6 task ${failure} exposes its own warning and Clear without a package error`, () => {
    window.localStorage.clear(); window.localStorage.setItem(key, packageRaw)
    const raw = failure === 'malformed JSON' ? '{bad task JSON' : JSON.stringify([taskRecord])
    window.localStorage.setItem(tasksKey, raw)
    const get = window.Storage.prototype.getItem
    window.Storage.prototype.getItem = function (name) {
      if (name === tasksKey && failure === 'denied read') throw new window.DOMException('synthetic task storage denied', 'SecurityError')
      return get.call(this, name)
    }
    const tab = fixture(); let root
    try {
      assert.doesNotThrow(() => { root = tab.render(); document.body.appendChild(root) })
      assert.equal(root.querySelector(warning)?.textContent, failure === 'malformed JSON' ? invalidCopy : unavailableCopy)
      assert.ok(root.querySelector(clearTasks), 'the affected tasks store has its own recovery action')
      assert.deepEqual(tab.getPackageHistory(), JSON.parse(packageRaw), 'a separate package read succeeds')
      assert.equal(get.call(window.localStorage, tasksKey), raw, 'rendering never rewrites task bytes')
      assert.equal(get.call(window.localStorage, tasksKey + '.corrupt-backup'), null)
      assert.equal(get.call(window.localStorage, key), packageRaw)
    } finally { window.Storage.prototype.getItem = get; root?.remove() }
  })
}
for (const entries of [[], [taskRecord]]) {
  test(`QA233 #6 healthy task history count=${entries.length} stays warning-free without rewriting bytes`, () => {
    window.localStorage.clear(); window.localStorage.setItem(key, packageRaw)
    const raw = JSON.stringify(entries); window.localStorage.setItem(tasksKey, raw)
    const tab = fixture(); const root = tab.render(); document.body.appendChild(root)
    try {
      assert.equal(root.querySelector(warning), null)
      assert.equal(root.querySelectorAll('[data-id="contractVerificationTaskHistoryEntry"]').length, entries.length)
      assert.deepEqual(tab.getVerificationHistory(), entries)
      assert.equal(window.localStorage.getItem(tasksKey), raw)
      assert.equal(window.localStorage.getItem(key), packageRaw)
    } finally { root.remove() }
  })
}
for (const failClearFirst of [false, true]) {
  test(`QA233 #6 task quota warning survives reads and Cancel; successful Clear resets it (failed Clear first=${failClearFirst})`, () => {
    window.localStorage.clear(); window.localStorage.setItem(key, packageRaw)
    const raw = JSON.stringify([taskRecord]); window.localStorage.setItem(tasksKey, raw)
    const tab = fixture(); const root = tab.render(); document.body.appendChild(root)
    const set = window.Storage.prototype.setItem; const remove = window.Storage.prototype.removeItem; const confirm = window.confirm
    let taskWrites = 0; let denyRemove = failClearFirst
    window.Storage.prototype.setItem = function (name, value) {
      if (name === tasksKey) { taskWrites++; throw new window.DOMException('synthetic tasks quota', 'QuotaExceededError') }
      return set.call(this, name, value)
    }
    window.Storage.prototype.removeItem = function (name) {
      if (name === tasksKey && denyRemove) throw new window.DOMException('synthetic tasks clear denied', 'SecurityError')
      return remove.call(this, name)
    }
    try {
      assert.equal(tab._recordVerificationHistory({ status: 'failed', sourceFingerprint: 'qa233-new-task', statusMessage: 'synthetic verification result' }), null)
      assert.equal(taskWrites, 1, 'actual task producer reached the real tasks-key storage writer')
      tab.update()
      assert.equal(root.querySelector(warning)?.textContent, unavailableCopy)
      assert.deepEqual(tab.getVerificationHistory(), [taskRecord], 'reads recovered but cannot erase a write failure')
      tab.update(); assert.equal(root.querySelector(warning)?.textContent, unavailableCopy)
      window.confirm = () => false
      assert.equal(tab.clearVerificationHistory(), false)
      assert.equal(window.localStorage.getItem(tasksKey), raw); assert.ok(root.querySelector(warning))
      window.confirm = () => true
      if (failClearFirst) {
        assert.equal(tab.clearVerificationHistory(), false)
        assert.equal(window.localStorage.getItem(tasksKey), raw); assert.ok(root.querySelector(warning))
        denyRemove = false
      }
      assert.equal(tab.clearVerificationHistory(), true)
      assert.equal(window.localStorage.getItem(tasksKey), null)
      assert.equal(window.localStorage.getItem(tasksKey + '.corrupt-backup'), null)
      assert.equal(root.querySelector(warning), null, 'successful tasks Clear must reset the prior tasks.write warning')
      assert.equal(root.querySelector(clearTasks), null)
      assert.equal(window.localStorage.getItem(key), packageRaw, 'task Clear never clears healthy package history')
      assert.equal(taskWrites, 1, 'clearing does not pretend a new successful write repaired the warning')
    } finally {
      window.Storage.prototype.setItem = set; window.Storage.prototype.removeItem = remove; window.confirm = confirm; root.remove()
    }
  })
}
