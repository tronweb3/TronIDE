/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')
const { File } = require('node:buffer')
function harness (name, exports, extra = '') {
  const file = require.resolve('./' + name); const source = fs.readFileSync(file, 'utf8')
  const loaded = new Module(file, module); loaded.filename = file; loaded.paths = Module._nodeModulePaths(path.dirname(file))
  loaded._compile(source.slice(0, source.indexOf('\ntest(')) + '\n' + extra + '\nmodule.exports = {' + exports + '};', file)
  return loaded.exports
}
const { load, mount, byId, tick } = harness('local-tools-qa-test.js', 'load,mount,byId,tick')
const fixtureSource = fs.readFileSync(require.resolve('./workspace-bundle-integrity-test.js'), 'utf8')
const tree = ts.createSourceFile('fixture.js', fixtureSource, ts.ScriptTarget.Latest, true)
const declaration = tree.statements.find(n => ts.isFunctionDeclaration(n) && n.name.text === 'fixture').getText(tree)
const { fixture } = harness('workspace-bundle-integrity-test.js', 'fixture', declaration)
const sync = require('../../../libs/remix-code-reader/src/services/tron-encrypted-sync.js')
const i18n = require('../../../libs/remix-ui/i18n')
const { WorkspaceOperationJournal } = require('../src/lib/workspace-storage/workspace-operation-journal')
const phrase = 'synthetic qa282 recovery phrase'
const summary = ['Workspace import failed; all accepted file changes were rolled back.', '工作区导入失败，所有已接受的文件更改均已回滚。', '工作區匯入失敗，所有已接受的檔案變更均已還原。']
const quota = ['Browser storage is full. The recovery journal could not be saved. Free browser storage space and try again; back up important work before removing data.', '浏览器存储空间已满，无法保存恢复日志。请释放浏览器存储空间后重试；删除数据前请备份重要工作。', '瀏覽器儲存空間已滿，無法儲存復原日誌。請釋放瀏覽器儲存空間後重試；刪除資料前請備份重要工作。']
async function setup () {
  const h = fixture(); h.files.clear(); h.manager.openedFiles = {}; h.manager.currentFile = () => null
  const controller = sync.createEncryptedSyncController({ outbox: sync.createEncryptedSyncOutbox({ storage: window.localStorage }) })
  await controller.unlock(phrase, new Uint8Array(16).fill(8))
  await controller.queue(h.bundle, { id: 'qa282' })
  const selected = new File([JSON.stringify([{ envelope: controller.outbox.list().find(x => x.id === 'qa282').envelope }])], 'qa282-backup.json', { type: 'application/json' })
  let approvals = 0
  const ui = load('app/udapp/execution-tools-ui.js', {
    './vm-snapshot-storage.js': {},
    '../tabs/styles/run-tab-styles': {},
    '../ui/tooltip': () => {},
    './workspace-restore-preview': {
      selectEncryptedRestoreEntry: () => assert.fail('only one backup'),
      requestRecoveryPassphrase: async validate => { await validate(phrase); return phrase },
      confirmWorkspaceRestore: async preview => { approvals++; assert.equal(preview.ok, true); return true }
    }
  })
  ui.renderEncryptedSync.call(mount({ _encryptedSyncController: controller, _getEncryptedSyncController: async () => controller, _activeWorkspaceName: () => 'qa', fileManager: h.manager }), { loadEncryptedSyncModule: async () => sync })
  await tick()
  const restore = async () => {
    let picker
    const create = document.createElement.bind(document)
    document.createElement = (tag, ...args) => { const node = create(tag, ...args); if (tag === 'input') { picker = node; node.click = () => {} }; return node }
    try { await byId('encryptedSyncRestore').onclick(); Object.defineProperty(picker, 'files', { value: [selected] }); await picker.onchange() } finally { document.createElement = create }
  }
  return { ...h, restore, approvals: () => approvals, dispose: () => { controller.close(); document.body.replaceChildren(); window.localStorage.clear(); i18n.setLocale('en') } }
}
for (const phase of ['second file', 'completed']) {
  test('QA282 actual encrypted restore quota at ' + phase + ' keeps localized rollback and cause, then retries', async () => {
    const h = await setup(); const values = new Map(); let full = false; let injected = false; let failure
    const original = h.manager.importWorkspaceBundle.bind(h.manager)
    h.manager.importWorkspaceBundle = async (...args) => { const result = await original(...args); if (!result.ok) failure = result; return result }
    h.manager._workspaceOperationJournal = new WorkspaceOperationJournal({
      storage: {
        getItem: key => values.get(key) || null,
        setItem: (key, value) => {
          const event = JSON.parse(value).at(-1)?.history.at(-1)
          if (!injected && (event?.stage === phase || (phase === 'second file' && event?.stage === 'writing' && event.count === 2))) full = injected = true
          if (full) throw Object.assign(new Error('untrusted quota detail'), { name: 'QuotaExceededError' })
          values.set(key, value)
        }
      }
    })
    try {
      await h.restore(); assert.ok(injected); assert.equal(failure.code, 'IMPORT_ROLLED_BACK'); assert.equal(failure.storageFull, true)
      assert.equal(h.read('A.sol'), undefined); assert.equal(h.read('B.sol'), undefined); assert.equal(h.manager._workspaceMutationOwner, null)
      const status = byId('encryptedSyncStatus')
      for (const [i, locale] of ['en', 'zh-CN', 'zh-TW', 'en'].entries()) {
        i18n.setLocale(locale)
        assert.equal(status.textContent, summary[i % 3] + ' ' + quota[i % 3])
        assert.equal(byId('encryptedSyncStatus'), status, 'the same mounted status updates on locale switch')
      }
      assert.equal(failure.message, summary[0], 'canonical service result is unchanged')
      full = false
      await h.restore()
      assert.equal(h.read('A.sol'), 'imported A'); assert.equal(h.read('B.sol'), 'imported B')
      assert.equal(h.approvals(), 2); assert.match(status.textContent, /Restored 2 file\(s\); skipped 0/)
      assert.equal(h.manager._workspaceMutationOwner, null)
    } finally { h.dispose() }
  })
}
for (const mode of ['throw', 'errors', 'message', 'lookalike-quota']) {
  test('QA282 foreign rollback lookalikes stay literal: ' + mode, async () => {
    const h = await setup()
    h.manager.importWorkspaceBundle = async () => {
      if (mode === 'throw') throw new Error(summary[0])
      return mode === 'errors' ? { ok: false, errors: [summary[0]] } : { ok: false, message: summary[0], storageFull: mode === 'lookalike-quota' }
    }
    try {
      await h.restore()
      for (const [i, locale] of ['en', 'zh-CN', 'zh-TW'].entries()) {
        i18n.setLocale(locale)
        assert.equal(byId('encryptedSyncStatus').textContent, summary[0] + (mode === 'lookalike-quota' ? ' ' + quota[i] : ''))
      }
      assert.equal(h.read('A.sol'), undefined); assert.equal(h.read('B.sol'), undefined)
    } finally { h.dispose() }
  })
}

