/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const load = name => import(`../../../libs/remix-code-reader/src/services/${name}.js`)
const chat = fs.readFileSync(path.resolve(__dirname, '../../../libs/remix-code-reader/src/components/Chat/index.js'), 'utf8')
function allocator (host, taskId, pendingTask, helper) {
  const begin = chat.indexOf('    this._activeAiTaskUncertain = initialChainWriteUncertain')
  const end = chat.indexOf('    const runtime = new AITaskRuntime', begin)
  const expression = chat.slice(chat.indexOf('const run = await runtime.runStep', end)).match(/stepId: (.*),/)[1]
  const setup = chat.slice(chat.indexOf('\n', begin) + 1, end)
  // eslint-disable-next-line no-new-func -- Execute bounded repository source, never model or user text.
  return new Function('taskId', 'pendingTask', 'createAITaskStepIdAllocator', setup + '\nreturn () => ' + expression).call(host, taskId, pendingTask, helper)
}
async function continueTask (record, runtime) {
  const start = chat.indexOf('  _continueAiTask = async (record) => {')
  const body = chat.slice(start + '  _continueAiTask = async (record) => {'.length, chat.indexOf('\n  _exportAiTaskDiagnostic', start)).trim().replace(/}$/, '')
  const host = { state: {}, _aiTaskEvents: [], _wsName: async () => 'qa265', _taskWorkspaceNotice: () => null, setState: () => {} }
  await new (Object.getPrototypeOf(async function () {}).constructor)('record', 'restoreAITaskEntry', 'hasUnresolvedChainWrite', body).call(host, record, () => null, runtime.hasUnresolvedChainWrite)
  return host
}
for (const maxEvents of [199, 200, 201]) {
  test('QA265 real Chat Continue and reload retain unknown step after event truncation at ' + maxEvents, async () => {
    const storage = await load('aiTaskStorage'); const runtime = await load('aiTaskRuntime'); const protocol = await load('aiTaskProtocol'); const policies = await load('aiToolPolicies')
    let helper
    try { helper = (await load('aiTaskStepIdentity')).createAITaskStepIdAllocator } catch (error) { if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error }
    const values = new Map(); const driver = { getItem: async k => values.get(k), setItem: async (k, v) => values.set(k, v), removeItem: async k => values.delete(k) }
    const taskId = 'qa265-task'; let store = new storage.AITaskStore({ driver, maxEvents })
    await store.recordEvent({ type: 'task.created', task: { taskId, goal: 'Read and deploy', workspace: 'qa265', status: 'uncertain' }, at: 1 })
    let writes = 0
    const makeRuntime = uncertain => new runtime.AITaskRuntime({
      initialChainWriteUncertain: uncertain,
      onEvent: event => store.recordEvent(event),
      executeTool: name => {
        if (name === 'deploy_contract') { writes++; return protocol.createToolErrorResult({ code: 'TX_UNKNOWN', summary: 'Unknown synthetic transaction', uncertainty: 'Keep original hash', artifacts: [{ type: 'transaction', ref: 'a'.repeat(64) }] }) }
        return protocol.createToolSuccessResult({ summary: 'Read-only success' })
      }
    })
    const run = (runner, id, name) => runner.runStep({ taskId, stepId: id, toolName: name, input: {}, policy: policies.getAIToolPolicy(name) })
    const initial = makeRuntime(false)
    for (let i = 1; i <= 70; i++) await run(initial, `${taskId}-step-${i}`, i === 70 ? 'deploy_contract' : 'get_environment')
    let record = (await store.flush()).tasks[0]
    assert.equal(record.events.length, maxEvents)
    const original = structuredClone(record.steps)
    assert.equal(runtime.hasUnresolvedChainWrite(record.steps), true)
    for (let cycle = 0; cycle < 3; cycle++) {
      const host = await continueTask(record, runtime)
      const next = allocator(host, taskId, host._pendingAiTask, helper)
      const resumed = makeRuntime(host._pendingAiTask.chainWriteUncertain)
      for (let i = 0; i < 4; i++) assert.equal((await run(resumed, next(), 'get_environment')).result.ok, true)
      record = (await store.flush()).tasks[0]
      assert.deepEqual(record.steps.slice(0, 70), original, 'Continue must not overwrite any earlier step')
      assert.equal(record.steps.length, 70 + 4 * (cycle + 1))
      store = new storage.AITaskStore({ driver, maxEvents }); record = (await store.initialize()).tasks[0]
      assert.equal(runtime.hasUnresolvedChainWrite(record.steps), true, 'reload must retain the chain-write latch')
    }
    const host = await continueTask(record, runtime); const next = allocator(host, taskId, host._pendingAiTask, helper)
    const blocked = await run(makeRuntime(host._pendingAiTask.chainWriteUncertain), next(), 'deploy_contract')
    assert.equal(blocked.result.ok, false); assert.equal(writes, 1, 'no second executor call may reach signing')
  })
}

