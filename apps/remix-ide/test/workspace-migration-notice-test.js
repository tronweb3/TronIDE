'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { JSDOM } = require(require.resolve('jsdom', { paths: [path.dirname(require.resolve('nightwatch/package.json'))] }))
const { showMigrationNameNotice } = require('../src/lib/workspace-storage/migration-notice')
const { createI18n } = require('../../../libs/remix-ui/i18n')

test('QA221 #7 migration notice lists untrusted names as text, translates without mutation, and dismisses without deleting its report', () => {
  const dom = new JSDOM('<body></body>')
  const document = dom.window.document
  const i18n = createI18n({ document })
  const renamed = [{ from: '.workspaces/示例/<img src=x onerror=alert(1)>\\file.sol', to: '.workspaces/示例/<img src=x onerror=alert(1)>%5Cfile.sol' }]
  const before = JSON.stringify(renamed)
  showMigrationNameNotice(document, i18n, [])
  assert.equal(document.querySelector('aside'), null)
  const dismiss = showMigrationNameNotice(document, i18n, renamed)
  showMigrationNameNotice(document, i18n, renamed)
  assert.equal(document.querySelectorAll('aside').length, 1)
  assert.equal(document.querySelector('img'), null)
  assert.equal(document.querySelector('pre').textContent, renamed[0].from + ' → ' + renamed[0].to)
  for (const [locale, text] of [['en', 'Legacy file names'], ['zh-CN', '旧文件名称'], ['zh-TW', '舊檔案名稱']]) {
    i18n.setLocale(locale)
    assert.ok(document.querySelector('summary').textContent.includes(text))
    assert.equal(document.querySelector('pre').textContent, renamed[0].from + ' → ' + renamed[0].to)
  }
  document.querySelector('button').click()
  assert.equal(document.querySelector('aside'), null)
  assert.equal(JSON.stringify(renamed), before)
  dismiss()
  dom.window.close()
})