for (const partial of [false, true]) {
  test('QA250 Nov05 non-quota encrypted restore owns reactive rollback copy partial=' + partial, async () => {
    const h = await setup(); let failure
    const original = h.manager.importWorkspaceBundle.bind(h.manager)
    h.manager.importWorkspaceBundle = async (...args) => { const result = await original(...args); if (!result.ok) failure = result; return result }
    const apply = h.manager._applyWorkspaceBundleFile.bind(h.manager)
    h.manager._applyWorkspaceBundleFile = async (path, ...args) => {
      if (path === 'B.sol') {
        if (partial) h.files.set('.workspaces/qa/A.sol', 'later user A')
        throw Error('synthetic non-quota write failure')
      }
      return apply(path, ...args)
    }
    try {
      await h.restore()
      assert.equal(failure.code, partial ? 'IMPORT_PARTIAL' : 'IMPORT_ROLLED_BACK'); assert.notEqual(failure.storageFull, true)
      assert.equal(h.read('A.sol'), partial ? 'later user A' : undefined); assert.equal(h.read('B.sol'), undefined)
      const status = byId('encryptedSyncStatus')
      for (const [i, locale] of ['en', 'zh-CN', 'zh-TW', 'en'].entries()) {
        i18n.setLocale(locale)
        const expected = partial ? ['Workspace import stopped. 1 path(s) could not be safely rolled back; later edits were preserved. Inspect the recovery details before retrying.', '工作区导入已停止，有 1 个路径无法安全回滚，后续编辑已保留。请先检查恢复详情再重试。', '工作區匯入已停止，有 1 個路徑無法安全還原，後續編輯已保留。請先檢查復原詳細資料再重試。'][i % 3] : summary[i % 3]
        assert.equal(status.textContent, expected)
        assert.equal(byId('encryptedSyncStatus'), status)
      }
      assert.equal(h.manager._workspaceMutationOwner, null)
      if (!partial) {
        h.manager._applyWorkspaceBundleFile = apply
        await h.restore(); assert.equal(h.read('A.sol'), 'imported A'); assert.equal(h.read('B.sol'), 'imported B')
      }
    } finally { h.dispose() }
  })
}
