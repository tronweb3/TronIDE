/*
 * Copyright 2026 [TronIDE]
 * Licensed under the Apache License, Version 2.0.
 */

// Vendor-neutral entities for the Agent Workspace.  The existing AI task
// protocol remains the compatibility wire format for tools; this module adds
// the durable boundaries that let a task outlive a browser/session and lets a
// result be referenced without copying its payload into task history.

import { AI_TASK_STATUS, canTransitionTaskStatus } from './aiTaskProtocol.js'

export const AGENT_WORKSPACE_SCHEMA_VERSION = 1

export const AGENT_SESSION_STATUS = Object.freeze({
  ACTIVE: 'active',
  IDLE: 'idle',
  CLOSED: 'closed',
  EXPIRED: 'expired'
})

export const AGENT_ARTIFACT_ROLE = Object.freeze({
  INPUT: 'input',
  OUTPUT: 'output',
  EVIDENCE: 'evidence',
  HANDOFF: 'handoff'
})

export const AGENT_ARTIFACT_SENSITIVITY = Object.freeze({
  PUBLIC: 'public',
  WORKSPACE: 'workspace',
  SECRET: 'secret'
})

export const AGENT_ARTIFACT_KINDS = Object.freeze([
  'analysis',
  'bundle',
  'compile',
  'contract',
  'diff',
  'file',
  'recording',
  'report',
  'test',
  'transaction',
  'url',
  'verification',
  'workspace'
])

const SESSION_STATUSES = new Set(Object.values(AGENT_SESSION_STATUS))
const TASK_STATUSES = new Set(Object.values(AI_TASK_STATUS))
const ARTIFACT_ROLES = new Set(Object.values(AGENT_ARTIFACT_ROLE))
const ARTIFACT_SENSITIVITIES = new Set(Object.values(AGENT_ARTIFACT_SENSITIVITY))
const ARTIFACT_KIND_SET = new Set(AGENT_ARTIFACT_KINDS)

const assertString = (value, field, max = 500) => {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError(`${field} must be a non-empty string`)
  return value.trim().slice(0, max)
}

const optionalString = (value, max = 500) => value == null || value === '' ? null : String(value).trim().slice(0, max)

const assertTime = (value, field) => {
  if (!Number.isFinite(value) || value < 0) throw new TypeError(`${field} must be a non-negative finite timestamp`)
  return value
}

const assertEnum = (value, values, field) => {
  if (!values.has(value)) throw new TypeError(`Unknown ${field}: ${value}`)
  return value
}

const clone = (value) => value == null ? value : JSON.parse(JSON.stringify(value))

const sanitizeModelSnapshot = (snapshot) => {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return null
  const result = {}
  for (const [field, max] of Object.entries({ vendor: 80, model: 160, protocol: 40, endpoint: 300 })) {
    if (snapshot[field] != null && String(snapshot[field]).trim()) result[field] = String(snapshot[field]).trim().slice(0, max)
  }
  return Object.keys(result).length ? Object.freeze(result) : null
}

const sanitizeContext = (context) => {
  if (!context || typeof context !== 'object' || Array.isArray(context)) return Object.freeze({})
  const result = {}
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
    if (context[field] != null && String(context[field]).trim()) result[field] = String(context[field]).trim().slice(0, max)
  }
  return Object.freeze(result)
}

export const redactAgentLocator = (value) => {
  const raw = assertString(value, 'artifact.locator', 2000)
  try {
    const url = new URL(raw)
    url.username = ''
    url.password = ''
    for (const key of [...url.searchParams.keys()]) {
      if (/(?:key|token|secret|auth|password|signature)/i.test(key)) url.searchParams.set(key, '[redacted]')
    }
    return url.href.slice(0, 2000)
  } catch (_) {
    return raw.replace(/\b((?:api[_-]?key|token|secret|authorization|password|private[_ -]?key))\s*[:=]\s*[^\s,;]+/gi, '$1=[redacted]').slice(0, 2000)
  }
}

