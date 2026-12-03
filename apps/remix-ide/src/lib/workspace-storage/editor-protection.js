/* Copyright 2026 [TronIDE]. Licensed under the Apache License, Version 2.0. */

'use strict'

function bindEditorStorageProtection (editor, storage, {
  targetWindow = typeof window === 'undefined' ? null : window,
  targetDocument = typeof document === 'undefined' ? null : document
} = {}) {
  if (!storage || typeof storage.subscribe !== 'function') return () => {}
  const drafts = () => [...(editor.unsavedSessions || [])].filter(path => editor.sessions?.[path] && !editor.readOnlySessions?.[path])
  const unregisterDirty = storage.registerUnsavedChanges?.(() => drafts().length > 0)
  const flushDrafts = () => {
    if (editor.storagePaused || editor.workspaceReviewMode) return
    for (const path of drafts()) {
      // The normal save path retains rewrite/transition/provider guards and
      // clears dirty state only after persistence. A failed draft must not
      // prevent other live sessions from reaching their own save attempts.
      try { editor.triggerEvent('requiringToSaveCurrentfile', [path]) } catch (error) {
        console.error('Could not save an editor draft before leaving:', error)
      }
    }
  }
  const onVisibilityChange = () => { if (targetDocument.visibilityState === 'hidden') flushDrafts() }
  targetWindow?.addEventListener('pagehide', flushDrafts)
  targetDocument?.addEventListener('visibilitychange', onVisibilityChange)
  const unsubscribe = storage.subscribe((status) => {
    const paused = status.state === 'failed' || (editor.storagePaused && status.state !== 'idle')
    if (Boolean(editor.storagePaused) === Boolean(paused)) return
    editor.storagePaused = Boolean(paused)
    editor._aiInlineSequence = (editor._aiInlineSequence || 0) + 1
    editor._aiCompleteSeq = (editor._aiCompleteSeq || 0) + 1
    editor.editor.setReadOnly(editor.storagePaused || editor.workspaceReviewMode || Boolean(editor.readOnlySessions[editor.currentSession]))
    // A debounce already pending when the failure arrived may have newer
    // content than the failed persistence operation. Save that buffer as soon
    // as storage recovers instead of waiting for another keystroke.
    if (!paused) {
      // A different file may have failed first. Its retry must also flush
      // drafts whose debounce expired while storage was paused, even after
      // the user selected another tab. Never flush untouched/stale sessions.
      const drafts = [...(editor.unsavedSessions || [])].filter(path => editor.sessions?.[path] && !editor.readOnlySessions[path])
      for (const path of drafts) editor.triggerEvent('requiringToSaveCurrentfile', [path])
      if (!drafts.length) editor.triggerEvent('requiringToSaveCurrentfile', [])
    }
  })
  return () => {
    unsubscribe()
    unregisterDirty?.()
    targetWindow?.removeEventListener('pagehide', flushDrafts)
    targetDocument?.removeEventListener('visibilitychange', onVisibilityChange)
  }
}

module.exports = { bindEditorStorageProtection }
