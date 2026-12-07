/* Copyright © 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const path = require('node:path')
const root = path.resolve(__dirname, '../../..')

function isolated (source) {
  return execFileSync(process.execPath, ['-e', source], { cwd: root, encoding: 'utf8' })
}

test('packed browser catalogs preserve every key, translation and placeholder and track both source dependencies', () => {
  const loader = require('../paired-catalog-loader.cjs')
  const dependencies = []
  const resourcePath = path.join(root, 'libs/remix-ui/i18n/workbench-catalogs.cjs')
  const code = loader.call({ resourcePath, addDependency: file => dependencies.push(file) })
  const context = { module: { exports: {} } }
  require('node:vm').runInNewContext(code, context)
  const expected = require(resourcePath)
  assert.deepEqual(JSON.parse(JSON.stringify(context.module.exports)), expected)
  assert.deepEqual(dependencies, ['zh-CN', 'zh-TW'].map(locale => path.join(root, 'libs/remix-ui/i18n/locales', locale + '.json')))
  assert.ok(code.length < JSON.stringify(expected).length)
})

test('translation runtime and DOM/error adapters do not load any feature dictionaries', () => {
  isolated(`
    const assert = require('node:assert/strict')
    const runtime = require('./libs/remix-ui/i18n/runtime')
    require('./libs/remix-ui/i18n/dom')
    const { uiError, uiErrorMessage } = require('./libs/remix-ui/i18n/messages')
    const error = uiError('Failed: {reason}', { reason: 'raw RPC data' })
    runtime.registerMessages({ 'zh-CN': { 'Failed: {reason}': '失败：{reason}' } })
    runtime.setLocale('zh-CN')
    assert.equal(runtime.t(uiErrorMessage(error)), '失败：raw RPC data')
    assert.equal(error.message, 'Failed: raw RPC data')
    assert.equal(runtime.t('Settings'), 'Settings')
    assert.deepEqual(Object.keys(require.cache).filter(p => /locales[\\\\/]zh-(CN|TW)\\.json$/.test(p)), [])
  `)
})

test('standalone renderer translates its complete page without the workbench or plugin engine', () => {
  isolated(`
    const assert = require('node:assert/strict')
    require('@babel/register')({ babelrc: false, configFile: false, plugins: ['@babel/plugin-transform-modules-commonjs'] })
    const { ReleaseNotes } = require('./apps/remix-ide/src/app/ui/release-notes/release-notes')
    new ReleaseNotes({ standalone: true })
    const runtime = require('./libs/remix-ui/i18n/runtime')
    for (const [locale, title] of [['zh-CN', '版本说明'], ['zh-TW', '版本說明']]) {
      runtime.setLocale(locale)
      assert.equal(runtime.t('Release Notes'), title)
      assert.notEqual(runtime.t('Open original image: {title}', { title: 'opaque image' }), 'Open original image: opaque image')
    }
    assert.deepEqual(Object.keys(require.cache).filter(p => /remix-ui[\\\\/]i18n[\\\\/]locales/.test(p)), [])
    assert.deepEqual(Object.keys(require.cache).filter(p => /@remixproject[\\\\/]engine/.test(p)), [])
  `)
})

test('workbench compatibility entry and lightweight consumers share locale and descriptors', () => {
  const runtime = require('../../../libs/remix-ui/i18n/runtime')
  const i18n = require('../../../libs/remix-ui/i18n')
  assert.equal(runtime.t, i18n.t)
  assert.equal(runtime.subscribe, i18n.subscribe)
  const descriptor = i18n.uiMessage('Settings')
  const updates = []
  const unsubscribe = runtime.subscribe(() => updates.push(runtime.t(descriptor)))
  i18n.setLocale('zh-CN')
  runtime.setLocale('zh-TW')
  i18n.setLocale('en')
  unsubscribe()
  assert.deepEqual(updates, ['设置', '設定', 'Settings'])
})

test('lazy AI registration keeps every translation and placeholder without loading it at startup', () => {
  isolated(`
    const assert = require('node:assert/strict')
    const i18n = require('./libs/remix-ui/i18n')
    i18n.setLocale('zh-CN')
    const message = i18n.uiMessage('Gateway/relay base URL — empty uses the official {provider} endpoint', { provider: 'opaque <RPC>' })
    for (const key of ['Refresh model list', 'Model-list refresh timed out. Existing choices are unchanged.', 'Results apply only to this model, API format, URL and key in this session. Changing settings clears them. A successful check is not a guarantee of model quality.']) {
      assert.equal(i18n.t(key), key, 'AI-only settings must not enlarge the initial workbench catalog')
    }
    const before = i18n.t(message)
    assert.equal(before, 'Gateway/relay base URL — empty uses the official opaque <RPC> endpoint')
    assert.deepEqual(Object.keys(require.cache).filter(p => /remix-code-reader[\\\\/]src[\\\\/]locales/.test(p)), [])
    const updates = []
    i18n.subscribe(() => updates.push(i18n.t(message)))
    require('./libs/remix-code-reader/src/locales/register.cjs')
    assert.equal(updates.length, 1)
    assert.notEqual(updates[0], before)
    const cn = require('./libs/remix-code-reader/src/locales/zh-CN.json')
    const tw = require('./libs/remix-code-reader/src/locales/zh-TW.json')
    assert.deepEqual(Object.keys(cn), Object.keys(tw))
    const placeholders = text => [...text.matchAll(/\\{(\\w+)\\}/g)].map(m => m[1]).sort()
    for (const [locale, catalog] of [['zh-CN', cn], ['zh-TW', tw]]) {
      i18n.setLocale(locale)
      for (const [key, translation] of Object.entries(catalog)) {
        assert.ok(translation.trim(), key)
        assert.deepEqual(placeholders(translation), placeholders(key), key)
        assert.equal(i18n.t(key), translation, key)
      }
      assert.ok(i18n.t(message).includes('opaque <RPC>'))
    }
    i18n.setLocale('en')
    assert.equal(i18n.t(message), before)
    require('./libs/remix-code-reader/src/locales/register.cjs')
    assert.equal(updates.length, 3, 'cached registration does not notify twice')
  `)
})

test('Git review-only copy loads with its lazy feature instead of the cold-start workbench', () => {
  isolated(`
    const assert = require('node:assert/strict')
    const runtime = require('./libs/remix-ui/i18n')
    runtime.setLocale('zh-CN')
    const key = 'Loading diff…'
    assert.equal(runtime.t(key), key)
    require('./apps/remix-ide/src/app/tabs/git-review-locales')
    assert.equal(runtime.t(key), '正在加载差异…')
    runtime.setLocale('zh-TW')
    assert.equal(runtime.t(key), '正在載入差異…')
  `)
})

test('approval catalogs stay lazy until the dialog loads and retain both locales and placeholders', () => {
  isolated(`
    const assert = require('node:assert/strict')
    const i18n = require('./libs/remix-ui/i18n')
    require('./libs/remix-code-reader/src/locales/register.cjs')
    assert.deepEqual(Object.keys(require.cache).filter(p => /locales[\\\\/]approvals/.test(p)), [])
    require('@babel/register')({ babelrc: false, configFile: false, extensions: ['.js', '.jsx', '.ts', '.tsx'], presets: ['@babel/preset-react', '@babel/preset-typescript'], plugins: ['@babel/plugin-transform-modules-commonjs'] })
    require('./libs/remix-code-reader/src/components/Chat/approval-dialog')
    const cn = require('./libs/remix-code-reader/src/locales/approvals/zh-CN.json')
    const tw = require('./libs/remix-code-reader/src/locales/approvals/zh-TW.json')
    assert.deepEqual(Object.keys(cn), Object.keys(tw))
    const placeholders = text => [...text.matchAll(/\\{(\\w+)\\}/g)].map(m => m[1]).sort()
    for (const [locale, catalog] of [['zh-CN', cn], ['zh-TW', tw]]) {
      i18n.setLocale(locale)
      for (const [key, translation] of Object.entries(catalog)) {
        assert.ok(translation.trim(), key)
        assert.deepEqual(placeholders(translation), placeholders(key), key)
        assert.equal(i18n.t(key), translation, key)
      }
    }
  `)
})


test('execution tool catalogs load on demand with both locales and unchanged placeholders', () => {
  isolated(`
    const assert = require('node:assert/strict')
    const fs = require('node:fs')
    const vm = require('node:vm')
    const i18n = require('./libs/remix-ui/i18n')
    const placeholders = text => [...text.matchAll(/\\{(\\w+)\\}/g)].map(m => m[1]).sort()
    for (const file of ['execution-tools-locales', 'tronbox-fullnode-locales']) {
      const modulePath = './apps/remix-ide/src/app/udapp/' + file
      let catalogs
      vm.runInNewContext(fs.readFileSync(modulePath + '.js', 'utf8'), {
        require: () => ({ registerMessages: value => { catalogs = JSON.parse(JSON.stringify(value)) } })
      })
      assert.deepEqual(Object.keys(catalogs['zh-CN']), Object.keys(catalogs['zh-TW']))
      i18n.setLocale('zh-CN')
      for (const key of Object.keys(catalogs['zh-CN'])) assert.equal(i18n.t(key), key, 'tool-only copy must stay out of startup')
      require(modulePath)
      for (const [locale, catalog] of Object.entries(catalogs)) {
        i18n.setLocale(locale)
        for (const [key, value] of Object.entries(catalog)) {
          assert.ok(value.trim())
          assert.deepEqual(placeholders(value), placeholders(key), key)
          assert.equal(i18n.t(key), value, key)
        }
      }
      i18n.setLocale('en')
      for (const key of Object.keys(catalogs['zh-CN'])) assert.equal(i18n.t(key), key)
    }
  `)
})
