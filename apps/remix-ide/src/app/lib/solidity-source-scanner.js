/* Copyright © 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'

// Scan only lexical boundaries. Never run source-removal regexes over strings:
// a license marker or an import in a literal is ordinary contract data.
function scanSolidity (source) {
  const tokens = []
  const comments = []
  let i = 0
  while (i < source.length) {
    const start = i
    const c = source[i]
    if (/\s/.test(c)) { i++; continue }
    if (c === '/' && source[i + 1] === '/') {
      while (i < source.length && source[i] !== '\n' && source[i] !== '\r') i++
      comments.push({ start, end: i, text: source.slice(start, i) }); continue
    }
    if (c === '/' && source[i + 1] === '*') {
      i += 2
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) i++
      i = Math.min(source.length, i + 2)
      comments.push({ start, end: i, text: source.slice(start, i) }); continue
    }
    if (c === '"' || c === "'") {
      i++
      while (i < source.length && source[i] !== c) { if (source[i] === '\\') i++; i++ }
      i = Math.min(source.length, i + 1)
      tokens.push({ start, end: i, text: source.slice(start, i), string: true }); continue
    }
    if (/[a-zA-Z_$]/.test(c)) {
      while (i < source.length && /[a-zA-Z0-9_$]/.test(source[i])) i++
    } else i++
    tokens.push({ start, end: i, text: source.slice(start, i) })
  }
  const directives = []
  for (let t = 0; t < tokens.length; t++) {
    if (!tokens[t].string && ['pragma', 'import'].includes(tokens[t].text)) {
      const start = t
      while (t < tokens.length && tokens[t].text !== ';') t++
      if (t === tokens.length) throw new Error('Incomplete Solidity directive. Compile the source again.')
      const statement = tokens.slice(start, t + 1)
      directives.push({ start: statement[0].start, end: tokens[t].end, kind: statement[0].text, tokens: statement, text: source.slice(statement[0].start, tokens[t].end) })
    }
  }
  return { tokens, comments, directives }
}

function imports (source) {
  return scanSolidity(source).directives.filter(d => d.kind === 'import').map(d => d.tokens.find(t => t.string)?.text.slice(1, -1)).filter(Boolean)
}

module.exports = { scanSolidity, imports }
