/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import React from 'react'
import { I18nText } from '../../../../remix-ui/i18n/react'

const loadTimeline = () => import(/* webpackChunkName: "ai-task-history" */ './AITaskTimeline')

// React.lazy remembers a rejected import. Recreate only this small subtree on
// explicit retry; history failures must never unmount the chat or its draft.
export default class AITaskHistoryBoundary extends React.Component {
  state = { error: false, Timeline: React.lazy(loadTimeline) }

  static getDerivedStateFromError () { return { error: true } }

  render () {
    if (this.state.error) {
      return <div role="alert" data-id="aiTaskHistoryUnavailable">
        <I18nText message="Task history could not load. Your conversation is still available." />
        <button type="button" className="btn btn-sm btn-secondary" onClick={() => this.setState({ error: false, Timeline: React.lazy(loadTimeline) })}>
          <I18nText message="Retry" />
        </button>
      </div>
    }
    const { Timeline } = this.state
    return <React.Suspense fallback={<div role="status"><I18nText message="Loading…" /></div>}>
      <Timeline {...this.props} />
    </React.Suspense>
  }
}
