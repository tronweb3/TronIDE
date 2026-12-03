'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { createRequire } = require('node:module')
const file = path.resolve(__dirname, '../src/lib/workspace-storage/startup-notices-loader.js')
const req = createRequire(file)
const { JSDOM } = req(req.resolve('jsdom', { paths: [path.dirname(req.resolve('nightwatch/package.json'))] }))
const { createI18n } = req('../../../../../libs/remix-ui/i18n')
const { showStartupNotices } = require('../src/lib/workspace-storage/startup-notices-loader')
const settle = () => new Promise(resolve => setImmediate(resolve))
function fixture (t) {
  const dom = new JSDOM('<body></body>')
  t.after(() => dom.window.close())
  return { document: dom.window.document, i18n: createI18n({ document: dom.window.document }) }
}
test('QA250 ordinary pending snapshot checks are polite and disappear on unchanged result', async t => {
  const { document, i18n } = fixture(t)
  let release; let loads = 0
  const insertedRoles = []
  const append = document.body.appendChild.bind(document.body)
  document.body.appendChild = node => {
    if (node.dataset?.id === 'startupNoticesUnavailable') insertedRoles.push(node.getAttribute('role'))
    return append(node)
  }
  const pending = showStartupNotices(document, i18n, { legacyRecovery: { check: () => new Promise(resolve => { release = resolve }) } }, () => {}, async () => { loads++; return {} })
  const notice = document.querySelector('[data-id="startupNoticesUnavailable"]')
  assert.deepEqual(insertedRoles, ['status'])
  assert.ok(notice); assert.equal(notice.getAttribute('role'), 'status')
  assert.match(notice.textContent, /Checking previous workspace/)
  release({ changed: false }); await pending
  assert.equal(loads, 0); assert.equal(notice.isConnected, false)
})
test('QA250 a failed notice is alert, retry is polite, and recovery does not restart workbench', async t => {
  const { document, i18n } = fixture(t)
  let release; let loads = 0; let shown = 0; let reloads = 0
  await showStartupNotices(document, i18n, { renamedPaths: [{ from: 'a', to: 'b' }] }, () => { reloads++ }, () => {
    if (++loads === 1) throw new Error('synthetic chunk failure')
    return new Promise(resolve => { release = resolve })
  })
  const notice = document.querySelector('[data-id="startupNoticesUnavailable"]')
  assert.equal(notice.getAttribute('role'), 'alert')
  assert.match(notice.textContent, /Could not check/)
  i18n.setLocale('zh-CN'); assert.match(notice.textContent, /无法检查/)
  notice.querySelector('button').click(); await settle()
  assert.equal(notice.getAttribute('role'), 'status')
  assert.equal(notice.querySelector('button').hidden, true)
  assert.equal(loads, 2); assert.equal(reloads, 0)
  release({ showStartupNotices: async () => { shown++ } }); await settle()
  assert.equal(shown, 1); assert.equal(notice.isConnected, false); assert.equal(reloads, 0)
})
test('QA250 no recovery input creates neither live notice nor optional load', async t => {
  const { document, i18n } = fixture(t); let loads = 0
  await showStartupNotices(document, i18n, { legacyRecovery: null, renamedPaths: [] }, () => {}, async () => { loads++ })
  assert.equal(loads, 0); assert.equal(document.querySelector('[role]'), null)
})
const labels = {
  'zh-CN': [
    '使用旧 LocalStorage 快照', '编辑旧快照',
    '旧快照可能不包含最新的 IndexedDB 改动。编辑快照不会更新较新的 IndexedDB 数据。继续前请备份重要工作并关闭旧版 TRON IDE 标签页。',
    '正在编辑旧 LocalStorage 快照，可能缺少较新的 IndexedDB 改动。关闭此标签页前请备份工作。'
  ],
  'zh-TW': [
    '使用舊 LocalStorage 快照', '編輯舊快照',
    '舊快照可能不包含最新的 IndexedDB 變更。編輯快照不會更新較新的 IndexedDB 資料。繼續前請備份重要工作並關閉舊版 TRON IDE 分頁。',
    '正在編輯舊 LocalStorage 快照，可能缺少較新的 IndexedDB 變更。關閉此分頁前請備份工作。'
  ]
}
const keys = [
  'Use previous LocalStorage snapshot', 'Edit previous snapshot',
  'The previous snapshot may not contain your latest IndexedDB changes. Editing it will not update newer IndexedDB data. Back up important work and close older TRON IDE tabs before continuing.',
  'Editing the previous LocalStorage snapshot. Newer IndexedDB changes may be missing. Back up your work before closing this tab.'
]
const catalogFile = path.join(path.dirname(file), 'startup-recovery-locales.cjs')
for (const locale of ['zh-CN', 'zh-TW']) {
  keys.forEach((key, index) => {
    test(`QA250 consistent previous snapshot term ${locale} ${index}`, () => {
      const i18n = createI18n(); i18n.registerMessages(req(catalogFile)); i18n.setLocale(locale)
      assert.equal(i18n.t(key), labels[locale][index]); i18n.setLocale('en'); assert.equal(i18n.t(key), key)
    })
  })
}
