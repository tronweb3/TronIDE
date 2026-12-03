'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { pathToFileURL } = require('node:url')
const root = require('node:path').resolve(__dirname, '../../..')
const service = name => import(pathToFileURL(root + '/libs/remix-code-reader/src/services/' + name + '.js').href)
const copy = x => x == null ? x : structuredClone(x)
function driver () {
  const data = new Map()
  return { data, getItem: async key => copy(data.get(key) ?? null), setItem: async (key, value) => { await new Promise(resolve => setImmediate(resolve)); data.set(key, copy(value)) }, removeItem: async key => { data.delete(key) }, keys: async () => [...data.keys()] }
}
const created = id => ({ type: 'task.created', task: { taskId: id, goal: 'Goal ' + id, status: 'planned', createdAt: 1, updatedAt: 1 }, at: 1 })
for (const concurrent of [false, true]) {
  test(`QA215 #17 two task stores preserve both tasks, concurrent=${concurrent}`, async () => {
    const { AITaskStore } = await service('aiTaskStorage'); const d = driver(); const a = new AITaskStore({ driver: d }); const b = new AITaskStore({ driver: d })
    await Promise.all([a.initialize(), b.initialize()])
    if (concurrent) await Promise.all([a.recordEvent(created('task-A')), b.recordEvent(created('task-B'))])
    else { await a.recordEvent(created('task-A')); await b.recordEvent(created('task-B')) }
    const reloaded = await new AITaskStore({ driver: d }).initialize()
    assert.deepEqual(reloaded.tasks.map(r => r.task.taskId).sort(), ['task-A', 'task-B'])
  })
}
test('QA215 #17 concurrent events for the same task retain both steps and original goal', async () => {
  const { AITaskStore } = await service('aiTaskStorage'); const d = driver(); const a = new AITaskStore({ driver: d }); const b = new AITaskStore({ driver: d })
  await a.recordEvent(created('same')); await b.initialize()
  await Promise.all([a.recordEvent({ taskId: 'same', stepId: 'A', type: 'step.finished', status: 'succeeded', result: { ok: true }, at: 2 }), b.recordEvent({ taskId: 'same', stepId: 'B', type: 'step.finished', status: 'failed', result: { ok: false }, at: 3 })])
  const reloaded = await new AITaskStore({ driver: d }).initialize()
  assert.equal(reloaded.tasks[0].task.goal, 'Goal same')
  assert.deepEqual(reloaded.tasks[0].steps.map(s => s.stepId).sort(), ['A', 'B'])
})
for (const concurrent of [false, true]) {
  test(`QA215 #17 two metrics stores keep 3 starts, concurrent=${concurrent}`, async () => {
    const { LocalAITaskMetrics } = await service('aiTaskMetrics'); const d = driver(); const a = new LocalAITaskMetrics({ driver: d }); const b = new LocalAITaskMetrics({ driver: d })
    await Promise.all([a.initialize(), b.initialize()]); const event = { type: 'task.started' }
    if (concurrent) await Promise.all([a.recordEvent(event), b.recordEvent(event), a.recordEvent(event)])
    else { await a.recordEvent(event); await b.recordEvent(event); await a.recordEvent(event) }
    const reloaded = await new LocalAITaskMetrics({ driver: d }).initialize()
    assert.equal(reloaded.workflows.started, 3)
  })
}
test('QA215 #13 deleting recovered history erases the archived primary and recovery key', async () => {
  const { AITaskStore, AI_TASK_STORAGE_KEY, AI_TASK_RECOVERY_STORAGE_KEY } = await service('aiTaskStorage'); const d = driver()
  const archived = { schemaVersion: 999, tasks: [{ prompt: 'QA original archived private prompt' }] }
  await d.setItem(AI_TASK_STORAGE_KEY, archived)
  const store = new AITaskStore({ driver: d }); await store.initialize(); await store.recordEvent(created('recovery'))
  assert.ok(store.getReadOnlyArchive()); assert.ok(await d.getItem(AI_TASK_RECOVERY_STORAGE_KEY))
  await store.clear()
  assert.equal(await d.getItem(AI_TASK_STORAGE_KEY), null)
  assert.equal(await d.getItem(AI_TASK_RECOVERY_STORAGE_KEY), null)
  assert.equal(store.getReadOnlyArchive(), null)
  assert.deepEqual((await new AITaskStore({ driver: d }).initialize()).tasks, [])
})

