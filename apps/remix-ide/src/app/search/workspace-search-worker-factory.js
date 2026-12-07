// Webpack emits a same-origin, content-hashed worker; no blob/eval or CSP change.
export function createWorkspaceSearchWorker () {
  return new Worker(new URL('./workspace-search-worker.js', import.meta.url))
}
