/*
 * Copyright 2026 [TronIDE]
 * Licensed under the Apache License, Version 2.0.
 */

'use strict'

// Workspace HTML is untrusted, including the purported preview wrapper. Only
// this fixed shell runs in the IDE origin; every byte from the workspace is
// confined to an opaque-origin iframe. The inherited CSP also prevents a
// modified preview from contacting a wallet, RPC, or remote tracking endpoint.
function isolatedPreviewShell (html) {
  const escaped = String(html).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; frame-src about: 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'"><title>TronIDE isolated preview</title><style>html,body,iframe{margin:0;width:100%;height:100%;border:0}iframe{display:block}</style></head><body><iframe title="TronIDE preview boundary" sandbox="allow-scripts" referrerpolicy="no-referrer" srcdoc="${escaped}"></iframe></body></html>`
}

/**
 * Open the preview tab while the initiating click still has transient user
 * activation. The project read may be asynchronous, so opening the final blob
 * URL only after it completes is popup-blocker dependent. Do not pass the
 * `noopener` feature to window.open: browsers correctly return null for that
 * mode even when the tab opened. Instead, detach the same-origin blank tab
 * synchronously, then navigate it after the preview content is ready.
 */
async function openDappPreviewWindow (windowObject, loadProject) {
  const previewWindow = windowObject.open('about:blank', '_blank')
  if (!previewWindow) return { opened: false }

  let previewUrl = null
  try {
    previewWindow.opener = null
    // window.open clones the opener's tab-scoped storage before detachment.
    // Clear only this newly-created tab's copy, never the IDE's own storage.
    previewWindow.sessionStorage.clear()
    const result = await loadProject()
    const html = result?.files?.['preview.html']
    if (!html) throw new Error('preview.html is missing.')
    if (previewWindow.closed) throw new Error('The preview tab was closed before the project was ready.')

    const blob = new windowObject.Blob([isolatedPreviewShell(html)], { type: 'text/html' })
    previewUrl = windowObject.URL.createObjectURL(blob)
    previewWindow.location.replace(previewUrl)
    windowObject.setTimeout(() => windowObject.URL.revokeObjectURL(previewUrl), 60000)
    return { opened: true }
  } catch (error) {
    if (previewUrl) windowObject.URL.revokeObjectURL(previewUrl)
    try { previewWindow.close() } catch (closeError) {}
    throw error
  }
}

module.exports = { openDappPreviewWindow, isolatedPreviewShell }
