/*
 * Copyright 2026 [TronIDE]
 * Licensed under the Apache License, Version 2.0.
 */

import { I18nText, I18nElement, useLocale } from '../../../../../remix-ui/i18n/react'
import React from 'react'
import { t, registerMessages } from '../../../../../remix-ui/i18n/runtime'
import zhCN from './locales/zh-CN.json'
import zhTW from './locales/zh-TW.json'
import { getGoldenWorkflow } from '../../../services/aiGoldenWorkflows'
import { getAITaskEntry } from '../../../services/aiTaskEntries'
import { ownedToolResultMessages } from './ownedToolResultMessages'

// History is a lazy UI surface; its copy need not load with the AI settings.
registerMessages({ 'zh-CN': zhCN, 'zh-TW': zhTW })

const STATUS = {
  planned: { icon: '○', label: 'Planned', color: 'var(--ai-task-muted, var(--ai-text))' },
  running: { icon: '●', label: 'Running', color: 'var(--ai-task-running, var(--ai-text))' },
  waiting_for_user: { icon: '◐', label: 'Waiting for input', color: 'var(--ai-task-warning, var(--ai-text))' },
  incomplete: { icon: '◐', label: 'Incomplete', color: 'var(--ai-task-warning, var(--ai-text))' },
  succeeded: { icon: '✓', label: 'Succeeded', color: 'var(--ai-task-success, var(--ai-text))' },
  failed: { icon: '×', label: 'Failed', color: 'var(--ai-task-danger, var(--ai-text))' },
  cancelled: { icon: '■', label: 'Cancelled', color: 'var(--ai-task-muted, var(--ai-text))' },
  uncertain: { icon: '?', label: 'State uncertain', color: 'var(--ai-task-warning, var(--ai-text))' }
}

const needsContinuation = (status) => ['planned', 'running', 'waiting_for_user', 'incomplete', 'failed', 'uncertain'].includes(status)

const honestTaskStatus = (taskStatus, workflowStatus) => {
  if (taskStatus !== 'succeeded' || !workflowStatus || workflowStatus === 'completed') return taskStatus
  if (['failed', 'uncertain', 'cancelled'].includes(workflowStatus)) return workflowStatus
  return 'incomplete'
}

const safeExternalUrl = (ref) => {
  try {
    const url = new URL(ref)
    return url.protocol === 'https:' ? url.href : null
  } catch (_) {
    return null
  }
}

const TaskStatus = ({ status, replyOnly = false }) => {
  const info = STATUS[status] || STATUS.uncertain
  return <span style={{ color: info.color, fontWeight: 600 }}><span aria-hidden='true'>{info.icon}</span> <I18nText message={replyOnly ? 'Reply finished' : info.label} /></span>
}

const StepResult = ({ step }) => {
  const owned = ownedToolResultMessages(step)
  return <>
    {step.result?.summary ? <div data-id='aiTaskStepSummary' style={{ opacity: 0.85 }}>{owned ? <I18nText message={owned.summary} /> : step.result.summary}</div> : null}
    {owned ? <div data-id='aiTaskStepNextAction' style={{ marginTop: 3 }}><strong><I18nText message={'Next:'} /></strong> <I18nText message={owned.userAction} /></div> : null}
  </>
}

const WORKFLOW_STATUS = {
  completed: { label: 'Complete', color: 'var(--ai-task-success, var(--ai-text))' },
  incomplete: { label: 'Evidence incomplete', color: 'var(--ai-task-warning, var(--ai-text))' },
  failed: { label: 'Failed', color: 'var(--ai-task-danger, var(--ai-text))' },
  uncertain: { label: 'State uncertain', color: 'var(--ai-task-warning, var(--ai-text))' },
  cancelled: { label: 'Cancelled', color: 'var(--ai-task-muted, var(--ai-text))' }
}

const phaseLabels = { passed: 'Verified', missing: 'Not completed', optional: 'Optional', failed: 'Failed', uncertain: 'State uncertain' }

