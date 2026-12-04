/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const native = path.join(__dirname, 'local-tools-qa-test.js')
const harness = new Module(native, module)
harness.filename = native; harness.paths = Module._nodeModulePaths(path.dirname(native))
harness._compile(fs.readFileSync(native, 'utf8').split('\ntest(')[0] + '\nmodule.exports = { load, mount, byId, RunTab };', native)
const { load, mount, byId, RunTab } = harness.exports
const runtime = require('../../../libs/remix-ui/i18n/runtime')
const integration = load('app/udapp/tronbox-fullnode-integration.js')
const absent = ['tronBoxHelperStatus', 'tronBoxHelperMessage', 'tronBoxTaskStatus', 'tronBoxTaskCancel']

for (const [locale, expected] of [['en', 'This public version supports TronBox export'], ['zh-CN', '当前公开版支持 TronBox 导出'], ['zh-TW', '目前公開版支援 TronBox 匯出']]) {
  test('QA250 #65 public card has no hidden helper state or controls: ' + locale, () => {
    runtime.setLocale(locale)
    try {
      const instance = mount({ blockchain: { getProvider: () => 'vm' } })
      integration.mountTronBoxFullNodeIntegration(instance)
      assert.match(byId('tronBoxConnectionHelp').textContent, new RegExp(expected))
      assert.equal(byId('fullNodeWizardRefresh').disabled, true)
      for (const id of absent) {
        assert.equal(byId(id), null)
        assert.equal(Object.hasOwn(instance, id), false, id + ' must not be allocated offscreen')
      }
      assert.equal(integration.renderTronBoxHelperState, undefined)
      instance._tronBoxFullNodeUiModule = integration
      instance._renderTronBoxHelperState = RunTab.prototype._renderTronBoxHelperState
      assert.deepEqual(RunTab.prototype._setTronBoxHelperState.call(instance, { status: 'ready' }), { status: 'ready' }, 'host state API remains safe without public helper UI')
    } finally { runtime.setLocale('en') }
  })
}

test('QA250 #65 read-only FullNode refresh retains success, error and stale-context behavior', async () => {
  let provider = 'injected'; let finish; let fail
  const instance = mount({ blockchain: { getProvider: () => provider, web3: () => ({ fullNode: {} }) }, _protocolCapabilityContextKey: () => provider })
  instance.aiDiagnoseFullNode = () => new Promise((resolve, reject) => { finish = resolve; fail = reject })
  integration.mountTronBoxFullNodeIntegration(instance)
  const refresh = byId('fullNodeWizardRefresh')
  assert.equal(refresh.disabled, false)
  const success = refresh.onclick(); assert.equal(refresh.disabled, true)
  instance._fullNodeWizardState = { status: 'ready', endpoint: 'https://qa.invalid', network: 'nile', health: { ok: true, chainParameterCount: 1 } }
  finish(); await success
  assert.equal(refresh.disabled, false); assert.equal(byId('fullNodeWizardStatus').dataset.status, 'ready')
  assert.match(byId('fullNodeWizardHealth').textContent, /1 chain parameter/)
  const failure = refresh.onclick(); fail(new Error('PRIVATE_PROVIDER_DETAIL')); await failure
  assert.equal(byId('fullNodeWizardStatus').dataset.status, 'error')
  assert.match(byId('fullNodeWizardMessage').textContent, /FullNode diagnostics failed/)
  assert.doesNotMatch(document.body.textContent, /PRIVATE_PROVIDER_DETAIL/)
  const stale = refresh.onclick(); provider = 'vm'; instance._fullNodeWizardState = { status: 'idle' }
  fail(new Error('STALE_PROVIDER_DETAIL')); await stale
  assert.deepEqual(instance._fullNodeWizardState, { status: 'idle' }); assert.equal(refresh.disabled, true)
  assert.match(byId('fullNodeWizardMessage').textContent, /Injected TronWeb/)
})

test('QA250 #65 removes unreachable helper instructions and approval-specific copy only', () => {
  let messages
  load('app/udapp/tronbox-fullnode-locales.js', { '../../../../../libs/remix-ui/i18n/runtime': { registerMessages: data => { messages = data } } })
  for (const locale of ['zh-CN', 'zh-TW']) {
    for (const key of Object.keys(messages[locale])) assert.doesNotMatch(key, /helper|Connection help|Executor ready|No task running/i)
    assert.ok(messages[locale]['Run read-only check'])
    const approvals = require('../../../libs/remix-code-reader/src/locales/approvals/' + locale + '.json')
    for (const key of Object.keys(approvals)) assert.doesNotMatch(key, /local TronBox|connected trusted local helper/)
    assert.equal(approvals['Run {value0}'], undefined)
    assert.equal(approvals['(not applicable)'], undefined)
    assert.ok(approvals['(none)'], 'shared contract approval translation is retained')
  }
})

test('QA250 #65 tool catalog states unconditional public NOT_READY without promising approval', () => {
  // Read the actual catalog initializer through the same source-read boundary
  // as the in-memory mutation runner; native ESM loading bypasses that hook.
  const ts = require('typescript')
  const file = path.resolve(__dirname, '../../../libs/remix-code-reader/src/services/toolsApi.js')
  const ast = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
  const declarations = ast.statements.filter(ts.isVariableStatement).flatMap(statement => [...statement.declarationList.declarations])
  const catalog = declarations.filter(node => node.name.getText(ast) === 'AI_WORKSPACE_TOOLS')
  assert.equal(catalog.length, 1, 'load the production tool catalog, not a schema copy')
  const AI_WORKSPACE_TOOLS = require('node:vm').compileFunction('return (' + catalog[0].initializer.getText(ast) + ')')()
  const tool = AI_WORKSPACE_TOOLS.find(tool => tool.name === 'run_tronbox_task')
  assert.match(tool.description, /always returns NOT_READY/)
  assert.doesNotMatch(tool.description, /if the helper is not connected/)
  assert.match(tool.description, /without execution approval/)
  assert.match(tool.input_schema.properties.approved.description, /public version never executes/)
  assert.deepEqual(tool.input_schema.properties.type.enum, ['compile', 'test', 'deploy'])
  assert.deepEqual(tool.input_schema.required, ['type'])
})
