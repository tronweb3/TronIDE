/*
 * Copyright 2026 [TronIDE]
 * Licensed under the Apache License, Version 2.0.
 */

import { I18nElement, I18nText } from '../../../../../remix-ui/i18n/react'
import React from 'react'
import { DEPLOYMENT_NEXT_STEP_ENTRIES } from '../../../services/aiTaskEntries'
import './index.css'

const short = (value, start = 10, end = 8) => {
  const text = String(value || '')
  if (text.length <= start + end + 3) return text
  return `${text.slice(0, start)}…${text.slice(-end)}`
}

const AIDeploymentNextSteps = ({ deployment, busy = false, onStart, onDismiss }) => {
  if (!deployment?.contractAddress) return null
  return (
    <I18nElement as={'section'} i18nAttrs={['aria-label']} className="ai-deploy-next" data-id="aiDeploymentNextSteps" aria-label="AI deployment next steps">
      <div className="ai-deploy-next-head">
        <div>
          <strong><I18nText message={'AI next steps'} /></strong>
          <div className="ai-deploy-next-context">
            {deployment.contractName || <I18nText message={'Contract'} />} · {short(deployment.contractAddress)} · {deployment.network || <I18nText message={'network pending'} />}
            {deployment.transactionHash ? <I18nText message={' · {value0}'} values={{ value0: short(deployment.transactionHash) }} /> : ''}
          </div>
        </div>
        <I18nElement as={'button'} i18nAttrs={['aria-label']} type="button" className="ai-deploy-next-dismiss" data-id="aiDeployNextDismiss" aria-label="Dismiss deployment next steps" onClick={onDismiss}>×</I18nElement>
      </div>
      <p><I18nText message={'Actions start only when selected. Writes and wallet signatures still require approval.'} /></p>
      <div className="ai-deploy-next-grid">
        {DEPLOYMENT_NEXT_STEP_ENTRIES.map((entry) => (
          <button
            type="button"
            key={entry.id}
            data-id={entry.dataId}
            disabled={busy}
            onClick={() => onStart && onStart(entry.id)}
          >
            <strong><I18nText message={entry.title} /></strong>
            <span><I18nText message={entry.description} /></span>
          </button>
        ))}
      </div>
    </I18nElement>
  )
}

export default AIDeploymentNextSteps
