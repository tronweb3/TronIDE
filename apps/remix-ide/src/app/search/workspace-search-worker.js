'use strict'

const { runSearchJob } = require('./workspace-search')

self.onmessage = ({ data }) => {
  try {
    self.postMessage({ result: runSearchJob(data) })
  } catch (error) {
    self.postMessage({ error: error.message || String(error) })
  }
}

// A posted job is otherwise queued while the browser downloads this script.
// Let the caller distinguish startup delay from expensive regex execution.
self.postMessage({ type: 'ready' })
