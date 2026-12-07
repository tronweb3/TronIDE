/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')
const vm = require('node:vm')
const root = path.resolve(__dirname, '../../..')
const loader = require('../paired-catalog-loader.cjs')
const resourcePath = path.join(root, 'libs/remix-code-reader/src/locales/register.cjs')
const expected = Object.fromEntries(['zh-CN', 'zh-TW'].map(locale => [locale, JSON.parse(fs.readFileSync(path.join(path.dirname(resourcePath), locale + '.json'), 'utf8'))]))
const options = { catalogDirectory: '.', registerRuntime: '../../../remix-ui/i18n/runtime' }
function packed (opts = options) {
  const dependencies = []
  const code = loader.call({ resourcePath, getOptions: () => opts, addDependency: p => dependencies.push(p) })
  return { code, dependencies }
}
test('QA250 packed lazy AI registration retains every authored key and value in both languages', () => {
  const { code, dependencies } = packed()
  const registrations = []
  vm.runInNewContext(code, { require: name => { assert.equal(name, options.registerRuntime); return { registerMessages: m => registrations.push(JSON.parse(JSON.stringify(m))) } } })
  assert.deepEqual(registrations, [expected])
  assert.deepEqual(dependencies, ['zh-CN', 'zh-TW'].map(locale => path.join(path.dirname(resourcePath), locale + '.json')))
  assert(code.length < JSON.stringify(expected).length)
})
test('QA250 packed AI catalogs switch descriptor languages synchronously without altering opaque values', () => {
  const { createI18n, uiMessage } = require('../../../libs/remix-ui/i18n/runtime')
  const i18n = createI18n()
  vm.runInNewContext(packed().code, { require: () => i18n })
  const descriptor = uiMessage('Code completion failed: {value0}', { value0: 'opaque 發送 password="test"' })
  for (const locale of ['zh-CN', 'zh-TW', 'en']) {
    i18n.setLocale(locale)
    const result = i18n.t(descriptor)
    assert(result.includes('opaque 發送 password="test"'))
    if (locale !== 'en') assert.notEqual(result, descriptor.message.replace('{value0}', 'opaque 發送 password="test"'))
  }
})
test('QA250 browser configuration applies lazy packing only to the exact existing AI registration module', () => {
  const Module = require('node:module')
  const filename = path.join(root, 'apps/remix-ide/webpack.config.js')
  const m = new Module(filename, module); m.filename = filename; m.paths = Module._nodeModulePaths(path.dirname(filename))
  const baseRequire = Module.createRequire(filename)
  m.require = name => name === '@nx/webpack' ? { composePlugins: (...steps) => steps.at(-1), withNx: () => null } : name === '@nx/react' ? { withReact: () => null } : baseRequire(name)
  m._compile(fs.readFileSync(filename, 'utf8'), filename)
  const config = m.exports({ mode: 'development', output: { chunkFilename: '[name].js' }, resolve: { alias: {}, fallback: {} }, module: { rules: [] }, plugins: [] })
  const rules = config.module.rules.filter(r => r.resource?.(resourcePath))
  assert.equal(rules.length, 1)
  const use = rules[0].use[0]
  assert.equal(use.loader, path.join(root, 'apps/remix-ide/paired-catalog-loader.cjs'))
  assert.deepEqual(use.options, options)
  for (const other of [resourcePath + '.backup', path.join(root, 'libs/remix-ui/i18n/workbench-catalogs.cjs'), path.join(root, 'libs/remix-code-reader/src/locales/zh-CN.json')]) assert.equal(rules[0].resource(other), false)
})
