// Bounded read-only research transport. No redirects, credentials, retries or TLS bypass.
export function checkedEndpoint(value) {
  const url = new URL(value);
  if (url.username || url.password || url.search || url.hash) throw new Error('Endpoint must not contain credentials, query parameters or fragments');
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) throw new Error('Use HTTPS or loopback HTTP');
  return url.toString().replace(/\/$/, '');
}
export async function postJSON(endpoint, body, { timeoutMs = 12000, maxBytes = 1024 * 1024 } = {}) {
  const start = performance.now();
  const url = checkedEndpoint(endpoint);
  try {
    const response = await fetch(url, { method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) { await response.body?.cancel(); return { status: 'unavailable', httpStatus: response.status, elapsedMs: Math.round(performance.now() - start) }; }
    const reader = response.body.getReader(); let bytes = 0; const chunks = [];
    while (true) { const part = await reader.read(); if (part.done) break; bytes += part.value.byteLength; if (bytes > maxBytes) { await reader.cancel(); return { status: 'oversize', maxBytes }; } chunks.push(Buffer.from(part.value)); }
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return { status: 'received', httpStatus: response.status, elapsedMs: Math.round(performance.now() - start), bytes, value };
  } catch (error) { return { status: 'unavailable', reason: error.name === 'TimeoutError' ? 'timeout' : (error.cause?.code || error.name), elapsedMs: Math.round(performance.now() - start) }; }
}

export function classifyRPC(response) {
  if (response.status !== 'received') return 'unverified';
  if (response.value?.error) {
    const { code, message = '' } = response.value.error;
    if (code === -32601 || /method .*not (?:found|supported)|method not found/i.test(message)) return 'unsupported';
    if (/only.*latest|latest.*support|just support.*latest|QUANTITY not supported|historical.*not support|block.*not support|not support.*block/i.test(message)) return 'unsupported';
    return 'rejected';
  }
  return Object.hasOwn(response.value || {}, 'result') ? 'responded' : 'invalid-response';
}
