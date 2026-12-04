/*
 * Copyright 2026 [TronIDE]
 * Licensed under the Apache License, Version 2.0.
 */

'use strict'

import test from 'node:test'
import assert from 'node:assert/strict'

const protocolPromise = import('./src/services/agentWorkspaceProtocol.js')
const storagePromise = import('./src/services/agentWorkspaceStorage.js')

function memoryDriver (initial = {}) {
  const values = new Map(Object.entries(initial))
  return {
    values,
    async getItem (key) { return values.has(key) ? values.get(key) : null },
    async setItem (key, value) { values.set(key, value); return value },
    async removeItem (key) { values.delete(key) }
  }
}

test('Agent Workspace protocol separates session, run, and immutable artifact identities', async () => {
  const protocol = await protocolPromise
  const session = protocol.createAgentSession({ sessionId: 'session-1', workspaceId: 'workspace-1', channel: 'chat', now: 10 })
  const idle = protocol.transitionAgentSession(session, protocol.AGENT_SESSION_STATUS.IDLE, 11)
  const run = protocol.createAgentTaskRun({ runId: 'run-1', taskId: 'task-1', sessionId: session.sessionId, attempt: 1, now: 12 })
  const artifact = protocol.createAgentArtifact({
    artifactId: 'artifact-1',
    kind: 'transaction',
    label: 'Receipt',
    locator: 'https://example.test/tx?token=do-not-store',
    producer: { taskId: 'task-1', runId: run.runId, stepId: 'step-1' },
    now: 13
  })
  const redactedLabel = protocol.createAgentArtifact({
    artifactId: 'artifact-2',
    kind: 'url',
    locator: 'workspace://opaque?token=do-not-store',
    now: 15
  })
  const link = protocol.createAgentArtifactLink({ artifactId: artifact.artifactId, taskId: 'task-1', runId: run.runId, stepId: 'step-1', role: 'evidence', now: 14 })

  assert.equal(idle.status, 'idle')
  assert.equal(run.sessionId, session.sessionId)
  assert.equal(artifact.producer.stepId, 'step-1')
  assert.match(artifact.locator, /token=%5Bredacted%5D/)
  assert.match(redactedLabel.label, /token=%5Bredacted%5D/)
  assert.equal(link.role, 'evidence')
  assert.equal(Object.isFrozen(session), true)
  assert.throws(() => protocol.transitionAgentTaskRun({ ...run, status: 'succeeded' }, 'running', 16), /Invalid task run transition/)
  assert.throws(() => protocol.normalizeAgentEvent({ eventId: 'bad-time', at: -1 }, { now: 17 }), /event\.at must be a non-negative/)
})

test('Agent Workspace store persists task events and first-class artifact records without result data', async () => {
  const storage = await storagePromise
  const driver = memoryDriver()
  const store = new storage.AgentWorkspaceStore({ driver, now: () => 100 })
  await store.initialize()
  await store.createSession({ sessionId: 'session-2', workspaceId: 'workspace-2', now: 1 })
  await store.startRun({ runId: 'run-2', taskId: 'task-2', sessionId: 'session-2', now: 2 })
  await store.recordEvent({
    eventId: 'event-1',
    type: 'task.created',
    taskId: 'task-2',
    runId: 'run-2',
    sessionId: 'session-2',
    status: 'running',
    task: { taskId: 'task-2', goal: 'Compile Storage', source: 'chat', status: 'running', createdAt: 3, updatedAt: 3 },
    at: 3
  })
  await store.recordEvent({
    eventId: 'event-2',
    type: 'step.finished',
    taskId: 'task-2',
    runId: 'run-2',
    sessionId: 'session-2',
    stepId: 'step-1',
    toolName: 'compile_contract',
    status: 'succeeded',
    riskLevel: 'R0',
    sideEffect: 'none',
    result: {
      ok: true,
      code: 'OK',
      summary: 'Compiled successfully',
      data: { source: 'must not persist' },
      artifacts: [{ type: 'build', label: 'Storage.json', ref: 'workspace://contracts/artifacts/Storage.json', contentHash: 'sha256:abc' }]
    },
    at: 4
  })
  await store.recordEvent({
    eventId: 'event-3',
    type: 'task.finished',
    taskId: 'task-2',
    runId: 'run-2',
    sessionId: 'session-2',
    task: { taskId: 'task-2', status: 'succeeded' },
    at: 5
  })
  await store.recordEvent({ eventId: 'event-3', type: 'task.finished', taskId: 'task-2', status: 'succeeded', at: 6 })

  const task = await store.getTask('task-2')
  const artifacts = await store.listArtifacts({ taskId: 'task-2' })
  const run = await store.getRun('run-2')

  assert.equal(task.status, 'succeeded')
  assert.equal(task.steps[0].result.summary, 'Compiled successfully')
  assert.equal('data' in task.steps[0].result, false)
  assert.equal(task.artifacts.length, 1)
  assert.equal(artifacts[0].kind, 'compile')
  assert.equal(artifacts[0].contentHash, 'sha256:abc')
  assert.equal(run.status, 'succeeded')
  assert.equal(task.eventIds.length, 3, 'duplicate event IDs are idempotent')

  const reloaded = new storage.AgentWorkspaceStore({ driver, now: () => 101 })
  await reloaded.initialize()
  assert.equal((await reloaded.getTask('task-2')).status, 'succeeded', 'index survives a new store instance')
  assert.equal((await reloaded.listArtifacts({ taskId: 'task-2' })).length, 1)
})

