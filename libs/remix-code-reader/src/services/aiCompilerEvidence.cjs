/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
// A single immutable, same-process snapshot. Never trust source claims supplied
// through Explain's plugin arguments, nor reconstruct inputs from edited files.
let latest
const recordCompilerDiagnostics = (data, source) => {
  latest = undefined
  if (!source?.target || !source.sources) return
  const errors = [...(Array.isArray(data?.errors) ? data.errors : []), ...(data?.error ? [data.error] : [])]
  const sources = Object.create(null)
  for (const [path, value] of Object.entries(source.sources)) {
    if (typeof value?.content !== 'string') return
    sources[path] = Object.freeze({ content: value.content })
  }
  if (!Object.keys(sources).length) return
  const diagnostics = Object.freeze(errors.flatMap(error => [error.formattedMessage, error.message]).filter(value => typeof value === 'string' && value.trim()).map(value => value.trim()))
  latest = Object.freeze({ target: source.target, sources: Object.freeze(sources), diagnostics })
}
const getCompilerDiagnosticEvidence = message => typeof message === 'string' && latest?.diagnostics.includes(message.trim()) ? latest : undefined
module.exports = { recordCompilerDiagnostics, getCompilerDiagnosticEvidence }
