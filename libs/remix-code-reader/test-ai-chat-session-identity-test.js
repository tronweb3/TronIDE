/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'
const source = fs.readFileSync(new URL('./src/components/Chat/index.js', import.meta.url), 'utf8')
const ast = ts.createSourceFile('Chat.jsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JSX)
const names = new Set(['getChatGPTAnswer', '_setResponseNotice', 'setNewSession', '_nextChatKey'])
const methods = []
function visit (node) {
  if (ts.isPropertyDeclaration(node) && names.has(node.name.getText(ast))) methods.push(node.getText(ast))
  ts.forEachChild(node, visit)
}
visit(ast)
const code = ts.transpileModule('class Fixture { ' + methods.join('\n') + ' }; module.exports = Fixture;', { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React } }).outputText
function fixture () {
  let started; let finish; let callbacks
  const began = new Promise(resolve => { started = resolve })
  const held = new Promise(resolve => { finish = resolve })
  const box = {
    module: { exports: {} },
    AbortController,
    isLocalAIProvider: () => false,
    modelRequestIssue: () => null,
    WORKSPACE_ACTION_VENDORS: [],
    cloneDeep: structuredClone,
    aiResponseNoticeMessage: id => id === 'stopped' ? 'Stopped.' : null,
    createChatStream: options => { callbacks = options; return { fetchStreamData: () => { started(); return held } } }
  }
  vm.runInNewContext(code, box)
  const host = new box.module.exports()
  host.props = { maxCodeLength: 20000 }
  host.state = { chatList: [{ chatKey: 1, type: '0', text: 'Pending original question' }], gptv: 'model-A' }
  host.chatHistoryUnavailable = () => false
  host._captureAiRequestConfig = () => ({ apiKey: 'synthetic-only', aiModelVendor: 'Bank of AI', gptv: 'model-A', context: 'none', revision: 1 })
  host._aiRequestConfigRevision = 1
  host._resolveAiRoute = value => value
  host.handleState = async () => {}
  host.getSessionMessages = () => []
  host._createProviderRequestObserver = () => () => {}
  host.storageChatList = () => {}
  host._aiToolEvidence = { clear () {} }
  host._aiBudget = { reset: () => ({}) }
  host.setState = (next, callback) => { Object.assign(host.state, typeof next === 'function' ? next(host.state) : next); callback?.() }
  return { host, began, finish, stop: () => callbacks.setResponseNotice('stopped') }
}
test('A normal stop stays attached to its original model and question', async () => {
  const f = fixture(); const request = f.host.getChatGPTAnswer('Pending original question')
  await f.began; f.stop(); f.finish(); await request
  assert.equal(f.host.state.chatList[1].type, '1')
  assert.equal(f.host.state.chatList[1].responseNoticeId, 'stopped')
  assert.equal(f.host.state.chatList[1].gptv, 'model-A')
})
test('A pending response reserves a unique identity before a model change creates the next session', async () => {
  const f = fixture(); const request = f.host.getChatGPTAnswer('Pending original question')
  await f.began
  f.host.state.gptv = 'model-B'
  f.host.setNewSession()
  f.stop(); f.finish(); await request
  const records = f.host.state.chatList
  assert.deepEqual(Array.from(records, item => item.type), ['0', '1', '-1'])
  assert.equal(records[1].responseNoticeId, 'stopped')
  assert.equal(records[1].gptv, 'model-A', 'cancelled request must not inherit its replacement model label')
  assert.equal(new Set(records.map(item => item.chatKey)).size, records.length)
  assert.equal(records[2].responseNoticeId, undefined, 'session separator is not a response')
})