test('uncertain chain runs remain recoverable from a later Agent Session', async () => {
  const storage = await storagePromise
  const driver = memoryDriver()
  const first = new storage.AgentWorkspaceStore({ driver, now: () => 200 })
  await first.createSession({ sessionId: 'session-3', workspaceId: 'workspace-3', now: 1 })
  await first.startRun({ runId: 'run-3', taskId: 'task-3', sessionId: 'session-3', now: 2 })
  await first.recordEvent({ eventId: 'event-uncertain-task', type: 'task.created', taskId: 'task-3', runId: 'run-3', sessionId: 'session-3', status: 'running', task: { taskId: 'task-3', goal: 'Deploy safely', status: 'running', createdAt: 2, updatedAt: 2 }, at: 2 })
  await first.recordEvent({
    eventId: 'event-uncertain-step',
    type: 'step.finished',
    taskId: 'task-3',
    runId: 'run-3',
    sessionId: 'session-3',
    stepId: 'deploy-1',
    toolName: 'deploy_contract',
    status: 'uncertain',
    riskLevel: 'R3',
    sideEffect: 'chain',
    result: { ok: false, code: 'TX_UNKNOWN', summary: 'Broadcast outcome unknown.', uncertainty: 'Resolve the original hash before retrying.' },
    at: 3
  })
  await first.recordEvent({ eventId: 'event-uncertain-finished', type: 'task.finished', taskId: 'task-3', runId: 'run-3', sessionId: 'session-3', status: 'uncertain', at: 4 })
  await first.closeSession('session-3', 'closed')

  const second = new storage.AgentWorkspaceStore({ driver, now: () => 300 })
  await second.initialize()
  await second.createSession({ sessionId: 'session-4', workspaceId: 'workspace-3', now: 5 })
  await second.startRun({ runId: 'run-4', taskId: 'task-3', sessionId: 'session-4', attempt: 2, now: 6 })
  await second.recordEvent({ eventId: 'event-resume', type: 'task.resumed', taskId: 'task-3', runId: 'run-4', sessionId: 'session-4', status: 'running', at: 7 })

  const task = await second.getTask('task-3')
  const oldRun = await second.getRun('run-3')
  const newRun = await second.getRun('run-4')
  assert.equal(task.lastAttachedSessionId, 'session-4')
  assert.equal(task.runIds.length, 2)
  assert.equal(task.steps[0].status, 'uncertain')
  assert.equal(oldRun.status, 'uncertain')
  assert.equal(newRun.status, 'running')
})

test('legacy task records can be imported idempotently into the Agent Workspace store', async () => {
  const storage = await storagePromise
  const driver = memoryDriver()
  const store = new storage.AgentWorkspaceStore({ driver, now: () => 400 })
  const records = [{
    task: { taskId: 'legacy-task', goal: 'Legacy compile', source: 'chat', status: 'succeeded', createdAt: 1, updatedAt: 2 },
    steps: [{ stepId: 'legacy-step', toolName: 'compile_contract', status: 'succeeded', result: { ok: true, summary: 'done', data: { secret: 'must not persist' } } }],
    artifacts: [{ type: 'build', label: 'Legacy artifact', ref: 'workspace://legacy.json' }]
  }]
  await store.importLegacyTaskRecords(records, { sessionId: 'legacy-session' })
  await store.importLegacyTaskRecords(records, { sessionId: 'legacy-session' })
  const task = await store.getTask('legacy-task')
  const artifacts = await store.listArtifacts({ taskId: 'legacy-task' })
  assert.equal(task.goal, 'Legacy compile')
  assert.equal(task.steps.length, 1)
  assert.equal('data' in task.steps[0].result, false)
  assert.equal(artifacts.length, 1)
})

test('bounded collections evict old event payloads from the driver', async () => {
  const storage = await storagePromise
  const driver = memoryDriver()
  const store = new storage.AgentWorkspaceStore({ driver, maxEvents: 2, now: () => 500 })
  await store.recordEvent({ eventId: 'event-retain-1', type: 'diagnostic', at: 1 })
  await store.recordEvent({ eventId: 'event-retain-2', type: 'diagnostic', at: 2 })
  await store.recordEvent({ eventId: 'event-retain-3', type: 'diagnostic', at: 3 })
  assert.equal(driver.values.has('tronide.agent.workspace.v1.events.event-retain-1'), false)
  assert.deepEqual((await store.snapshot()).index.events, ['event-retain-2', 'event-retain-3'])
})
