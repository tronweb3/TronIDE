/*
 * Copyright 2026 [TronIDE]
 * Licensed under the Apache License, Version 2.0.
 */

import {
  AGENT_ARTIFACT_KINDS,
  AGENT_ARTIFACT_SENSITIVITY,
  AGENT_WORKSPACE_SCHEMA_VERSION,
  createAgentArtifact,
  createAgentArtifactLink,
  createAgentSession,
  createAgentTaskRun,
  isAgentTaskStatus,
  normalizeAgentEvent,
  redactAgentLocator,
  transitionAgentSession,
  transitionAgentTaskRun
} from './agentWorkspaceProtocol.js'
import { withAIStorageLock } from './aiStorageLock.js'
import { canTransitionTaskStatus } from './aiTaskProtocol.js'

export const AGENT_WORKSPACE_STORAGE_SCHEMA_VERSION = 1
export const AGENT_WORKSPACE_STORAGE_PREFIX = 'tronide.agent.workspace.v1'
export const AGENT_WORKSPACE_STORAGE_META_KEY = `${AGENT_WORKSPACE_STORAGE_PREFIX}.meta`
export const AGENT_WORKSPACE_STORAGE_INDEX_KEY = `${AGENT_WORKSPACE_STORAGE_PREFIX}.index`

const MAX_EVENTS = 2000
const MAX_TASKS = 300
const MAX_RUNS = 600
const MAX_ARTIFACTS = 1000
const MAX_ARTIFACTS_PER_TASK = 200
const MAX_STEPS_PER_TASK = 200

const collections = Object.freeze(['sessions', 'tasks', 'runs', 'artifacts', 'events'])

const emptyIndex = () => ({
  schemaVersion: AGENT_WORKSPACE_STORAGE_SCHEMA_VERSION,
  sessions: [],
  tasks: [],
  runs: [],
  artifacts: [],
  events: []
})

const keyFor = (collection, id) => `${AGENT_WORKSPACE_STORAGE_PREFIX}.${collection}.${encodeURIComponent(String(id))}`

const clip = (value, max) => String(value == null ? '' : value).slice(0, max)
const clone = (value) => value == null ? value : JSON.parse(JSON.stringify(value))

const safeId = (value, fallback) => {
  const text = String(value || '').trim().replace(/[^A-Za-z0-9._:-]+/g, '-').replace(/^-+|-+$/g, '')
  return text.slice(0, 240) || fallback
}

const validIndex = (value) => value && typeof value === 'object' && value.schemaVersion === AGENT_WORKSPACE_STORAGE_SCHEMA_VERSION &&
  collections.every((collection) => Array.isArray(value[collection]))

const normalizeTask = (task, now) => {
  const source = task && typeof task === 'object' ? task : {}
  const context = source.contextSnapshot && typeof source.contextSnapshot === 'object' ? { ...source.contextSnapshot } : {}
  if (source.workspace != null && context.workspace == null) context.workspace = source.workspace
  if (source.branch != null && context.branch == null) context.branch = source.branch
  const boundedContext = {}
  for (const [field, max] of Object.entries({
    workspace: 200,
    workspaceRevision: 200,
    branch: 200,
    provider: 80,
    networkId: 80,
    account: 128,
    compilerVersion: 80,
    artifactFingerprint: 160
  })) {
    if (context[field] != null && String(context[field]).trim()) boundedContext[field] = clip(context[field], max)
  }
  return {
    schemaVersion: AGENT_WORKSPACE_STORAGE_SCHEMA_VERSION,
    taskId: safeId(source.taskId, `recovered-${now}`),
    goal: clip(source.goal || 'Recovered Agent Workspace task', 1000),
    source: clip(source.source || 'chat', 100),
    workspaceId: source.workspaceId == null ? (source.workspace == null ? null : clip(source.workspace, 240)) : clip(source.workspaceId, 240),
    createdBySessionId: source.createdBySessionId == null ? null : clip(source.createdBySessionId, 240),
    lastAttachedSessionId: source.lastAttachedSessionId == null ? null : clip(source.lastAttachedSessionId, 240),
    contextSnapshot: boundedContext,
    status: typeof source.status === 'string' ? source.status : 'uncertain',
    createdAt: Number.isFinite(source.createdAt) ? source.createdAt : now,
    updatedAt: Number.isFinite(source.updatedAt) ? source.updatedAt : now
  }
}