export const isAgentSessionStatus = (status) => SESSION_STATUSES.has(status)
export const isAgentTaskStatus = (status) => TASK_STATUSES.has(status)

export const createAgentSession = ({
  sessionId,
  workspaceId = null,
  actorId = null,
  channel = 'chat',
  modelSnapshot = null,
  now = Date.now()
} = {}) => {
  assertTime(now, 'now')
  return Object.freeze({
    schemaVersion: AGENT_WORKSPACE_SCHEMA_VERSION,
    sessionId: assertString(sessionId, 'sessionId', 200),
    workspaceId: optionalString(workspaceId, 200),
    actorId: optionalString(actorId, 200),
    channel: assertString(channel, 'channel', 80),
    modelSnapshot: sanitizeModelSnapshot(modelSnapshot),
    status: AGENT_SESSION_STATUS.ACTIVE,
    createdAt: now,
    lastSeenAt: now,
    closedAt: null
  })
}

export const transitionAgentSession = (session, status, now = Date.now()) => {
  if (!session || typeof session !== 'object') throw new TypeError('session must be an object')
  assertEnum(status, SESSION_STATUSES, 'agent session status')
  assertTime(now, 'now')
  const current = session.status
  if (!isAgentSessionStatus(current)) throw new TypeError(`Unknown agent session status: ${current}`)
  const allowed = {
    [AGENT_SESSION_STATUS.ACTIVE]: [AGENT_SESSION_STATUS.IDLE, AGENT_SESSION_STATUS.CLOSED, AGENT_SESSION_STATUS.EXPIRED],
    [AGENT_SESSION_STATUS.IDLE]: [AGENT_SESSION_STATUS.ACTIVE, AGENT_SESSION_STATUS.CLOSED, AGENT_SESSION_STATUS.EXPIRED],
    [AGENT_SESSION_STATUS.CLOSED]: [],
    [AGENT_SESSION_STATUS.EXPIRED]: []
  }
  if (current !== status && !allowed[current].includes(status)) throw new Error(`Invalid agent session transition: ${current} -> ${status}`)
  return Object.freeze({
    ...session,
    status,
    lastSeenAt: now,
    closedAt: [AGENT_SESSION_STATUS.CLOSED, AGENT_SESSION_STATUS.EXPIRED].includes(status) ? now : (session.closedAt || null)
  })
}

export const createAgentTaskRun = ({
  runId,
  taskId,
  sessionId,
  attempt = 1,
  modelSnapshot = null,
  context = null,
  now = Date.now()
} = {}) => {
  assertTime(now, 'now')
  if (!Number.isSafeInteger(attempt) || attempt < 1) throw new TypeError('attempt must be a positive safe integer')
  return Object.freeze({
    schemaVersion: AGENT_WORKSPACE_SCHEMA_VERSION,
    runId: assertString(runId, 'runId', 200),
    taskId: assertString(taskId, 'taskId', 200),
    sessionId: assertString(sessionId, 'sessionId', 200),
    attempt,
    modelSnapshot: sanitizeModelSnapshot(modelSnapshot),
    context: sanitizeContext(context),
    status: AI_TASK_STATUS.RUNNING,
    startedAt: now,
    updatedAt: now,
    finishedAt: null
  })
}

export const transitionAgentTaskRun = (run, status, now = Date.now()) => {
  if (!run || typeof run !== 'object') throw new TypeError('run must be an object')
  assertEnum(status, TASK_STATUSES, 'task run status')
  assertTime(now, 'now')
  const current = assertEnum(run.status, TASK_STATUSES, 'current task run status')
  if (current !== status && !canTransitionTaskStatus(current, status)) throw new Error(`Invalid task run transition: ${current} -> ${status}`)
  const terminal = [AI_TASK_STATUS.SUCCEEDED, AI_TASK_STATUS.FAILED, AI_TASK_STATUS.CANCELLED].includes(status)
  return Object.freeze({
    ...run,
    status,
    updatedAt: now,
    finishedAt: terminal ? (run.finishedAt || now) : null
  })
}

