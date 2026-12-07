/* Copyright 2026 [TronIDE]. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const source = fs.readFileSync(path.resolve(__dirname, '../../../libs/remix-code-reader/src/components/Chat/index.js'), 'utf8')
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
const load = name => import(`../../../libs/remix-code-reader/src/services/${name}.js`)

// Real producer branches and complete adapter/runtime; only plugin services
// and user approval are deterministic boundaries. No copied status rules.
async function run (tool, target, current, mode = 'success') {
  const start = source.indexOf(`    if (name === '${tool}') {`, source.indexOf('  _executeAiTool ='))
  const end = source.indexOf("    if (name === '", start + 8)
  assert.ok(start > 0 && end > start)
  const execute = new AsyncFunction('name', 'input', 'uiMessage', 'const { plugin } = this.props;\n' + source.slice(start, end))
  const effects = []
  const host = {
    props: {
      plugin: {
        call: async (_plugin, method, ...args) => {
          if (method === 'getWorkspaces') return [current, 'next']
          if (method === 'getCurrentWorkspace') return { name: current }
          if (method === 'branches') return [current, 'next']
          if (method === 'status') return []
          assert.ok(['saveCurrentFileChecked', 'setWorkspace', 'checkout'].includes(method), method)
          effects.push(method)
          if (mode === 'throw' && method !== 'saveCurrentFileChecked') throw new Error('storage offline')
        }
      }
    },
    _revealPlugin: async () => {},
    _confirmToolAction: async () => { effects.push('confirm'); return mode !== 'reject' },
    _withApprovedWorkspaceTransition: async (_target, action) => action(),
    _gitConfirmationContext: async () => ({ workspace: 'qa', branch: current }),
    _gitConfirmationScopeError: async () => null,
    _withGitConfirmationContext: value => value
  }
  const { canonicalizeAIToolExecutionResult } = await load('aiToolExecutionResult')
  const { AITaskRuntime, deriveAITaskStatusFromEvents } = await load('aiTaskRuntime')
  const { getAIToolPolicy } = await load('aiToolPolicies')
  const events = []
  const runtime = new AITaskRuntime({
    onEvent: event => events.push(event),
    executeTool: async (name, input) => canonicalizeAIToolExecutionResult(name, await execute.call(host, name, input, text => text))
  })
  const result = await runtime.runStep({ taskId: 'current-target', stepId: 'one', toolName: tool, input: tool === 'switch_workspace' ? { name: target } : { branch: target }, policy: getAIToolPolicy(tool) })
  return { ...result, effects, taskStatus: deriveAITaskStatusFromEvents(events) }
}

for (const tool of ['switch_workspace', 'git_checkout']) {
  test('QA250 #59 ' + tool + ' current target is a successful no-op in the real task runtime', async () => {
    for (const current of ['main', 'offline-timed-out', 'Could-not-prove']) {
      const outcome = await run(tool, current, current)
      assert.equal(outcome.result.ok, true, current)
      assert.equal(outcome.step.status, 'succeeded', current)
      assert.equal(outcome.taskStatus, 'succeeded', current)
      assert.match(outcome.result.summary, /^Already on /)
      assert.deepEqual(outcome.effects, [], 'no approval, save, transition or checkout')
    }
  })
  test('QA250 #59 ' + tool + ' different targets preserve real switch, rejection and failure', async () => {
    const switched = await run(tool, 'next', 'main')
    assert.equal(switched.result.ok, true)
    assert.equal(switched.taskStatus, 'succeeded')
    assert.ok(switched.effects.includes(tool === 'switch_workspace' ? 'setWorkspace' : 'checkout'))
    for (const [target, mode] of [['', 'success'], ['missing', 'success'], ['next', 'reject'], ['next', 'throw']]) {
      const outcome = await run(tool, target, 'main', mode)
      assert.equal(outcome.result.ok, false, target + ': ' + mode)
      assert.notEqual(outcome.taskStatus, 'succeeded')
      if (!target || target === 'missing') assert.deepEqual(outcome.effects, [])
      if (mode === 'reject') assert.equal(outcome.result.code, 'USER_REJECTED')
    }
  })
}

test('QA250 #59 no-op acceptance is scoped to the matching tool and preserves structured failures', async () => {
  const { canonicalizeAIToolExecutionResult: canonicalize } = await load('aiToolExecutionResult')
  for (const [tool, summary] of [
    ['switch_workspace', 'Already on branch "main".'],
    ['git_checkout', 'Already on workspace "main".'],
    ['create_workspace', 'Already on workspace "main".'],
    ['git_checkout', 'Already on main'],
    ['switch_workspace', 'Not already on workspace "main".'],
    ['deploy_contract', 'Deployed a contract without canonical evidence.'],
    ['git_stage', 'Staged 1 file(s); failed: other.txt (storage offline).'],
    ['git_stage_all', 'Staged 1 file(s); failed: other.txt (storage offline).']
  ]) assert.equal(canonicalize(tool, summary).ok, false, summary)
  for (const tool of ['git_stage', 'git_stage_all']) assert.equal(canonicalize(tool, 'Staged 1 file(s).').ok, true)
  const { createToolErrorResult } = await load('aiTaskProtocol')
  for (const tool of ['switch_workspace', 'git_checkout']) {
    const failed = createToolErrorResult({ code: 'STATE_CHANGED', summary: 'Already on workspace "main". State changed before completion.' })
    assert.equal(canonicalize(tool, failed).ok, false)
    assert.equal(canonicalize(tool, failed).code, 'STATE_CHANGED')
  }
})
