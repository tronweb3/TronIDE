/*
 * Copyright © 2026 TronIDE
 * Licensed under the Apache License, Version 2.0.
 */

'use strict'

// GitHub Pages cannot attach custom response headers, so these policies are
// delivered through the document's CSP meta element. Keep header-only
// directives (notably frame-ancestors) out of these arrays.
const WORKBENCH_META_DIRECTIVES = Object.freeze([
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://kit.fontawesome.com https://www.googletagmanager.com https://www.google-analytics.com https://tronprotocol.github.io https://binaries.soliditylang.org",
  "style-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com https://use.fontawesome.com https://*.fontawesome.com",
  "font-src 'self' data: https://use.fontawesome.com https://*.fontawesome.com https://cdnjs.cloudflare.com",
  "img-src 'self' data: blob: https:",
  "connect-src 'self' http://localhost:* http://127.0.0.1:* ws://localhost:* ws://127.0.0.1:* https: wss://localhost:* wss://127.0.0.1:*",
  "frame-src 'self' http://localhost:* http://127.0.0.1:* https://localhost:* https://127.0.0.1:*",
  "worker-src 'self' blob:",
  "form-action 'self'"
])

// The standalone Release Notes page only renders bundled UI and local media.
// It does not compile contracts, connect to RPC endpoints, start workers, or
// host plugins, so it should not inherit the workbench's broad capabilities.
const RELEASE_NOTES_META_DIRECTIVES = Object.freeze([
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:",
  "img-src 'self' data:",
  "connect-src 'self'",
  "frame-src 'none'",
  "worker-src 'none'",
  "form-action 'self'"
])

const HEADER_ONLY_DIRECTIVES = Object.freeze([
  "frame-ancestors 'self'"
])

const WORKBENCH_META_PLACEHOLDER = '__TRONIDE_WORKBENCH_META_CSP__'
const RELEASE_NOTES_META_PLACEHOLDER = '__TRONIDE_RELEASE_NOTES_META_CSP__'

function serializePolicy (directives) {
  return directives.join('; ')
}

const WORKBENCH_META_POLICY = serializePolicy(WORKBENCH_META_DIRECTIVES)
const RELEASE_NOTES_META_POLICY = serializePolicy(RELEASE_NOTES_META_DIRECTIVES)
const HEADER_ONLY_POLICY = serializePolicy(HEADER_ONLY_DIRECTIVES)

function injectMetaPolicies (html) {
  return String(html)
    .split(WORKBENCH_META_PLACEHOLDER).join(WORKBENCH_META_POLICY)
    .split(RELEASE_NOTES_META_PLACEHOLDER).join(RELEASE_NOTES_META_POLICY)
}

module.exports = {
  HEADER_ONLY_DIRECTIVES,
  HEADER_ONLY_POLICY,
  RELEASE_NOTES_META_DIRECTIVES,
  RELEASE_NOTES_META_PLACEHOLDER,
  RELEASE_NOTES_META_POLICY,
  WORKBENCH_META_DIRECTIVES,
  WORKBENCH_META_PLACEHOLDER,
  WORKBENCH_META_POLICY,
  injectMetaPolicies,
  serializePolicy
}
