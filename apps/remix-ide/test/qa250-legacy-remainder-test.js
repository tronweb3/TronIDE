'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const native = path.join(__dirname, 'workspace-legacy-recovery-test.js')
const harness = new Module(native, module)
harness.filename = native; harness.paths = Module._nodeModulePaths(path.dirname(native))
const source = fs.readFileSync(native, 'utf8')
harness._compile(source.slice(0, source.indexOf('\ntest(')) + '\nmodule.exports = { fixture };', native)
const { fixture } = harness.exports
const { createLegacyRecovery } = require('../src/lib/workspace-storage/legacy-recovery')
require('../src/lib/workspace-storage/archived-recovery')
require('../src/lib/workspace-storage/legacy-recovery-implementation')
const { scanTree, STORAGE_MARKER_PATH } = require('../src/lib/workspace-storage/migration')
const { JSDOM } = require(require.resolve('jsdom', { paths: [path.dirname(require.resolve('nightwatch/package.json'))] }))
const { createI18n } = require('../../../libs/remix-ui/i18n')
const { showLegacyRecoveryNotice } = require('../src/lib/workspace-storage/legacy-recovery-notice')

test('QA250 #141 archived native pointers remain discoverable after another empty reset', async t => {
  const f = await fixture(t)
  const previous = targetStore => ({ version: 1, phase: 'active', targetStore, sourceFingerprint: 'a'.repeat(64), fileCount: 1, directoryCount: 1, totalBytes: 3 })
  const records = {
    [f.migration.targetStore]: { replacement: f.migration.targetStore, previous: previous('older-empty'), archivedAt: 2 },
    'older-empty': { replacement: 'older-empty', previous: previous('original-native'), archivedAt: 1 }
  }
  const recovery = createLegacyRecovery({ activeFs: f.active, migration: f.migration, openLegacy: async () => f.legacy, whenIdle: async () => {}, assertWritable () {}, stateStore: { recoveryFor: async name => records[name] } })
  assert.equal(typeof recovery.archives, 'function')
  assert.deepEqual((await recovery.archives()).stores.map(x => x.targetStore), ['older-empty', 'original-native'])
  assert.equal((await recovery.check()).reset, true)
  assert.equal((await recovery.check()).archives.length, 2)
  assert.equal(f.writes(), 0, 'listing pointers must not rewrite current or old files')
})

test('QA250 #141 actual startup notices expose the native archive even without legacy drift', async t => {
  const dom = new JSDOM('<body></body>'); t.after(() => dom.window.close())
  const recovery = { check: async () => ({ changed: false }), archives: async () => ({ reset: true, stores: [{ targetStore: 'old-native', archivedAt: 1 }] }) }
  const { showStartupNotices } = require('../src/lib/workspace-storage/startup-notices')
  await showStartupNotices(dom.window.document, createI18n({ document: dom.window.document }), { renamedPaths: [], legacyRecovery: recovery })
  assert.ok(dom.window.document.querySelector('[data-id="archivedWorkspaceExport"]'))
  assert.match(dom.window.document.querySelector('[data-id="archivedWorkspaceStores"]').textContent, /old-native/)
})

test('QA250 #145 a single changed workspace does not copy unchanged siblings again', async t => {
  const f = await fixture(t)
  for (const root of [f.legacyRoot, f.activeRoot]) {
    fs.mkdirSync(path.join(root, '.workspaces', 'unchanged'))
    fs.writeFileSync(path.join(root, '.workspaces', 'unchanged', 'B.txt'), 'same bytes')
  }
  f.change()
  const first = await f.recovery.recover((await f.recovery.check()).fingerprint)
  assert.equal(first.workspaces.length, 1)
  fs.writeFileSync(path.join(f.legacyRoot, '.workspaces', 'unchanged', 'B.txt'), 'changed B')
  const second = await f.recovery.recover((await f.recovery.check()).fingerprint)
  assert.equal(second.workspaces.length, 1)
  assert.match(second.workspaces[0], /^unchanged-legacy-recovered-/)
  assert.equal(fs.readFileSync(path.join(f.activeRoot, '.workspaces', first.workspaces[0], 'A.txt'), 'utf8'), 'late old-tab edit')
  assert.equal(fs.readFileSync(path.join(f.activeRoot, '.workspaces', '原项目', 'A.txt'), 'utf8'), 'new active edit')
})

