/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */

const identifier = /^[A-Za-z_]\w*$/
const quoted = token => (token?.[0] === '"' || token?.[0] === '`') && token.length > 1 && token.at(-1) === token[0]
const dsn = /^([^:@\s]+):([\s\S]+)@(?:tcp|unix)\(/
const envAt = (tokens, i) => tokens[i] === 'os' && tokens[i + 1] === '.' && tokens[i + 2] === 'Getenv' &&
  tokens[i + 3] === '(' && /^"[A-Za-z_]\w*"$/.test(tokens[i + 4]) && tokens[i + 5] === ')'

// Only the password argument of this particular fmt.Sprintf may establish
// a reference. A partially literal password, a plain DSN containing "%s",
// a literal argument or an unsupported format/expression keeps protection.
function publicFormat (tokens, i, user, password, assigned) {
  if (!/^%[sv]$/.test(password) || tokens[i - 1] !== '(' || tokens[i - 2] !== 'Sprintf' ||
      tokens[i - 3] !== '.' || tokens[i - 4] !== 'fmt' || tokens[i + 1] !== ',') return false
  const verbs = user.match(/%[%sv]/g) || []
  if (user.replace(/%[%sv]/g, '').includes('%')) return false
  let before = verbs.filter(verb => verb !== '%%').length
  let start = i + 2; let depth = 0
  for (let n = start; n < tokens.length && n - i <= 128; n++) {
    const token = tokens[n]
    if (depth === 0 && (token === ',' || token === ')')) {
      if (!before) {
        if (n === start + 6 && envAt(tokens, start)) return true
        // Allow ordinary parameter/field reads, but never infer that a
        // local assignment containing literal or computed data is an input.
        if ((n - start) % 2 !== 1) return false
        for (let j = start; j < n; j++) {
          if ((j - start) % 2 ? tokens[j] !== '.' : !identifier.test(tokens[j]) || assigned.has(tokens[j])) return false
        }
        return true
      }
      if (token === ')') return false
      before--; start = n + 1
    } else if (['(', '[', '{'].includes(token)) depth++
    else if ([')', ']', '}'].includes(token)) { if (!depth) return false; depth-- }
  }
  return false
}

export function hasGoCredentialDSN (text, sensitive) {
  if (!/@(?:tcp|unix)\(/.test(text)) return false
  const tokens = []; const assigned = new Set(); const lineBreakBefore = new Set()
  let previousCodeEnd = 0
  // Comments, strings and rune literals are separate lexical regions: a
  // comment delimiter inside a string does not terminate the Go code. An
  // unterminated string ends at the line break: no later quote on that line
  // can open a string, so it is consumed once instead of rescanned at every
  // quote. A rune is at most ten units ('\U0010FFFF'); a longer one is not.
  const lexemes = /\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:\\[^\r\n]|[^"\\\r\n])*"?|\x60[^\x60]*\x60|'(?:\\[^\r\n]|[^'\\\r\n]){0,10}'|[a-z_]\w*|:=|==|!=|<=|>=|\S/gi
  for (const m of text.matchAll(lexemes)) {
    const token = m[0]
    if (token.startsWith('//') || token.startsWith('/*')) {
      for (const q of token.matchAll(/"([^"\r\n]*)"|\x60([^\x60]*)\x60/g)) {
        const password = dsn.exec(q[1] ?? q[2])?.[2]
        if (password && !/^(?:%[sv]|pass(?:word|wd)?|example|placeholder|changeme|redacted)$/i.test(password) && sensitive(password)) return true
      }
    } else {
      if (/[\r\n]/.test(text.slice(previousCodeEnd, m.index))) lineBreakBefore.add(tokens.length)
      tokens.push(token)
      previousCodeEnd = m.index + token.length
    }
  }
  for (let i = 1; i < tokens.length; i++) {
    if (tokens[i] === '=' || tokens[i] === ':=') {
      const after = i + 7
      // A lookup followed by concatenation or indexing is not a pure
      // environment binding. A newline after ')' ends the Go statement.
      if (envAt(tokens, i + 1) && (after === tokens.length || lineBreakBefore.has(after) || [';', '}', ')'].includes(tokens[after]))) continue
      for (let j = i - 1; j >= 0 && identifier.test(tokens[j]); j -= 2) {
        assigned.add(tokens[j])
        if (tokens[j - 1] !== ',') break
      }
    }
  }
  for (let i = 0; i < tokens.length; i++) {
    if (!quoted(tokens[i])) continue
    const parts = dsn.exec(tokens[i].slice(1, -1))
    if (parts && !publicFormat(tokens, i, parts[1], parts[2], assigned) && sensitive(parts[2])) return true
  }
  return false
}
