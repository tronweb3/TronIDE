'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { JSDOM } = require(require.resolve('jsdom', { paths: [path.dirname(require.resolve('nightwatch/package.json'))] }))
const { createI18n } = require('../../../libs/remix-ui/i18n')
const { showLegacyRecoveryNotice } = require('../src/lib/workspace-storage/legacy-recovery-notice')
const { showMigrationNameNotice } = require('../src/lib/workspace-storage/migration-notice')
const settle = () => new Promise(resolve => setImmediate(resolve))
function fixture (t) {
  const dom = new JSDOM('<body></body>'); t.after(() => dom.window.close())
  const document = dom.window.document; const i18n = createI18n({ document })
  return { document, i18n }
}
test('QA221 #3 notice stays absent for unchanged storage, stacks with name reports and translates controls', async t => {
  const { document, i18n } = fixture(t)
  await showLegacyRecoveryNotice(document, i18n, { check: async () => ({ changed: false }) })
  assert.equal(document.querySelector('aside'), null)
  showMigrationNameNotice(document, i18n, [{ from: 'old\\name', to: 'old%5Cname' }])
  await showLegacyRecoveryNotice(document, i18n, { check: async () => ({ changed: true, fingerprint: 'a' }) })
  assert.equal(document.querySelector('#tronide-storage-recovery-notices').children.length, 2)
  for (const [locale, text] of [['en', 'Recover legacy changes'], ['zh-CN', '恢复旧版改动'], ['zh-TW', '復原舊版變更']]) {
    i18n.setLocale(locale)
    assert.equal(document.querySelector('[data-id="recoverLegacyChanges"]').textContent, text)
  }
  document.querySelector('[data-id="legacyRecoveryClose"]').click()
  assert.equal(document.querySelector('#tronide-legacy-recovery'), null)
  assert.ok(document.querySelector('#tronide-migration-names'))
})
test('QA221 #3 notice requires explicit copy and reload, excludes concurrent clicks and displays names as text', async t => {
  const { document, i18n } = fixture(t)
  let release; let writes = 0; let reloads = 0
  const recovery = {
    check: async () => ({ changed: true, fingerprint: 'a' }),
    recover: async fingerprint => {
      assert.equal(fingerprint, 'a'); writes++
      await new Promise(resolve => { release = resolve })
      return { workspaces: ['<img src=x onerror=alert(1)>'], renamedPaths: [{ from: 'a\\b', to: 'a%5Cb' }] }
    }
  }
  await showLegacyRecoveryNotice(document, i18n, recovery, () => { reloads++ })
  assert.equal(writes, 0)
  const action = document.querySelector('[data-id="recoverLegacyChanges"]')
  action.click(); await settle(); action.click(); await settle()
  assert.equal(writes, 1); assert.equal(action.disabled, true)
  assert.equal(document.querySelector('[data-id="legacyRecoveryClose"]').disabled, true)
  release(); await settle()
  assert.equal(action.textContent, 'Reload'); assert.equal(reloads, 0)
  assert.equal(document.querySelector('img'), null)
  assert.match(document.querySelector('[data-id="legacyRecoveryResult"]').textContent, /<img/)
  for (const [locale, text] of [['en', 'Reload'], ['zh-CN', '重新加载'], ['zh-TW', '重新載入']]) {
    i18n.setLocale(locale)
    assert.equal(action.textContent, text)
    assert.match(document.querySelector('[data-id="legacyRecoveryResult"]').textContent, /<img/)
  }
  action.click(); assert.equal(reloads, 1)
})
test('QA221 #3 changed preview needs another user action; locale changes do not retain a stale translated message', async t => {
  const { document, i18n } = fixture(t)
  let fingerprint = 'a'; let copies = 0
  const recovery = { check: async () => ({ changed: true, fingerprint }), recover: async () => { copies++; return { workspaces: ['copy'], renamedPaths: [] } } }
  await showLegacyRecoveryNotice(document, i18n, recovery)
  fingerprint = 'b'
  const action = document.querySelector('[data-id="recoverLegacyChanges"]')
  action.click(); await settle(); assert.equal(copies, 0)
  assert.match(document.querySelector('pre').textContent, /changed again/)
  i18n.setLocale('zh-CN')
  assert.match(document.querySelector('pre').textContent, /旧文件再次发生变化/)
  action.click(); await settle(); assert.equal(copies, 1)
})
test('QA221 #3 check and copy failures remain visible with partial-copy names and re-enable retry', async t => {
  const { document, i18n } = fixture(t)
  let failCheck = true
  const recovery = { check: async () => { if (failCheck) throw new Error('read failed'); return { changed: true, fingerprint: 'a' } }, recover: async () => { throw Object.assign(new Error('write failed'), { recoveredWorkspaces: ['partial-owned-copy'] }) } }
  await showLegacyRecoveryNotice(document, i18n, recovery)
  const action = document.querySelector('[data-id="recoverLegacyChanges"]')
  assert.equal(action.textContent, 'Check again')
  failCheck = false; action.click(); await settle()
  assert.equal(action.textContent, 'Recover legacy changes')
  action.click(); await settle()
  assert.equal(action.disabled, false)
  assert.match(document.querySelector('pre').textContent, /write failed\npartial-owned-copy/)
  assert.match(document.querySelector('summary').textContent, /could not finish/)
  failCheck = true; action.click(); await settle()
  assert.match(document.querySelector('pre').textContent, /read failed\npartial-owned-copy/, 'a failed recheck must not forget copies already created')
})
