/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
// Execute checked-in production methods only; no user source is evaluated.
/* eslint-disable no-new-func */
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { createRequire } = require('node:module')
const ts = require('typescript')
const filename = require('node:path').resolve(__dirname, '../../../libs/remix-code-reader/src/services/aiEditorDisclosure.js')
function load () {
  const exports = {}
  new Function('exports', 'require', ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: 1, target: 7, esModuleInterop: true } }).outputText)(exports, createRequire(filename))
  return exports.prepareAIEditorDisclosure
}
const publicSource = 'pragma solidity ^0.8.20; contract Public { uint256 public value; }'
function fixture (content = publicSource, file = 'Public.sol') {
  let context = 'workspace-1'; let actual = content; let currentFile = file; let approvals = 0
  const host = {
    _isMounted: true,
    _aiRequestConfigRevision: 0,
    _fileReviewEpoch: 0,
    props: {
      plugin: {
        call: async (_, method, path) => {
          if (method === 'captureFileDisclosureContext') return context
          if (method === 'getCurrentFile') return currentFile
          if (method === 'readFile') return actual
          throw Error('unexpected ' + method)
        }
      }
    },
    _reviewAIFile: async (path, text, options) => { approvals++; assert.equal(path, file); assert.equal(text, content); assert.equal(options.independentRequest, true); return async () => {} }
  }
  return { host, request: { file, content }, approvals: () => approvals, scope: () => { context += '-changed' }, edit: text => { actual = text }, switch: () => { currentFile = 'Other.sol' } }
}
for (const automatic of [true, false]) {
  for (const path of ['.env', 'Leak.sol']) {
    test(`QA197 editor rejects full private source before disclosure automatic=${automatic} path=${path}`, async () => {
      const h = fixture('string constant PRIVATE_KEY="' + 'ac'.repeat(32) + '";\n' + publicSource, path)
      await assert.rejects(load()(h.host, { ...h.request, automatic }), /Credential and wallet/)
      assert.equal(h.approvals(), 0)
    })
  }
}
test('QA197 editor accepts public source and retains a late verification callback', async () => {
  const h = fixture(); const verify = await load()(h.host, h.request)
  await verify(); assert.equal(h.approvals(), 0)
})
for (const change of ['bytes', 'file', 'workspace', 'settings', 'stop', 'unmount', 'plugin']) {
  test('QA197 editor invalidates before provider dispatch: ' + change, async () => {
    const h = fixture(); const verify = await load()(h.host, h.request)
    if (change === 'bytes') h.edit(publicSource + '\n// changed')
    if (change === 'file') h.switch()
    if (change === 'workspace') h.scope()
    if (change === 'settings') h.host._aiRequestConfigRevision++
    if (change === 'stop') h.host._fileReviewEpoch++
    if (change === 'unmount') h.host._isMounted = false
    if (change === 'plugin') h.host.props.plugin = { ...h.host.props.plugin }
    await assert.rejects(verify(), /source inputs|context|review|current file/i)
  })
}
for (const automatic of [true, false]) {
  test('QA197 ambiguous editor source requires explicit action, automatic=' + automatic, async () => {
    const h = fixture('const buildDigest="' + 'ac'.repeat(32) + '";')
    if (automatic) await assert.rejects(load()(h.host, { ...h.request, automatic }), /review|source inputs/i)
    else await (await load()(h.host, h.request))()
    assert.equal(h.approvals(), automatic ? 0 : 1)
  })
}
for (const patch of [{ file: undefined }, { content: undefined }, { content: publicSource + '\n// old' }]) {
  test('QA197 editor refuses missing or stale full-source identity ' + JSON.stringify(patch), async () => {
    const h = fixture(); await assert.rejects(load()(h.host, { ...h.request, ...patch }))
  })
}

const { recordCompilerDiagnostics } = require('../../../libs/remix-code-reader/src/services/aiCompilerEvidence.cjs')
const diagnostic = 'TypeError: Invalid implicit conversion.\n --> Public.sol:1:2'
for (const imported of [publicSource, 'string constant apiKey="QaCompilerPrivateImport2026";']) {
  test('QA197 Explain error checks actual imported compiler source: ' + imported, async () => {
    const h = fixture()
    recordCompilerDiagnostics({ errors: [{ formattedMessage: diagnostic }] }, { target: 'Public.sol', sources: { 'Public.sol': { content: publicSource }, 'Import.sol': { content: imported } } })
    const request = { diagnostic, file: 'Public.sol' }
    if (imported === publicSource) await (await load()(h.host, request))()
    else await assert.rejects(load()(h.host, request), /Credential and wallet/)
  })
}
test('QA197 Explain rejects unbound, changed and stale compiler diagnostics', async () => {
  const h = fixture(); const source = { target: 'Public.sol', sources: { 'Public.sol': { content: publicSource } } }
  recordCompilerDiagnostics({ errors: [{ formattedMessage: diagnostic }] }, source)
  await assert.rejects(load()(h.host, { diagnostic: diagnostic + ' unrelated text', ...h.request }))
  const verify = await load()(h.host, { diagnostic, ...h.request })
  recordCompilerDiagnostics({ errors: [{ formattedMessage: diagnostic }] }, source)
  await assert.rejects(verify())
  recordCompilerDiagnostics({}, null)
  await assert.rejects(load()(h.host, { diagnostic, ...h.request }))
})

