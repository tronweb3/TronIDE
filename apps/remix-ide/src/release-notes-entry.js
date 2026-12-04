/*
 * Copyright © 2026 TronIDE
 * Licensed under the Apache License, Version 2.0.
 */

'use strict'

const { installExtensionErrorSuppressor } = require('./lib/suppress-extension-errors')
const { isTopLevelWindow } = require('./lib/frame-guard')

function renderReleaseNotes () {
  const root = document.getElementById('release-notes-root')
  if (!root) return
  const { ReleaseNotes } = require('./app/ui/release-notes/release-notes')
  const { t, subscribe } = require('../../../libs/remix-ui/i18n/runtime')
  const updateTitle = () => { document.title = t('Release Notes') + ' · TRON IDE' }
  updateTitle()
  subscribe(updateTitle)
  root.replaceChildren(new ReleaseNotes({ standalone: true }).render())
}

if (isTopLevelWindow(window)) {
  installExtensionErrorSuppressor(window)
  if (document.readyState === 'loading') {
    window.addEventListener('DOMContentLoaded', renderReleaseNotes, { once: true })
  } else {
    renderReleaseNotes()
  }
}
