'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { Plugin } = require('@remixproject/engine')
const { withPermissionBudget } = require('../src/app/ui/permission-queue-budget')
const { gistExclusionReason } = require('../src/lib/gist-publish-policy')
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))

test('approval wait outlives execution budget without dropping target or manager identity', async () => {
  const target = new Plugin({ name: 'files' })
  const manager = new Plugin({ name: 'manager' })
  target.setOptions({ queueTimeout: 15 })
  manager.setOptions({ queueTimeout: 15 })
  let written = false
  manager.canCall = () => withPermissionBudget(manager, async () => { await delay(60); return true }, 200)
  target.write = () => withPermissionBudget(target, async () => {
    const allowed = await manager.addRequest({ from: 'files', path: 'manager' }, 'canCall', [])
    assert.equal(allowed, true)
    written = true
    return 'saved'
  }, 200)
  assert.equal(await target.addRequest({ from: 'restore', path: 'files' }, 'write', []), 'saved')
  assert.equal(written, true)
  assert.equal(target.queue.length, 0)
  assert.equal(manager.queue.length, 0)
})

test('cancelled or expired approvals cannot perform a late write or impersonate the next caller', async () => {
  for (const cancel of [false, true]) {
    const plugin = new Plugin({ name: 'files' })
    plugin.setOptions({ queueTimeout: 10 })
    let approve, written = false
    plugin.write = async () => {
      await withPermissionBudget(plugin, () => new Promise(resolve => { approve = resolve }), 30)
      written = true
    }
    const request = { from: 'restore', path: 'files' }
    const result = plugin.addRequest(request, 'write', [])
    const rejected = assert.rejects(result, /TIMEOUT|CANCEL/)
    if (cancel) plugin.cancelRequests(request)
    await rejected
    approve(true)
    await delay(5)
    assert.equal(written, false)
    plugin.read = () => 'next request'
    assert.equal(await plugin.addRequest({ from: 'other', path: 'files' }, 'read', []), 'next request')
  }
})

test('execution remains bounded after approval succeeds', async () => {
  const plugin = new Plugin({ name: 'files' })
  plugin.setOptions({ queueTimeout: 15 })
  plugin.write = async () => {
    await withPermissionBudget(plugin, async () => { await delay(30); return true }, 100)
    return new Promise(() => {})
  }
  await assert.rejects(plugin.addRequest({ from: 'restore', path: 'files' }, 'write', []), /Execution timed out/)
})

test('public gist policy excludes repository history, credentials and binary text, preserving Unicode source', () => {
  for (const path of ['.git/config', 'sub/.git/objects/abc', '.git', '.deps/npm/a.sol', 'node_modules/a.js', '.env', '.env.production', 'sub/.npmrc', 'id_ed25519', 'wallet.keystore', 'key.pem', 'artifacts/A.json']) {
    assert.ok(gistExclusionReason(path, 'synthetic fixture'), path)
  }
  for (const content of ['binary\0data', '\ufffd\u0001', Buffer.from([255])]) assert.ok(gistExclusionReason('data.bin', content))
  for (const path of ['.gitignore', 'contracts/中文.sol', 'README.md']) assert.equal(gistExclusionReason(path, '中文 héllo 🌍\n\t  '), null)
})

test('completed deep links restore only the current tab, without hijacking a new session', () => {
  const savedWindow = global.window
  const local = new Map(), session = new Map()
  const storage = map => ({ setItem: (k, v) => map.set(k, v), getItem: k => map.get(k) })
  global.window = { localStorage: storage(local), sessionStorage: storage(session) }
  try {
    const last = require('../src/lib/last-workspace')
    last.set('Project')
    last.set('code-sample')
    assert.equal(last.get(), 'Project')
    last.setForTab('code-sample')
    assert.equal(last.get(), 'code-sample')
    assert.equal(local.get(last.KEY), 'Project')
    session.clear()
    assert.equal(last.get(), 'Project')
  } finally { global.window = savedWindow }
})