export const createAgentArtifact = ({
  artifactId,
  kind,
  label,
  locator,
  contentHash = null,
  mediaType = null,
  size = null,
  sensitivity = AGENT_ARTIFACT_SENSITIVITY.WORKSPACE,
  producer = null,
  now = Date.now()
} = {}) => {
  assertTime(now, 'now')
  const normalizedKind = String(kind || '').toLowerCase()
  if (!ARTIFACT_KIND_SET.has(normalizedKind)) throw new TypeError(`Unknown artifact kind: ${kind}`)
  assertEnum(sensitivity, ARTIFACT_SENSITIVITIES, 'artifact sensitivity')
  if (size != null && (!Number.isSafeInteger(size) || size < 0)) throw new TypeError('artifact.size must be a non-negative safe integer')
  const source = producer && typeof producer === 'object' ? producer : {}
  const safeLocator = redactAgentLocator(locator)
  const safeLabel = redactAgentLocator(label || safeLocator).slice(0, 300)
  return Object.freeze({
    schemaVersion: AGENT_WORKSPACE_SCHEMA_VERSION,
    artifactId: assertString(artifactId, 'artifactId', 240),
    kind: normalizedKind,
    label: assertString(safeLabel, 'artifact.label', 300),
    locator: safeLocator,
    contentHash: optionalString(contentHash, 200),
    mediaType: optionalString(mediaType, 160),
    size,
    sensitivity,
    producer: Object.freeze({
      taskId: optionalString(source.taskId, 200),
      runId: optionalString(source.runId, 200),
      stepId: optionalString(source.stepId, 200)
    }),
    createdAt: now
  })
}

export const createAgentArtifactLink = ({
  artifactId,
  taskId,
  runId = null,
  stepId = null,
  role = AGENT_ARTIFACT_ROLE.OUTPUT,
  ordinal = 0,
  now = Date.now()
} = {}) => {
  assertTime(now, 'now')
  assertEnum(role, ARTIFACT_ROLES, 'artifact role')
  if (!Number.isSafeInteger(ordinal) || ordinal < 0) throw new TypeError('artifact ordinal must be a non-negative safe integer')
  return Object.freeze({
    schemaVersion: AGENT_WORKSPACE_SCHEMA_VERSION,
    artifactId: assertString(artifactId, 'artifactId', 240),
    taskId: assertString(taskId, 'taskId', 200),
    runId: optionalString(runId, 200),
    stepId: optionalString(stepId, 200),
    role,
    ordinal,
    createdAt: now
  })
}

export const normalizeAgentEvent = (event, { now = Date.now(), sequence = 0 } = {}) => {
  if (!event || typeof event !== 'object' || Array.isArray(event)) throw new TypeError('agent event must be an object')
  assertTime(now, 'now')
  if (!Number.isSafeInteger(sequence) || sequence < 0) throw new TypeError('event sequence must be a non-negative safe integer')
  const eventAt = event.at == null ? now : assertTime(event.at, 'event.at')
  const status = event.status || event.task?.status
  return Object.freeze({
    schemaVersion: AGENT_WORKSPACE_SCHEMA_VERSION,
    eventId: assertString(event.eventId || `event-${now}-${sequence}`, 'eventId', 240),
    type: assertString(event.type || 'task.event', 'event.type', 120),
    taskId: optionalString(event.taskId || event.task?.taskId, 200),
    runId: optionalString(event.runId, 200),
    sessionId: optionalString(event.sessionId, 200),
    stepId: optionalString(event.stepId, 200),
    sequence,
    at: eventAt,
    status: status && isAgentTaskStatus(status) ? status : null,
    riskLevel: optionalString(event.riskLevel, 20),
    sideEffect: optionalString(event.sideEffect, 40),
    approved: typeof event.approved === 'boolean' ? event.approved : null,
    errorCode: optionalString(event.errorCode, 100)
  })
}

export const cloneAgentValue = clone
