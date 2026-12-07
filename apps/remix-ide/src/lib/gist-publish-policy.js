'use strict'

const { uiError } = require('../../../../libs/remix-ui/i18n/messages')

// The existing gist loader decodes every "..." as a directory separator.
// A literal occurrence would change its path or overwrite another file.
function encodeGistPath (path) {
  if (String(path).includes('...')) {
    throw uiError('This path cannot be represented safely in a gist: {file}. Rename it or use a workspace backup.', { file: path })
  }
  return String(path).replace(/\//g, '...')
}

// Applies to both folder and explicitly selected file publication. Gists are
// text-only and public; never turn repository history or credential files into
// visible payload entries. This is a path/encoding guard, not a secret scanner.
function gistExclusionReason (path, content) {
  const parts = String(path).replace(/\\/g, '/').split('/').filter(Boolean)
  if (parts.some(p => /^(\.git|\.svn|\.hg|\.deps|node_modules|artifacts|build|dist)$/i.test(p))) return 'Repository metadata or generated files'
  if (parts.some(p => /^(\.env(?:\..*)?|\.npmrc|\.netrc|\.git-credentials|id_rsa|id_ed25519)$/i.test(p)) || /\.(pem|key|p12|pfx|keystore)$/i.test(parts[parts.length - 1] || '')) return 'Credential files'
  // Upload/restore stores binary bytes in a data URL. Apply the same binary
  // boundary as workspace text exports before checking raw control bytes.
  if (typeof content === 'string' && content.startsWith('data:') && content.includes(';base64,')) return 'Binary or invalid UTF-8 content'
  // Binary rejection intentionally includes ASCII control bytes.
  // eslint-disable-next-line no-control-regex
  if (typeof content !== 'string' || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffd]/.test(content)) return 'Binary or invalid UTF-8 content'
  return null
}

module.exports = { gistExclusionReason, encodeGistPath }
