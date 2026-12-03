'use strict'

// Reuse the existing notification/confirmation surfaces; names are plain text,
// and values from files never appear in these path-only export diagnostics.
function workspaceExportNotes (bundle, translate = value => value) {
  const excluded = (bundle.warnings || []).map(item => `${item.path}: ${translate(item.reason)}`)
  const warnings = (bundle.safetyWarnings || []).map(item => `${item.path}: ${translate(item.reason)}`)
  return [excluded.length ? translate('Excluded files:') + '\n' + excluded.join('\n') : '', warnings.length ? translate('Included files to review:') + '\n' + warnings.join('\n') : ''].filter(Boolean).join('\n')
}

// The legacy string helper remains unchanged for APIs and native confirm dialogs.
// Home notifications retain descriptors so their saved copy can change locale.
function workspaceExportUiMessage (bundle, summary) {
  const { uiMessage } = require('../../../../libs/remix-ui/i18n/runtime')
  const { joinUiMessages } = require('../../../../libs/remix-ui/i18n/messages')
  const lines = [summary]
  for (const [items, heading] of [[bundle.warnings, 'Excluded files:'], [bundle.safetyWarnings, 'Included files to review:']]) {
    if (!items || !items.length) continue
    lines.push(uiMessage(heading))
    for (const item of items) lines.push(uiMessage('{path}: {reason}', { path: item.path, reason: uiMessage(item.reason) }))
  }
  return joinUiMessages(lines, '\n')
}

function workspaceDownloadName (value) {
  // Retain Chinese and other Unicode names, but remove download/path controls.
  // eslint-disable-next-line no-control-regex -- Strip unsafe filename control bytes.
  return String(value || 'workspace').replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, '-').slice(0, 64).replace(/[\uD800-\uDBFF]$/, '').replace(/[. ]+$/, '') || 'workspace'
}

module.exports = { workspaceExportNotes, workspaceExportUiMessage, workspaceDownloadName }