// Exercise the actual Chat producer, not just its helper. The synthetic SDK
// calls the real pre-dispatch hook before recording anything as transmitted.
const chatFile = require('node:path').resolve(__dirname, '../../../libs/remix-code-reader/src/components/Chat/index.js')
const chatAST = ts.createSourceFile('Chat.jsx', fs.readFileSync(chatFile, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.JSX)
let completeFn
function visit (node) {
  if (ts.isBinaryExpression(node) && node.left.name?.text === '_aiCompleteFn' && ts.isArrowFunction(node.right)) completeFn = node.right
  ts.forEachChild(node, visit)
}
visit(chatAST)
for (const mode of ['public', 'private-outside-window', 'missing-source', 'late-edit', 'late-settings', 'budget-edit']) {
  test('QA197 actual completion transport boundary: ' + mode, async () => {
    const h = fixture(mode === 'private-outside-window' ? 'const apiKey="QaPrivateOutsideWindow2026";\n' + ' '.repeat(4500) + publicSource : publicSource)
    let requests = 0
    Object.assign(h.host, {
      _captureAiRequestConfig: () => ({ revision: h.host._aiRequestConfigRevision }),
      _resolveAiRoute: x => x,
      _aiCompletionAborts: new Set(),
      _prepareAIEditorDisclosure: request => load()(h.host, request),
      _checkAIRequestBudget: async () => { if (mode === 'budget-edit') h.edit('// changed') },
      _createProviderRequestObserver: () => () => {},
      setState () {}
    })
    const run = new Function('complete', 'modelRequestIssue', 'uiMessage', 'sanitizeAIError', `return (${completeFn.getText(chatAST)})`).call(h.host, async options => {
      if (mode === 'late-edit') h.edit('// changed')
      if (mode === 'late-settings') h.host._aiRequestConfigRevision++
      await options.beforeProviderRequest(); requests++; return 'uint256 value;'
    }, () => null, x => x, x => x)
    const request = { prefix: publicSource, suffix: '', source: mode === 'missing-source' ? undefined : h.request }
    if (mode === 'public') assert.equal(await run(request), 'uint256 value;')
    else await assert.rejects(run(request))
    assert.equal(requests, mode === 'public' ? 1 : 0)
    assert.equal(h.host._aiCompletionAborts.size, 0)
  })
}

function member (tree, name) {
  let found
  function visit (node) {
    if ((ts.isMethodDeclaration(node) || ts.isPropertyDeclaration(node)) && node.name?.getText(tree) === name) found = node
    ts.forEachChild(node, visit)
  }
  visit(tree); assert.ok(found, 'actual member ' + name); return found
}
const panelTree = ts.createSourceFile('panel.js', fs.readFileSync(require('node:path').resolve(__dirname, '../src/app/components/ai-panel.js'), 'utf8'), ts.ScriptTarget.Latest, true)
for (const name of ['explainContract', 'explainError', 'aiComplete']) {
  test('QA197 actual AI panel forwards source identity: ' + name, async () => {
    const execute = new Function(`return ({${member(panelTree, name).getText(panelTree)}}).${name}`)()
    let request
    const host = { ask: async (prompt, source) => { assert.ok(prompt); request = source }, _aiCompleteFn: async value => { request = value.source } }
    await execute.call(host, { file: 'Public.sol', code: publicSource, message: diagnostic, source: { file: 'Public.sol', content: publicSource } })
    assert.equal(request.file, 'Public.sol'); assert.equal(request.content, publicSource)
    if (name === 'explainError') assert.equal(request.diagnostic, diagnostic)
  })
}
for (const workspace of [false, true]) {
  for (const change of ['none', 'before-dispatch', 'during-budget']) {
    test(`QA197 actual Explain dispatch gate workspace=${workspace} change=${change}`, async () => {
      const h = fixture(); let requests = 0
      const verify = await load()(h.host, h.request)
      const config = { revision: 0, apiKey: 'synthetic-only', aiModelVendor: 'fixture', enableWorkspaceActions: workspace }
      Object.assign(h.host, {
        state: { chatList: [] },
        chatHistoryUnavailable: () => false,
        _captureAiRequestConfig: () => config,
        _resolveAiRoute: value => value,
        handleState: async () => {},
        setState () {},
        getSessionMessages: () => [],
        _nextChatKey: () => 1,
        _createProviderRequestObserver: () => () => {},
        _checkAIRequestBudget: async () => { if (change === 'during-budget') h.edit('// changed') }
      })
      // Extract the shipped workspace transport hook; invoke it with the actual
      // config passed by getChatGPTAnswer, including its source verifier.
      let hook
      function find (node) {
        if (ts.isCallExpression(node) && node.expression.getText(chatAST) === 'toolChat') hook = node.arguments[0].properties.find(prop => prop.name?.getText(chatAST) === 'beforeProviderRequest').initializer
        ts.forEachChild(node, find)
      }
      find(chatAST); assert.ok(hook)
      const send = async options => { if (change === 'before-dispatch') h.edit('// changed'); await options.beforeProviderRequest(); requests++ }
      h.host.runWorkspaceToolChat = async (text, entry, requestConfig) => send({ beforeProviderRequest: new Function('requestConfig', 'pendingTask', `return (${hook.getText(chatAST)})`).call(h.host, requestConfig, null) })
      const run = new Function('assertPublicAIFile', 'isLocalAIProvider', 'modelRequestIssue', 'WORKSPACE_ACTION_VENDORS', 'createChatStream', 'AI_ROUTE_MODE', `return (${member(chatAST, 'getChatGPTAnswer').initializer.getText(chatAST)})`).call(h.host,
        () => false, () => false, () => null, ['fixture'], () => ({ fetchStreamData: send }), { AUTO: 'auto' })
      if (change === 'none') await run(publicSource, null, null, verify)
      else await assert.rejects(run(publicSource, null, null, verify))
      assert.equal(requests, change === 'none' ? 1 : 0)
    })
  }
}

test('QA197 checks actual imported hard refusals before any ambiguous-file approval', async () => {
  const h = fixture(); let approvals = 0
  h.host._reviewAIFile = async () => { approvals++; return async () => {} }
  recordCompilerDiagnostics({ errors: [{ formattedMessage: diagnostic }] }, {
    target: 'Public.sol',
    sources: {
      'Public.sol': { content: publicSource },
      'Ambiguous.sol': { content: 'const buildDigest="' + 'ac'.repeat(32) + '";' },
      'Private.sol': { content: 'const apiKey="QaPrivateCompilerSource2026";' }
    }
  })
  await assert.rejects(load()(h.host, { diagnostic }), /Credential and wallet/)
  assert.equal(approvals, 0, 'no misleading approval for a request that must be refused')
})

for (const selection of ['Public.sol', 'Import.sol', 'Other.sol']) {
  for (const shape of ['errors', 'error']) {
    test(`QA197 Nov05 Explain binds compiler target instead of active tab: ${selection} ${shape}`, async () => {
      const h = fixture(); const files = { 'Public.sol': publicSource, 'Import.sol': 'contract Import {}', 'Other.sol': 'contract Other {}' }
      let current = selection
      h.host.props.plugin.call = async (_, method, path) => method === 'getCurrentFile' ? current : method === 'readFile' ? files[path] : 'same-workspace:' + current
      const data = shape === 'error' ? { error: { formattedMessage: diagnostic } } : { errors: [{ formattedMessage: diagnostic }] }
      recordCompilerDiagnostics(data, { target: 'Public.sol', sources: { 'Public.sol': { content: publicSource }, 'Import.sol': { content: files['Import.sol'] } } })
      let verify
      await assert.doesNotReject(async () => { verify = await load()(h.host, { diagnostic, file: 'Import.sol' }); await verify() })
      assert.equal(h.approvals(), 0)
      current = 'Later.sol'
      await assert.rejects(verify(), /source inputs/)
    })
  }
}

test('QA197 Nov05 singular compiler error still refuses a private imported source', async () => {
  const h = fixture()
  recordCompilerDiagnostics({ error: { formattedMessage: diagnostic } }, { target: 'Public.sol', sources: { 'Public.sol': { content: publicSource }, 'Import.sol': { content: 'const password="QaPrivateDiagnostic2026";' } } })
  await assert.rejects(load()(h.host, { diagnostic }), /Credential and wallet/)
})
