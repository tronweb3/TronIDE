'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { JSDOM } = require(require.resolve('jsdom', { paths: [path.dirname(require.resolve('nightwatch/package.json'))] }))
const { createI18n } = require('../../../libs/remix-ui/i18n')
const { isUiError } = require('../../../libs/remix-ui/i18n/messages')
const { MIGRATION_STATE_KEY } = require('../src/lib/workspace-storage/migration-state')
const { createStartupRecovery } = require('../src/lib/workspace-storage/startup-recovery')
const { showStartupRecovery } = require('../src/lib/workspace-storage/startup-recovery-ui')
const reason = 'The previous snapshot or workspace ownership changed; retry recovery safely.'
const expected = {
  en: reason + ' Reload before trying recovery again.',
  'zh-CN': '旧快照或工作区写入权限已发生变化，恢复操作已停止。请刷新页面后再尝试恢复。',
  'zh-TW': '舊快照或工作區寫入權限已變更，復原操作已停止。請重新整理頁面後再嘗試復原。'
}
const generic = {
  en: 'Recovery failed. Previous data was kept. Check browser storage access and free disk space, then try again.',
  'zh-CN': '恢复失败，原数据已保留。请检查浏览器存储权限并释放磁盘空间后重试。',
  'zh-TW': '復原失敗，原資料已保留。請檢查瀏覽器儲存權限並釋放磁碟空間後重試。'
}
const settle = () => new Promise(resolve => setImmediate(resolve))
function fixture (t, fault = '', locale = 'en', external) {
  const dom = new JSDOM('<body><div id="tronide-initial-splash"><button data-id="workspaceStorageRetry">Retry</button></div></body>')
  t.after(() => dom.window.close())
  const document = dom.window.document; const i18n = createI18n({ document }); i18n.setLocale(locale)
  const values = new Map([['/', 'untouched original root'], ['old-file', 'original exact bytes\r\n']])
  let lose; let opened = 0; let installed = 0; let services = 0; let reloads = 0; let attempts = 0; let rejection
  const targetWindow = {}
  const drift = () => {
    if (fault.startsWith('pointer')) values.set(MIGRATION_STATE_KEY, '{synthetic changed pointer}')
    if (fault.startsWith('missing')) values.delete('/')
    if (fault.startsWith('replaced')) values.set('/', 'different root')
    if (fault.startsWith('lost')) lose(true)
  }
  const browserFS = {
    getFileSystem: (_config, done) => {
      opened++
      if (fault.endsWith('during')) drift()
      if (external) return done(external)
      done(null, { kind: 'isolated legacy root' })
    },
    initialize: () => { installed++ },
    BFSRequire: () => ({ readFileSync: () => values.get('old-file') })
  }
  const recovery = createStartupRecovery({
    browserFS,
    storage: { getItem: key => values.get(key) ?? null },
    targetWindow,
    lock: { acquired: true, lost: new Promise(resolve => { lose = resolve }) },
    states: { replaceForRecovery: () => assert.fail('rejection must not rewrite migration metadata') },
    legacyError: { legacySnapshotAvailable: true },
    createStorageService: options => { services++; return { mode: options.mode, legacySnapshot: options.legacySnapshot } }
  })
  showStartupRecovery(document, i18n, async () => recovery, () => { reloads++ }, () => assert.fail('no download expected'), async () => {
    attempts++
    try { return await recovery.openLegacySnapshot(true) } catch (error) { rejection = error; throw error }
  })
  return { document, i18n, values, targetWindow, recovery, drift, get: id => document.querySelector(`[data-id="${id}"]`), state: () => ({ opened, installed, services, reloads, attempts, rejection }) }
}
for (const locale of ['en', 'zh-CN', 'zh-TW']) {
  for (const fault of ['pointer-before', 'pointer-during', 'missing-before', 'missing-during', 'replaced-during', 'lost-before', 'lost-during']) {
    test(`QA250 recovery rejection ${fault} retains reason and reload advice ${locale}`, async t => {
      const f = fixture(t, fault, locale)
      f.get('workspaceRecoveryLegacy').click()
      if (fault.endsWith('before')) { f.drift(); await settle() }
      f.get('workspaceRecoveryLegacyConfirm').click(); await settle()
      assert.equal(f.get('workspaceRecoveryStatus').textContent, expected[locale])
      const s = f.state()
      assert.equal(s.rejection.message, reason); assert.equal(isUiError(s.rejection), true)
      assert.equal(s.installed, 0); assert.equal(s.services, 0); assert.equal(s.reloads, 0)
      assert.equal(s.opened, fault.endsWith('during') ? 1 : 0)
      assert.equal(f.targetWindow.remixFileSystem, undefined); assert.equal(f.targetWindow.tronideWorkspaceStorage, undefined)
      assert.equal(f.values.get('old-file'), 'original exact bytes\r\n')
      assert.equal(f.get('workspaceRecoveryLegacyConfirm').disabled, false)
    })
  }
  for (const external of [new Error(reason), Object.assign(new Error('<img src=x onerror=alert(1)>'), { messageKey: reason, values: {} })]) {
    test(`QA250 foreign recovery error stays generic and inert ${locale} ${external.message === reason ? 'lookalike' : 'markup'}`, async t => {
      const f = fixture(t, '', locale, external)
      f.get('workspaceRecoveryLegacy').click(); f.get('workspaceRecoveryLegacyConfirm').click(); await settle()
      assert.equal(f.get('workspaceRecoveryStatus').textContent, generic[locale])
      assert.equal(f.document.querySelector('img'), null)
      assert.equal(f.state().installed, 0); assert.equal(f.state().services, 0); assert.equal(f.state().reloads, 0)
      assert.equal(isUiError(f.state().rejection), false)
    })
  }
}
test('QA250 recovery rejection relocalizes without repeating or automatically reloading recovery', async t => {
  const f = fixture(t, 'pointer-before')
  f.get('workspaceRecoveryLegacy').click(); f.drift(); f.get('workspaceRecoveryLegacyConfirm').click(); await settle()
  for (const locale of ['zh-CN', 'zh-TW', 'en']) { f.i18n.setLocale(locale); assert.equal(f.get('workspaceRecoveryStatus').textContent, expected[locale]) }
  assert.equal(f.state().attempts, 1); assert.equal(f.state().reloads, 0)
})
test('QA250 unchanged snapshot remains explicitly cancellable then opens without creating native storage', async t => {
  const f = fixture(t)
  f.get('workspaceRecoveryLegacy').click(); f.get('workspaceRecoveryLegacyCancel').click(); await settle()
  assert.equal(f.state().attempts, 0)
  f.get('workspaceRecoveryLegacy').click(); f.get('workspaceRecoveryLegacyConfirm').click(); await settle()
  assert.equal(f.state().installed, 1); assert.equal(f.state().services, 1); assert.equal(f.state().reloads, 0)
  assert.equal(f.targetWindow.tronideWorkspaceStorage.legacySnapshot, true)
  assert.equal(f.targetWindow.remixFileSystem.readFileSync(), 'original exact bytes\r\n')
})
test('QA250 absent or false confirmation cannot open a snapshot or become a context-change error', async t => {
  const f = fixture(t)
  for (const value of [undefined, false, 'true']) {
    await assert.rejects(f.recovery.openLegacySnapshot(value), error => {
      assert.equal(error.message, 'Explicit confirmation is required to edit the previous snapshot.')
      assert.equal(isUiError(error), false); return true
    })
  }
  assert.equal(f.state().opened, 0); assert.equal(f.state().installed, 0)
})
