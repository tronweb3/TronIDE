'use strict'
const test = require('node:test'); const assert = require('node:assert/strict'); const path = require('node:path')
const { JSDOM } = require(require.resolve('jsdom', { paths: [path.dirname(require.resolve('nightwatch/package.json'))] }))
const { createI18n } = require('../../../libs/remix-ui/i18n')
const { showStartupNotices } = require('../src/lib/workspace-storage/startup-notices-loader')

test('startup recovery notice loader visibly fails, localizes, and retries the same safe notice without replaying app startup', async t => {
  const dom = new JSDOM('<body></body>'); t.after(() => dom.window.close())
  const document = dom.window.document; const i18n = createI18n({ document }); let calls = 0; let shown = 0
  const load = async () => { if (++calls === 1) throw new Error('synthetic chunk failure'); return { showStartupNotices: async () => { shown++ } } }
  await showStartupNotices(document, i18n, { renamedPaths: [], legacyRecovery: {} }, () => {}, load)
  const notice = document.querySelector('[data-id="startupNoticesUnavailable"]'); assert.ok(notice); assert.match(notice.textContent, /could not check/i)
  i18n.setLocale('zh-CN'); assert.match(notice.textContent, /无法检查/)
  notice.querySelector('button').click(); await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls, 2); assert.equal(shown, 1); assert.equal(document.querySelector('[data-id="startupNoticesUnavailable"]'), null)
})

test('startup notice loader does not load optional chunks when there are no notices to check', async () => {
  let calls = 0
  await showStartupNotices({}, {}, { renamedPaths: [], legacyRecovery: null }, () => {}, async () => { calls++; return {} })
  assert.equal(calls, 0)
})

test('startup notice loader keeps pending legacy checks visible while the lazy chunk or check is delayed', async t => {
  const dom = new JSDOM('<body></body>'); t.after(() => dom.window.close())
  const document = dom.window.document; const i18n = createI18n({ document }); let releaseChunk; let releaseCheck
  const started = showStartupNotices(document, i18n, { renamedPaths: [], legacyRecovery: {} }, () => {}, () => new Promise(resolve => { releaseChunk = resolve }))
  const notice = document.querySelector('[data-id="startupNoticesUnavailable"]'); assert.ok(notice); assert.match(notice.textContent, /checking previous workspace/i)
  releaseChunk({ showStartupNotices: () => new Promise(resolve => { releaseCheck = resolve }) }); await new Promise(resolve => setImmediate(resolve))
  assert.match(notice.textContent, /checking previous workspace/i)
  releaseCheck(); await started
  assert.equal(document.querySelector('[data-id="startupNoticesUnavailable"]'), null)
})

test('unchanged legacy snapshot does not download the optional recovery notice on ordinary startup', async t => {
  const dom = new JSDOM('<body></body>'); t.after(() => dom.window.close())
  let loads = 0; let checks = 0
  await showStartupNotices(dom.window.document, createI18n({ document: dom.window.document }), { renamedPaths: [], legacyRecovery: { check: async () => { checks++; return { changed: false } } } }, () => {}, async () => { loads++; return { showStartupNotices: async () => {} } })
  assert.equal(checks, 1); assert.equal(loads, 0)
  assert.equal(dom.window.document.querySelector('[data-id="startupNoticesUnavailable"]'), null)
})