test('QA265 duplicate lifecycle cannot overwrite a completed unknown step', async () => {
  const { reduceAITaskRecord: reduce } = await load('aiTaskStorage')
  let record = reduce(null, { type: 'step.finished', taskId: 'task', stepId: 'same', toolName: 'deploy_contract', riskLevel: 'R3', sideEffect: 'chain', status: 'uncertain', result: { ok: false, code: 'TX_UNKNOWN', summary: 'Original unknown' } }, 1)
  const original = structuredClone(record.steps)
  for (const type of ['step.planned', 'step.started', 'step.finished']) record = reduce(record, { type, taskId: 'task', stepId: 'same', toolName: 'get_environment', status: 'succeeded', riskLevel: 'R0', sideEffect: 'none', result: { ok: true, summary: 'Unrelated read' } }, 2)
  assert.deepEqual(record.steps, original)
  assert.equal(record.events.length, 4, 'retain duplicate events for diagnosis, not destructive reduction')
})
test('QA265 allocator preserves exact IDs, gaps, old IDs and in-memory high water', async () => {
  const { createAITaskStepIdAllocator: create } = await load('aiTaskStepIdentity')
  const steps = ['task-step-9', 'task-step-00070', 'old-legacy-id', 'other-step-999', 'task-step-x'].map(stepId => ({ stepId }))
  const next = create('task', { steps }, [{ stepId: 'task-step-71' }]); assert.equal(next(), 'task-step-72'); assert.equal(next(), 'task-step-73')
  const resumed = create('task', { stepIdHighWater: next.highWater() }, []); assert.equal(resumed(), 'task-step-74')
  for (const value of ['9007199254740990', '9007199254740991', '9007199254740992']) {
    const next = create('task', { steps: [{ stepId: 'task-step-' + value }] }, [])
    assert.equal(next(), 'task-step-' + (BigInt(value) + 1n).toString())
  }
  for (const malformed of [null, NaN, {}, '-1', '1.5', 'NaN']) assert.equal(create('task', { stepIdHighWater: malformed }, [])(), 'task-step-1')
})
test('QA265 storage ID length boundary is fail-closed before truncation can collide', async () => {
  const { createAITaskStepIdAllocator: create } = await load('aiTaskStepIdentity')
  for (const length of [499, 500, 501]) {
    const taskId = 't'; const suffix = '1'.repeat(length - 't-step-'.length)
    const next = create(taskId, { steps: [{ stepId: 't-step-' + suffix }] }, [])
    if (length <= 500) assert.equal(next().length, length)
    else assert.throws(next, /identity limit/)
  }
})

test('QA265 199/200/201 retained-input events cannot change a durable allocation', async () => {
  const { createAITaskStepIdAllocator: create } = await load('aiTaskStepIdentity')
  for (const count of [199, 200, 201]) {
    const events = Array.from({ length: count }, (_, i) => ({ taskId: 'task', type: i === 0 ? 'step.planned' : 'model.route.selected', stepId: i === 0 ? 'task-step-1' : undefined }))
    const next = create('task', { steps: [{ stepId: 'task-step-70' }] }, events.slice(-200))
    assert.equal(next(), 'task-step-71', 'retaining or dropping the oldest planned event changes no identity')
  }
})
test('QA265 known success and failure stay unlocked and cannot be rewritten by duplicate finishes', async () => {
  const { reduceAITaskRecord: reduce } = await load('aiTaskStorage'); const { hasUnresolvedChainWrite } = await load('aiTaskRuntime')
  for (const status of ['succeeded', 'failed']) {
    const original = reduce(null, { type: 'step.finished', taskId: 'task', stepId: 'one', toolName: 'deploy_contract', status, riskLevel: 'R3', sideEffect: 'chain', result: { ok: status === 'succeeded', code: status === 'succeeded' ? 'OK' : 'EXECUTION_REVERTED' } }, 1)
    const result = reduce(original, { type: 'step.finished', taskId: 'task', stepId: 'one', toolName: 'deploy_contract', status: 'uncertain', result: { ok: false, code: 'TX_UNKNOWN' } }, 2)
    assert.deepEqual(result.steps, original.steps); assert.equal(hasUnresolvedChainWrite(result.steps), false)
  }
})
