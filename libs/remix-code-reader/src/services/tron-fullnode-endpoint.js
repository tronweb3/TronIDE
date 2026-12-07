/* Copyright 2026 [TronIDE]. Licensed under the Apache License, Version 2.0. */

// FullNode metadata is diagnostic context, not a transport configuration
// object. Keep only the origin so paths, query strings, fragments, and
// credential-bearing URLs can never be rendered or persisted by a caller.
export const normalizeTronFullNodeEndpoint = (value) => {
  if (!value) return null
  try {
    const url = new URL(String(value))
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null
    return url.origin.slice(0, 200)
  } catch (error) {
    return null
  }
}
