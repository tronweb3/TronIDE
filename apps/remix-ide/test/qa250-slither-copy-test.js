/* Copyright © 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const native = path.join(__dirname, 'frontend-incremental-fixes-test.js')
const source = fs.readFileSync(native, 'utf8')
const harness = new Module(native, module)
harness.filename = native
harness.paths = Module._nodeModulePaths(path.dirname(native))
harness._compile(source.slice(0, source.indexOf('\ntest(')).replace('jsx: ts.JsxEmit.React }', 'jsx: ts.JsxEmit.React, esModuleInterop: true }') + '\nmodule.exports = { loadSource };', native)
const { loadSource } = harness.exports
const rootPath = path.resolve(__dirname, '../../..')
const load = (relative, stubs) => loadSource(path.join(rootPath, relative), stubs)
Object.defineProperty(global, 'navigator', { configurable: true, writable: true, value: window.navigator })
const i18n = require('../../../libs/remix-ui/i18n')

const key = 'Using Remixd daemon, run slither static analysis'
const copy = { en: key, 'zh-CN': '通过 Remixd 后台程序运行 Slither 静态分析', 'zh-TW': '透過 Remixd 背景程式執行 Slither 靜態分析' }
class LocalService { constructor (profile) { this.profile = profile } connectToLocalService () { assert.fail('copy rendering must not connect') } }
const { SlitherHandle } = load('apps/remix-ide/src/app/files/slither-handle.js', { '../components/secure-websocket-plugin': { SecureWebsocketPlugin: LocalService } })
const Manager = load('apps/remix-ide/src/app/components/plugin-manager-component.js', {
  '@remixproject/engine-web': { ViewPlugin: class {} },
  './secure-iframe-plugin': { SecureIframePlugin: class {} },
  './secure-websocket-plugin': { SecureWebsocketPlugin: class {} },
  './plugin-manager-settings': { PluginManagerSettings: class {} },
  '../ui/tooltip': () => assert.fail('render must not open a tooltip')
})
function render (profile) {
  const manager = Object.create(Manager.prototype)
  manager.isActive = () => false; manager.activating = new Set()
  manager.call = () => assert.fail('render must not activate a plugin')
  const card = manager.renderItem(profile); document.body.appendChild(card)
  return card
}
for (const locale of ['en', 'zh-CN', 'zh-TW']) {
  test(`QA250 bundled Slither description localizes without connecting ${locale}`, () => {
    const profile = new SlitherHandle().profile
    assert.equal(profile.description, key)
    const card = render(profile)
    try {
      for (const language of [locale, 'en', locale]) {
        i18n.setLocale(language)
        assert.equal(card.querySelector('.plugin-text span').textContent, copy[language])
        assert.equal(card.querySelector('h6').textContent.includes('Slither'), true)
        assert.equal(profile.description, key)
        assert.equal(card.querySelector('button').dataset.id, 'pluginManagerComponentActivateButtonslither')
        assert.equal(card.querySelector('button').disabled, false)
      }
    } finally { card.remove(); i18n.setLocale('en') }
  })
  test(`QA250 external descriptions remain literal rather than borrowing bundled Slither copy ${locale}`, () => {
    for (const description of [key, '<b>Slither</b> {name}']) {
      const card = render({ name: 'external-owned-qa236', displayName: 'External plugin', description })
      try {
        i18n.setLocale(locale)
        assert.equal(card.querySelector('.plugin-text span').textContent, description)
        assert.equal(card.querySelector('b'), null)
      } finally { card.remove(); i18n.setLocale('en') }
    }
  })
}
