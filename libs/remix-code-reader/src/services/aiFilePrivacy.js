/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import { hasCredentialLiteral, hasAmbiguousCredentialExpression } from './credential-content.js'
import { isCredentialPath } from './credential-path.js'
import messages from '../../../remix-ui/i18n/messages.js'

// File names, not arbitrary words in source code: Wallet.sol / wallet.js and
// public Solidity seed parameters are ordinary source files, not credentials.
export function isPrivateAIFile (path, content) {
  return isCredentialPath(path) || (typeof content === 'string' && hasCredentialLiteral(content, { sourcePath: path, includeBareHex: false }))
}
export function assertPublicAIFile (path, content) {
  if (isPrivateAIFile(path, content)) throw messages.uiError('Credential and wallet files are not sent to AI. Select a source file instead.')
  return hasAmbiguousCredentialExpression(content, { sourcePath: path }) || (typeof content === 'string' && hasCredentialLiteral(content, { sourcePath: path }))
}

// Capture host identity before awaiting the public bus or lazy review surface.
export async function captureAIFileReview (host, path) {
  const plugin = host.props.plugin
  const binding = { path, plugin, revision: host._aiRequestConfigRevision, stopEpoch: host._fileReviewEpoch, tool: host._activeAiToolContext, controller: host._aiAbort }
  binding.context = await plugin.call('fileManager', 'captureFileDisclosureContext', path)
  if (typeof binding.context !== 'string' || !binding.context) throw messages.uiError('Read current file error')
  return binding
}