const normalizeResult = (result) => {
  if (!result || typeof result !== 'object') return null
  const safeLocator = (value) => {
    if (value == null || value === '') return ''
    try { return redactAgentLocator(String(value)) } catch (_) { return '' }
  }
  const safeArtifactLabel = (artifact) => safeLocator(artifact?.label || artifact?.ref || 'Artifact').slice(0, 300)
  return {
    ok: result.ok === true,
    code: clip(result.code || (result.ok ? 'OK' : 'INTERNAL_ERROR'), 100),
    summary: clip(result.summary || '', 4000),
    retryable: result.retryable === true,
    uncertainty: result.uncertainty ? clip(result.uncertainty, 2000) : null,
    artifacts: Array.isArray(result.artifacts) ? result.artifacts.slice(0, 50).map((artifact) => ({
      type: clip(artifact?.type || 'file', 80),
      label: safeArtifactLabel(artifact),
      ref: safeLocator(artifact?.ref).slice(0, 2000),
      contentHash: artifact?.contentHash ? clip(artifact.contentHash, 200) : null,
      mediaType: artifact?.mediaType ? clip(artifact.mediaType, 160) : null,
      size: Number.isSafeInteger(artifact?.size) && artifact.size >= 0 ? artifact.size : null
    })) : []
  }
}

const artifactKind = (value) => {
  const raw = String(value || '').toLowerCase()
  if (raw === 'build') return 'compile'
  if (raw === 'artifact') return 'file'
  return AGENT_ARTIFACT_KINDS.includes(raw) ? raw : 'file'
}

const artifactIdentity = (artifact, producer) => {
  const hash = artifact.contentHash || redactAgentLocator(String(artifact.ref))
  return safeId(`artifact-${producer.taskId || 'task'}-${producer.stepId || 'step'}-${artifactKind(artifact.type)}-${hash}`, `artifact-${Date.now()}`)
}

const normalizeLegacyStep = (step, taskId, now, ordinal) => {
  const source = step && typeof step === 'object' ? step : {}
  const result = normalizeResult(source.result)
  const updatedAt = Number.isFinite(source.updatedAt) && source.updatedAt >= 0 ? source.updatedAt : now
  return {
    stepId: safeId(source.stepId, `legacy-step-${now}-${ordinal}`),
    taskId,
    runId: source.runId == null ? null : clip(source.runId, 240),
    toolName: source.toolName == null ? null : clip(source.toolName, 120),
    status: isAgentTaskStatus(source.status) ? source.status : 'uncertain',
    riskLevel: source.riskLevel == null ? null : clip(source.riskLevel, 20),
    sideEffect: source.sideEffect == null ? null : clip(source.sideEffect, 40),
    updatedAt,
    ...(Number.isFinite(source.startedAt) && source.startedAt >= 0 ? { startedAt: source.startedAt } : {}),
    ...(result ? { result } : {})
  }
}

export class AgentWorkspaceStore {
  constructor ({ driver, now = () => Date.now(), maxSessions = MAX_TASKS, maxEvents = MAX_EVENTS, maxTasks = MAX_TASKS, maxRuns = MAX_RUNS, maxArtifacts = MAX_ARTIFACTS } = {}) {
    if (!driver || typeof driver.getItem !== 'function' || typeof driver.setItem !== 'function') {
      throw new TypeError('Agent Workspace storage driver must provide getItem and setItem')
    }
    this.driver = driver
    this.now = now
    this.maxSessions = maxSessions
    this.maxEvents = maxEvents
    this.maxTasks = maxTasks
    this.maxRuns = maxRuns
    this.maxArtifacts = maxArtifacts
    this._queue = Promise.resolve()
    this._initialized = null
    this._index = emptyIndex()
    this._archive = null
  }

  async initialize () {
    if (this._initialized) return this._initialized
    this._initialized = withAIStorageLock(this.driver, AGENT_WORKSPACE_STORAGE_PREFIX, async () => {
      const rawMeta = await this.driver.getItem(AGENT_WORKSPACE_STORAGE_META_KEY)
      if (rawMeta != null && rawMeta.schemaVersion !== AGENT_WORKSPACE_STORAGE_SCHEMA_VERSION) {
        this._archive = { key: AGENT_WORKSPACE_STORAGE_META_KEY, reason: `Unsupported Agent Workspace schema: ${rawMeta.schemaVersion}`, raw: clone(rawMeta) }
        this._index = emptyIndex()
      } else {
        const rawIndex = await this.driver.getItem(AGENT_WORKSPACE_STORAGE_INDEX_KEY)
        this._index = validIndex(rawIndex) ? clone(rawIndex) : emptyIndex()
      }
      await this.driver.setItem(AGENT_WORKSPACE_STORAGE_META_KEY, { schemaVersion: AGENT_WORKSPACE_STORAGE_SCHEMA_VERSION, protocolVersion: AGENT_WORKSPACE_SCHEMA_VERSION })
      return this.snapshot()
    })
    return this._initialized
  }

