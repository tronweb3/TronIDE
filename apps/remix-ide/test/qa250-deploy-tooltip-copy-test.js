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

for (const payable of [false, true]) {
  for (const isDeploy of [false, true]) {
    for (const locale of ['en', 'zh-CN', 'zh-TW']) {
      test(`QA250 constructor tooltip owns Deploy but ABI names stay literal ${payable ? 'payable' : 'nonpayable'} ${isDeploy ? 'constructor' : 'function'} ${locale}`, () => {
        const Manager = load('apps/remix-ide/src/app/ui/multiParamManager.js', {
          '../../universal-dapp-styles': {},
          './copy-to-clipboard': () => document.createElement('span'),
          './modal-dialog-custom': {},
          '@remix-project/remix-lib': { execution: { txFormat: {}, txIntegerUtils: {} } }
        })
        const abi = { type: isDeploy ? 'constructor' : 'function', name: 'Deploy', stateMutability: payable ? 'payable' : 'nonpayable', inputs: [{ name: 'source', type: 'string' }] }
        let calls = 0
        const manager = new Manager(false, abi, () => { calls++ }, 'string source', 'Deploy', undefined, isDeploy)
        const root = manager.render(); document.body.appendChild(root)
        const suffix = payable ? 'transact (payable)' : 'transact (not payable)'
        const id = 'Deploy - ' + suffix
        const buttons = [...root.querySelectorAll('button')].filter(button => button.dataset.id === id)
        assert.equal(buttons.length, 2)
        manager.basicInputField.value = 'Do not translate Deploy {source} <b>'
        manager.basicInputField.focus()
        try {
          for (const language of [locale, 'en', locale]) {
            i18n.setLocale(language)
            const name = isDeploy && language !== 'en' ? '部署' : 'Deploy'
            const action = language === 'en' ? suffix : payable ? '交易（可接收付款）' : '交易（不可接收付款）'
            for (const button of buttons) {
              assert.equal(button.title, name + ' - ' + action)
              assert.equal(button.dataset.id, id)
            }
            assert.equal(manager.expandButton.title, name)
            assert.equal(manager.basicInputField.value, 'Do not translate Deploy {source} <b>')
            assert.equal(document.activeElement, manager.basicInputField)
            assert.equal(root.querySelector('b'), null); assert.equal(calls, 0)
          }
        } finally { root.remove(); i18n.setLocale('en') }
      })
    }
  }
}