const GoldenWorkflowResult = ({ result }) => {
  if (!result?.workflowId) return null
  const info = WORKFLOW_STATUS[result.status] || WORKFLOW_STATUS.incomplete
  const definition = getGoldenWorkflow(result.workflowId)
  const owned = value => definition ? t(value) : value
  const required = result.completion?.required
  const passed = result.completion?.passed
  const expectedSummary = result.status === 'completed'
    ? `${result.number} completed with ordered evidence for all ${required} required phases.`
    : `${result.number} ${result.status}: ${passed}/${required} required phases have successful ordered evidence.`
  const summary = definition && result.summary === expectedSummary
    ? t('{passed}/{required} required steps verified.', { passed, required }) : result.summary
  let nextAction = result.nextAction
  if (definition) {
    for (const phase of definition.phases) {
      if (nextAction === `Resolve ${phase.title}, inspect its evidence, and continue only the remaining read-only or explicitly approved phases.`) nextAction = t('Resolve {phase}, then continue with read-only or approved steps.', { phase: t(phase.title) })
      if (nextAction === `Continue with ${phase.title}; do not claim the workflow completed until its real tool evidence exists.`) nextAction = t('Continue with {phase}. Completion requires actual tool results.', { phase: t(phase.title) })
    }
    if (nextAction === definition.externalGate || nextAction === 'Review the result fields and artifacts before handing off the task.') nextAction = t(nextAction)
  }
  return (
    <section data-id='aiTaskResultCard' data-workflow-id={result.workflowId} data-workflow-status={result.status} style={{ marginBottom: 8, padding: 8, border: '1px solid rgba(127,127,127,0.28)', borderLeft: `3px solid ${info.color}`, background: 'rgba(127,127,127,0.06)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
        <strong>{result.number} <I18nText message={'result ·'} /> {owned(result.title)}</strong>
        <span style={{ color: info.color, fontWeight: 600 }}><I18nText message={info.label} /></span>
      </div>
      <div style={{ marginTop: 4 }}>{summary}</div>
      <ol style={{ margin: '6px 0', paddingLeft: 20 }}>
        {(result.evidence || []).map((item) => (
          <li key={item.phaseId} data-phase-status={item.status}>
            <strong>{definition?.phases.some(phase => phase.title === item.title) ? t(item.title) : item.title}</strong> · {t(phaseLabels[item.status] || item.status)}{item.toolName ? <> · <code>{item.toolName}</code></> : null}
            {item.summary ? <div style={{ opacity: 0.85 }}>{!item.toolName && ['Optional phase was not requested.', 'No ordered runtime evidence was recorded.'].includes(item.summary) ? t(item.summary) : item.summary}</div> : null}
          </li>
        ))}
      </ol>
      {result.resultFields?.length ? <div><strong><I18nText message={'Result must include:'} /></strong> {result.resultFields.map(field => definition?.resultFields.includes(field) ? t(field) : field).join(', ')}</div> : null}
      {result.nextAction ? <div style={{ marginTop: 5 }}><strong><I18nText message={'Next:'} /></strong> {nextAction}</div> : null}
    </section>
  )
}

const AITaskTimeline = ({ history = [], currentWorkspace, onContinue, onExport }) => {
  const locale = useLocale()
  const [includeEventLog, setIncludeEventLog] = React.useState({})
  const [visibleCount, setVisibleCount] = React.useState(5)
  const [query, setQuery] = React.useState('')
  const [workspaceOnly, setWorkspaceOnly] = React.useState(false)
  React.useEffect(() => setVisibleCount(5), [query, workspaceOnly, currentWorkspace])
  const needle = query.trim().toLocaleLowerCase(locale)
  const filtered = history.filter(record => {
    const task = record.task || {}
    if (workspaceOnly && (!currentWorkspace || task.workspace !== currentWorkspace)) return false
    const entry = getAITaskEntry(task.entry?.entryId)
    return !needle || [task.goal, task.workspace, entry ? t(entry.title) : '', ...(record.steps || []).map(step => step.toolName)].some(value => String(value || '').toLocaleLowerCase(locale).includes(needle))
  })
  const recent = filtered.slice(-visibleCount).reverse()
  if (!history.length) return null

  return (
    <I18nElement as={'details'} i18nAttrs={['aria-label']} data-id='aiTaskTimeline' aria-label='AI task timeline' style={{ margin: '8px 10px 0', border: '1px solid var(--bs-border-color, #495057)', borderRadius: 6, maxHeight: 'min(300px, 32vh)', overflowX: 'hidden', overflowY: 'auto', overscrollBehavior: 'contain', flexShrink: 0 }}>
      <summary data-id='aiTaskHistoryToggle' style={{ cursor: 'pointer', padding: '6px 9px', fontSize: 12, fontWeight: 600, background: 'rgba(127,127,127,0.08)' }}><I18nText message={'Task history'} /> <span style={{ fontWeight: 400 }}>({history.length} <I18nText message={'local)'} /></span>
      </summary>
      <div style={{ padding: '6px 9px', fontSize: 12 }}>
        <I18nElement as='input' i18nAttrs={['aria-label', 'placeholder']} type='search' className='form-control form-control-sm' data-id='aiTaskSearch' aria-label='Search task history' placeholder='Search task history' value={query} onChange={event => setQuery(event.target.value)} />
        <label style={{ display: 'flex', alignItems: 'center', gap: 4, margin: '5px 0 0' }}><input type='checkbox' data-id='aiTaskWorkspaceOnly' checked={workspaceOnly} onChange={event => setWorkspaceOnly(event.target.checked)} /><I18nText message='Only current workspace' /></label>
        {!filtered.length ? <div role='status'><I18nText message='No tasks match these filters.' /></div> : null}
      </div>
      {recent.map((record, index) => {
        const task = record.task || {}
        const entry = getAITaskEntry(task.entry?.entryId)
        const goal = entry && task.goal === entry.goal ? t(entry.title) : task.goal
        const createdAt = task.createdAt == null ? null : new Date(task.createdAt)
        const validTime = createdAt && Number.isFinite(createdAt.getTime())
        const taskKey = task.taskId || `task-${index}`
        const steps = record.steps || []
        const artifacts = record.artifacts || []
        const workflowResult = record.workflowResult || null
        // Older records may contain `task=succeeded` from the pre-fix model-
        // reply heuristic while their durable workflow evidence says otherwise.
        // Correct the label at render time so history is honest after refresh.
        const displayStatus = honestTaskStatus(task.status, workflowResult?.status)
        // A normal chat turn can complete without executing a workspace tool.
        // Describe the reply, not an unverified user goal; preserve the stored
        // task status and all explicit workflow/step outcomes.
        const open = index === 0 && ['running', 'waiting_for_user', 'incomplete', 'uncertain'].includes(displayStatus)
        return (
          <details key={taskKey} open={open} data-task-status={displayStatus} style={{ borderTop: '1px solid rgba(127,127,127,0.2)' }}>
            <summary style={{ cursor: 'pointer', padding: '7px 9px', fontSize: 12 }}>
              <TaskStatus status={displayStatus} replyOnly={displayStatus === 'succeeded' && !workflowResult} />
              <span style={{ marginLeft: 8 }}>{goal || <I18nText message={'AI task'} />}</span>
              <span data-id='aiTaskOrigin' style={{ display: 'block', marginTop: 3, color: 'var(--ai-text)', overflowWrap: 'anywhere' }}>
                {task.workspace || <I18nText message={'Unknown workspace'} />} · {validTime ? <time dateTime={createdAt.toISOString()}>{createdAt.toLocaleString(locale)}</time> : <I18nText message={'Unknown time'} />}
              </span>
            </summary>
            <div style={{ padding: '0 10px 9px', fontSize: 12 }}>
              <GoldenWorkflowResult result={workflowResult} />
              {steps.length ? (
                <ol style={{ margin: '2px 0 7px', paddingLeft: 20 }}>
                  {steps.map((step) => (
                    <li key={step.stepId} style={{ marginBottom: 4 }}>
                      <code>{step.toolName || 'tool'}</code> · <TaskStatus status={step.status} />
                      {step.riskLevel ? <span> · {step.riskLevel}</span> : null}
                      <StepResult step={step} />
                    </li>
                  ))}
                </ol>
              ) : <div style={{ marginBottom: 7, opacity: 0.75 }}><I18nText message={'No tool steps recorded.'} /></div>}
              {artifacts.length ? (
                <div style={{ marginBottom: 7 }}>
                  <strong><I18nText message={'Artifacts:'} /></strong>{' '}
                  {artifacts.map((artifact, artifactIndex) => {
                    const href = safeExternalUrl(artifact.ref)
                    const label = artifact.label || artifact.ref || artifact.type
                    return <React.Fragment key={`${artifact.type}-${artifact.ref}-${artifactIndex}`}>{artifactIndex ? ', ' : ''}{href ? <a href={href} target='_blank' rel='noopener noreferrer'>{label}</a> : <span title={artifact.ref}>{label}</span>}</React.Fragment>
                  })}
                </div>
              ) : null}
              {onExport ? (
                <div data-id='aiTaskDiagnosticExport' style={{ margin: '7px 0', paddingTop: 7, borderTop: '1px solid rgba(127,127,127,0.2)' }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                    <button type='button' className='btn btn-sm btn-outline-secondary' data-id='aiTaskExportJson' onClick={() => onExport(record, 'json', { includeEventLog: includeEventLog[taskKey] === true })}><I18nText message={'Export JSON'} /></button>
                    <button type='button' className='btn btn-sm btn-outline-secondary' data-id='aiTaskExportMarkdown' onClick={() => onExport(record, 'markdown', { includeEventLog: includeEventLog[taskKey] === true })}><I18nText message={'Export Markdown'} /></button>
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, margin: 0 }}>
                      <input
                        type='checkbox'
                        data-id='aiTaskIncludeEventLog'
                        checked={includeEventLog[taskKey] === true}
                        onChange={(event) => setIncludeEventLog((current) => ({ ...current, [taskKey]: event.target.checked }))}
                      /><I18nText message={'Include redacted event log'} /></label>
                  </div>
                  <div style={{ marginTop: 4, opacity: 0.72 }}><I18nText message={'Prompts, source code, contract arguments and credentials are never exported.'} /></div>
                </div>
              ) : null}
              {needsContinuation(displayStatus) && onContinue ? (
                <button type='button' className='btn btn-sm btn-outline-primary' data-id='aiTaskContinue' onClick={() => onContinue(record)}><I18nText message={'Continue in chat'} /></button>
              ) : null}
            </div>
          </details>
        )
      })}
      {filtered.length > visibleCount ? <button type='button' className='btn btn-sm btn-link' data-id='aiTaskShowOlder' onClick={() => setVisibleCount(count => count + 5)}><I18nText message={'Show older tasks'} /></button> : null}
    </I18nElement>
  )
}

export default AITaskTimeline