  snapshot () {
    return {
      schemaVersion: AGENT_WORKSPACE_STORAGE_SCHEMA_VERSION,
      index: clone(this._index),
      archive: this._archive ? { key: this._archive.key, reason: this._archive.reason } : null
    }
  }

  getReadOnlyArchive () {
    return this._archive ? clone(this._archive) : null
  }

  _enqueue (operation) {
    const write = async () => {
      await this.initialize()
      return withAIStorageLock(this.driver, AGENT_WORKSPACE_STORAGE_PREFIX, async () => {
        const rawIndex = await this.driver.getItem(AGENT_WORKSPACE_STORAGE_INDEX_KEY)
        this._index = validIndex(rawIndex) ? clone(rawIndex) : emptyIndex()
        return operation()
      })
    }
    this._queue = this._queue.then(write, write)
    return this._queue
  }

  async _read (collection, id) {
    return clone(await this.driver.getItem(keyFor(collection, id)))
  }

  async _write (collection, id, value) {
    await this.driver.setItem(keyFor(collection, id), clone(value))
    return clone(value)
  }

  async _remove (collection, id) {
    if (typeof this.driver.removeItem === 'function') await this.driver.removeItem(keyFor(collection, id))
  }

  async _persistIndex () {
    await this.driver.setItem(AGENT_WORKSPACE_STORAGE_INDEX_KEY, clone(this._index))
  }

  _addIndex (collection, id, limit) {
    const values = this._index[collection].filter((item) => item !== id)
    values.push(id)
    const evicted = values.length > limit ? values.slice(0, values.length - limit) : []
    this._index[collection] = values.slice(-limit)
    return evicted
  }

  async _removeEvicted (collection, evicted) {
    for (const id of evicted) await this._remove(collection, id)
  }

  async createSession (session) {
    return this._enqueue(async () => {
      const normalized = createAgentSession(session)
      await this._write('sessions', normalized.sessionId, normalized)
      await this._removeEvicted('sessions', this._addIndex('sessions', normalized.sessionId, this.maxSessions))
      await this._persistIndex()
      return clone(normalized)
    })
  }

  async getSession (sessionId) {
    await this.initialize()
    return this._read('sessions', sessionId)
  }

  async touchSession (sessionId, status = null) {
    return this._enqueue(async () => {
      const current = await this._read('sessions', sessionId)
      if (!current) return null
      const next = status ? transitionAgentSession(current, status, this.now()) : { ...current, lastSeenAt: this.now() }
      await this._write('sessions', sessionId, next)
      return next
    })
  }

  async closeSession (sessionId, status = 'closed') {
    return this.touchSession(sessionId, status)
  }

  async startRun (run) {
    return this._enqueue(async () => {
      const normalized = createAgentTaskRun(run)
      await this._write('runs', normalized.runId, normalized)
      await this._removeEvicted('runs', this._addIndex('runs', normalized.runId, this.maxRuns))
      await this._persistIndex()
      return clone(normalized)
    })
  }

  async getRun (runId) {
    await this.initialize()
    return this._read('runs', runId)
  }

  async _upsertRunFromEvent (event) {
    if (!event.runId) return
    const run = await this._read('runs', event.runId)
    if (!run) return
    if (event.type.startsWith('task.') && event.status && (event.status === run.status || canTransitionTaskStatus(run.status, event.status))) {
      await this._write('runs', event.runId, transitionAgentTaskRun(run, event.status, event.at))
    } else {
      await this._write('runs', event.runId, { ...run, updatedAt: event.at })
    }
  }

  async recordArtifact (artifact, { taskId = null, runId = null, stepId = null, role = 'output', ordinal = 0 } = {}) {
    return this._enqueue(async () => this._recordArtifact(artifact, { taskId, runId, stepId, role, ordinal }))
  }