for (const concurrent of [false, true]) {
  test(`QA215 #17 Agent Workspace merges task indexes, concurrent=${concurrent}`, async () => {
    const { AgentWorkspaceStore } = await service('agentWorkspaceStorage'); const d = driver()
    const a = new AgentWorkspaceStore({ driver: d }); const b = new AgentWorkspaceStore({ driver: d })
    await Promise.all([a.initialize(), b.initialize()])
    const record = (store, id) => store.recordEvent({ ...created(id), taskId: id, eventId: 'event-' + id })
    if (concurrent) await Promise.all([record(a, 'A'), record(b, 'B')])
    else { await record(a, 'A'); await record(b, 'B') }
    assert.deepEqual((await a.listTasks()).map(t => t.taskId).sort(), ['A', 'B'], 'already-open store refreshes the current index')
    assert.deepEqual((await new AgentWorkspaceStore({ driver: d }).listTasks()).map(t => t.taskId).sort(), ['A', 'B'])
  })
}
test('QA215 #13 Agent Workspace delete uses latest index and includes unindexed owned records', async () => {
  const { AgentWorkspaceStore, AGENT_WORKSPACE_STORAGE_PREFIX: prefix } = await service('agentWorkspaceStorage'); const d = driver()
  const a = new AgentWorkspaceStore({ driver: d }); const b = new AgentWorkspaceStore({ driver: d })
  await Promise.all([a.initialize(), b.initialize()])
  await b.recordEvent({ ...created('other-tab'), taskId: 'other-tab', eventId: 'other-tab-event' })
  await d.setItem(prefix + '.tasks.orphan', { goal: 'QA private orphan prompt' })
  await d.setItem('unrelated-project-file', 'KEEP')
  await a.clear()
  const raw = JSON.stringify([...d.data.values()])
  assert.ok(!raw.includes('QA private orphan prompt'))
  assert.ok(!raw.includes('Goal other-tab'))
  assert.equal(await d.getItem('unrelated-project-file'), 'KEEP')
  assert.deepEqual(await b.listTasks(), [])
})
for (const kind of ['task', 'metrics']) {
  test(`QA215 #17 clear in one tab cannot restore cached ${kind} data from another`, async () => {
    const d = driver()
    const { AITaskStore } = await service('aiTaskStorage'); const { LocalAITaskMetrics } = await service('aiTaskMetrics')
    const Klass = kind === 'task' ? AITaskStore : LocalAITaskMetrics
    const a = new Klass({ driver: d }); const b = new Klass({ driver: d })
    await a.recordEvent(kind === 'task' ? created('old') : { type: 'task.started' })
    await b.initialize(); await a.clear()
    await b.recordEvent(kind === 'task' ? created('new') : { type: 'task.started' })
    const final = await new Klass({ driver: d }).initialize()
    if (kind === 'task') assert.deepEqual(final.tasks.map(t => t.task.taskId), ['new'])
    else assert.equal(final.workflows.started, 1)
  })
}

test('QA215 #13 explicit Agent Workspace deletion also clears its in-memory archive', async () => {
  const { AgentWorkspaceStore, AGENT_WORKSPACE_STORAGE_META_KEY: key } = await service('agentWorkspaceStorage')
  const d = driver()
  await d.setItem(key, { schemaVersion: 999, prompt: 'private archived metadata' })
  const store = new AgentWorkspaceStore({ driver: d })
  await store.initialize()
  assert.ok(store.getReadOnlyArchive())
  await store.clear()
  assert.equal(store.getReadOnlyArchive(), null)
  assert.ok(!JSON.stringify([...d.data.values()]).includes('private archived metadata'))
})