test('QA250 #145 Close survives reload only for the acknowledged legacy fingerprint', async t => {
  const f = await fixture(t); f.change()
  const before = (await scanTree(f.legacy, '/', { legacyNames: true })).fingerprint
  const preview = await f.recovery.check()
  assert.equal(typeof f.recovery.dismiss, 'function')
  await assert.doesNotReject(f.recovery.dismiss(preview.fingerprint))
  const reopened = createLegacyRecovery({ activeFs: f.active, migration: f.migration, openLegacy: async () => f.legacy, whenIdle: async () => {}, assertWritable () {} })
  assert.equal((await reopened.check()).dismissed, true)
  assert.equal((await scanTree(f.legacy, '/', { legacyNames: true })).fingerprint, before)
  fs.writeFileSync(path.join(f.legacyRoot, '.workspaces', '原项目', 'A.txt'), 'a new drift')
  assert.equal((await reopened.check()).dismissed, false)
  await assert.rejects(reopened.dismiss(preview.fingerprint), /changed/)
  assert.equal((await reopened.check()).dismissed, false)
})

test('QA250 #145 failed dismissal persistence stays visible and does not hide new work', async t => {
  const f = await fixture(t); f.change()
  const preview = await f.recovery.check(); const write = f.active.writeFile
  f.active.writeFile = (name, ...args) => name === STORAGE_MARKER_PATH ? args.at(-1)(new Error('synthetic write refusal')) : write(name, ...args)
  assert.equal(typeof f.recovery.dismiss, 'function')
  await assert.rejects(f.recovery.dismiss(preview.fingerprint), /refusal/)
  assert.equal((await f.recovery.check()).dismissed, false)
})

test('QA250 #142 fresh-storage origin does not accuse an older tab of a new save', async t => {
  const dom = new JSDOM('<body></body>'); t.after(() => dom.window.close())
  const i18n = createI18n({ document: dom.window.document })
  await showLegacyRecoveryNotice(dom.window.document, i18n, { check: async () => ({ changed: true, fingerprint: 'a', reset: true }) })
  const notice = dom.window.document.getElementById('tronide-legacy-recovery')
  for (const locale of ['en', 'zh-CN', 'zh-TW']) {
    i18n.setLocale(locale)
    assert.doesNotMatch(notice.textContent, /may have saved|可能.*保存|可能.*儲存/)
    assert.match(notice.textContent, /empty storage|空存储|空儲存/i)
  }
})

test('QA250 #141 archive lookup reads its native key without changing the current pointer', async () => {
  const filename = path.join(__dirname, 'workspace-migration-metadata-test.js')
  const metadataHarness = new Module(filename, module)
  metadataHarness.filename = filename; metadataHarness.paths = Module._nodeModulePaths(path.dirname(filename))
  const code = fs.readFileSync(filename, 'utf8')
  metadataHarness._compile(code.slice(0, code.indexOf('\ntest(')) + '\nmodule.exports = { fixture, state };', filename)
  const f = metadataHarness.exports.fixture()
  f.saved = metadataHarness.exports.state('current')
  const archived = { replacement: 'current', previous: metadataHarness.exports.state('previous') }
  f.archives.set('recovery:current', archived)
  const saved = structuredClone(f.saved)
  assert.deepEqual(await f.create().recoveryFor('current'), archived)
  assert.deepEqual(f.saved, saved)
  assert.deepEqual(f.writes, [])
  assert.ok(f.transactions.every(t => t.mode === 'readonly'))
})

test('QA250 #141 archive availability loads the notice despite unchanged legacy files', async t => {
  const dom = new JSDOM('<body></body>'); t.after(() => dom.window.close())
  const { showStartupNotices } = require('../src/lib/workspace-storage/startup-notices-loader')
  let calls = 0
  await showStartupNotices(dom.window.document, createI18n({ document: dom.window.document }), { legacyRecovery: { check: async () => ({ changed: false, archives: [{ targetStore: 'old' }] }) } }, () => {}, async () => ({ showStartupNotices: async () => { calls++ } }))
  assert.equal(calls, 1)
})

test('QA250 #145 unchanged cold siblings are hydrated before byte comparison', async t => {
  const f = await fixture(t); f.change()
  fs.mkdirSync(path.join(f.legacyRoot, '.workspaces', 'cold'))
  fs.writeFileSync(path.join(f.legacyRoot, '.workspaces', 'cold', 'file.txt'), 'cold bytes')
  fs.mkdirSync(path.join(f.activeRoot, '.workspaces', 'cold'))
  const prepared = []
  const recovery = createLegacyRecovery({
    activeFs: f.active,
    migration: f.migration,
    openLegacy: async () => f.legacy,
    whenIdle: async () => {},
    assertWritable () {},
    prepareWorkspace: async name => {
      prepared.push(name)
      if (name === 'cold') fs.writeFileSync(path.join(f.activeRoot, '.workspaces', 'cold', 'file.txt'), 'cold bytes')
    }
  })
  assert.equal((await recovery.recover((await recovery.check()).fingerprint)).workspaces.length, 1)
  assert.ok(prepared.includes('cold'))
})

