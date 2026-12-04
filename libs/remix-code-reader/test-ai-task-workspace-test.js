/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'
const source = fs.readFileSync(new URL('./src/components/Chat/index.js', import.meta.url), 'utf8')
const ast = ts.createSourceFile('Chat.jsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JSX)
const names = new Set(['_taskWorkspaceNotice', '_continueAiTask', 'runWorkspaceToolChat', '_nextChatKey'])
const methods = []
function visit (node) {
  if (ts.isPropertyDeclaration(node) && names.has(node.name.getText(ast))) methods.push(node.getText(ast))
  ts.forEachChild(node, visit)
}
visit(ast)
const code = ts.transpileModule('class Fixture { ' + methods.join('\n') + ' }; module.exports = Fixture;', { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React } }).outputText
function fixture () {
  const box = {
    module: { exports: {} },
    setTimeout: () => {},
    AbortController,
    uiMessage: (message, values) => ({ message, values }),
    restoreAITaskEntry: () => null,
    hasUnresolvedChainWrite: () => false,
    getAIWorkspaceToolsForConfig: () => [],
    AI_WORKSPACE_TOOLS: [],
    buildAIWorkspaceToolsNote: () => '',
    AI_TASK_STATUS: { PLANNED: 'planned', RUNNING: 'running', WAITING_FOR_USER: 'waiting_for_user', FAILED: 'failed', UNCERTAIN: 'uncertain' }
  }
  vm.runInNewContext(code, box)
  const host = new box.module.exports()
  host.state = { loading: false, loadingCompleted: false, chatList: [], myIssueList: [], value: 'Existing draft' }
  host._aiTaskEvents = [{ taskId: 'untouched', type: 'task.created' }]
  host._wsName = async () => 'A'
  host.setState = next => Object.assign(host.state, typeof next === 'function' ? next(host.state) : next)
  host.handleState = (key, value) => { host.state[key] = value }
  return host
}
const record = () => ({ task: { taskId: 'task-A', goal: 'Inspect A', workspace: 'A', status: 'failed' }, events: [{ taskId: 'task-A', type: 'task.finished' }] })
test('Continue preserves same-workspace task ID, events and goal', async () => {
  const host = fixture(); const original = record()
  await host._continueAiTask(original)
  assert.equal(host._pendingAiTask.task, original.task)
  assert.equal(host.state.value, 'Inspect A')
  assert.equal(host._aiTaskEvents.length, 2)
})
for (const workspace of ['B', '']) {
  test(`Continue rejects ${workspace || 'unknown'} workspace without changing original task, events or draft`, async () => {
    const host = fixture(); const original = record(); const originalJson = JSON.stringify(original)
    host._wsName = async () => workspace
    host._pendingAiTask = { task: original.task }
    await host._continueAiTask(original)
    assert.equal(host._pendingAiTask.task, original.task)
    assert.equal(host.state.value, 'Existing draft')
    assert.equal(host._aiTaskEvents.length, 1)
    assert.equal(host.state.reminder.values.workspace, 'A')
    assert.match(host.state.reminder.message, /New chat to start here/)
    assert.equal(JSON.stringify(original), originalJson)
  })
}
test('Workspace change after Continue is rejected before model request or task resumption', async () => {
  const host = fixture(); const original = record()
  await host._continueAiTask(original)
  host._wsName = async () => 'B'
  host.state.value = ''
  const previous = { chatKey: 1, type: '0', text: 'Earlier question' }
  const unsent = { chatKey: 2, type: '0', text: 'Continue A' }
  host.state.chatList = [previous, unsent, { loading: true }]
  host.state.myIssueList = [previous, unsent]
  await host.runWorkspaceToolChat('Current file context\nContinue A', null, { route: {} }, unsent)
  assert.equal(host._pendingAiTask.task, original.task)
  assert.equal(host.state.value, 'Continue A')
  assert.deepEqual(host.state.chatList, [previous])
  assert.deepEqual(host.state.myIssueList, [previous])
  assert.equal(host._activeAiTask, undefined)
  assert.equal(host._activeAgentRunId, undefined)
  assert.equal(host.state.loading, false)
  assert.equal(host.state.loadingCompleted, false)
  assert.equal(host.state.reminder.values.workspace, 'A')
  assert.equal(original.task.workspace, 'A')
})
test('a rejected retry does not remove the original historical question or a newer draft', async () => {
  const host = fixture()
  host._pendingAiTask = { task: record().task }
  host._wsName = async () => 'B'
  const previous = { chatKey: 1, type: '0', text: 'Earlier question' }
  host.state.chatList = [previous, { loading: true }]
  host.state.myIssueList = [previous]
  await host.runWorkspaceToolChat(previous.text, null, { route: {} })
  assert.deepEqual(host.state.chatList, [previous])
  assert.deepEqual(host.state.myIssueList, [previous])
  assert.equal(host.state.value, 'Existing draft')
})
