/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'

function parseLocation (line, errorType) {
  if (errorType && line.startsWith(errorType + ':')) return null
  const match = line.match(/^([ \t]*-->[ \t]*|)(.+?):(\d+):(\d+):/)
  if (!match) return null
  return { file: match[2], line: Number(match[3]), column: Number(match[4]), marker: match[1] }
}

function insertedLineCount (context) {
  if (!context || typeof context.source !== 'string' || !context.source) return 0
  const compiled = context.sources?.[context.filename]?.content
  if (typeof compiled !== 'string' || compiled === context.source || !compiled.endsWith(context.source)) return 0
  const prefix = compiled.slice(0, compiled.length - context.source.length)
  // The runner mutates its root source before compiling. Only undo that
  // observed, known import insertion; never infer an offset from a filename.
  if (!/^\r?\nimport ['"](?:remix_tests\.sol|tests\.sol)['"];\r?\n$/.test(prefix)) return 0
  return (prefix.match(/\n/g) || []).length
}

function compilerDiagnostic (error, context) {
  const original = error.formattedMessage || error.message
  if (typeof original !== 'string') return { message: original }
  const errorType = error.type || original.match(/^([A-Za-z]*(?:Error|Warning)):/)?.[1]
  const shift = insertedLineCount(context)
  let snippetShift = 0
  let position = null
  const lines = original.split('\n').map(line => {
    const location = parseLocation(line, errorType)
    if (location) {
      snippetShift = shift && location.file === context.filename && location.line > shift ? shift : 0
      const mapped = { file: location.file, line: location.line - snippetShift, column: location.column }
      if (!position) position = mapped
      if (snippetShift) {
        const anchor = `${location.marker}${location.file}:${location.line}:${location.column}:`
        return `${location.marker}${location.file}:${mapped.line}:${location.column}:` + line.slice(anchor.length)
      }
    } else if (snippetShift) {
      const gutter = line.match(/^(\s*)(\d+)([ \t]*\|)/)
      if (gutter && Number(gutter[2]) > snippetShift) {
        return gutter[1] + (Number(gutter[2]) - snippetShift) + line.slice(gutter[1].length + gutter[2].length)
      }
      if (!/^[ \t]*\|/.test(line)) snippetShift = 0
    }
    return line
  })
  return {
    message: lines.join('\n'),
    position,
    errorType
  }
}

module.exports = compilerDiagnostic
