/* Copyright 2026 [TronIDE]. Licensed under the Apache License, Version 2.0. */
import React, { useEffect, useState } from 'react'
import Checkbox from 'antd/lib/checkbox'
import { I18nText } from '../../../../../remix-ui/i18n/react'
import { usageAnalytics } from '../../../services/usageAnalytics'

export default function UsageAnalyticsSettings () {
  const [enabled, setEnabled] = useState(() => { usageAnalytics.start(); return usageAnalytics.enabled() })
  useEffect(() => usageAnalytics.subscribe(setEnabled), [])
  return <div data-id='usageAnalyticsSettings' style={{ marginTop: 8, padding: 8, border: '1px solid rgba(127,127,127,0.25)', borderRadius: 4 }}>
    <Checkbox data-id='usageAnalyticsToggle' checked={enabled} disabled={!usageAnalytics.supported()}
      onChange={(event) => setEnabled(usageAnalytics.setEnabled(event.target.checked))}><I18nText message='Share anonymous usage with Google Analytics' /></Checkbox>
    <p style={{ margin: '6px 0', fontSize: 12, color: 'var(--ai-text)' }}><I18nText message='Optional, off until you agree. Sends visits and AI provider, approved model ID, result and duration.' /></p>
    {usageAnalytics.environment === 'test' ? <p style={{ margin: '6px 0', fontSize: 12, color: 'var(--ai-text)' }}><I18nText message='Test environment: usage is sent only to the separate test analytics property.' /></p> : null}
    <p style={{ margin: 0, fontSize: 12, color: 'var(--ai-text)' }}><I18nText message='No API keys, prompts, source code, tool arguments, wallet data or full URLs. Turning off stops new uploads and removes analytics cookies; it does not erase reports already sent to Google. The local stats controls below affect this device only.' />{' '}{!usageAnalytics.supported() ? <I18nText message='Uploads are disabled outside the approved HTTPS production and test TronIDE sites.' /> : null}{' '}<a href='https://policies.google.com/technologies/partner-sites' target='_blank' rel='noopener noreferrer'><I18nText message='How Google uses data' /></a></p>
    <details data-id='usageAnalyticsDefinitions' style={{ marginTop: 6, fontSize: 12 }}>
      <summary><I18nText message='How usage is counted' /></summary>
      <p style={{ margin: '6px 0' }}><I18nText message='One user question can make several model requests; code completion is counted separately. Daily/weekly/monthly users are browser-cookie counts, not accounts.' /></p>
    </details>
  </div>
}
