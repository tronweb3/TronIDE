/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')
const { JSDOM } = require(require.resolve('jsdom', { paths: [path.dirname(require.resolve('nightwatch/package.json'))] }))
const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://qa.invalid' })
for (const name of ['window', 'document', 'Element', 'HTMLElement', 'Node', 'MutationObserver']) global[name] = dom.window[name]
Object.defineProperty(global, 'navigator', { configurable: true, value: dom.window.navigator })
const React = require('react')
const ReactDOM = require('react-dom')
const { act } = require('react-dom/test-utils')
const i18n = require('../../../libs/remix-ui/i18n')
function load (relative, stubs = {}) {
  const filename = path.resolve(__dirname, '../../..', relative)
  const m = new Module(filename, module); m.filename = filename; m.paths = Module._nodeModulePaths(path.dirname(filename))
  const normal = m.require.bind(m); m.require = name => Object.hasOwn(stubs, name) ? stubs[name] : normal(name)
  m._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { fileName: filename, compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true } }).outputText, filename)
  return m.exports
}
const i18nReact = load('libs/remix-ui/i18n/react.tsx')
const { default: Timeline } = load('libs/remix-code-reader/src/components/Chat/AITaskTimeline/index.js', { '../../../../../remix-ui/i18n/react': i18nReact })
// Existing producer harness executes the actual Chat host branch; no copied guard.
const harnessFile = require.resolve('./ai-tool-data-integrity-test.js')
const harness = new Module(harnessFile, module); harness.filename = harnessFile; harness.paths = Module._nodeModulePaths(path.dirname(harnessFile))
const prelude = fs.readFileSync(harnessFile, 'utf8').split('\ntest(')[0].replace('  const end = source.indexOf("    if (name === \'", start + 8)', '  const next = source.indexOf("    if (name === \'", start + 8)\n  const terminal = source.indexOf("\\n    throw new Error", start)\n  const end = Math.min(next < 0 ? source.length : next, terminal < 0 ? source.length : terminal)')
harness._compile(prelude + '\nmodule.exports={producer};', harnessFile)
const { producer } = harness.exports
const { getAITaskNetworkIssue } = require('../../../libs/remix-code-reader/src/services/aiTaskEntries.js')
const actions = {
  en: 'Switch to nile, verify the environment, and run preflight again.',
  'zh-CN': '请切换到 nile，验证环境，然后重新预检。',
  'zh-TW': '請切換到 nile、驗證環境，然後重新預檢。'
}
const cases = [
  ['main', { id: 'main', known: true }, { en: 'This task requires nile, but the verified network is main. Nothing was sent.', 'zh-CN': '此任务需要 nile，但已验证的网络为 main。未发送任何交易。', 'zh-TW': '此任務需要 nile，但已驗證的網路為 main。未傳送任何交易。' }],
  ['stale', { id: 'shasta', known: true, stale: true }, { en: 'This task requires nile, but the verified network is shasta (stale). Nothing was sent.', 'zh-CN': '此任务需要 nile，但已验证的网络为 shasta（已过期）。未发送任何交易。', 'zh-TW': '此任務需要 nile，但已驗證的網路為 shasta（已過期）。未傳送任何交易。' }],
  ['unverified same id', { id: 'nile', known: false }, { en: 'This task requires nile, but the verified network is nile. Nothing was sent.', 'zh-CN': '此任务需要 nile，但已验证的网络为 nile。未发送任何交易。', 'zh-TW': '此任務需要 nile，但已驗證的網路為 nile。未傳送任何交易。' }],
  ['pending same id', { id: 'nile', known: true }, { en: 'This task requires nile, but the verified network is nile. Nothing was sent.', 'zh-CN': '此任务需要 nile，但已验证的网络为 nile。未发送任何交易。', 'zh-TW': '此任務需要 nile，但已驗證的網路為 nile。未傳送任何交易。' }],
  ['unknown', { known: false }, { en: 'This task requires nile, but the verified network is unknown. Nothing was sent.', 'zh-CN': '此任务需要 nile，但已验证的网络为 unknown。未发送任何交易。', 'zh-TW': '此任務需要 nile，但已驗證的網路為 unknown。未傳送任何交易。' }]
]
async function mount (toolName, result) {
  const { AITaskStore } = require('../../../libs/remix-code-reader/src/services/aiTaskStorage.js')
  const values = new Map()
  const driver = { getItem: async key => values.has(key) ? JSON.parse(values.get(key)) : null, setItem: async (key, value) => { values.set(key, JSON.stringify(value)) } }
  const store = new AITaskStore({ driver, now: () => 1 })
  await store.recordEvent({ type: 'task.started', task: { taskId: 'owned', workspace: 'owned', goal: 'owned network task', status: 'failed', createdAt: 1, updatedAt: 1 } })
  await store.recordEvent({ type: 'step.failed', taskId: 'owned', stepId: 'step', toolName, status: 'failed', result })
  await store.flush()
  // Fresh store/driver reads: a JSON clone alone misses the real sanitizer.
  const history = (await new AITaskStore({ driver }).initialize()).tasks
  const serialized = JSON.stringify(history)
  const root = document.createElement('div'); document.body.append(root)
  await act(async () => ReactDOM.render(React.createElement(Timeline, { history }), root))
  return { root, history, serialized, close: async () => { await act(async () => ReactDOM.unmountComponentAtNode(root)); root.remove(); i18n.setLocale('en') } }
}
for (const tool of ['deploy_contract', 'write_contract', 'replay_recording']) {
  for (const [label, network, summaries] of cases) {
    // Replay rejects unknown/stale even earlier than the task-network check.
    if (tool === 'replay_recording' && label !== 'main') continue
    test('QA250 #255 actual ' + tool + ' guard persists English and renders exact timeline ' + label, async () => {
      const environment = { provider: 'injected', walletState: 'connected', network, providerTransition: { pending: label === 'pending same id' } }
      const methods = tool === 'replay_recording' ? { aiGetEnvironment: environment } : { aiPreflightTransaction: { ready: true, environment } }
      const result = await producer(tool, { address: 'synthetic-address', contract_name: 'Probe', method: 'set' }, methods, { _activeAiToolContext: { expectedNetwork: 'nile' }, _confirmToolAction: () => assert.fail('network guard must precede approval/signing') })
      assert.equal(result.ok, false); assert.equal(result.code, 'NOT_READY'); assert.equal(result.retryable, false)
      assert.equal(result.summary, summaries.en); assert.equal(result.userAction, actions.en)
      const h = await mount(tool, result)
      try {
        for (const locale of ['zh-CN', 'zh-TW', 'en']) {
          await act(async () => i18n.setLocale(locale))
          assert.equal(h.root.querySelector('[data-id="aiTaskStepSummary"]').textContent, summaries[locale])
          const action = h.root.querySelector('[data-id="aiTaskStepNextAction"]')
          assert.ok(action, 'owned guard provides a visible next action')
          assert.ok(action.textContent.endsWith(actions[locale]))
          assert.equal(JSON.stringify(h.history), h.serialized, 'locale changes must not rewrite durable/model-facing evidence')
        }
      } finally { await h.close() }
    })
  }
}
test('QA250 #255 same-text foreign result remains literal, even with the same code and tool name', async () => {
  const result = { ok: false, code: 'NOT_READY', retryable: false, summary: cases[0][2].en, userAction: actions.en }
  const h = await mount('deploy_contract', result)
  try {
    for (const locale of ['zh-CN', 'zh-TW']) {
      await act(async () => i18n.setLocale(locale))
      assert.equal(h.root.querySelector('[data-id="aiTaskStepSummary"]').textContent, result.summary)
      assert.equal(h.root.querySelector('[data-id="aiTaskStepNextAction"]'), null)
    }
  } finally { await h.close() }
})
test('QA250 #255 trusted network metadata is not accepted for an unrelated tool or changed summary', async () => {
  const issue = getAITaskNetworkIssue('nile', { network: { id: 'main', known: true } })
  for (const [tool, result] of [['read_file', { ok: false, code: 'NOT_READY', ...issue }], ['deploy_contract', { ok: false, code: 'NOT_READY', ...issue, summary: issue.summary + ' foreign bytes' }]]) {
    const h = await mount(tool, result)
    try { await act(async () => i18n.setLocale('zh-TW')); assert.equal(h.root.querySelector('[data-id="aiTaskStepSummary"]').textContent, result.summary) } finally { await h.close() }
  }
})
test('QA250 #255 valid matching network and unconstrained task still have no blocker', () => {
  assert.equal(getAITaskNetworkIssue('nile', { network: { id: 'nile', known: true } }), null)
  assert.equal(getAITaskNetworkIssue('any', {}), null)
})
test('QA250 #255 real history retains only bounded network evidence, never adjacent arbitrary result data', async () => {
  const issue = getAITaskNetworkIssue('nile', { network: { id: 'main', known: true } })
  const result = { ok: false, code: 'NOT_READY', ...issue, data: { ...issue.data, source: 'synthetic-private-source-not-for-history', providerPayload: { arbitrary: 'not-for-history' } } }
  const h = await mount('deploy_contract', result)
  try {
    assert.deepEqual(h.history[0].steps[0].result.data, { taskNetworkGuard: issue.data.taskNetworkGuard })
    assert.doesNotMatch(h.serialized, /synthetic-private-source|providerPayload|not-for-history/)
  } finally { await h.close() }
  for (const actual of ['source-code-in-network-id', {}, ['nile']]) {
    const bad = { ...result, data: { taskNetworkGuard: { ...issue.data.taskNetworkGuard, actual } } }
    const other = await mount('deploy_contract', bad)
    try { assert.equal(other.history[0].steps[0].result.data, undefined) } finally { await other.close() }
  }
})
