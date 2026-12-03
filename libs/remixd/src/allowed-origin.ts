/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */

/** An explicit IDE URL authorizes exactly its HTTP(S) origin, including port. */
export function allowedRemixdOrigin (value: unknown): string {
  // Reject control characters rather than letting URL silently normalize them.
  // eslint-disable-next-line no-control-regex
  if (typeof value !== 'string' || !value || /[\u0000-\u0020\u007f]/.test(value)) {
    throw new Error('An explicit HTTP(S) IDE URL is required. Use -u <allowed IDE URL>.')
  }
  let url: URL
  try { url = new URL(value) } catch (_) {
    throw new Error('Invalid IDE URL. Use -u <allowed HTTP(S) IDE URL>.')
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('The allowed IDE origin must use HTTP(S) without URL credentials.')
  }
  return url.origin
}
