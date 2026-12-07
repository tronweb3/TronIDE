/* Copyright © 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import React, { useEffect, useId, useRef } from 'react'
import { I18nText, useLocale } from '../i18n/react'
import { t } from '../i18n/runtime'
import { css, events, closeHelp } from './shared'

export function HelpTooltip ({ message, label = 'More information', values = {}, dataId }: {
  message: string, label?: string, values?: Record<string, unknown>, dataId?: string
}) {
  useLocale()
  const id = `tronide-react-help-${useId()}`
  const ref = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    const root = ref.current
    return () => closeHelp(root)
  }, [])
  return <span ref={ref} className={css.host} data-help-tooltip="" data-pinned="false" onMouseEnter={events.enter} onMouseLeave={events.leave}>
    <button type="button" className={css.trigger} data-id={dataId} aria-label={t(label)} aria-describedby={id} aria-expanded="false" onFocus={events.focus} onBlur={events.blur} onClick={events.click}>
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true" focusable="false"><circle cx="8" cy="8" r="6.5" /><path d="M8 7v5M8 4v1" strokeWidth="1.5" /></svg>
    </button>
    <span id={id} className={css.bubble} role="tooltip" {...{ popover: 'manual' }} hidden><I18nText message={message} values={values} /></span>
  </span>
}
