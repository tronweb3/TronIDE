/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'
import { AITaskRuntime } from './src/services/aiTaskRuntime.js'
import { AITaskWriteLock } from './src/services/aiWriteLock.js'
import { getAIToolPolicy } from './src/services/aiToolPolicies.js'
import { AI_TOOL_ERROR_CODE, createToolErrorResult, createToolSuccessResult } from './src/services/aiTaskProtocol.js'

const source = fs.readFileSync(new URL('./src/components/Chat/index.js', import.meta.url), 'utf8')
const ast = ts.createSourceFile('Chat.jsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JSX)
let prepare; let execute
function visit (node) {
  if (ts.isPropertyDeclaration(node) && node.name.getText(ast) === '_prepareMcpTool') prepare = node.getText(ast)
  if (ts.isPropertyAssignment(node) && node.name.getText(ast) === 'executeTool' && node.initializer.getText(ast).includes('this._recordBankOfAIToolCall')) execute = node.initializer.getText(ast)
  ts.forEachChild(node, visit)
}
visit(ast)
assert.ok(prepare && execute, 'exercise the production preparation and model-tool callback')
const code = ts.transpileModule(`class Fixture { ${prepare}; run = ${execute} }; module.exports = Fixture`, { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText
function fixture () {
  let release; let loaded
  const began = new Promise(resolve => { loaded = resolve })
  const moduleReady = new Promise(resolve => { release = resolve })
  let constructions = 0; let saves = 0
  class MCPConnectionManager { constructor () { constructions++ } }
  const lock = new AITaskWriteLock()
  const events = []
  const runtime = new AITaskRuntime({
    onEvent: event => events.push(event),
    executeTool: async (name, input, context) => {
      const result = lock.acquire({ taskId: context.taskId, toolName: name, context: { workspace: 'A' } })
      assert.equal(result.ok, true, 'a fresh operation must not inherit a cancelled preparation lease')
      saves++
      lock.release(context.taskId)
      return createToolSuccessResult({ summary: 'Registered fixture metadata' })
    }
  })
  const box = {
    module: { exports: {} },
    require: () => { loaded(); return moduleReady },
    runtime,
    requestConfig: { revision: 1 },
    taskId: 'prepared-task',
    stepNumber: 0,
    taskEntry: null,
    workspace: 'A',
    key: 1,
    workspaceTools: [{ name: 'add_mcp_connection' }],
    documentationResults: [],
    getAIToolPolicy,
    AI_TOOL_ERROR_CODE,
    createToolErrorResult
  }
  vm.runInNewContext(code, box)
  const host = new box.module.exports()
  host._aiAbort = new AbortController()
  host._aiRequestConfigRevision = 1
  host._wsName = async () => 'A'
  host._recordBankOfAIToolCall = () => {}
  host._aiToolEvidence = { record () {} }
  return { host, began, release: () => release({ MCPConnectionManager }), lock, events, counts: () => ({ constructions, saves }) }
}
test('Stop during cold MCP preparation never enters a write step or leaves a lease; a fresh action succeeds', async () => {
  const f = fixture()
  const pending = f.host.run('add_mcp_connection', {})
  await f.began
  f.host._aiAbort.abort()
  await assert.rejects(pending, error => error.name === 'AbortError')
  assert.equal(f.lock.snapshot(), null)
  assert.equal(f.events.length, 0, 'dependency preparation must precede Runtime step planning')
  assert.deepEqual(f.counts(), { constructions: 0, saves: 0 })
  f.release()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.host._mcpConnectionManager, undefined, 'late load does not revive the stopped preparation')
  f.host._aiAbort = new AbortController()
  assert.equal((await f.host.run('add_mcp_connection', {})).ok, true)
  assert.deepEqual(f.counts(), { constructions: 1, saves: 1 })
  assert.equal(f.events.at(-1).status, 'succeeded')
  assert.equal(f.lock.snapshot(), null)
  assert.equal((await f.host.run('add_mcp_connection', {})).ok, true, 'warm normal control remains usable')
  assert.deepEqual(f.counts(), { constructions: 1, saves: 2 })
})
test('Workspace changed during MCP preparation is rejected before the write runtime', async () => {
  const f = fixture(); const pending = f.host.run('add_mcp_connection', {})
  await f.began; f.host._wsName = async () => 'B'; f.release()
  assert.equal((await pending).code, 'STATE_CHANGED')
  assert.equal(f.events.length, 0)
  assert.equal(f.lock.snapshot(), null)
  assert.equal(f.counts().saves, 0)
})
test('Replacing the active request during preparation cannot start the stale tool', async () => {
  const f = fixture(); const pending = f.host.run('add_mcp_connection', {})
  await f.began; f.host._aiAbort = new AbortController(); f.release()
  await assert.rejects(pending, error => error.name === 'AbortError')
  assert.equal(f.events.length, 0)
  assert.equal(f.counts().saves, 0)
})
