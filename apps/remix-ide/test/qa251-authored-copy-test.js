/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')
const { compileFunction } = require('node:vm')
const { createRequire } = require('node:module')
const i18n = require('../../../libs/remix-ui/i18n')
const { joinUiMessages } = require('../../../libs/remix-ui/i18n/messages')
const root = path.resolve(__dirname, '../../..')
const core = Object.fromEntries(['zh-CN', 'zh-TW'].map(locale => [locale, require('../../../libs/remix-ui/i18n/locales/' + locale + '.json')]))
const ai = Object.fromEntries(['zh-CN', 'zh-TW'].map(locale => [locale, { ...core[locale], ...require('../../../libs/remix-code-reader/src/locales/' + locale + '.json') }]))
function parse (file) { return ts.createSourceFile(file, fs.readFileSync(path.join(root, file), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.JSX) }
function walk (node, fn) { fn(node); ts.forEachChild(node, child => walk(child, fn)) }
function literals (node) {
  if (ts.isStringLiteralLike(node)) return node.text.trim() ? [node.text] : []
  if (ts.isConditionalExpression(node)) return [...literals(node.whenTrue), ...literals(node.whenFalse)]
  if (ts.isBinaryExpression(node)) return [...literals(node.left), ...literals(node.right)]
  if (ts.isCallExpression(node) && node.expression.getText().endsWith('uiMessage')) return literals(node.arguments[0])
  return [] // Dynamic provider/model messages are not owned UI catalog keys.
}

test('QA251 #45 approved Chat-only catalog move retains both translations on actual lazy registration', () => {
  const key = 'Chat history could not be fully deleted. Try again.'
  const translator = i18n.createI18n({})
  const filename = path.join(root, 'libs/remix-code-reader/src/locales/register.cjs')
  const localRequire = createRequire(filename)
  compileFunction(fs.readFileSync(filename, 'utf8'), ['require'])(name => name.endsWith('/i18n/runtime') ? translator : localRequire(name))
  for (const [locale, expected] of [['zh-CN', '聊天记录未能完全删除，请重试。'], ['zh-TW', '聊天記錄未能完全刪除，請重試。']]) {
    translator.setLocale(locale)
    assert.equal(translator.t(key), expected)
    assert.notEqual(translator.t('Check your connection and retry.'), 'Check your connection and retry.', 'cold-load recovery remains common')
  }
  translator.setLocale('en')
  assert.equal(translator.t(key), key)
})

for (const [label, file, fields, minimum, catalogs] of [
  ['readiness actions', 'libs/remix-code-reader/src/services/aiTaskEntries.js', ['userAction'], 8, core],
  ['startTask feedback', 'apps/remix-ide/src/app/components/ai-panel.js', ['summary', 'userAction'], 6, ai],
  ['Chat reminders', 'libs/remix-code-reader/src/components/Chat/index.js', ['reminder'], 10, ai]
]) {
  test('QA251 #45 scans authored ' + label, () => {
    const ast = parse(file); const keys = new Set()
    let selected = ast
    if (label === 'startTask feedback') walk(ast, node => { if (ts.isMethodDeclaration(node) && node.name.getText(ast) === 'startTask') selected = node })
    walk(selected, node => {
      if (ts.isPropertyAssignment(node) && fields.includes(node.name.getText(ast))) for (const key of literals(node.initializer)) keys.add(key)
    })
    assert.ok(keys.size >= minimum, 'the reported source fields must participate, not an empty scan')
    for (const locale of ['zh-CN', 'zh-TW']) {
      for (const key of keys) {
        assert.ok(Object.hasOwn(catalogs[locale], key), locale + ': ' + key)
        assert.notEqual(catalogs[locale][key], key, locale + ': ' + key)
      }
    }
  })
}

for (const failure of ['AI_PANEL_LOAD_FAILED', 'INVALID_ENTRY', 'AI_PANEL_NOT_READY']) {
  test('QA251 #45 actual startTask and Home feedback localize ' + failure, async () => {
    const panelAst = parse('apps/remix-ide/src/app/components/ai-panel.js')
    let body
    walk(panelAst, node => { if (ts.isMethodDeclaration(node) && node.name.getText(panelAst) === 'startTask') body = node.body.getText(panelAst) })
    assert.ok(body)
    const startTask = compileFunction('return async function ({ entryId }) ' + body, ['uiMessage', 'joinUiMessages', 'setTimeout'])(i18n.uiMessage, joinUiMessages, () => assert.fail('failure must not dispatch a task'))
    const host = {
      ensureCodeReader: async () => {
        if (failure === 'AI_PANEL_LOAD_FAILED') throw new Error('synthetic chunk failure')
        return { getAITaskEntry: () => failure === 'INVALID_ENTRY' ? undefined : { id: 'home-code-test' } }
      },
      reveal: async () => {},
      waitForCodeReaderReady: async () => false
    }
    const result = await startTask.call(host, { entryId: 'home-code-test' })
    assert.equal(result.code, failure)
    assert.equal(result.ok, false)
    const homeAst = parse('apps/remix-ide/src/app/ui/landing-page/landing-page.js')
    let callback
    walk(homeAst, node => { if (ts.isVariableDeclaration(node) && node.name.getText(homeAst) === 'startHomeAiTask') callback = node.initializer.getText(homeAst) })
    assert.ok(callback)
    const toasts = []; const notices = []
    const dependencies = { uiMessage: i18n.uiMessage, joinUiMessages, getInjectedWallet: () => ({}), tooltip: value => toasts.push(value), addNotification: (...args) => notices.push(args) }
    const run = compileFunction('return (' + callback + ')', Object.keys(dependencies)).call({ appManager: { activatePlugin: async () => {} }, call: async () => result }, ...Object.values(dependencies))
    await run({ id: 'home-code-test' })
    assert.equal(toasts.length, 1); assert.equal(notices.length, 1)
    const catalogs = failure === 'AI_PANEL_LOAD_FAILED' ? core : ai
    for (const locale of ['zh-CN', 'zh-TW']) {
      const translator = i18n.createI18n({})
      translator.registerMessages(catalogs)
      translator.setLocale(locale)
      const expected = catalogs[locale][result.summary] + ' ' + catalogs[locale][result.userAction]
      assert.ok(catalogs[locale][result.summary]); assert.ok(catalogs[locale][result.userAction])
      assert.equal(translator.t(toasts[0]), expected)
      assert.equal(translator.t(notices[0][1]), expected)
      translator.setLocale('en')
      assert.equal(translator.t(toasts[0]), result.summary + ' ' + result.userAction)
    }
  })
}

test('QA251 #45 actual Home task feedback retains translated descriptors at the call site', async () => {
  const ast = parse('apps/remix-ide/src/app/ui/landing-page/landing-page.js')
  let callback
  walk(ast, node => { if (ts.isVariableDeclaration(node) && node.name.getText(ast) === 'startHomeAiTask') callback = node.initializer.getText(ast) })
  assert.ok(callback)
  const notices = []; const toasts = []
  const result = { ok: false, summary: 'This task needs a model with verified tool calling. No request was sent.', userAction: 'Open AI Assistant settings, check model capabilities, then retry this task.' }
  const dependencies = { uiMessage: i18n.uiMessage, joinUiMessages, getInjectedWallet: () => ({}), tooltip: value => toasts.push(value), addNotification: (...args) => notices.push(args) }
  const host = { appManager: { activatePlugin: async () => {} }, call: async () => result }
  const run = compileFunction('return (' + callback + ')', Object.keys(dependencies)).call(host, ...Object.values(dependencies))
  await run({ id: 'home-code-test' })
  assert.equal(toasts.length, 1); assert.equal(notices.length, 1)
  for (const locale of ['zh-CN', 'zh-TW']) {
    try {
      i18n.setLocale(locale)
      const expected = core[locale][result.summary] + ' ' + core[locale][result.userAction]
      assert.equal(i18n.t(toasts[0]), expected)
      assert.equal(i18n.t(notices[0][1]), expected)
    } finally { i18n.setLocale('en') }
  }
})

test('QA251 #47 registered Traditional catalogs reject unambiguous Simplified characters', () => {
  const { entries, unsupported } = require('./helpers/i18n-catalog-fixture.cjs').scanCatalogs()
  assert.deepEqual(unsupported, [])
  const failures = []
  // Deliberately bounded script checks, not a new translation/style policy.
  // Existing qa250-traditional-terms-test locks the approved Taiwan terminology.
  for (const { file, catalog } of entries) {
    for (const [key, value] of Object.entries(catalog['zh-TW'] || {})) {
      if (/[这从们载钥网库开关读写检验时户码设]/.test(value)) failures.push({ file, key, value })
    }
  }
  assert.deepEqual(failures, [])
})