  async _recordArtifact (artifact, { taskId = null, runId = null, stepId = null, role = 'output', ordinal = 0 } = {}) {
    if (!artifact || !(artifact.locator || artifact.ref)) return { artifact: null, link: null }
    const producer = { taskId, runId, stepId }
    const normalized = createAgentArtifact({
      artifactId: artifact.artifactId || artifactIdentity(artifact, producer),
      kind: artifactKind(artifact.kind || artifact.type),
      label: artifact.label || artifact.locator || artifact.ref,
      locator: artifact.locator || artifact.ref,
      contentHash: artifact.contentHash || artifact.hash,
      mediaType: artifact.mediaType,
      size: artifact.size,
      sensitivity: artifact.sensitivity || AGENT_ARTIFACT_SENSITIVITY.WORKSPACE,
      producer,
      now: Number.isFinite(artifact.createdAt) ? artifact.createdAt : this.now()
    })
    const existing = await this._read('artifacts', normalized.artifactId)
    if (existing && (existing.locator !== normalized.locator || existing.contentHash !== normalized.contentHash)) {
      throw new Error(`Artifact ID collision: ${normalized.artifactId}`)
    }
    if (!existing) {
      await this._write('artifacts', normalized.artifactId, normalized)
      await this._removeEvicted('artifacts', this._addIndex('artifacts', normalized.artifactId, this.maxArtifacts))
    }
    let link = null
    if (taskId) {
      link = createAgentArtifactLink({ artifactId: normalized.artifactId, taskId, runId, stepId, role, ordinal, now: this.now() })
      const taskRecord = await this._read('tasks', taskId)
      if (taskRecord) {
        const links = Array.isArray(taskRecord.artifacts) ? taskRecord.artifacts : []
        if (!links.some((item) => item.artifactId === link.artifactId && item.stepId === link.stepId && item.role === link.role)) links.push(link)
        taskRecord.artifacts = links.slice(-MAX_ARTIFACTS_PER_TASK)
        taskRecord.updatedAt = this.now()
        await this._write('tasks', taskId, taskRecord)
      }
    }
    await this._persistIndex()
    return { artifact: clone(normalized), link: clone(link) }
  }

  async getArtifact (artifactId) {
    await this.initialize()
    return this._read('artifacts', artifactId)
  }

  async listArtifacts ({ taskId = null, limit = 100 } = {}) {
    return this._enqueue(async () => {
      const ids = this._index.artifacts.slice().reverse()
      const result = []
      for (const id of ids) {
        const artifact = await this._read('artifacts', id)
        if (!artifact || (taskId && artifact.producer?.taskId !== taskId)) continue
        result.push(artifact)
        if (result.length >= Math.max(1, Math.min(this.maxArtifacts, limit))) break
      }
      return result
    })
  }

