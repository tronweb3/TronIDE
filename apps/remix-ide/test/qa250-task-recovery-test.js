/* Copyright 2026 [TronIDE]. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const load = name => import(`../../../libs/remix-code-reader/src/services/${name}.js`)

async function fixture () {
  const { AITaskRuntime, deriveAITaskStatusFromEvents } = await load('aiTaskRuntime')
  const { getAIToolPolicy } = await load('aiToolPolicies')
  const { createToolErrorResult, createToolSuccessResult } = await load('aiTaskProtocol')
  const events = []; let next; let calls = 0; let step = 0
  const runtime = new AITaskRuntime({ onEvent: e => events.push(e), executeTool: () => { calls++; return typeof next === 'function' ? next() : next } })
  return {
    events,
    runtime,
    calls: () => calls,
    status: () => deriveAITaskStatusFromEvents(events, 'succeeded', { unresolvedChainWrite: runtime.chainWriteUncertain }),
    async run (outcome, { taskId = 'task', toolName = 'deploy_contract', input = { contract_name: 'Storage', args: [] }, expectedNetwork = 'nile', ...extra } = {}) {
      next = typeof outcome === 'function' ? outcome : outcome === 'OK' ? createToolSuccessResult({ summary: 'Deployed', data: { contractAddress: 'synthetic-address' } }) : createToolErrorResult({ code: outcome, summary: 'Synthetic ' + outcome, ...(outcome === 'TX_UNKNOWN' ? { uncertainty: 'Submission unresolved' } : {}) })
      return runtime.runStep({ taskId, stepId: 'step-' + ++step, toolName, input, expectedNetwork, policy: getAIToolPolicy(toolName), ...extra })
    }
  }
}

test('QA250 #61 real Chat pre-sign rejection then fresh approved deploy recovers task without erasing history', async () => {
  const chat = fs.readFileSync(path.resolve(__dirname, '../../../libs/remix-code-reader/src/components/Chat/index.js'), 'utf8')
  const start = chat.indexOf("    if (name === 'deploy_contract') {", chat.indexOf('  _executeAiTool ='))
  const end = chat.indexOf("    if (name === '", start + 8)
  assert.ok(start > 0 && end > start)
  const execute = new (Object.getPrototypeOf(async function () {}).constructor)('name', 'input', 'createToolSuccessResult', 'createToolErrorResult', 'AI_TOOL_ERROR_CODE', 'uiMessage', 'getAITaskNetworkIssue', 'const { plugin } = this.props;\n' + chat.slice(start, end))
  const protocol = await load('aiTaskProtocol'); const { getAITaskNetworkIssue } = await load('aiTaskEntries')
  const { canonicalizeAIToolExecutionResult } = await load('aiToolExecutionResult')
  let attempts = 0; let approvals = 0; let broadcasts = 0
  const target = {
    _revealPlugin: async () => {},
    _confirmToolAction: async () => { approvals++; return true },
    _confirmMainnetChainWrite: async () => true,
    props: {
      plugin: {
        call: async (_plugin, method) => {
          if (method === 'aiPreflightTransaction') return { ready: true, environment: { network: { id: 'nile' } } }
          if (++attempts === 1) return { ok: false, code: 'NOT_READY', phase: 'before_submission', nothingSent: true, message: 'Estimate expired; nothing was sent.' }
          broadcasts++; return { ok: true, address: 'TCrDi83pUoK17GbwxN1SckM3YNXzahWvoN', txHash: 'a'.repeat(64) }
        }
      }
    }
  }
  const input = { contract_name: 'Storage', args: [] }; const f = await fixture()
  const producer = () => execute.call(target, 'deploy_contract', input, protocol.createToolSuccessResult, protocol.createToolErrorResult, protocol.AI_TOOL_ERROR_CODE, value => value, getAITaskNetworkIssue).then(raw => canonicalizeAIToolExecutionResult('deploy_contract', raw))
  const first = await f.run(producer, { input }); const historical = JSON.stringify(f.events)
  assert.equal(first.step.status, 'waiting_for_user'); assert.equal(broadcasts, 0)
  const second = await f.run(producer, { input })
  assert.equal(second.result.ok, true); assert.equal(approvals, 2); assert.equal(broadcasts, 1)
  assert.equal(JSON.stringify(f.events.slice(0, 3)), historical, 'original event history is immutable')
  assert.equal(f.status(), 'succeeded', 'a proven successful retry discharges only its waiting predecessor')
})

test('QA250 #61 recovery requires same task/tool/network and exact structural input', async () => {
  const input = { contract_name: 'Storage', args: [{ z: 1, a: [2, 3] }], value: '0' }
  for (const changed of [
    { taskId: 'other' }, { toolName: 'get_environment' }, { expectedNetwork: 'shasta' },
    { input: { ...input, contract_name: 'Other' } }, { input: { ...input, value: '1' } },
    { input: { ...input, args: [{ z: 1, a: [3, 2] }] } }
  ]) {
    const f = await fixture(); await f.run('NOT_READY', { input }); await f.run('OK', { input, ...changed })
    assert.equal(f.status(), 'waiting_for_user', JSON.stringify(changed))
  }
  const f = await fixture(); await f.run('NOT_READY', { input })
  await f.run('OK', { input: { value: '0', args: [{ a: [2, 3], z: 1 }], contract_name: 'Storage' } })
  assert.equal(f.status(), 'succeeded', 'JSON object key order does not define a different operation')
})

test('QA250 #61 recovery handles repeated waits but not unrelated or later waits', async () => {
  for (const code of ['NOT_READY', 'NETWORK_UNAVAILABLE', 'WALLET_LOCKED']) {
    for (const count of [0, 1, 2]) {
      const f = await fixture(); for (let i = 0; i < count; i++) await f.run(code)
      await f.run('OK'); assert.equal(f.status(), 'succeeded', `${code} x${count}`)
      await f.run(code); assert.equal(f.status(), 'waiting_for_user', 'earlier success cannot recover a later refusal')
    }
  }
  const f = await fixture(); await f.run('NOT_READY', { input: { contract_name: 'Other' } }); await f.run('NOT_READY'); await f.run('OK')
  assert.equal(f.status(), 'waiting_for_user', 'a different pending operation remains pending')
})

test('QA250 #61 hard failures cancellation and chain uncertainty keep their existing precedence', async () => {
  for (const [code, expected] of [['INVALID_INPUT', 'failed'], ['USER_REJECTED', 'cancelled'], ['TX_UNKNOWN', 'uncertain']]) {
    const f = await fixture(); await f.run(code); await f.run('OK')
    assert.equal(f.status(), expected)
    assert.equal(f.calls(), code === 'TX_UNKNOWN' ? 1 : 2, 'uncertain chain write prevents another executor call')
  }
  const f = await fixture(); await f.run('NOT_READY'); await f.run('INVALID_INPUT', { toolName: 'read_file' }); await f.run('OK')
  assert.equal(f.status(), 'failed', 'unrelated failure is never erased by recovery')
})

test('QA250 #61 private input snapshot is not persisted and mutation cannot forge matching recovery', async () => {
  const f = await fixture(); const input = { contract_name: 'SYNTHETIC_PRIVATE_NAME', args: ['private-fixture-value'] }
  await f.run('NOT_READY', { input }); input.args[0] = 'changed'
  await f.run('OK', { input }); assert.equal(f.status(), 'waiting_for_user')
  assert.ok(!JSON.stringify(f.events).includes('private-fixture-value')); assert.ok(!JSON.stringify(f.events).includes('SYNTHETIC_PRIVATE_NAME'))
  await f.run('OK', { input: { contract_name: 'SYNTHETIC_PRIVATE_NAME', args: ['private-fixture-value'] } }); assert.equal(f.status(), 'succeeded')
})

test('QA250 #61 same input success that started before refusal does not claim to be its retry', async () => {
  const f = await fixture(); let finish; let started
  const ready = new Promise(resolve => { started = resolve })
  const earlier = f.run(() => new Promise(resolve => { finish = resolve; started() }))
  await ready
  await f.run('NOT_READY')
  finish((await load('aiTaskProtocol')).createToolSuccessResult({ summary: 'Earlier parallel request' }))
  await earlier
  assert.equal(f.status(), 'waiting_for_user')
})

test('QA250 #61 non-JSON inputs never collide with valid recovery identities', async () => {
  const cyclic = {}; cyclic.self = cyclic
  for (const input of [{ value: undefined }, { value: NaN }, { value: Infinity }, { value: () => 1 }, { value: Symbol('x') }, { value: 1n }, { value: new Date(0) }, { value: new Array(1) }, cyclic]) {
    const f = await fixture(); await f.run('NOT_READY', { input }); await f.run('OK', { input }); assert.equal(f.status(), 'waiting_for_user')
  }
})

test('QA250 #61 late results and out-of-order recovery references do not clear waiting', async () => {
  const { deriveAITaskStatusFromEvents } = await load('aiTaskRuntime')
  const waiting = { type: 'step.finished', taskId: 'task', stepId: 'waiting', status: 'waiting_for_user', result: { ok: false, code: 'NOT_READY' } }
  const success = { type: 'step.finished', taskId: 'task', stepId: 'success', status: 'succeeded', result: { ok: true }, recoveredSteps: ['waiting'] }
  for (const events of [[waiting, { ...success, type: 'step.late_result' }], [success, waiting], [waiting, { ...success, taskId: 'other' }]]) assert.equal(deriveAITaskStatusFromEvents(events), 'waiting_for_user')
  assert.equal(deriveAITaskStatusFromEvents([waiting, { ...success, result: { ok: false } }]), 'failed', 'inconsistent failure still dominates')
  assert.equal(deriveAITaskStatusFromEvents([waiting, success]), 'succeeded')
})
