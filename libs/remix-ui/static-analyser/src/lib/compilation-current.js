'use strict'

// Compare source bytes, not just the selected filename. readFile must include
// the active editor buffer so unsaved edits invalidate the AST too.
async function isCompilationCurrent (source, readFile) {
  const entries = Object.entries(source?.sources || {})
  if (!source?.target || !entries.length || !source.sources[source.target]) return false
  try {
    for (const [path, input] of entries) {
      if (typeof input?.content !== 'string' || await readFile(path) !== input.content) return false
    }
    return true
  } catch (_) {
    return false
  }
}

module.exports = { isCompilationCurrent }