  async recordEvent (rawEvent) {
    return this._enqueue(async () => {
      const eventId = rawEvent?.eventId || `event-${this.now()}-${this._index.events.length}`
      if (this._index.events.includes(eventId)) return this.snapshot()
      const event = normalizeAgentEvent({ ...rawEvent, eventId }, { now: this.now(), sequence: this._index.events.length })
      const result = normalizeResult(rawEvent?.result)
      const eventRecord = { ...event, ...(result ? { result } : {}) }
      await this._write('events', event.eventId, eventRecord)
      await this._removeEvicted('events', this._addIndex('events', event.eventId, this.maxEvents))

      if (event.taskId) {
        const current = await this._read('tasks', event.taskId)
        const task = current || {
          schemaVersion: AGENT_WORKSPACE_STORAGE_SCHEMA_VERSION,
          taskId: event.taskId,
          goal: 'Recovered Agent Workspace task',
          source: 'recovered',
          workspaceId: null,
          createdBySessionId: event.sessionId,
          lastAttachedSessionId: event.sessionId,
          contextSnapshot: {},
          status: 'uncertain',
          createdAt: event.at,
          updatedAt: event.at,
          runIds: [],
          stepIds: [],
          artifacts: [],
          eventIds: []
        }
        if (rawEvent?.task) Object.assign(task, normalizeTask(rawEvent.task, event.at))
        if (event.sessionId) task.lastAttachedSessionId = event.sessionId
        if (event.runId && !task.runIds.includes(event.runId)) task.runIds.push(event.runId)
        if (event.eventId && !task.eventIds.includes(event.eventId)) task.eventIds.push(event.eventId)
        if (event.type.startsWith('task.') && event.status) task.status = event.status
        if (rawEvent?.task?.status && isAgentTaskStatus(rawEvent.task.status)) task.status = rawEvent.task.status
        task.updatedAt = Math.max(Number(task.updatedAt) || 0, event.at)

        if (event.stepId) {
          const steps = Array.isArray(task.steps) ? task.steps : []
          const index = steps.findIndex((step) => step.stepId === event.stepId)
          const previous = index >= 0 ? steps[index] : { stepId: event.stepId, taskId: event.taskId }
          const step = {
            ...previous,
            stepId: event.stepId,
            taskId: event.taskId,
            runId: event.runId || previous.runId || null,
            toolName: rawEvent?.toolName ? clip(rawEvent.toolName, 120) : previous.toolName,
            status: event.status || previous.status || 'running',
            riskLevel: rawEvent?.riskLevel || previous.riskLevel || null,
            sideEffect: rawEvent?.sideEffect || previous.sideEffect || null,
            updatedAt: event.at,
            ...(event.type === 'step.started' ? { startedAt: event.at } : {}),
            ...(result ? { result } : {})
          }
          if (index >= 0) steps[index] = step
          else steps.push(step)
          task.steps = steps.slice(-MAX_STEPS_PER_TASK)
        }
        task.runIds = task.runIds.slice(-MAX_RUNS)
        task.eventIds = task.eventIds.slice(-this.maxEvents)
        await this._write('tasks', event.taskId, task)
        await this._removeEvicted('tasks', this._addIndex('tasks', event.taskId, this.maxTasks))

        for (const [ordinal, artifact] of (result?.artifacts || []).entries()) {
          await this._recordArtifact(artifact, { taskId: event.taskId, runId: event.runId, stepId: event.stepId, ordinal })
        }
      }

      await this._upsertRunFromEvent(event)
      await this._persistIndex()
      return this.snapshot()
    })
  }

  async getTask (taskId) {
    await this.initialize()
    return this._read('tasks', taskId)
  }

  async listTasks ({ limit = 50 } = {}) {
    return this._enqueue(async () => {
      const ids = this._index.tasks.slice().reverse()
      const result = []
      for (const id of ids) {
        const task = await this._read('tasks', id)
        if (!task) continue
        result.push(task)
        if (result.length >= Math.max(1, Math.min(this.maxTasks, limit))) break
      }
      return result
    })
  }

  async importLegacyTaskRecords (records = [], { sessionId = 'legacy-session', now = this.now() } = {}) {
    return this._enqueue(async () => {
      const source = Array.isArray(records) ? records : []
      for (const record of source.slice(-this.maxTasks)) {
        const task = normalizeTask(record?.task, now)
        if (!task.taskId) continue
        const existing = await this._read('tasks', task.taskId)
        if (existing) continue
        task.createdBySessionId = task.createdBySessionId || sessionId
        task.lastAttachedSessionId = sessionId
        task.runIds = []
        task.stepIds = []
        task.eventIds = []
        task.steps = Array.isArray(record?.steps)
          ? record.steps.slice(-MAX_STEPS_PER_TASK).map((step, ordinal) => normalizeLegacyStep(step, task.taskId, now, ordinal))
          : []
        task.artifacts = []
        await this._write('tasks', task.taskId, task)
        await this._removeEvicted('tasks', this._addIndex('tasks', task.taskId, this.maxTasks))
        for (const [ordinal, artifact] of (record?.artifacts || []).entries()) {
          await this._recordArtifact(artifact, { taskId: task.taskId, role: 'evidence', ordinal })
        }
      }
      await this._persistIndex()
      return this.snapshot()
    })
  }

  async clear () {
    return this._enqueue(async () => {
      if (typeof this.driver.keys === 'function' && typeof this.driver.removeItem === 'function') {
        for (const key of await this.driver.keys()) {
          if (String(key).startsWith(AGENT_WORKSPACE_STORAGE_PREFIX + '.')) await this.driver.removeItem(key)
        }
      }
      for (const collection of collections) {
        for (const id of this._index[collection]) await this._remove(collection, id)
      }
      this._index = emptyIndex()
      await this._persistIndex()
      this._archive = null
      return this.snapshot()
    })
  }

  async flush () {
    await this._queue
    return this.snapshot()
  }
}
