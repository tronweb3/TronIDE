/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
// Private same-process evidence, never a source-bearing field in the plugin API.
const results = new WeakMap()
const createSourceEvidence = () => {
  const sources = Object.create(null)
  let complete = true
  return {
    capture: (path, content) => {
      if (typeof path !== 'string' || typeof content !== 'string' || (Object.hasOwn(sources, path) && sources[path].content !== content)) { complete = false; return }
      sources[path] = { content }
    },
    finish: (result, allowEmpty = false) => {
      const snapshot = complete && (allowEmpty || Object.keys(sources).length) ? Object.fromEntries(Object.entries(sources).map(([path, value]) => [path, { content: value.content }])) : null
      results.set(result, { snapshot, output: JSON.stringify(result) })
      return result
    }
  }
}
const getSourceEvidence = result => {
  const evidence = results.get(result)
  try { return evidence && evidence.output === JSON.stringify(result) ? evidence.snapshot : undefined } catch (_) { return undefined }
}
module.exports = { createSourceEvidence, getSourceEvidence }
