/* Copyright © 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const Module = require('node:module')
const ts = require('typescript')
const native = path.join(__dirname, 'frontend-incremental-fixes-test.js')
const source = fs.readFileSync(native, 'utf8')
const harness = new Module(native, module)
harness.filename = native
harness.paths = Module._nodeModulePaths(path.dirname(native))
harness._compile(source.slice(0, source.indexOf('\ntest(')).replace('jsx: ts.JsxEmit.React }', 'jsx: ts.JsxEmit.React, esModuleInterop: true }') + '\nmodule.exports = { loadSource, TabProxy };', native)
const { loadSource, TabProxy } = harness.exports
const rootPath = path.resolve(__dirname, '../../..')
test('shared authored labels do not change when lazy catalogs register in a different order', () => {
  const { createI18n } = require('../../../libs/remix-ui/i18n/runtime')
  const directories = [
    'libs/remix-ui/i18n/locales',
    'libs/remix-code-reader/src/locales',
    'libs/remix-code-reader/src/locales/approvals',
    'libs/remix-code-reader/src/components/Chat/AITaskTimeline/locales',
    'apps/remix-ide/src/app/ui/release-notes/locales'
  ]
  for (const locale of ['zh-CN', 'zh-TW']) {
    const catalogs = directories.map(dir => JSON.parse(fs.readFileSync(path.join(rootPath, dir, locale + '.json'), 'utf8')))
    const messages = new Set(catalogs.flatMap(catalog => Object.keys(catalog)))
    const forward = createI18n(); const reverse = createI18n()
    forward.setLocale(locale); reverse.setLocale(locale)
    for (const catalog of catalogs) forward.registerMessages({ [locale]: catalog })
    for (const catalog of catalogs.slice().reverse()) reverse.registerMessages({ [locale]: catalog })
    for (const message of messages) assert.equal(forward.t(message), reverse.t(message), `${locale}: ${message}`)
  }
})
const load = (relative, stubs) => loadSource(path.join(rootPath, relative), stubs)
Object.defineProperty(global, 'navigator', { configurable: true, writable: true, value: window.navigator })
const React = require('react')
const ReactDOM = require('react-dom')
const { act } = require('react-dom/test-utils')
const i18n = require('../../../libs/remix-ui/i18n')
const messages = require('../../../libs/remix-ui/i18n/messages')
const { html, i18nText, bindAttribute } = require('../../../libs/remix-ui/i18n/dom')
const i18nReact = load('libs/remix-ui/i18n/react.tsx')
require('../../../libs/remix-code-reader/src/locales/register.cjs')
const chatSource = fs.readFileSync(path.join(rootPath, 'libs/remix-code-reader/src/components/Chat/index.js'), 'utf8')
const chatAst = ts.createSourceFile('chat.jsx', chatSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.JSX)
const chatMethods = new Map()
let workspaceOptions; let deployOptions; let dappOptions
function visit (node) {
  if (ts.isPropertyDeclaration(node)) chatMethods.set(node.name.getText(chatAst), node.getText(chatAst))
  if (ts.isCallExpression(node) && node.expression.getText(chatAst) === 'this._confirmToolAction' && node.arguments[0].getText(chatAst).includes('AI wants to create workspace')) workspaceOptions = node.arguments[0].getText(chatAst)
  if (ts.isCallExpression(node) && node.expression.getText(chatAst) === 'this._confirmToolAction' && node.arguments[0].getText(chatAst).includes('AI wants to DEPLOY')) deployOptions = node.arguments[0].getText(chatAst)
  if (ts.isCallExpression(node) && node.expression.getText(chatAst) === 'this._confirmToolAction' && node.arguments[0].getText(chatAst).includes('AI wants to generate a TRON DApp project')) dappOptions = node.arguments[0].getText(chatAst)
  ts.forEachChild(node, visit)
}
visit(chatAst)
test('DApp approval discloses its preview lifetime in every supported locale', async () => {
  await approvalFixture({})._loadApprovalDialog()
  const options = vm.runInNewContext('(' + dappOptions + ')', {
    ...i18n, ...messages,
    manifest: { contract: { name: 'QA', address: 'T_QA', network: 'nile' } },
    input: {}, dir: 'qa-dapp', targetFiles: [['index.html', 'fixture']],
    existing: 0, filePlan: 'index.html'
  })
  for (const [locale, expected] of [['en', 'This preview expires after 2 minutes.'], ['zh-CN', '此预览在 2 分钟后过期。'], ['zh-TW', '此預覽在 2 分鐘後到期。']]) {
    i18n.setLocale(locale)
    assert.ok(i18n.t(options.body).includes(expected), locale)
  }
  i18n.setLocale('en')
})
function approvalFixture (Modal, methods = ['_confirmToolAction', '_confirmMainnetChainWrite']) {
  const code = ts.transpileModule('class Fixture { ' + methods.map(name => chatMethods.get(name)).join('\n') + ' }; module.exports = Fixture;', { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React } }).outputText
  const context = { module: { exports: {} }, ...i18n, ...messages, ...i18nReact, React, Modal, setTimeout, AI_TASK_STATUS: { WAITING_FOR_USER: 'waiting', RUNNING: 'running' } }
  vm.runInNewContext(code, context)
  const fixture = new context.module.exports()
  fixture._toolConfirmOpen = false
  fixture._loadApprovalDialog = async () => load('libs/remix-code-reader/src/components/Chat/approval-dialog.js', { 'antd/lib/modal': Modal, '../../../../remix-ui/i18n/react': i18nReact })
  return fixture
}

test('AI approval translates the actual workspace caller and updates the same modal without approving or restarting timers', async () => {
  const root = document.createElement('div'); document.body.appendChild(root)
  let modal; let opens = 0; let pauses = 0; let resumes = 0
  const events = []
  const controller = new AbortController()
  const fixture = approvalFixture({
    confirm: options => {
      opens++; modal = options
      ReactDOM.render(React.createElement('div', null, options.title, options.content, options.okText, options.cancelText), root)
      return { destroy: () => ReactDOM.unmountComponentAtNode(root) }
    }
  })
  fixture._recordAiTaskEvent = event => events.push(event)
  fixture._activeAiToolContext = { taskId: 'task', stepId: 'step', signal: controller.signal, policy: { riskLevel: 'R3', sideEffect: 'write' }, writeContext: { workspace: 'Settings <img> {value0}', branch: 'main' }, pauseForApproval: () => { pauses++; return () => { resumes++ } } }
  const options = vm.runInNewContext('(' + workspaceOptions + ')', { uiMessage: i18n.uiMessage, wsName: 'Settings <img> {value0}', template: '', input: { empty: true } })
  let pending
  await act(async () => { i18n.setLocale('zh-CN'); pending = fixture._confirmToolAction({ ...options, approvalDigest: 'a'.repeat(64) }) })
  const body = root.querySelector('[data-id="ai-tool-approval-body"]')
  assert.match(root.textContent, /创建工作区/)
  assert.match(body.textContent, /空工作区（无文件）/)
  assert.match(body.textContent, /Settings <img> \{value0\}/)
  assert.equal(root.querySelector('img'), null)
  await act(async () => i18n.setLocale('zh-TW'))
  assert.equal(root.querySelector('[data-id="ai-tool-approval-body"]'), body)
  assert.match(root.textContent, /建立工作區/)
  assert.match(body.textContent, /空工作區（無檔案）/)
  assert.equal(body.dataset.approvalSha256, 'a'.repeat(64))
  assert.deepEqual([opens, pauses, resumes, events.length], [1, 1, 0, 1])
  await act(async () => { modal.onCancel(); modal.onOk() })
  assert.equal(await pending, false)
  assert.equal(resumes, 1)
  assert.equal(events.filter(event => event.type === 'step.approval').length, 1)
  assert.equal(fixture._toolApprovalRejected, true)
  await act(async () => ReactDOM.unmountComponentAtNode(root)); root.remove()
})

test('mainnet approval retains amount, batch and no-undo warnings in both Chinese locales', async () => {
  let modal
  const fixture = approvalFixture({ confirm: options => { modal = options; return { destroy () {} } } })
  const pending = fixture._confirmMainnetChainWrite({ preflight: { environment: { network: { id: 'main' } }, from: 'T_RAW_ADDRESS', valueSun: '1234567', feeLimitSun: '100000000' }, action: i18n.uiMessage('deploy {value0}', { value0: 'Settings' }), batchCount: 2 })
  await new Promise(resolve => setImmediate(resolve))
  const root = document.createElement('div'); document.body.appendChild(root)
  for (const locale of ['zh-CN', 'zh-TW']) {
    await act(async () => { i18n.setLocale(locale); ReactDOM.render(modal.content, root) })
    assert.match(root.textContent, /1234567 SUN/)
    assert.match(root.textContent, /100000000 SUN/)
    assert.match(root.textContent, /T_RAW_ADDRESS/)
    assert.match(root.textContent, locale === 'zh-CN' ? /批次数量：2 笔交易/ : /批次數量：2 筆交易/)
    assert.match(root.textContent, locale === 'zh-CN' ? /无法撤销/ : /無法復原/)
  }
  modal.onCancel(); assert.equal(await pending, false)
  await act(async () => ReactDOM.unmountComponentAtNode(root)); root.remove()
  const money = (await fixture._loadApprovalDialog()).formatAIMoneyLines({ value: '1234567', token_id: '1000001', token_value: '3' })
  assert.equal(messages.englishMessage(money), '\nValue: 1234567 SUN (1.234567 TRX)\nTRC10 token 1000001: amount 3')
})

test('Ollama wizard and discovery errors translate known copy, not model IDs or upstream lookalikes', async () => {
  const local = load('libs/remix-code-reader/src/services/ai-local-provider.js')
  const discovery = load('libs/remix-code-reader/src/services/aiModelDiscovery.js')
  let error
  try { await discovery.fetchAIProviderModels({ aiModelVendor: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', endpointType: 'openai' }, { fetchImpl: async () => { throw new Error('opaque CORS') } }) } catch (caught) { error = caught }
  assert.ok(error)
  const owned = discovery.modelDiscoveryDisplayMessage(error)
  assert.ok(owned)
  const original = error.message
  const root = document.createElement('div')
  const ready = local.localAIWizardDisplayMessage({ status: 'ready', selectedModel: 'Settings' })
  root.appendChild(i18nText(ready))
  for (const locale of ['zh-CN', 'zh-TW']) {
    i18n.setLocale(locale)
    assert.match(root.textContent, /Settings/)
    assert.doesNotMatch(root.textContent, /Local model/)
    assert.notEqual(i18n.t(owned), original)
    assert.equal(error.message, original)
    const unknown = new Error('Settings')
    assert.equal(discovery.modelDiscoveryDisplayMessage(unknown), undefined)
    assert.equal(i18n.t(local.localAIErrorDisplayMessage(unknown)), 'Settings')
  }
  assert.equal(local.localAIWizardMessage({ status: 'ready', selectedModel: 'Settings' }), 'Local model Settings is ready for the capabilities that passed their checks.')
})

test('Git URL validation preserves its descriptor through the actual Add remote handler', async () => {
  const git = load('apps/remix-ide/src/app/tabs/git-review-ui.js', { '../ui/modaldialog': () => {}, '../../lib/github-auth': {} })
  const el = html`<div><input data-id="gitAddRemoteUrl" value="https://example.invalid/repo" /></div>`
  let status
  await git.doAddRemote.call({ el, setStatus: value => { status = value } }, {})
  assert.ok(i18n.isUiMessage(status))
  const rendered = i18nText(status)
  for (const locale of ['zh-CN', 'zh-TW']) {
    i18n.setLocale(locale)
    assert.match(rendered.textContent, /GitHub/)
    assert.notEqual(rendered.textContent, messages.englishMessage(status))
  }
})

test('snapshot failures and transaction resource labels switch locale without changing raw details', async () => {
  let failure
  const snapshots = load('apps/remix-ide/src/app/udapp/execution-tools-ui.js', { '../tabs/styles/run-tab-styles': {}, '../ui/tooltip': message => { failure = message } })
  const view = { blockchain: { getProvider: () => 'vm' }, aiListVMSnapshots: async () => ({ ok: true, snapshots: [] }), aiSaveVMSnapshot: async () => { throw new Error('Settings {error} <img>') }, _createCollapsibleModule: ({ content }) => content }
  snapshots.renderVMSnapshots.call(view)
  await Promise.resolve()
  await view.vmSnapshotCard.querySelector('[data-id="vmSnapshotCreate"]').onclick()
  assert.ok(i18n.isUiMessage(failure))
  const toast = i18nText(failure)
  const { renderHistoryRow } = load('apps/remix-ide/src/app/udapp/transaction-history-view.js', { '@remix-project/remix-lib': { util: { addressToBase58: value => value } }, '../ui/copy-to-clipboard': () => document.createTextNode('') })
  const row = renderHistoryRow({ id: 'raw', contractName: 'Settings', arguments: '["Settings"]', provider: 'injected', resourceUsage: { netUsage: 0 } }, {}, () => {})
  for (const locale of ['zh-CN', 'zh-TW']) {
    i18n.setLocale(locale)
    assert.match(toast.textContent, locale === 'zh-CN' ? /快照保存失败/ : /快照儲存失敗/)
    assert.match(toast.textContent, /Settings \{error\} <img>/)
    assert.match(row.textContent, locale === 'zh-CN' ? /参数/ : /參數/)
    assert.match(row.textContent, locale === 'zh-CN' ? /带宽/ : /頻寬/)
    assert.match(row.textContent, /\["Settings"\]/)
  }
})

test('dynamic legacy ARIA bindings survive morphs, and removed bindings never translate user data', () => {
  const render = task => {
    const node = html`<button>${task}</button>`
    bindAttribute(node, 'aria-label', i18n.uiMessage('Start AI task: {task}', { task }))
    return node
  }
  i18n.setLocale('zh-CN')
  let node = render('opaque old')
  node = html.update(node, render('Settings <img>'))
  i18n.setLocale('zh-TW')
  assert.equal(node.getAttribute('aria-label'), '啟動 AI 任務：Settings <img>')
  node = html.update(node, html`<button aria-label="Settings">Settings</button>`)
  i18n.setLocale('zh-CN')
  assert.equal(node.getAttribute('aria-label'), 'Settings')
})

test('builtin editor tabs translate in place while filenames and external plugin labels remain opaque', () => {
  i18n.setLocale('en')
  const tabs = Object.create(TabProxy.prototype)
  tabs.appManager = { profiles: { home: { name: 'home', displayName: 'Home' }, external: { displayName: 'Settings' } } }
  const filetabs = html`<div><div class="header"><remix-tab class="nav-link" id="home"><div title="Home"><span class="title">Home</span><span class="close"></span></div></remix-tab><remix-tab class="nav-link" id="qa/Settings.sol"><div title="qa/Settings.sol"><span class="title">Settings.sol</span><span class="close"></span></div></remix-tab><remix-tab class="nav-link" id="external"><div title="Settings"><span class="title">Settings</span><span class="close"></span></div></remix-tab></div></div>`
  tabs._view = { filetabs }
  tabs.keepActiveTabVisible = () => {}
  tabs.updateTabCountLabel = () => {}
  // This is the actual alignment path invoked after a tab is created/reused.
  tabs.applyTabAlignmentStyles()
  const home = filetabs.querySelector('#home .title')
  const boundTitle = home.firstChild
  tabs.applyTabAlignmentStyles()
  assert.equal(home.firstChild, boundTitle, 'alignment does not recreate the subscribed title')
  i18n.setLocale('zh-CN'); assert.equal(home.textContent, '首页')
  i18n.setLocale('zh-TW'); assert.equal(home.textContent, '首頁')
  assert.equal(home.firstChild, boundTitle, 'language switching preserves the bound title node')
  assert.equal(filetabs.querySelector('[id="qa/Settings.sol"] .title').textContent, 'Settings.sol')
  assert.equal(filetabs.querySelector('#external .title').textContent, 'Settings')
  assert.equal(filetabs.querySelector('#home .close').getAttribute('aria-label'), '關閉 首頁')
  home.closest('remix-tab').id = 'user-file'
  home.textContent = 'Home'
  tabs.applyTabAlignmentStyles()
  i18n.setLocale('zh-CN')
  assert.equal(home.textContent, 'Home', 'a reused title cannot translate user data')
  assert.equal(home.parentNode.getAttribute('title'), 'Home')
})

test('preflight display localizes owned labels while the API summary and all transaction values stay English/stable', () => {
  const { formatAIPreflightMessage } = load('apps/remix-ide/src/app/udapp/ai-preflight-copy.js')
  const apiSource = fs.readFileSync(path.join(rootPath, 'apps/remix-ide/src/app/udapp/ai-transaction-intelligence.js'), 'utf8')
  const ast = ts.createSourceFile('api.js', apiSource, ts.ScriptTarget.Latest, true)
  const declaration = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'formatAIPreflightSummary')
  const apiContext = {}
  vm.runInNewContext(declaration.getText(ast).replace(/^export /, ''), apiContext)
  const { formatAIPreflightSummary } = apiContext
  const report = { environment: { provider: 'injected', network: { name: 'TRON Nile' } }, from: 'T_RAW', valueSun: '5', balanceTrx: 2, feeLimitSun: '1234567', resourceEstimate: { status: 'available', energyRequired: 100, estimatedTotalCostSun: '42' }, issues: [{ message: 'Settings RPC_ERROR' }] }
  const english = formatAIPreflightSummary(report)
  const original = JSON.stringify(report)
  const message = formatAIPreflightMessage(report)
  assert.equal(messages.englishMessage(message), english)
  for (const locale of ['zh-CN', 'zh-TW']) {
    i18n.setLocale(locale)
    assert.match(i18n.t(message), /T_RAW/)
    assert.match(i18n.t(message), /1\.234567 TRX/)
    assert.match(i18n.t(message), /Settings RPC_ERROR/)
    assert.notEqual(i18n.t(message), english)
    assert.equal(formatAIPreflightSummary(report), english)
    assert.equal(JSON.stringify(report), original)
  }
})

test('QA214 energy-only preflight explicitly excludes bandwidth in both API and localized approval', async () => {
  const { formatAIPreflightMessage } = load('apps/remix-ide/src/app/udapp/ai-preflight-copy.js')
  const { formatAIPreflightSummary } = await import('../src/app/udapp/ai-transaction-intelligence.js')
  for (const total of [null, '0', '1040']) {
    const report = { resourceEstimate: { status: 'available', energyRequired: '100', estimatedEnergyCostSun: '0', estimatedTotalCostSun: total } }
    const english = formatAIPreflightSummary(report)
    const message = formatAIPreflightMessage(report)
    assert.equal(messages.englishMessage(message), english)
    assert.equal(english.includes('Only energy cost is estimated.'), total === null)
    for (const [locale, marker] of [['zh-CN', '未包含带宽费用'], ['zh-TW', '未包含頻寬費用']]) {
      i18n.setLocale(locale)
      assert.equal(i18n.t(message).includes(marker), total === null)
    }
  }
})

test('localized undo approvals do not leak descriptors into the English tool result', async () => {
  const fixture = approvalFixture({}, ['_executeAiTool'])
  const files = new Map([['Settings.sol', 'raw source']])
  let approvals = 0
  fixture.props = {
    plugin: {
      call: async (plugin, method, path) => {
        assert.equal(plugin, 'fileManager')
        if (method === 'exists') return files.has(path)
        if (method === 'readFile') return files.get(path)
        if (method === 'remove') return files.delete(path)
        throw new Error('Unexpected method ' + method)
      }
    }
  }
  fixture._wsName = async () => 'test'
  fixture._fileMutationScopeError = fixture._workspaceScopeError = async () => null
  fixture._aiUndoStack = [{ op: 'created', workspace: 'test', path: 'Settings.sol', newContent: 'raw source', mutationContext: {} }]
  fixture._confirmToolAction = async ({ body }) => {
    approvals++
    i18n.setLocale('zh-TW')
    assert.equal(i18n.t(body), '此操作將刪除新建立的 Settings.sol。')
    return true
  }
  const result = await fixture._executeAiTool('undo_last_change')
  assert.equal(result, 'Undone — delete Settings.sol (it was newly created).')
  assert.equal(approvals, 1)
  assert.equal(files.size, 0)
})

test('all literal AI approval descriptors have both Chinese catalogs, including full warning bodies', () => {
  const keys = new Set()
  function visit (node) {
    if (ts.isCallExpression(node) && node.expression.getText(chatAst) === 'uiMessage' && ts.isStringLiteral(node.arguments[0])) keys.add(node.arguments[0].text)
    ts.forEachChild(node, visit)
  }
  visit(chatAst)
  for (const locale of ['zh-CN', 'zh-TW']) {
    const catalog = { ...require('../../../libs/remix-ui/i18n/locales/' + locale + '.json'), ...require('../../../libs/remix-code-reader/src/locales/' + locale + '.json'), ...require('../../../libs/remix-code-reader/src/locales/approvals/' + locale + '.json') }
    for (const key of keys) {
      if (!/[a-z]/.test(key.replace(/\{\w+\}/g, ''))) continue
      assert.ok(Object.hasOwn(catalog, key), locale + ': ' + key)
    }
  }
})

test('approval load failure or cancellation never opens a modal or approves a write', async () => {
  for (const cancelled of [false, true]) {
    let resumeCount = 0; let opened = 0; let completeLoad
    const controller = new AbortController()
    const fixture = approvalFixture({ confirm: () => { opened++; return { destroy () {} } } })
    fixture._activeAiToolContext = { signal: controller.signal, pauseForApproval: () => approved => { assert.equal(approved, false); resumeCount++ } }
    fixture._loadApprovalDialog = () => new Promise((resolve, reject) => { completeLoad = () => cancelled ? resolve({ openAIApproval: () => { opened++ } }) : reject(new Error('synthetic chunk unavailable')) })
    const pending = fixture._confirmToolAction({ title: i18n.uiMessage('Create workspace'), body: 'opaque' })
    if (cancelled) {
      controller.abort()
      assert.equal(await pending, false, 'cancellation settles before the network response')
      completeLoad()
      await new Promise(resolve => setImmediate(resolve))
    } else {
      completeLoad()
      await assert.rejects(pending, /synthetic chunk unavailable/)
    }
    assert.equal(opened, 0)
    assert.equal(resumeCount, 1)
    assert.equal(fixture._toolConfirmOpen, false)
  }
})

test('the actual deploy approval includes localized preflight evidence and preserves raw constructor arguments', async () => {
  let modal
  const fixture = approvalFixture({ confirm: options => { modal = options; return { destroy () {} } } })
  const preflight = { environment: { provider: 'vm', network: { name: 'Settings' } }, from: 'T_RAW', valueSun: '1234567', feeLimitSun: '100000000', resourceEstimate: { status: 'available', energyRequired: 123 } }
  const original = JSON.stringify(preflight)
  const readOptions = vm.runInNewContext('(function () { return (' + deployOptions + ') })', { uiMessage: i18n.uiMessage, preflight, contractName: 'Settings', args: ['<raw & Settings>'], input: { value: '1234567' } })
  const pending = fixture._confirmToolAction(readOptions.call(fixture))
  await new Promise(resolve => setImmediate(resolve))
  const root = document.createElement('div'); document.body.appendChild(root)
  for (const locale of ['zh-CN', 'zh-TW']) {
    await act(async () => { i18n.setLocale(locale); ReactDOM.render(modal.content, root) })
    assert.match(root.textContent, /T_RAW/)
    assert.match(root.textContent, /1234567 SUN/)
    assert.match(root.textContent, /1\.234567 TRX/)
    assert.match(root.textContent, /\["<raw & Settings>"\]/)
    assert.match(root.textContent, /(?:估算|估計)/)
    assert.doesNotMatch(root.textContent, /Environment:|Constructor args:/)
    assert.equal(root.querySelector('raw'), null)
  }
  assert.equal(JSON.stringify(preflight), original)
  modal.onCancel(); assert.equal(await pending, false)
  await act(async () => ReactDOM.unmountComponentAtNode(root)); root.remove()
})

test('workspace template descriptions follow the active interface locale', () => {
  require('../../../libs/remix-ui/workspace/src/lib/template-locales.cjs')
  const { TRON_TEMPLATES } = load('libs/remix-lib/src/workspace/tronTemplates.ts')
  try {
    for (const locale of ['zh-CN', 'zh-TW']) {
      i18n.setLocale(locale)
      for (const template of TRON_TEMPLATES) assert.notEqual(i18n.t(template.description), template.description, `${locale}: ${template.id}`)
    }
  } finally { i18n.setLocale('en') }
})

test('QA213 copy tooltip attributes update together without translating copied contract data', () => {
  let copied
  const copy = load('apps/remix-ide/src/app/ui/copy-to-clipboard.js', { 'copy-to-clipboard': value => { copied = value; return true }, './tooltip': () => {}, '../tabs/styles/run-tab-styles': {} })
  i18n.setLocale('zh-CN')
  const icon = copy(() => 'Settings <contract>', 'Copy contract address')
  assert.equal(icon.getAttribute('data-title'), '复制合约地址')
  i18n.setLocale('zh-TW')
  assert.equal(icon.getAttribute('data-title'), icon.title)
  assert.match(icon.title, /複製/)
  icon.click()
  assert.equal(copied, 'Settings <contract>')
  i18n.setLocale('en')
})

test('QA213 explicit state-dependent tooltip binding supersedes a stale static marker', () => {
  i18n.setLocale('zh-CN')
  const button = html`<button data-i18n-title="Add a trc10 token"></button>`
  bindAttribute(button, 'title', 'Do not support adding a trc10 token')
  assert.equal(button.title, '不支持添加 TRC10 代币')
  i18n.setLocale('zh-TW')
  assert.equal(button.title, '不支援新增 TRC10 代幣')
  i18n.setLocale('en')
  assert.equal(button.title, 'Do not support adding a trc10 token')
})

test('QA213 workspace deletion warning keeps literal workspace names while language changes', () => {
  const warning = html`<div>${i18nText(i18n.uiMessage('Delete "{name}"? This cannot be undone.', { name: 'Settings {name} <b>test</b>' }))}</div>`
  i18n.setLocale('zh-CN')
  assert.match(warning.textContent, /无法撤销/)
  assert.ok(warning.textContent.includes('Settings {name} <b>test</b>'))
  assert.equal(warning.querySelector('b'), null)
  i18n.setLocale('zh-TW')
  assert.match(warning.textContent, /無法復原/)
  i18n.setLocale('en')
})

test('QA213 original search, debugger, wallet and plugin diagnostics have both Chinese translations', () => {
  const keys = ['Still searching…', 'Workspace changed. Search again.', 'Search paused until the regular expression is valid.', 'Search stopped.', 'Step debugging is unavailable for the current provider.', 'no locals', 'storage not ready', 'invalid step index', 'Cannot save files while Review mode is enabled.', 'TronLink is already connected.', 'TronLink connected.', 'Cannot copy empty content!', 'All Permissions have been reset', 'Connect to localhost', 'Accept', 'Decline', 'Rename Current Workspace', 'Delete workspace?', 'New default workspace has been created.', 'Create Default Workspace', 'Rename Workspace', 'Delete Workspace']
  for (const locale of ['zh-CN', 'zh-TW']) {
    i18n.setLocale(locale)
    for (const key of keys) assert.notEqual(i18n.t(key), key, `${locale}: ${key}`)
  }
  i18n.setLocale('en')
})

test('QA213 runtime rejects conflicting late catalogs without changing existing UI copy', () => {
  const { createI18n } = require('../../../libs/remix-ui/i18n/runtime')
  const instance = createI18n({}, { 'zh-CN': { Save: '保存' } })
  instance.setLocale('zh-CN')
  instance.registerMessages({ 'zh-CN': { Save: '错误覆盖', Retry: '重试' } })
  assert.equal(instance.t('Save'), '保存')
  instance.registerMessages({ 'zh-CN': { Retry: '错误覆盖' } })
  assert.equal(instance.t('Retry'), '重试')
})

test('QA213 readiness diagnostics preserve network data and translate after JSON transport', () => {
  const entries = load('libs/remix-code-reader/src/services/aiTaskEntries.js')
  const issue = entries.getAITaskEntryReadinessIssue('home-nile-deploy', { hasModel: true, hasKey: true, workspaceActionsEnabled: true, aiModelVendor: 'Anthropic', toolProtocolSupported: true, writeToolsAvailable: true }, { tronLinkDetected: true, networkKnown: true, network: 'Settings' })
  assert.equal(issue.code, 'WRONG_NETWORK')
  const transported = JSON.parse(JSON.stringify(issue))
  const rendered = i18nText(i18n.uiMessage(transported.summaryKey, transported.summaryValues))
  i18n.setLocale('zh-CN')
  assert.equal(rendered.textContent, '此任务需要 Nile，但当前选择了 Settings。')
  i18n.setLocale('zh-TW')
  assert.equal(rendered.textContent, '此任務需要 Nile，但目前選擇了 Settings。')
  assert.equal(issue.summary, 'This task requires Nile, but Settings is selected.')
  i18n.setLocale('en')
})

test('QA213 function action titles translate in place without changing ABI names or action identities', () => {
  const Manager = load('apps/remix-ide/src/app/ui/multiParamManager.js', {
    '../../universal-dapp-styles': {},
    './copy-to-clipboard': () => document.createElement('span'),
    './modal-dialog-custom': {},
    '@remix-project/remix-lib': { execution: { txFormat: {}, txIntegerUtils: {} } }
  })
  const name = 'Settings <b>literal</b> {name}'
  for (const [mutability, suffix] of [['view', 'call'], ['payable', 'transact (payable)'], ['nonpayable', 'transact (not payable)']]) {
    const manager = new Manager(mutability === 'view', { name, stateMutability: mutability, inputs: [{ name: 'value', type: 'string' }] }, () => {}, '', name)
    const element = manager.render()
    const buttons = [...element.querySelectorAll('button')].filter(button => button.dataset.id === `${name} - ${suffix}`)
    assert.equal(buttons.length, 2)
    manager.basicInputField.value = 'Settings literal input'
    for (const locale of ['zh-CN', 'zh-TW', 'en']) {
      i18n.setLocale(locale)
      for (const button of buttons) {
        assert.equal(button.title, i18n.t(i18n.uiMessage(`{name} - ${suffix}`, { name })))
        assert.equal(button.dataset.id, `${name} - ${suffix}`)
      }
      assert.equal(manager.basicInputField.value, 'Settings literal input')
      assert.equal(element.querySelector('b'), null)
    }
  }
  i18n.setLocale('en')
})

test('QA213 standalone release navigation has both Chinese translations without the main catalog', () => {
  const { createI18n } = require('../../../libs/remix-ui/i18n/runtime')
  for (const [locale, expected] of [['zh-CN', '版本说明导航'], ['zh-TW', '版本說明導航']]) {
    const runtime = createI18n()
    runtime.registerMessages({ [locale]: require('../src/app/ui/release-notes/locales/' + locale + '.json') })
    runtime.setLocale(locale)
    assert.equal(runtime.t('Release Notes navigation'), expected)
  }
})

test('QA213 authored proxy alerts all have Chinese translations, including uncommon recovery branches', () => {
  const file = path.join(rootPath, 'apps/remix-ide/src/app/tabs/runTab/contractDropdown.js')
  const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
  const keys = []
  function visit (node) {
    if (ts.isCallExpression(node) && node.expression.getText(source) === 'modalDialogCustom.alert') {
      for (const arg of node.arguments) if (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) keys.push(arg.text)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  assert.ok(keys.length >= 17)
  for (const locale of ['zh-CN', 'zh-TW']) {
    i18n.setLocale(locale)
    for (const key of keys) assert.notEqual(i18n.t(key), key, `${locale}: ${key}`)
  }
  i18n.setLocale('en')
})

test('QA213 persisted nested authored notifications retranslate without translating paths, logins or lookalike objects', () => {
  const { notificationFields, notificationMessage } = require('../src/lib/home-notification')
  const notification = notificationFields('Layout', i18n.uiMessage('{panel} toggled.', { panel: i18n.uiMessage('Terminal') }))
  const restored = JSON.parse(JSON.stringify(notification))
  assert.equal(restored.message, 'Terminal toggled.')
  for (const [locale, expected] of [['zh-CN', '已切换终端。'], ['zh-TW', '已切換終端。'], ['en', 'Terminal toggled.']]) {
    i18n.setLocale(locale)
    assert.equal(i18n.t(notificationMessage(restored)), expected)
    const opaque = JSON.parse(JSON.stringify(notificationFields('GitHub file imported', 'Settings')))
    assert.equal(i18n.t(notificationMessage(opaque)), 'Settings')
    const path = JSON.parse(JSON.stringify(notificationFields('Test', i18n.uiMessage('Imported file {path} failed the durable read-back check.', { path: 'Settings <img> {panel}' }))))
    assert.ok(i18n.t(notificationMessage(path)).includes('Settings <img> {panel}'))
  }
  const lookalike = { message: 'Settings', values: {} }
  const opaque = notificationFields('Test', i18n.uiMessage('{value}', { value: lookalike }))
  assert.equal(opaque.messageDescriptors, undefined)
  assert.equal(i18n.t(notificationMessage(JSON.parse(JSON.stringify(opaque)))), '[object Object]')
  assert.doesNotThrow(() => notificationMessage({ messageKey: '{x}', messageValues: { x: 'literal' }, messageDescriptors: { x: null } }))
  i18n.setLocale('en')
})

test('QA213 all current Home notification titles and literal authored bodies have both Chinese catalogs', () => {
  const file = path.join(rootPath, 'apps/remix-ide/src/app/ui/landing-page/landing-page.js')
  const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
  const keys = []; let count = 0
  function visit (node) {
    if (ts.isCallExpression(node) && node.expression.getText(source) === 'addNotification') {
      count++
      for (const arg of [...node.arguments].slice(0, 2)) {
        if (ts.isStringLiteral(arg)) keys.push(arg.text)
        if (ts.isCallExpression(arg) && arg.expression.getText(source) === 'uiMessage' && ts.isStringLiteral(arg.arguments[0])) keys.push(arg.arguments[0].text)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  assert.ok(count >= 28, 'original 28 notifications remain in the scan; new callers are also checked')
  for (const locale of ['zh-CN', 'zh-TW']) {
    i18n.setLocale(locale)
    for (const key of keys) assert.notEqual(i18n.t(key), key, `${locale}: ${key}`)
  }
  i18n.setLocale('en')
})

test('QA213 persisted message roundtrip preserves nested localization at depths 0, 1, 7, 8 and 9', () => {
  const { notificationFields, notificationMessage } = require('../src/lib/home-notification')
  for (const depth of [0, 1, 7, 8, 9]) {
    let message = i18n.uiMessage('Terminal')
    for (let i = 0; i < depth; i++) message = i18n.uiMessage('{panel} toggled.', { panel: message })
    const restored = JSON.parse(JSON.stringify(notificationFields('Layout', message)))
    for (const [locale, prefix, leaf, suffix] of [['en', '', 'Terminal', ' toggled.'], ['zh-CN', '已切换', '终端', '。'], ['zh-TW', '已切換', '終端', '。']]) {
      i18n.setLocale(locale)
      assert.equal(i18n.t(notificationMessage(restored)), prefix.repeat(depth) + leaf + suffix.repeat(depth), `${locale} depth ${depth}`)
    }
  }
  i18n.setLocale('en')
})

for (const kind of ['invalid-json', 'no-files', 'import-error', 'opaque-error']) {
  test('QA213 real Gist error caller retains localized descriptors and redacts literal values: ' + kind, { timeout: 3000 }, async () => {
    const Handler = load('apps/remix-ide/src/lib/gist-handler.js', {
      '../app/ui/modal-dialog-custom': {},
      './github-auth': { getSession: () => '' },
      './github-bff': {},
      '@remix-project/remix-lib': { workspace: { githubGistSecurity: { redactGitHubSecrets: value => String(value).replace(/ghp_[A-Za-z0-9_]{20,}/g, '[github-token-redacted]') } } }
    })
    const previous = window.fetch
    const marker = 'ghp_' + 's'.repeat(36) // synthetic, never usable
    window.fetch = async () => {
      if (kind === 'opaque-error') throw new Error('Settings ' + marker)
      return kind === 'invalid-json' ? new Response('not json', { status: 200 }) : Response.json(kind === 'no-files' ? {} : { files: { 'Settings.sol': { content: 'control', truncated: false } } })
    }
    let resolve
    const dialog = new Promise(done => { resolve = done })
    const handler = new Handler({ alert: (title, message) => resolve({ title, message }) })
    try {
      handler.loadFromGist({ gist: 'd'.repeat(32) }, {
        captureWorkspaceMutationContext: () => ({ workspace: 'Settings', generation: 1 }),
        setBatchFiles: (_files, _provider, _override, callback) => callback(messages.uiError('Imported file {path} failed the durable read-back check.', { path: 'Settings ' + marker + '.sol' }), true)
      })
      const { title, message } = await dialog
      assert.equal(title, 'Gist load error')
      const node = i18nText(message)
      for (const [locale, prefix] of [['zh-CN', kind === 'invalid-json' ? 'Gist 响应不是 JSON' : kind === 'no-files' ? 'Gist 响应不包含文件' : kind === 'import-error' ? '导入文件' : 'Settings'], ['zh-TW', kind === 'invalid-json' ? 'Gist 回應不是 JSON' : kind === 'no-files' ? 'Gist 回應不包含檔案' : kind === 'import-error' ? '匯入檔案' : 'Settings']]) {
        i18n.setLocale(locale)
        assert.ok(node.textContent.includes(prefix), `${locale}/${kind}: ${node.textContent}`)
        assert.equal(node.textContent.includes(marker), false)
        if (['import-error', 'opaque-error'].includes(kind)) {
          assert.ok(node.textContent.includes('Settings [github-token-redacted]'))
          assert.equal(node.textContent.includes('设置'), false)
          assert.equal(node.textContent.includes('設定'), false)
        }
      }
    } finally { window.fetch = previous; i18n.setLocale('en') }
  })
}

test('QA213 real Settings account/TRC10 hover functions preserve environment-specific meaning in all nine locale/provider combinations', () => {
  const Settings = load('apps/remix-ide/src/app/tabs/runTab/settings.js', {
    '@remix-project/remix-lib': { execution: { txIntegerUtils: { TRC10_MIN_TOKEN_ID: '1000001' }, walletProviderAdapter: {} } },
    '../styles/run-tab-styles': {}, '../../ui/copy-to-clipboard': {}, '../../ui/modal-dialog-custom': {}, '../../ui/modaldialog': {}, '../../ui/tooltip': {},
    '../../../lib/helper.js': {}, '../../../lib/helper': {}, '../../../global/registry': {}
  })
  const root = html`<div><span id="remixRunPlusWrapper"><button id="remixRunPlus"></button></span><span id="remixTokenPlusWrapper" data-i18n-title="Add a trc10 token"><button id="remixTokenPlus"></button></span><div id="userFeePerWrapper"></div><div id="originEnergyWrapper"></div></div>`
  document.body.appendChild(root)
  const ui = Object.create(Settings.prototype)
  ui.selectExEnv = document.createElement('select')
  for (const value of ['vm-tron', 'injected', 'okx-fixture']) ui.selectExEnv.appendChild(html`<option value=${value}>${value}</option>`)
  try {
    for (const environment of ['vm-tron', 'injected', 'okx-fixture']) {
      ui.selectExEnv.value = environment
      ui.updatePlusButton(); ui.updateTokenPlusButton()
      for (const locale of ['en', 'zh-CN', 'zh-TW']) {
        i18n.setLocale(locale)
        const tokenKey = environment === 'vm-tron' ? 'Add a trc10 token' : environment === 'injected' ? 'Do not support adding a trc10 token' : i18n.uiMessage("Unfortunately it's not possible to set TRC10 balance using an external wallet ({wallet}).", { wallet: environment })
        const accountKey = environment === 'vm-tron' ? 'Create a new account' : environment === 'injected' ? "Unfortunately it's not possible to create an account using injected TronWeb. Please create the account directly from your provider (i.e TronLink or other of the same type)." : i18n.uiMessage("Unfortunately it's not possible to create an account using an external wallet ({wallet}).", { wallet: environment })
        assert.equal(root.querySelector('#remixTokenPlusWrapper').title, i18n.t(tokenKey), `${locale}/${environment} token`)
        assert.equal(root.querySelector('#remixRunPlusWrapper').title, i18n.t(accountKey), `${locale}/${environment} account`)
        for (const selector of ['#remixTokenPlus', '#remixRunPlus']) assert.equal(root.querySelector(selector).getAttribute('aria-disabled'), environment === 'vm-tron' ? 'false' : 'true')
        if (environment === 'okx-fixture') assert.ok(root.querySelector('#remixTokenPlusWrapper').title.includes('okx-fixture'))
      }
    }
  } finally { root.remove(); i18n.setLocale('en') }
})

test('QA213 all actual adapter-authored wallet diagnostics translate while unknown provider text stays literal', () => {
  const { walletUiMessage } = require('../src/app/lib/wallet-ui-message')
  const { WALLET_ERROR_MESSAGES } = load('libs/remix-lib/src/execution/walletProviderAdapter.ts')
  assert.equal(Object.keys(WALLET_ERROR_MESSAGES).length, 16)
  for (const locale of ['en', 'zh-CN', 'zh-TW']) {
    i18n.setLocale(locale)
    for (const message of Object.values(WALLET_ERROR_MESSAGES)) {
      const result = i18n.t(walletUiMessage(message, WALLET_ERROR_MESSAGES))
      if (locale === 'en') assert.equal(result, message)
      else assert.notEqual(result, message, `${locale}: ${message}`)
    }
    for (const opaque of ['Settings', '<b>RPC error</b>', '{error}', 'unknown upstream detail']) {
      assert.equal(i18n.t(walletUiMessage(opaque, WALLET_ERROR_MESSAGES)), opaque)
    }
  }
  i18n.setLocale('en')
})

test('QA213 invalid Gist URL hint has both Chinese translations', () => {
  try {
    for (const [locale, expected] of [['zh-CN', '请提供有效的 Gist ID 或 URL。'], ['zh-TW', '請提供有效的 Gist ID 或 URL。']]) {
      i18n.setLocale(locale)
      assert.equal(i18n.t('Please provide a valid Gist ID or URL.'), expected)
    }
  } finally { i18n.setLocale('en') }
})

test('QA213 actual missing-source debugger toast translates while the address stays opaque', () => {
  let toast
  const { DebuggerTab } = load('apps/remix-ide/src/app/tabs/debugger-tab.js', {
    '../ui/tooltip': value => { toast = value },
    '../../../../../libs/remix-ui/debugger-ui/src/lib/api/debugger-api': { DebuggerApiMixin: Base => Base },
    '@remixproject/engine-web': { ViewPlugin: class {} },
    '../ui/modal-dialog-custom': {},
    '../../lib/remixBleach': {},
    './styles/debugger-tab-styles': {}
  })
  const tab = Object.create(DebuggerTab.prototype)
  const listeners = new Map()
  tab.on = (plugin, event, callback) => listeners.set(event, callback)
  tab.renderComponent = () => {}
  tab.render()
  const address = 'Settings {address} <img src=x>'
  try {
    i18n.setLocale('en')
    listeners.get('notFound')(address)
    assert.ok(toast.textContent.includes('Contract ' + address + ' not found in source code repository'))
    for (const [locale, expected] of [['zh-CN', '在源码仓库中未找到合约'], ['zh-TW', '在原始碼儲存庫中找不到合約']]) {
      i18n.setLocale(locale)
      assert.ok(toast.textContent.includes(expected), toast.textContent)
      assert.ok(toast.textContent.includes(address))
      assert.equal(toast.querySelector('img'), null)
    }
  } finally { i18n.setLocale('en') }
})

test('QA213 original raw signing warnings use live localized descriptors without signing', () => {
  const messages = []
  let signCalls = 0
  const Settings = load('apps/remix-ide/src/app/tabs/runTab/settings.js', {
    '@remix-project/remix-lib': { execution: { txIntegerUtils: { TRC10_MIN_TOKEN_ID: '1000001' }, walletProviderAdapter: {} } },
    '../styles/run-tab-styles': {},
    '../../ui/copy-to-clipboard': {},
    '../../ui/modal-dialog-custom': { promptMulti: (_dialog, callback) => { callback('Settings literal message'); return { hide () {} } } },
    '../../ui/modaldialog': {},
    '../../ui/tooltip': value => messages.push(value),
    '../../../lib/helper.js': {},
    '../../../lib/helper': load('apps/remix-ide/src/lib/helper.js', { '@tvmjs/util': {}, '@remix-project/remix-lib': {} }),
    '../../../global/registry': {}
  })
  const ui = Object.create(Settings.prototype)
  ui.el = html`<div><select id="txorigin"></select></div>`
  ui.blockchain = {
    getAccounts: callback => callback(null, []),
    isInjectedWeb3: () => true,
    isWeb3Provider: () => false,
    signMessage: () => { signCalls++ }
  }
  ui.getSignMessageContext = () => ({ account: 'Settings', provider: 'injected', network: 'Nile' })
  ui.assertSignMessageContextUnchanged = () => false
  ui.showSignMessageConfirmation = (_context, _message, _hash, confirm) => confirm()
  ui.signMessage()
  ui.el.querySelector('select').appendChild(html`<option value="Settings">Settings</option>`)
  ui.signMessage()
  assert.equal(signCalls, 0)
  assert.equal(messages.length, 2)
  const keys = [
    'Account list is empty, please make sure the current provider is properly connected to remix',
    'Account, provider, or network changed before signing. Please retry.'
  ]
  try {
    for (let index = 0; index < keys.length; index++) {
      assert.ok(i18n.isUiMessage(messages[index]), keys[index])
      const node = i18nText(messages[index])
      for (const locale of ['zh-CN', 'zh-TW', 'en']) {
        i18n.setLocale(locale)
        assert.equal(node.textContent, i18n.t(keys[index]))
        if (locale !== 'en') assert.notEqual(node.textContent, keys[index])
      }
    }
  } finally { i18n.setLocale('en') }
})

test('QA213 original raw already-migrated notice localizes while unknown migration errors stay literal', async () => {
  const source = fs.readFileSync(path.join(rootPath, 'apps/remix-ide/src/app/ui/landing-page/landing-page.js'), 'utf8')
  const ast = ts.createSourceFile('landing-page.js', source, ts.ScriptTarget.Latest, true)
  let declaration
  function visit (node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(ast) === 'migrate' && node.initializer?.getText(ast).includes('LEGACY_MIGRATION_ALREADY_CURRENT')) declaration = node
    ts.forEachChild(node, visit)
  }
  visit(ast)
  assert.ok(declaration)
  const messages = []
  let failure = { code: 'ALREADY_CURRENT', message: 'opaque upstream detail' }
  const context = {
    uiMessage: i18n.uiMessage,
    tooltip: value => messages.push(value),
    migrateToWorkspace: async () => { throw failure },
    window: { localStorage: { getItem: () => null } },
    LEGACY_MIGRATION_FINGERPRINT_KEY: 'fixture',
    LEGACY_MIGRATION_ALREADY_CURRENT: 'ALREADY_CURRENT'
  }
  const run = vm.runInNewContext(`let migrationInProgress = false; let migrationModal; (${declaration.initializer.getText(ast)})`, context)
  await run()
  const known = messages.at(-1)
  assert.ok(i18n.isUiMessage(known))
  try {
    const node = i18nText(known)
    for (const locale of ['zh-CN', 'zh-TW', 'en']) {
      i18n.setLocale(locale)
      assert.equal(node.textContent, i18n.t('Legacy files are already migrated and unchanged.'))
      if (locale !== 'en') assert.notEqual(node.textContent, 'Legacy files are already migrated and unchanged.')
    }
    failure = { code: 'UNKNOWN', message: 'Settings {name} <b>opaque</b>' }
    await run()
    assert.equal(messages.at(-1), failure.message)
  } finally { i18n.setLocale('en') }
})

test('QA213 original legacy toast surfaces have loaded translations for every literal authored descriptor', () => {
  // All 15 files in the original QA 127-call denominator, not only Home.
  const files = [
    'components/plugin-manager-component.js', 'editor/editor.js', 'files/fileProvider.js',
    'panels/tab-proxy.js', 'tabs/compile-tab.js', 'tabs/debugger-tab.js',
    'tabs/runTab/contractDropdown.js', 'tabs/runTab/recorder.js', 'tabs/runTab/settings.js',
    'tabs/test-tab.js', 'udapp/execution-tools-ui.js', 'udapp/run-tab.js',
    'ui/copy-to-clipboard.js', 'ui/landing-page/landing-page.js', 'ui/persmission-handler.js'
  ]
  const catalogs = ['zh-CN', 'zh-TW'].map(locale => require(`../../../libs/remix-ui/i18n/locales/${locale}.json`))
  const executionCatalogs = {}
  vm.runInNewContext(fs.readFileSync(path.join(rootPath, 'apps/remix-ide/src/app/udapp/execution-tools-locales.js'), 'utf8'), {
    require: () => ({ registerMessages: values => Object.assign(executionCatalogs, values) })
  })
  const missing = []
  let checked = 0
  for (const file of files) {
    const source = fs.readFileSync(path.join(rootPath, 'apps/remix-ide/src/app', file), 'utf8')
    // Only this module synchronously registers its lazy catalog before rendering.
    if (file === 'udapp/execution-tools-ui.js') assert.ok(source.indexOf("require('./execution-tools-locales')") < source.indexOf('function renderVMSnapshots'))
    const available = catalogs.map((catalog, index) => file === 'udapp/execution-tools-ui.js' ? { ...catalog, ...executionCatalogs[['zh-CN', 'zh-TW'][index]] } : catalog)
    const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
    const checkKey = (node) => {
      if (!node) return
      if (ts.isConditionalExpression(node)) { checkKey(node.whenTrue); checkKey(node.whenFalse); return }
      if (!ts.isStringLiteral(node) && !ts.isNoSubstitutionTemplateLiteral(node)) return
      if (!/[a-z]/i.test(node.text.replace(/\{\w+\}/g, ''))) return
      checked++
      if (available.some(catalog => !catalog[node.text] || (catalog[node.text] === node.text && node.text !== 'TronIDE'))) missing.push(`${file}: ${node.text}`)
    }
    const authored = (node) => {
      if (ts.isCallExpression(node) && ['uiMessage', 'i18nText'].includes(node.expression.getText(ast))) checkKey(node.arguments[0])
      ts.forEachChild(node, authored)
    }
    const visit = (node) => {
      if (ts.isCallExpression(node) && ['tooltip', 'toaster', 'addTooltip', 'addToolTip'].includes(node.expression.getText(ast)) && node.arguments[0]) authored(node.arguments[0])
      ts.forEachChild(node, visit)
    }
    visit(ast)
  }
  assert.ok(checked > 30, 'the inventory must include the authored legacy toast population')
  assert.deepEqual(missing, [])
})

test('QA213 account refresh error keeps deduplication while its authored prefix follows the locale', async () => {
  const notices = []
  const Settings = load('apps/remix-ide/src/app/tabs/runTab/settings.js', {
    '@remix-project/remix-lib': { execution: { txIntegerUtils: { TRC10_MIN_TOKEN_ID: '1000001' }, walletProviderAdapter: {} } },
    '../styles/run-tab-styles': {},
    '../../ui/copy-to-clipboard': {},
    '../../ui/modal-dialog-custom': {},
    '../../ui/modaldialog': {},
    '../../ui/tooltip': value => notices.push(value),
    '../../../lib/helper.js': {},
    '../../../lib/helper': {},
    '../../../global/registry': {}
  })
  const error = new Error('Settings {error} <b>opaque</b>')
  const ui = Object.create(Settings.prototype)
  Object.assign(ui, {
    el: html`<div><select id="txorigin"></select></div>`,
    accountListCallId: 0,
    _isDestroyed: () => false,
    accountContext: () => ({ provider: 'injected' }),
    sameAccountContext: () => true,
    blockchain: { getAccounts: async () => { throw error } },
    clearAccountsList: () => {}
  })
  await ui.fillAccountsList(); await ui.fillAccountsList()
  assert.equal(notices.length, 1, 'identical failures remain deduplicated')
  assert.equal(ui.lastAccountListError, `Cannot get account list: ${error}`)
  assert.ok(i18n.isUiMessage(notices[0]))
  const node = i18nText(notices[0])
  try {
    for (const locale of ['zh-CN', 'zh-TW', 'en']) {
      i18n.setLocale(locale)
      assert.equal(node.textContent, i18n.t('Cannot get account list: {error}', { error: String(error) }))
      assert.ok(node.textContent.includes(String(error)))
      assert.equal(node.nodeType, 3, 'opaque markup is a text node')
    }
  } finally { i18n.setLocale('en') }
})

test('QA213 Home AI and Git fallback failures localize without translating upstream details', async () => {
  const source = fs.readFileSync(path.join(rootPath, 'apps/remix-ide/src/app/ui/landing-page/landing-page.js'), 'utf8')
  const ast = ts.createSourceFile('landing-page.js', source, ts.ScriptTarget.Latest, true)
  const closures = {}
  function visit (node) {
    if (ts.isVariableDeclaration(node) && ['startHomeAiTask', 'openGitPanel'].includes(node.name.getText(ast))) closures[node.name.getText(ast)] = node.initializer.getText(ast)
    ts.forEachChild(node, visit)
  }
  visit(ast)
  const notices = []; const notifications = []
  const context = { ...i18n, ...messages, tooltip: value => notices.push(value), addNotification: (title, value) => notifications.push({ title, value }), getInjectedWallet: () => ({}), console: { log () {} } }
  const home = { appManager: { activatePlugin: async () => {} }, call: async () => null, verticalIcons: { select () {} } }
  const run = name => vm.runInNewContext('(function () { return ' + closures[name] + ' })', context).call(home)
  await run('startHomeAiTask')({ id: 'qa213' })
  const expected = [notices[0], notifications[0].value]
  home.appManager.activatePlugin = async () => { throw new Error() }
  await run('startHomeAiTask')({ id: 'qa213' }); expected.push(notices.at(-1))
  await run('openGitPanel')(); expected.push(notices.at(-1))
  for (const value of expected) assert.ok(i18n.isUiMessage(value))
  try {
    for (const locale of ['zh-CN', 'zh-TW', 'en']) {
      i18n.setLocale(locale)
      for (const value of expected) {
        const text = i18n.t(value)
        if (locale !== 'en') assert.match(text, /[\u3400-\u9fff]/)
      }
    }
    home.appManager.activatePlugin = async () => { throw new Error('Settings {error} <b>opaque</b>') }
    await run('startHomeAiTask')({ id: 'qa213' }); assert.equal(i18n.t(notices.at(-1)), 'Settings {error} <b>opaque</b>')
    await run('openGitPanel')(); assert.equal(i18n.t(notices.at(-1)), 'Settings {error} <b>opaque</b>')
  } finally { i18n.setLocale('en') }
})

test('QA213 post-connect wallet failures translate known diagnostics while returning unchanged API errors', async () => {
  const source = fs.readFileSync(path.join(rootPath, 'apps/remix-ide/src/app/udapp/run-tab.js'), 'utf8')
  const ast = ts.createSourceFile('run-tab.js', source, ts.ScriptTarget.Latest, true)
  let method
  function visit (node) {
    if (ts.isMethodDeclaration(node) && node.name.getText(ast) === 'connectInjectedTronWeb') method = node.getText(ast)
    ts.forEachChild(node, visit)
  }
  visit(ast)
  assert.ok(method)
  const adapter = load('libs/remix-lib/src/execution/walletProviderAdapter.ts')
  const { walletUiMessage } = require('../src/app/lib/wallet-ui-message')
  const notices = []
  const context = {
    ...i18n,
    walletUiMessage,
    window: {},
    toaster: value => notices.push(value),
    requireUserPermission: async () => {},
    walletProviderAdapter: { ...adapter, getInjectedWalletProvider: () => ({ tronWeb: null }), getInjectedWalletStatus: () => adapter.WALLET_STATUS.locked },
    walletAdapterManager: { createWalletAdapterManagerState: () => ({ adapters: [{ kind: 'tronlink', status: 'connected' }] }), connectWalletAdapter: async () => {} }
  }
  const code = ts.transpileModule('(class { ' + method + ' })', { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText
  const RunTab = vm.runInNewContext(code, context)
  const ui = new RunTab()
  ui.settingsUI = { clearAccountsList () {}, fillAccountsList: async () => {}, setExecutionContext: (_value, callback) => callback() }
  ui.blockchain = { getProvider: () => 'vm', getAccounts: async () => [] }
  try {
    for (const kind of ['locked', 'unauthorized', 'known-error', 'unknown-error']) {
      context.walletProviderAdapter.getInjectedWalletStatus = () => kind === 'locked' ? adapter.WALLET_STATUS.locked : adapter.WALLET_STATUS.unauthorized
      ui.blockchain.getAccounts = async () => {
        if (kind === 'known-error') throw new Error(adapter.WALLET_ERROR_MESSAGES.WALLET_LOCKED)
        if (kind === 'unknown-error') throw new Error('Settings {error} <b>opaque</b>')
        return []
      }
      const result = await ui.connectInjectedTronWeb()
      assert.equal(result.connected, false)
      assert.equal(typeof result.error, 'string', 'protocol error remains a plain English string')
      const notice = notices.at(-1)
      if (kind === 'unknown-error') assert.equal(i18n.t(notice), result.error)
      else assert.ok(i18n.isUiMessage(notice), kind)
      const node = i18nText(notice)
      for (const locale of ['zh-CN', 'zh-TW', 'en']) {
        i18n.setLocale(locale)
        assert.equal(node.textContent, i18n.t(walletUiMessage(result.error, adapter.WALLET_ERROR_MESSAGES)))
      }
    }
  } finally { i18n.setLocale('en') }
})

test('QA213 actual hand-off export messages preserve live locale after notification persistence without translating backup bytes', async () => {
  const source = fs.readFileSync(path.join(rootPath, 'apps/remix-ide/src/app/ui/landing-page/landing-page.js'), 'utf8')
  const ast = ts.createSourceFile('landing-page.js', source, ts.ScriptTarget.Latest, true)
  let workspaceExport; let projectMessage; let projectCompleteness
  function visit (node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(ast) === 'exportWorkspaceBundle') workspaceExport = node.initializer.getText(ast)
    if (ts.isVariableDeclaration(node) && node.name.getText(ast) === 'message' && node.initializer?.getText(ast).includes('Project hand-off downloaded (')) projectMessage = node.initializer.getText(ast)
    if (ts.isVariableDeclaration(node) && node.name.getText(ast) === 'completeness' && node.initializer?.getText(ast).includes('manifest.completeness')) projectCompleteness = node.initializer.getText(ast)
    ts.forEachChild(node, visit)
  }
  visit(ast)
  assert.ok(workspaceExport); assert.ok(projectMessage)
  const notes = require('../src/lib/workspace-export-notes')
  const { notificationFields, notificationMessage } = require('../src/lib/home-notification')
  try {
    for (const count of [0, 1, 2]) {
      const bundle = {
        manifest: { workspaceName: 'Settings', fileCount: count },
        files: { 'Settings.sol': '// Settings {name} <b>source</b>' },
        warnings: count ? [{ path: 'Settings {path} <b>file</b>', reason: 'credential-shaped content' }] : [],
        safetyWarnings: count === 2 ? [{ path: '原样.sol', reason: 'Unprefixed 32-byte value: check that it is not a private key before sharing.' }] : []
      }
      const notices = []; const notifications = []; const downloads = []
      const context = {
        ...i18n,
        ...messages,
        ...notes,
        fileManager: { exportWorkspaceBundle: async () => bundle },
        Blob,
        saveBlobAs: (blob, name) => downloads.push({ blob, name }),
        tooltip: value => notices.push(value),
        addNotification: (title, value) => notifications.push(notificationFields(title, value)),
        homeActionErrorMessage: messages.uiErrorMessage
      }
      i18n.setLocale('zh-CN')
      await vm.runInNewContext('(' + workspaceExport + ')', context)()
      assert.equal(downloads.length, 1)
      assert.equal(downloads[0].name, 'tronide-workspace-Settings.json')
      assert.equal(await downloads[0].blob.text(), JSON.stringify({ manifest: bundle.manifest, files: bundle.files }, null, 2))
      assert.ok(i18n.isUiMessage(notices[0]), 'export must not eagerly translate the persisted body')
      const restored = JSON.parse(JSON.stringify(notifications[0]))
      const node = i18nText(notificationMessage(restored))
      for (const [locale, prefix] of [['zh-TW', '專案備份已下載'], ['en', 'Workspace backup downloaded'], ['zh-CN', '项目备份已下载']]) {
        i18n.setLocale(locale); assert.ok(node.textContent.startsWith(prefix))
        assert.ok(node.textContent.includes(String(count)))
        if (count) assert.ok(node.textContent.includes(bundle.warnings[0].path))
      }
      for (const complete of [false, true]) {
        const key = complete ? 'complete' : 'incomplete'
        const manifest = { completeness: key, source: { fileCount: count } }
        const completeness = vm.runInNewContext('(' + projectCompleteness + ')', { ...context, manifest })
        const message = vm.runInNewContext('(' + projectMessage + ')', {
          ...context, bundle, completeness, manifest, artifactCount: count, componentCount: count
        })
        assert.ok(i18n.isUiMessage(message))
        const item = JSON.parse(JSON.stringify(notificationFields('Project hand-off exported', message)))
        for (const locale of ['zh-CN', 'zh-TW', 'en']) {
          i18n.setLocale(locale)
          const rendered = i18n.t(notificationMessage(item))
          assert.ok(rendered.startsWith(i18n.t('Project hand-off downloaded')))
          assert.ok(rendered.includes(i18n.t(key)))
          if (count) assert.ok(rendered.includes(bundle.warnings[0].path))
        }
      }
    }
  } finally { i18n.setLocale('en') }
})

test('QA213 hand-off export reasons are available on cold Home before execution tools load', () => {
  const source = ['fileManager.js', 'workspace-source-export.js', 'project-artifacts.js'].map(name => fs.readFileSync(path.join(rootPath, 'apps/remix-ide/src/app/files', name), 'utf8')).join('\n')
  const ast = ts.createSourceFile('workspaceExport.js', source, ts.ScriptTarget.Latest, true)
  const keys = new Set()
  function visit (node) {
    if (ts.isPropertyAssignment(node) && node.name.getText(ast) === 'reason' && ts.isStringLiteral(node.initializer)) keys.add(node.initializer.text)
    ts.forEachChild(node, visit)
  }
  visit(ast)
  assert.ok(keys.size >= 14)
  for (const locale of ['zh-CN', 'zh-TW']) {
    const catalog = require(`../../../libs/remix-ui/i18n/locales/${locale}.json`)
    for (const key of keys) assert.ok(catalog[key] && catalog[key] !== key, `${locale}: ${key}`)
  }
})

test('QA213 native editor AI guards localize feedback without changing code or model calls', async () => {
  const { EventEmitter } = require('node:events')
  const source = fs.readFileSync(path.join(rootPath, 'apps/remix-ide/src/app/editor/editor.js'), 'utf8')
  const ast = ts.createSourceFile('editor.js', source, ts.ScriptTarget.Latest, true)
  const methods = []
  function visit (node) {
    if (ts.isMethodDeclaration(node) && ['_notify', 'aiExplainContract', 'aiInlineRequest'].includes(node.name.getText(ast))) methods.push(node.getText(ast))
    ts.forEachChild(node, visit)
  }
  visit(ast)
  assert.equal(methods.length, 3)
  const code = ts.transpileModule('(class { ' + methods.join('\n') + ' })', { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText
  const notices = []
  const Editor = vm.runInNewContext(code, { uiMessage: i18n.uiMessage, addTooltip: value => notices.push(value), console })
  const opaque = 'Settings {error} <b>raw</b>'
  const cases = ['empty-editor', 'explain-error', 'not-comment', 'key-error', 'no-key', 'no-code', 'request-error', 'success']
  try {
    for (const kind of cases) {
      notices.length = 0
      const session = new EventEmitter()
      const original = kind === 'not-comment' ? 'contract Settings {}' : '// create a Settings value'
      let text = original; let writes = 0; const calls = []
      session.getLine = () => original
      session.getValue = () => text
      session.doc = { positionToIndex: () => original.length }
      session.insert = (_at, value) => { text += value; writes++ }
      const editor = new EventEmitter()
      Object.assign(editor, { getSession: () => session, getCursorPosition: () => ({ row: 0 }), getReadOnly: () => false })
      const ui = new Editor()
      Object.assign(ui, {
        editor,
        currentSession: 'Settings.sol',
        _reviewModeGeneration: 0,
        current: () => 'Settings.sol',
        currentContent: () => kind === 'empty-editor' ? '' : original,
        call: async (_plugin, method) => {
          calls.push(method)
          if (kind === 'explain-error' || kind === 'key-error' || (kind === 'request-error' && method === 'aiComplete')) throw new Error(opaque)
          if (method === 'hasAiKey') return kind !== 'no-key'
          return kind === 'no-code' ? '' : 'uint256 Settings = 42;'
        }
      })
      await (kind.startsWith('explain') || kind === 'empty-editor' ? ui.aiExplainContract() : ui.aiInlineRequest())
      if (kind === 'success') {
        assert.equal(text, original + '\nuint256 Settings = 42;')
        assert.equal(writes, 1); assert.equal(notices.length, 0)
      } else {
        assert.equal(text, original); assert.equal(writes, 0)
        assert.equal(notices.length, 1, kind)
        assert.ok(i18n.isUiMessage(notices[0]), kind)
        const node = i18nText(notices[0])
        for (const locale of ['zh-CN', 'zh-TW', 'en']) {
          i18n.setLocale(locale)
          if (locale !== 'en') assert.match(node.textContent, /[\u3400-\u9fff]/, kind)
          if (kind.endsWith('error')) assert.ok(node.textContent.includes(opaque), kind)
        }
      }
      if (['empty-editor', 'not-comment'].includes(kind)) assert.equal(calls.length, 0)
      if (['key-error', 'no-key'].includes(kind)) assert.deepEqual(calls, ['hasAiKey'])
      assert.equal(session.listenerCount('change'), 0)
      assert.equal(editor.listenerCount('changeSession'), 0)
    }
  } finally { i18n.setLocale('en') }
})

test('QA213 remembered plugin denial localizes its toast while retaining stored decisions and rejection strings', async () => {
  const oldStorage = global.localStorage
  global.localStorage = window.localStorage
  const saved = ['permissionVersion', 'plugins/permissions'].map(key => [key, localStorage.getItem(key)])
  const notices = []; let modal
  const { PermissionHandler } = load('apps/remix-ide/src/app/ui/persmission-handler.js', {
    './tooltip': value => notices.push(value),
    './modaldialog': (title, body, accept, decline) => { modal = { title, body, accept, decline } },
    '../../global/registry': { get: () => ({ api: { fixInvert () {} } }) }
  })
  const from = { name: 'qa213', displayName: 'Settings {plugin} <img>', hash: 'same' }
  const to = { name: 'fileManager', displayName: 'Home {target}' }
  const stored = JSON.stringify({ fileManager: { readFile: { qa213: { allow: false, hash: 'same' } } } })
  try {
    localStorage.setItem('permissionVersion', '1'); localStorage.setItem('plugins/permissions', stored)
    const handler = new PermissionHandler()
    assert.equal(await handler.askPermission(from, to, 'readFile', 'opaque detail'), false)
    assert.equal(modal, undefined); assert.equal(localStorage.getItem('plugins/permissions'), stored)
    assert.equal(notices.length, 1); assert.ok(i18n.isUiMessage(notices[0]))
    const node = i18nText(notices[0])
    for (const locale of ['zh-CN', 'zh-TW', 'en']) {
      i18n.setLocale(locale)
      for (const value of [from.displayName, to.displayName, 'readFile']) assert.ok(node.textContent.includes(value))
      if (locale !== 'en') assert.match(node.textContent, /[\u3400-\u9fff]/)
    }
    const pending = handler.askPermission({ ...from, hash: 'changed' }, to, 'readFile', 'opaque detail').then(value => ({ value }), error => ({ error }))
    await new Promise(resolve => setImmediate(resolve)); assert.ok(modal)
    modal.decline.fn()
    const result = await pending
    assert.equal(result.error, `${from.displayName} is not allowed to call readFile method of ${to.displayName}.`)
  } finally {
    for (const [key, value] of saved) if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value)
    global.localStorage = oldStorage; i18n.setLocale('en')
  }
})

test('QA213 project import success feedback translates actual producer summaries without changing API text', () => {
  const homeSource = fs.readFileSync(path.join(rootPath, 'apps/remix-ide/src/app/ui/landing-page/landing-page.js'), 'utf8')
  const homeAst = ts.createSourceFile('landing-page.js', homeSource, ts.ScriptTarget.Latest, true)
  let importClosure; let renderMessage
  function findImport (node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(homeAst) === 'importProjectBundle') importClosure = node.initializer
    ts.forEachChild(node, findImport)
  }
  findImport(homeAst)
  function findMessage (node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(homeAst) === 'message') renderMessage = node.initializer.getText(homeAst)
    ts.forEachChild(node, findMessage)
  }
  findMessage(importClosure)
  assert.ok(renderMessage)
  const producerSource = fs.readFileSync(path.join(rootPath, 'apps/remix-ide/src/app/files/fileManager.js'), 'utf8')
  const producerAst = ts.createSourceFile('fileManager.js', producerSource, ts.ScriptTarget.Latest, true)
  let successMessage
  function findProducer (node) {
    if (ts.isPropertyAssignment(node) && node.name.getText(producerAst) === 'message' && node.initializer.getText(producerAst).startsWith('persisted.length ?')) successMessage = node.initializer.getText(producerAst)
    ts.forEachChild(node, findProducer)
  }
  findProducer(producerAst); assert.ok(successMessage)
  const notifications = require('../src/lib/home-notification')
  const render = imported => vm.runInNewContext('(' + renderMessage + ')', { imported, ...i18n, ...notifications })
  try {
    for (const count of [1, 2]) {
      for (const layers of [0, 1, 2]) {
        const sources = Array.from({ length: count }, (_, index) => `Settings {name} ${index}.sol`)
        const persisted = Array.from({ length: layers }, (_, index) => `.tronide/Settings ${index}.json`)
        const written = [...sources, ...persisted]
        const message = vm.runInNewContext('(' + successMessage + ')', { applied: { written }, persisted })
        const imported = { ok: true, written, persistedLayers: { paths: persisted }, message }
        const before = JSON.stringify(imported)
        const descriptor = render(imported)
        assert.ok(i18n.isUiMessage(descriptor), `${count}/${layers}`)
        assert.equal(messages.englishMessage(descriptor), message)
        const persistedNotice = JSON.parse(JSON.stringify(notifications.notificationFields('Project hand-off imported', descriptor)))
        for (const locale of ['zh-CN', 'zh-TW', 'en']) {
          i18n.setLocale(locale)
          const text = i18n.t(notifications.notificationMessage(persistedNotice))
          if (locale !== 'en') assert.match(text, /[\u3400-\u9fff]/)
          assert.ok(text.includes(String(count)))
          if (layers) assert.ok(text.includes(String(layers)))
          assert.equal(JSON.stringify(imported), before)
        }
      }
    }
    for (const count of [0, 1, 2]) {
      const descriptor = render({ written: Array(count).fill('Settings.sol') })
      assert.ok(i18n.isUiMessage(descriptor))
      assert.equal(messages.englishMessage(descriptor), `Imported ${count} source file(s).`)
    }
    assert.ok(i18n.isUiMessage(render({ written: [], message: 'Nothing to import.' })))
    for (const raw of ['Settings {name} <b>raw</b>', 'Imported 999 source file(s). Generated artifacts and optional components remain data-only until explicitly restored.']) {
      const descriptor = render({ written: ['one.sol'], message: raw })
      for (const locale of ['zh-CN', 'zh-TW', 'en']) { i18n.setLocale(locale); assert.equal(i18n.t(descriptor), raw) }
    }
  } finally { i18n.setLocale('en') }
})

test('QA215 affordability warnings localize owned copy without changing exact SUN values or upstream text', async () => {
  await approvalFixture({})._loadApprovalDialog()
  const { formatAIPreflightMessage } = load('apps/remix-ide/src/app/udapp/ai-preflight-copy.js')
  const { getAIAffordabilityIssue, formatAIPreflightSummary } = await import('../src/app/udapp/ai-transaction-intelligence.js')
  for (const estimate of [{ status: 'available', estimatedTotalCostSun: '1000' }, { status: 'available', estimatedTotalCostSun: null, estimatedEnergyCostSun: '1000' }, { status: 'unavailable' }]) {
    const issue = getAIAffordabilityIssue({ balanceSun: '100999', valueSun: '100000', resourceEstimate: estimate, networkId: 'main' })
    const report = { issues: [issue, { message: 'Balance upstream RAW_ERROR' }] }
    const before = JSON.stringify(report); const display = formatAIPreflightMessage(report)
    assert.equal(messages.englishMessage(display), formatAIPreflightSummary(report))
    for (const locale of ['zh-CN', 'zh-TW']) {
      i18n.setLocale(locale); const text = i18n.t(display)
      assert.doesNotMatch(text, /sender balance|affordability cannot be confirmed/)
      assert.match(text, /Balance upstream RAW_ERROR/)
      if (issue.code === 'INSUFFICIENT_TOTAL_BALANCE') { assert.match(text, /100999 SUN/); assert.match(text, /101000 SUN/) }
      assert.equal(JSON.stringify(report), before)
    }
  }
})

test('QA213 returned core catalog localizes injected debugger, locals and workspace switch before lazy approvals', () => {
  const { createI18n } = require('../../../libs/remix-ui/i18n')
  const capability = 'Step debugging is unavailable for Injected TronWeb because TronLink does not expose transaction VM traces. Use JavaScript VM (Tron), or connect to a TRON node that supports debug_traceTransaction.'
  const locals = "Can't display locals. reason: compilation result might not have been provided"
  const instance = createI18n()
  for (const locale of ['zh-CN', 'zh-TW']) {
    instance.setLocale(locale)
    for (const key of [capability, locals, 'Switch workspace']) assert.notEqual(instance.t(key), key, `${locale}: ${key}`)
    assert.match(instance.t(capability), /Injected TronWeb/); assert.match(instance.t(capability), /debug_traceTransaction/)
    assert.equal(instance.t('untrusted provider diagnostic'), 'untrusted provider diagnostic')
  }
  instance.setLocale('en'); assert.equal(instance.t(capability), capability)
})

test('QA301 consecutive AI approvals require a fresh keyboard confirmation', async t => {
  let now = 10000
  t.mock.method(Date, 'now', () => now)
  let modal
  const fixture = approvalFixture({ confirm: options => { modal = options; return {} } })
  const dialog = await fixture._loadApprovalDialog()
  const open = () => dialog.confirmAIAction.call(fixture, { title: 'Approve', body: 'Review this edit' })
  function keyPrevented (repeat = false) {
    const event = new window.KeyboardEvent('keydown', { key: 'Enter', cancelable: true, repeat })
    modal.okButtonProps.onKeyDown(event)
    return event.defaultPrevented
  }
  const first = open()
  assert.equal(keyPrevented(), false)
  modal.okButtonProps.onClickCapture({ detail: 0 })
  modal.onOk()
  assert.equal(await first, true)
  now += 50
  const next = open()
  now += 499
  assert.equal(keyPrevented(), true)
  now++
  assert.equal(keyPrevented(true), true)
  assert.equal(keyPrevented(), false)
  modal.onCancel()
  assert.equal(await next, false)
})
