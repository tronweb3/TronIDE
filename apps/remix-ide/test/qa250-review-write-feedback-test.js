/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const native = path.join(__dirname, 'workspace-navigation-durability-test.js')
const harness = new Module(native, module)
harness.filename = native; harness.paths = Module._nodeModulePaths(path.dirname(native))
harness._compile(fs.readFileSync(native, 'utf8').split('\ntest(')[0] + '\nmodule.exports = { fixture };', native)
const { fixture } = harness.exports
const i18n = require('../../../libs/remix-ui/i18n')
const { uiErrorMessage } = require('../../../libs/remix-ui/i18n/messages')
const actions = [
  ['import files', '导入文件', '匯入檔案'],
  ['write files', '写入文件', '寫入檔案'],
  ['copy files', '复制文件', '複製檔案'],
  ['copy folders', '复制文件夹', '複製資料夾'],
  ['rename files', '重命名文件', '重新命名檔案'],
  ['create folders', '创建文件夹', '建立資料夾'],
  ['remove files', '删除文件', '刪除檔案'],
  ['remove generated files', '删除生成的文件', '刪除產生的檔案'],
  ['import the project', '导入项目', '匯入專案'],
  ['import the workspace', '导入工作区', '匯入工作區'],
  ['import a project bundle', '导入项目包', '匯入專案套件'],
  ['import a workspace bundle', '导入工作区包', '匯入工作區套件'],
  ['import a Gist', '导入 Gist', '匯入 Gist'],
  ['change workspaces', '更改工作区', '變更工作區'],
  ['create workspaces', '创建工作区', '建立工作區'],
  ['rename workspaces', '重命名工作区', '重新命名工作區'],
  ['delete workspaces', '删除工作区', '刪除工作區']
]
for (const [locale, index] of [['en', 0], ['zh-CN', 1], ['zh-TW', 2]]) {
  test('QA250 #74 Review write guards retain canonical errors with localized owned guidance: ' + locale, async () => {
    const f = fixture(); f.manager.setReviewMode(true)
    const translator = i18n.createI18n(); translator.setLocale(locale)
    for (const action of actions) {
      const english = `Cannot ${action[0]} while Review mode is enabled. Copy the workspace or turn Review mode off first.`
      const localized = locale === 'en' ? english : locale === 'zh-CN' ? `只读审查模式下无法${action[index]}。请先复制工作区或关闭审查模式。` : `唯讀審查模式下無法${action[index]}。請先複製工作區或關閉審查模式。`
      assert.throws(() => f.manager.assertWorkspaceMutationAllowed(action[0]), error => {
        assert.equal(error.code, 'REVIEW_MODE'); assert.equal(error.message, english)
        assert.equal(translator.t(uiErrorMessage(error)), localized)
        const untrusted = Object.assign(new Error(english), { code: 'REVIEW_MODE' })
        assert.equal(translator.t(uiErrorMessage(untrusted)), english)
        return true
      })
    }
    assert.deepEqual(f.writes, [])
    await f.manager.setReviewMode(false)
    for (const [action] of actions) assert.equal(f.manager.assertWorkspaceMutationAllowed(action), true)
  })
  test('QA250 #74 public file mutations preserve owned Review refusals: ' + locale, async () => {
    const f = fixture(); f.manager.setReviewMode(true)
    const translator = i18n.createI18n(); translator.setLocale(locale)
    for (const [method, action] of [['writeFile', 1], ['setFile', 1], ['copyFile', 2], ['copyDir', 3], ['rename', 4], ['mkdir', 5], ['remove', 6]]) {
      const english = `Cannot ${actions[action][0]} while Review mode is enabled. Copy the workspace or turn Review mode off first.`
      const localized = locale === 'en' ? english : locale === 'zh-CN' ? `只读审查模式下无法${actions[action][index]}。请先复制工作区或关闭审查模式。` : `唯讀審查模式下無法${actions[action][index]}。請先複製工作區或關閉審查模式。`
      await assert.rejects(f.manager[method]('Untouched.sol', 'Unwritten.sol'), error => {
        assert.equal(error.code, 'REVIEW_MODE'); assert.equal(error.message, english)
        assert.equal(translator.t(uiErrorMessage(error)), localized)
        return true
      })
    }
    assert.deepEqual(f.writes, [])
  })
}

test('QA250 #74 Review feedback does not relabel transition and Git rewrite failures', () => {
  const f = fixture(); f.manager.setReviewMode(true)
  const translator = i18n.createI18n(); translator.setLocale('zh-CN')
  for (const lock of ['_workspaceTransitionLock', '_workspaceRewriteLock']) {
    f.manager[lock] = true
    assert.throws(() => f.manager.assertWorkspaceMutationAllowed('import files'), error => {
      assert.notEqual(error.code, 'REVIEW_MODE')
      assert.equal(translator.t(uiErrorMessage(error)), error.message)
      return true
    })
    f.manager[lock] = null
  }
  assert.deepEqual(f.writes, [])
})