test('QA250 #145 failed durable dismissal cannot be hidden by the in-memory marker', async t => {
  const f = await fixture(t); f.change(); let failed = false
  const write = f.active.writeFile
  f.active.writeFile = (...args) => { failed = true; return write(...args) }
  const recovery = createLegacyRecovery({ activeFs: f.active, migration: f.migration, openLegacy: async () => f.legacy, whenIdle: async () => { if (failed) throw new Error('commit aborted') }, assertWritable () {} })
  await assert.rejects(recovery.dismiss((await recovery.check()).fingerprint), /commit aborted/)
  await assert.rejects(recovery.check(), /commit aborted/)
})

test('QA250 #145 failed Close stays visible with actionable feedback', async t => {
  const dom = new JSDOM('<body></body>'); t.after(() => dom.window.close())
  await showLegacyRecoveryNotice(dom.window.document, createI18n({ document: dom.window.document }), { check: async () => ({ changed: true, fingerprint: 'a' }), dismiss: async () => { throw new Error('write refused') } })
  dom.window.document.querySelector('[data-id="legacyRecoveryClose"]').click()
  await new Promise(resolve => setImmediate(resolve))
  assert.match(dom.window.document.querySelector('[data-id="legacyRecoveryResult"]').textContent, /write refused/)
  assert.equal(dom.window.document.querySelector('[data-id="legacyRecoveryClose"]').disabled, false)
})

test('QA250 #141 archive download is explicit, single-flight and retryable without replacing files', async t => {
  const dom = new JSDOM('<body></body>'); t.after(() => dom.window.close())
  const { showArchivedRecoveryNotice } = require('../src/lib/workspace-storage/archived-recovery-notice')
  let reads = 0; let bytes
  const recovery = {
    archives: async () => ({ stores: [{ targetStore: 'previous' }] }),
    inspectArchive: async name => {
      assert.equal(name, 'previous'); reads++
      if (reads === 1) throw new Error('synthetic read failure')
      return { entries: [{ path: '.workspaces', type: 'directory' }, { path: '.workspaces/old', type: 'directory' }, { path: '.workspaces/old/file.bin', type: 'file', content: Buffer.from([0, 128, 255]) }] }
    }
  }
  await showArchivedRecoveryNotice(dom.window.document, createI18n({ document: dom.window.document }), recovery, async value => { bytes = value })
  assert.equal(reads, 0)
  const button = dom.window.document.querySelector('[data-id="archivedWorkspaceExport"]')
  button.click(); button.click(); await new Promise(resolve => setImmediate(resolve))
  assert.equal(reads, 1)
  assert.match(dom.window.document.querySelector('[data-id="archivedWorkspaceResult"]').textContent, /Recovery failed/)
  button.click()
  for (let count = 0; count < 100 && button.disabled; count++) await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(button.disabled, false)
  assert.equal(reads, 2); assert.ok(bytes)
  const zip = await require('jszip').loadAsync(bytes)
  assert.deepEqual(await zip.file('.workspaces/old/file.bin').async('nodebuffer'), Buffer.from([0, 128, 255]))
})

test('QA250 #145 the actual notice awaits a durable Close acknowledgment', async t => {
  const dom = new JSDOM('<body></body>'); t.after(() => dom.window.close())
  let release; let acknowledged
  const recovery = { check: async () => ({ changed: true, fingerprint: 'a' }), dismiss: fingerprint => { acknowledged = fingerprint; return new Promise(resolve => { release = resolve }) } }
  await showLegacyRecoveryNotice(dom.window.document, createI18n({ document: dom.window.document }), recovery)
  dom.window.document.querySelector('[data-id="legacyRecoveryClose"]').click()
  assert.equal(acknowledged, 'a')
  assert.ok(dom.window.document.getElementById('tronide-legacy-recovery'))
  release(); await new Promise(resolve => setImmediate(resolve))
  assert.equal(dom.window.document.getElementById('tronide-legacy-recovery'), null)
})
