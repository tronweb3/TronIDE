/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
/* eslint-disable no-template-curly-in-string -- Scan-view placeholders, never interpolation. */
import { ciDialect, jenkinsCIRegions, yamlCIRegions } from './credential-ci.js'

// Interpret shell expansion only in shell files, shell examples and known
// command containers. A JS string containing "$NAME" remains a literal.
const shellPath = path => /(?:^|\/)\.env(?:\.[^/]*)?$|\.(?:sh|bash|zsh)$/i.test(path)
const expansionDataPath = path => /\.(?:ya?ml|toml|ini|cfg|conf|properties)$/i.test(path)
const scriptField = name => /^(?:run|script|before_script|after_script|before_install|install|before_deploy|after_deploy|before_success|after_success|after_failure)$/i.test(name || '')
const composeDocument = text => /^(?:services|"services"|'services'):[ \t]*(?:\{|(?:#.*)?$)/m.test(text)
// Horizontal padding only: crossing newlines here retries the same suffix
// from every blank line and makes harmless documentation quadratic.
const shellExample = text => {
  if (/(?:^|[\s`;(])(?:[\w./-]*\/)?(?:curl|wget|mysql|mysqldump|mariadb|sshpass|docker|podman|sh|bash)\b/.test(text)) return true
  if (/(?:^|[\r\n;|&])[ \t]*(?:export|env|sudo)\s|\$\(|^\s*[({]\s*[A-Z_][A-Z0-9_]*=|(?:&&|\|\||\|)\s*[A-Z_][A-Z0-9_]*=/.test(text)) return true
  // Consume each word once. Retrying a suffix from every `A=` in a long
  // comma-delimited word makes discovery quadratic before inspection starts.
  for (const word of text.matchAll(/[^\s;|&]+/g)) {
    if (/^[({]*[A-Z_][A-Z0-9_]*[ \t]*(?::=|=)/.test(word[0]) && /[ \t]/.test(text[word.index + word[0].length] || '')) return true
  }
  return false
}
const stringEnd = (text, start) => {
  const quote = text[start]
  for (let at = start + 1; at < text.length; at++) {
    if (text[at] === '\\') at++
    else if (text[at] === quote) return at + 1
  }
  return -1
}
// Shell continuations join words, including executable/option names. Indices
// below refer only to this scan view; exported source is never changed.
const continuationView = text => text.replace(/\\(?:\r\n|\r|\n)/g, '')
// An empty default (${NAME:-}) or an unset error (${NAME:?message}) cannot
// supply a literal value; ${NAME:-literal} and ${NAME:+literal} still can.
const referenceText = raw => /^\$(?:[a-z_]\w*|[0-9@*#?$!_-])$|^\$\{(?:[a-z_]\w*|[0-9]+|[@*#?$!_-])\}$|^\$\{[a-z_]\w*(?::?[-=]|:?\?[^{}$`'"\r\n]*)\}$/i.test(raw) ||
  /^\$\{[a-z_]\w*(?:##?|%%?)[^{}$`'"\r\n]*\}$/i.test(raw) ||
  /^\$\{\{[ \t]*[a-z_]\w*(?:\.[a-z_]\w*|\[[ \t]*(?:'[^'\r\n]+'|"[^"\r\n]+")[ \t]*\])*[ \t]*\}\}$/i.test(raw)
const composeReferenceText = raw => {
  // One path through nested defaults, not recursive rescans of each suffix.
  let at = 0; let closing = 0
  const name = /[a-z_]\w*/iy
  while (raw[at] === '$') {
    const braced = raw[++at] === '{'
    if (braced) at++
    name.lastIndex = at
    if (!name.test(raw)) return false
    at = name.lastIndex
    if (!braced) break
    if (raw[at] === '}') { at++; break }
    if (raw[at] === ':') at++
    const operator = raw[at++]
    if (operator === '?') {
      // Required-value messages (even nested expressions) are errors, never
      // fallback password bytes. Still require a complete balanced expression.
      let depth = 1
      while (at < raw.length && depth) {
        if (raw[at] === '{') depth++
        else if (raw[at] === '}') depth--
        at++
      }
      if (depth) return false
      break
    }
    if (operator !== '-' && operator !== '+') return false
    if (raw[at] === '}') { at++; break }
    closing++
  }
  while (closing-- > 0) if (raw[at++] !== '}') return false
  return at === raw.length && at > 0
}
const patch = (text, edits) => {
  const chunks = []; let start = 0
  for (const edit of edits.sort((a, b) => a.start - b.start || b.end - a.end)) {
    if (edit.start < start) continue
    chunks.push(text.slice(start, edit.start), edit.value); start = edit.end
  }
  return chunks.join('') + text.slice(start)
}

// Lexical scopes, not execution: quotes/expansions have indexed ends, and each
// command-substitution body is visited once. Deep $(...) must not repeatedly
// scan an ancestor's whole suffix. Malformed input stays available to the raw
// literal scanner; an exhausted work budget requests review, never permission.
function shellStructure (text, start, end, spend, make) {
  const pairs = new Map(); const comments = new Map()
  const root = { kind: 'root', start, end, body: start, close: '', quote: '' }
  const stack = [root]; const scopes = [root]
  const push = (kind, at, body, close) => {
    const frame = { kind, start: at, body, end, close, quote: '' }
    stack.push(frame)
    if (kind === 'command' || kind === 'group') scopes.push(frame)
  }
  for (let at = start; at < end; at++) {
    spend(1)
    const frame = stack.at(-1); const char = text[at]
    if (char === '\\' && frame.close !== "'") { at++; continue }
    if (frame.kind === 'quote') {
      if (char === frame.close) { frame.end = at + 1; frame.closed = true; pairs.set(frame.start, frame); stack.pop() } else if (/\r|\n/.test(char)) { frame.end = at; pairs.set(frame.start, frame); stack.pop() } else if (frame.close === '"' && char === '$' && text[at + 1] === '(') { push('command', at, at + 2, ')'); at++ } else if (frame.close === '"' && char === '$' && text[at + 1] === '{') { push(make && /^[ \t]*shell[ \t]+/.test(text.slice(at + 2, end)) ? 'command' : 'parameter', at, at + 2, '}'); at++ } else if (frame.close === '"' && char === '`') push('command', at, at + 1, '`')
      continue
    }
    if (frame !== root && char === frame.close) { frame.end = at + 1; frame.closed = true; pairs.set(frame.start, frame); stack.pop(); continue }
    if (char === '"' || char === "'") { push('quote', at, at + 1, char); continue }
    if (char === '$' && (text[at + 1] === '(' || text[at + 1] === '{')) { push(text[at + 1] === '(' || (make && /^[ \t]*shell[ \t]+/.test(text.slice(at + 2, end))) ? 'command' : 'parameter', at, at + 2, text[at + 1] === '(' ? ')' : '}'); at++; continue }
    if (char === '`') { push('command', at, at + 1, '`'); continue }
    if (char === '(' || char === '{') { push(frame.kind === 'parameter' ? 'parameter' : 'group', at, at + 1, char === '(' ? ')' : '}'); continue }
    if (char === '#' && frame.kind !== 'parameter' && (at === start || /[\s;|&]/.test(text[at - 1]))) {
      const from = at
      while (at < end && !/[\r\n]/.test(text[at])) { spend(1); at++ }
      comments.set(from, at); at--
    }
  }
  for (const frame of stack.slice(1)) pairs.set(frame.start, frame)
  return { pairs, comments, scopes }
}
const shellCommands = new Set(['curl', 'wget', 'mysql', 'mysqldump', 'mariadb', 'mysqladmin', 'mysqlimport', 'mysqlcheck', 'mariadb-dump', 'sshpass', 'docker', 'podman', 'sh', 'bash', 'zsh', 'dash', 'ksh', 'echo', 'printf', 'eval', 'su', 'ssh', 'alias'])
const wrappers = new Set(['env', 'sudo', 'time', 'nohup', 'xargs', 'command', 'exec', 'builtin', 'nice', 'timeout', 'setsid', 'stdbuf'])
const wrapperArguments = { env: 'uSC', sudo: 'ugphCrDt', time: 'fo', xargs: 'nPsLIEad', nice: 'n', timeout: 'ks', stdbuf: 'ioe' }
// Options that read a credential from standard input. Literal pipe or
// here-string input to them is the credential itself.
const stdinCredentialOption = /^--(?:password-stdin|token-stdin|with-token)$/
const stdinDash = /[ \t]+-(?=[\s;|&<>]|$)/y
// After an empty assignment word: [1] spacing, then [2] a terminator/comment/end,
// [3] a quoted or substituted word, or [4] the first character of a command word.
const emptyNext = /([ \t]*)(?:([\r\n;&|)#]|$)|(["'`$])|([^\s(){}<>]))/y
// The user half of "user:" is an API key when it looks like one, not a login.
const userKey = user => /^(?:[spr]k_(?:live|test)_|gh[pousr]_|github_pat_|glpat-|xox[abprs]-|AKIA)/.test(user) || user.length >= 20 || (user.length >= 6 && /[A-Z0-9]/.test(user))
const inferredCommand = /[ \t]+(?:[\w./-]*\/)?(?:npm|npx|pnpm|yarn|node|curl|wget|mysql|docker|sh|bash)(?=[ \t;|&]|$)/y
// Decode a flat argv list without executing it. YAML also permits single-quoted
// and plain scalars. Nested/unsupported values remain unmasked and need review.
const argvView = (raw, yaml = false) => {
  let args
  try { args = JSON.parse(raw) } catch (error) {
    if (!yaml) throw error
    args = []; let at = 1
    if (raw[0] !== '[' || raw.at(-1) !== ']') throw error
    while (at < raw.length - 1) {
      while (/\s/.test(raw[at] || '') && at < raw.length - 1) at++
      if (at === raw.length - 1) break
      const start = at; let value
      if (raw[at] === '"') {
        at = stringEnd(raw, at)
        if (at < 0) throw error
        value = JSON.parse(raw.slice(start, at))
      } else if (raw[at] === "'") {
        at++; value = ''; let closed = false
        while (at < raw.length - 1) {
          if (raw[at] === "'") {
            if (raw[at + 1] === "'") { value += "'"; at += 2 } else { at++; closed = true; break }
          } else value += raw[at++]
        }
        if (!closed) throw error
      } else {
        while (at < raw.length - 1 && raw[at] !== ',') at++
        value = raw.slice(start, at).trimEnd()
        if (!value || /^[\[\]{}*&!#]/.test(value)) throw error
      }
      args.push(value)
      while (/\s/.test(raw[at] || '') && at < raw.length - 1) at++
      if (at < raw.length - 1 && raw[at++] !== ',') throw error
    }
  }
  if (!Array.isArray(args) || args.some(value => typeof value !== 'string')) throw new Error('unsupported-argv')
  return args.map(value => JSON.stringify(value)).join(' ')
}
const yamlScalar = raw => raw[0] === '"' ? JSON.parse(raw) : raw[0] === "'" && raw.at(-1) === "'" ? raw.slice(1, -1).replace(/''/g, "'") : raw
// Only an unquoted, whitespace-separated # begins a YAML comment. Semicolons
// and hashes inside a quoted scalar are value bytes, unlike INI comments.
const yamlUncomment = raw => {
  let quote = ''
  for (let at = 0; at < raw.length; at++) {
    const char = raw[at]
    if (quote) {
      if (quote === '"' && char === '\\') at++
      else if (char === quote) {
        if (quote === "'" && raw[at + 1] === "'") at++
        else quote = ''
      }
    } else if ((char === '"' || char === "'") && (at === 0 || /[\s:[{,\-]/.test(raw[at - 1]))) quote = char
    else if (char === '#' && (at === 0 || /\s/.test(raw[at - 1]))) return raw.slice(0, at).trimEnd()
  }
  return raw.trimEnd()
}
// Token spans for scalar fields inside YAML flow maps. Quotes are one token;
// a password-looking substring inside a command/string is never a map key.
const yamlFlowEnd = (text, start, spend) => {
  let depth = 0; let quote = ''
  for (let at = start; at < text.length; at++) {
    spend(1)
    const char = text[at]
    if (quote) {
      if (quote === '"' && char === '\\') at++
      else if (char === quote) {
        if (quote === "'" && text[at + 1] === "'") at++
        else quote = ''
      }
    } else if (char === '"' || char === "'") quote = char
    else if (char === '#' && (at === start || /\s/.test(text[at - 1]))) {
      while (at < text.length && !/[\r\n]/.test(text[at])) { spend(1); at++ }
    } else if (char === '[' || char === '{') depth++
    else if ((char === ']' || char === '}') && --depth === 0) return at + 1
  }
  return -1
}
function * yamlFlowFields (text) {
  const tokens = []; const stack = []
  for (let at = 0; at < text.length;) {
    if (/\s/.test(text[at])) { at++; continue }
    if (text[at] === '#' && (at === 0 || /\s/.test(text[at - 1]))) {
      while (at < text.length && !/[\r\n]/.test(text[at])) at++
      continue
    }
    const start = at; const char = text[at++]
    if (char === '"' || char === "'") {
      let closed = false
      while (at < text.length) {
        if (char === '"' && text[at] === '\\') at += 2
        else if (text[at++] === char) {
          if (char === "'" && text[at] === "'") at++
          else { closed = true; break }
        }
      }
      if (!closed) return
    } else if (!/[{}[\]:,]/.test(char)) {
      while (at < text.length && !/[\s{}[\]:,]/.test(text[at])) at++
    }
    const token = { start, end: at, raw: text.slice(start, at) }
    if (/^[{[]$/.test(token.raw)) stack.push(tokens.length)
    else if (/^[}\]]$/.test(token.raw) && stack.length) {
      const open = tokens[stack.pop()]; open.end = at; open.next = tokens.length + 1
    }
    tokens.push(token)
  }
  stack.length = 0
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (/^[{[]$/.test(token.raw)) stack.push(token.raw)
    else if (/^[}\]]$/.test(token.raw)) stack.pop()
    else if (stack.at(-1) === '{' && tokens[i + 1]?.raw === ':' && /^[{,]$/.test(tokens[i - 1]?.raw || '')) {
      const value = tokens[i + 2]
      if (value && !/^[}\],:]$/.test(value.raw)) {
        let next = value.next ?? i + 3
        // Plain flow scalars may include spaces and colons. Their owner ends
        // at the collection separator, not at the first lexical word.
        if (!value.next && !/^["']/.test(value.raw)) while (next < tokens.length && !/^[{}\[\],]$/.test(tokens[next].raw)) next++
        if (/^[},]$/.test(tokens[next]?.raw || '')) {
          const end = value.next ? value.end : tokens[next - 1].end
          try { yield { ...value, end, raw: text.slice(value.start, end), name: yamlScalar(token.raw) } } catch (_) {}
        }
      }
    } else if (stack.at(-1) === '[' && /^["']/.test(token.raw)) {
      yield { ...token, assignment: true }
    }
  }
}
// YAML block indentation is 1..9; chomping may precede or follow it. Zero
// means inferred indentation, while null is not a valid block scalar header.
const yamlBlockIndent = raw => {
  const header = /^[|>](?:([1-9])[-+]?|[-+]([1-9])?)?(?:[ \t]+#.*)?$/.exec(raw)
  return header ? Number(header[1] || header[2] || 0) : null
}
// Compose scalar commands are split into arguments, not evaluated by a shell.
// In particular parentheses, semicolons and dollars are ordinary characters.
const commandView = raw => {
  const words = []; let word = ''; let quote = ''; let started = false
  for (let at = 0; at < raw.length; at++) {
    const char = raw[at]
    if (char === '\\' && quote !== "'") {
      started = true
      if (at + 1 >= raw.length) throw new Error('incomplete-command')
      if (quote === '"' && !/["$`\\\r\n]/.test(raw[at + 1])) word += char
      else word += raw[++at]
    } else if (quote) {
      if (char === quote) quote = ''
      else word += char
    } else if (char === '"' || char === "'") { quote = char; started = true } else if (/\s/.test(char)) {
      if (started) { words.push(word); word = ''; started = false }
    } else { word += char; started = true }
  }
  if (quote) throw new Error('incomplete-command')
  if (started) words.push(word)
  return words.map(value => JSON.stringify(value)).join(' ')
}
// ENV/ARG are builder data; only shell-form commands execute substitutions.
// Exec argv may contain an explicit shell -c, which is inspected separately.
const inspectDocker = (original, credentialName, sensitiveValue) => {
  const text = continuationView(original); const edits = []; let review = false
  const lines = [...text.matchAll(/[^\r\n]+/g)]
  const stages = new Map(); let stage = 0; let context = { shell: true }
  let work = 0
  const spend = amount => { work += amount; if (work > text.length * 16 + 1024) throw new Error('scan-work-budget') }
  const heredocEnd = (index, delimiter, strip) => {
    let last = index + 1
    while (last < lines.length && (strip ? lines[last][0].replace(/^\t+/, '') : lines[last][0]) !== delimiter) { spend(lines[last][0].length + 1); last++ }
    return last
  }
  try {
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index]; let end = line.index + line[0].length
      const from = /^[ \t]*FROM[ \t]+(?:--platform=[^\s]+[ \t]+)?([^\s]+)(?:[ \t]+AS[ \t]+([^\s]+))?/i.exec(line[0])
      if (from) {
        context = { shell: stages.get(from[1].toLowerCase())?.shell ?? true }
        stages.set(String(stage++), context)
        if (from[2]) stages.set(from[2].toLowerCase(), context)
      }
      const selection = /^[ \t]*SHELL[ \t]+(.*)$/i.exec(line[0])
      if (selection) {
        try {
          const args = JSON.parse(selection[1])
          context.shell = Array.isArray(args) && args.length >= 2 && args.every(value => typeof value === 'string') &&
            (/^(?:[\w./-]*\/)?(?:sh|ash|bash|dash|zsh|ksh)$/.test(args[0]) ||
              (/(?:^|\/)env$/.test(args[0]) && args[1] === 'bash') || (/(?:^|\/)busybox$/.test(args[0]) && args[1] === 'sh')) && /^-[a-z]*c[a-z]*$/.test(args.at(-1))
        } catch (_) { context.shell = false; review = true }
      }
      const value = line[0].replace(/^([ \t]*)ONBUILD[ \t]+/i, '$1')
      const copy = /^[ \t]*COPY[ \t]+[^\r\n]*?<<(-?)(["']?)([a-z_]\w*)\2/i.exec(value)
      if (copy) {
        // COPY bodies are data, including lines that look like RUN or SHELL.
        // Multiple inline files need review rather than guessed execution.
        if (value.slice(copy[0].length).includes('<<')) return { text: original, review: true }
        const last = heredocEnd(index, copy[3], copy[1])
        if (last === lines.length) return { text: original, review: true }
        const child = inspectShell(text.slice(end, lines[last].index), credentialName, sensitiveValue, copy[2] ? 'argv' : 'docker-data', spend)
        review ||= child.review
        edits.push({ start: line.index, end: lines[last].index + lines[last][0].length, value: child.text })
        index = last; continue
      }
      const instruction = /^[ \t]*(?:RUN|CMD|ENTRYPOINT|HEALTHCHECK(?:[ \t]+--[\w-]+=[^\s]*)*[ \t]+CMD)[ \t]+/i.exec(value)
      let payload = instruction ? value.slice(instruction[0].length) : value
      let mode = instruction ? 'shell' : 'docker-data'; let json = false
      if (instruction && !context.shell) mode = 'argv'
      let heredoc = false
      if (instruction && /^[ \t]*RUN[ \t]/i.test(value)) {
        payload = payload.replace(/^(?:--[\w-]+=(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s]+)[ \t]+)*/, '')
        // A direct RUN heredoc is a shell script, even with a quoted delimiter.
        // Do not extend that execution region past its terminator into ENV/ARG.
        const here = /^(.*?)<<(-?)(["']?)([a-z_]\w*)\3[ \t]*(.*?)$/i.exec(payload)
        if (here) {
          const runner = (here[1] + ' ' + here[5]).trimStart().trimEnd()
          let shell = !runner || /^(?:[\w./-]*\/)?(?:sh|bash|dash|zsh|ksh)(?:[ \t]+-[a-z]+)*$/i.test(runner)
          const last = heredocEnd(index, here[4], here[2])
          if (last === lines.length || runner.includes('<<')) return { text: original, review: true }
          payload = text.slice(end, lines[last].index)
          end = lines[last].index + lines[last][0].length; index = last
          if (here[2]) payload = payload.replace(/^\t+/gm, '')
          const shebang = /^(?:\r\n|\r|\n)?#!([^\r\n]+)/.exec(payload)
          if (!runner && !shebang) shell = context.shell
          if (!context.shell || !shell || (!runner && shebang && !/^[ \t]*(?:(?:[\w./-]*\/)?env[ \t]+(?:-S[ \t]+)?)?(?:[\w./-]*\/)?(?:sh|bash|dash|zsh|ksh)(?:[ \t]|$)/.test(shebang[1]))) {
            review ||= inspectShell(payload, credentialName, sensitiveValue, 'argv', spend).review
            // The RUN line before the heredoc still executes (cmd -p secret <<EOF).
            // Non-POSIX command substitutions are outside this fix; keep their prior handling.
            if (runner && (context.shell || !/\$\(|`/.test(runner))) {
              // Only inspect the header's command credentials. Preserve its existing
              // reference-only allowance; this does not add a non-POSIX dialect parser.
              const command = inspectShell(runner, credentialName, sensitiveValue, 'shell', spend)
              review ||= command.review
              // Retain reference masking on the header without interpreting the body as shell.
              edits.push({ start: line.index, end: line.index + line[0].length, value: command.text })
            }
            continue
          }
          heredoc = true; mode = 'shell'
        }
      }
      if (!heredoc && instruction && payload.trimStart().startsWith('[')) {
        try { payload = argvView(payload.trimStart().trimEnd()); mode = 'argv'; json = true } catch (_) { review = true; continue }
      }
      const child = inspectShell(payload, credentialName, sensitiveValue, mode, spend, false, { json })
      review ||= child.review
      edits.push({ start: line.index, end, value: child.text })
    }
    return { text: patch(text, edits), review }
  } catch (error) {
    if (error.message !== 'scan-work-budget') throw error
    return { text: original, review: true }
  }
}
const controlWords = new Set(['if', 'then', 'elif', 'else', 'while', 'until', 'do', 'done', 'fi', '!'])

function inspectShell (original, credentialName, sensitiveValue, mode = 'shell', budget, inferred = false, options = {}) {
  const make = mode === 'make'
  const wholeScope = mode === 'shell' || make || mode === 'argv' || mode === 'docker-data'
  // Make expands dollars before invoking the recipe/shell-function command.
  // Recipe control prefixes are not executable names. These are scan views.
  if (make) original = original.replace(/\$\$/g, '$').replace(/^(\t[ \t]*)[+@-]+/gm, '$1')
  const text = (mode === 'data' ? original : continuationView(original)).replace(/^([ \t]*ENV[ \t]+)([a-z_][\w]*)([ \t]+)([^=\s][^\r\n]*)$/gim, '$1$2=$4')
  const edits = []; const dataRanges = []; const commands = []; const argvLiterals = []
  let work = 0
  const spend = budget || (amount => { work += amount; if (work > text.length * 16 + 1024) throw new Error('scan-work-budget') })
  let review = false
  try {
    const simpleReference = raw => {
      if (raw[0] === '"' && raw.at(-1) === '"') raw = raw.slice(1, -1)
      spend(raw.length)
      return options.compose || options.references ? composeReferenceText(raw) : referenceText(raw)
    }
    // Colon fields are data even in a shell-looking document. INI/TOML/etc '='
    // fields are data too. YAML run/command bodies explicitly enter shell mode.
    let blockIndent = -1; let blockMinimum = 0
    let invocation; let runMapping = -1
    const inspectScript = (start, end, payload, kind) => {
      try {
        const script = kind === 'list' ? payload.map(value => typeof value === 'string' ? yamlScalar(value) : value.parts.join(value.folded ? ' ' : '\n')).join('\n')
          : payload.startsWith('[') ? (argvView(payload.split(/\r?\n/).map(yamlUncomment).join('\n'), true).match(/"(?:\\.|[^"\\])*"/g) || []).map(JSON.parse).join('\n') : yamlScalar(payload)
        const child = inspectShell(script, credentialName, sensitiveValue, 'shell', spend)
        review ||= child.review
        edits.push({ start, end, value: '\n' + child.text + '\n' })
      } catch (error) { if (error.message === 'scan-work-budget') throw error; review = true }
    }
    const inspectInvocation = (start, end, payload, kind) => {
      try {
        const words = kind === 'list' ? payload.map(value => JSON.stringify(yamlScalar(value))).join(' ')
          : kind === 'block' ? commandView(payload.join('\n'))
            : payload.startsWith('[') ? argvView(payload.split(/\r?\n/).map(yamlUncomment).join('\n'), true) : commandView(yamlScalar(payload))
        const child = inspectShell(words, credentialName, sensitiveValue, 'argv', spend, false, { references: options.compose, manifest: !options.compose, json: true })
        review ||= child.review
        // A block-list item with spaces is still written as a command line
        // (- curl -u user:secret …). Inspect it as one, as before 7d8272cb5.
        let lines = ''
        // The listed scalar/argv forms can also start with an environment assignment.
        // Inspect only that prefix; do not give the rest of an argv list shell semantics.
        const args = (words.match(/"(?:\\.|[^"\\])*"/g) || []).map(JSON.parse)
        const prefix = args[0] === 'env' ? args[1] : kind === undefined && !payload.startsWith('[') ? args[0] : ''
        const assignment = /^([a-z_][\w]*)=([\s\S]*)$/i.exec(prefix || '')
        if (assignment && credentialName(assignment[1])) {
          const line = inspectShell(assignment[1] + '=' + JSON.stringify(assignment[2]), credentialName, sensitiveValue, 'shell', spend)
          review ||= line.review; lines += '\n' + line.text
        }
        if (kind === 'list') {
          for (const value of payload) {
            const item = yamlScalar(value)
            if (!/\s/.test(item)) continue
            const line = inspectShell(item, credentialName, sensitiveValue, 'shell', spend)
            review ||= line.review; lines += '\n' + line.text
          }
        }
        edits.push({ start, end, value: '\n' + child.text + lines + '\n' })
      } catch (error) {
        if (error.message === 'scan-work-budget') throw error
        review = true
      }
    }
    const lines = make ? [] : [...text.matchAll(/[^\r\n]+/g)]
    for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
      const line = lines[lineIndex]; const indentation = /^[ \t]*/.exec(line[0])[0].length
      const blockBody = invocation && (invocation.kind === 'block' || invocation.block) && indentation > (invocation.block?.indent ?? invocation.indent)
      const value = mode === 'yaml' && !blockBody ? yamlUncomment(line[0]) : line[0]
      if (mode === 'yaml' && !value.trimStart()) continue
      // An empty `- run:` owning a mapping (CircleCI name:/command:) is not a
      // script list; read those fields normally. Its command: is the run script.
      if (runMapping >= 0 && indentation <= runMapping) runMapping = -1
      if (invocation?.shell && invocation.kind === 'list' && !invocation.payload.length && indentation > invocation.indent && /^[ \t]*[a-z_][\w.-]*[ \t]*:(?:[ \t]|$)/i.test(value)) { runMapping = invocation.indent; invocation = undefined }
      if (invocation) {
        if (indentation > invocation.indent) {
          if (indentation < invocation.minimum) invocation.valid = false
          if (invocation.block && indentation > invocation.block.indent) {
            const block = invocation.block
            block.contentIndent ||= indentation
            if (indentation < block.contentIndent) invocation.valid = false
            block.parts.push(value.slice(block.contentIndent))
            invocation.end = line.index + value.length
            continue
          }
          invocation.block = undefined
          const item = invocation.kind === 'list' ? /^[ \t]*-[ \t]+(.*)$/.exec(value)?.[1] : value.trimStart()
          if (item === undefined) invocation.valid = false
          else if (invocation.shell && yamlBlockIndent(item) !== null) {
            invocation.block = { indent: indentation, contentIndent: yamlBlockIndent(item) ? indentation + yamlBlockIndent(item) : 0, folded: item[0] === '>', parts: [] }
            invocation.payload.push(invocation.block)
          } else invocation.payload.push(item)
          invocation.end = line.index + value.length
          continue
        }
        if (invocation.valid) (invocation.shell ? inspectScript : inspectInvocation)(invocation.start, invocation.end, invocation.payload, invocation.kind)
        else review = true
        invocation = undefined
      }
      if (blockIndent >= 0 && indentation > blockIndent && indentation >= blockMinimum) { commands.push({ start: line.index, end: line.index + value.length, shell: true }); continue }
      if (value.trimStart().trimEnd()) blockIndent = -1
      // Compose environment's list spelling is a YAML string containing an
      // assignment. Remove only the YAML quote layer, not shell quote rules.
      const quotedAssignment = mode === 'yaml' && options.compose && /^[ \t]*-[ \t]+(["'][\s\S]*["'])[ \t]*$/.exec(value)
      if (quotedAssignment) {
        try {
          const payload = yamlScalar(quotedAssignment[1])
          if (/^[a-z_][\w]*=/i.test(payload)) {
            const child = inspectShell(payload, credentialName, sensitiveValue, 'docker-data', spend, false, { compose: true })
            review ||= child.review
            edits.push({ start: line.index, end: line.index + value.length, value: '\n' + child.text + '\n' })
            continue
          }
        } catch (error) { if (error.message === 'scan-work-budget') throw error; review = true }
      }
      const field = /^[ \t]*(?:-[ \t]+)?(?:(["'])([\w.-]+)\1|([a-z_][\w.-]*))[ \t]*(:(?!=)|=(?!=))[ \t]*/i.exec(value)
      const name = field && (field[2] || field[3])
      const flow = mode === 'yaml' && /(?:^|:)[ \t]*([{[])/.exec(value)
      if (flow && (!scriptField(name) || value.slice(field[0].length).startsWith('['))) {
        const start = line.index + flow.index + flow[0].length - 1
        const end = yamlFlowEnd(text, start, spend)
        if (end < 0) { review = true; continue }
        spend(end - start)
        const payload = text.slice(start, end)
        let shellTest
        if (options.compose && name === 'test') {
          try {
            const args = (argvView(payload, true).match(/"(?:\\.|[^"\\])*"/g) || []).map(JSON.parse)
            // The reported CMD-SHELL pair invokes a shell, just like sh -c.
            // Reuse that path's Compose $$ handling; leave CMD/data unchanged.
            if (args.length === 2 && args[0] === 'CMD-SHELL') shellTest = JSON.stringify(['sh', '-c', args[1]])
          } catch (_) {}
        }
        if (shellTest) inspectInvocation(start, end, shellTest)
        else if (/^(?:command|entrypoint)$/i.test(name)) inspectInvocation(start, end, payload)
        else if (scriptField(name)) inspectScript(start, end, payload)
        else {
          // A credential key owns the leaves of its flow map/sequence as well.
          if (credentialName(name || '')) {
            let values
            try {
              values = (argvView(payload, true).match(/"(?:\\.|[^"\\])*"/g) || []).map(JSON.parse)
            } catch (error) {
              if (error.message === 'scan-work-budget') throw error
              values = []
              // The enclosing flow has already passed the balanced quote/container scan.
              // Skip map keys, keeping references and literal suffixes in the same scalar.
              for (const token of payload.matchAll(/"(?:\\.|[^"\\])*"|'(?:''|[^'])*'|(?:\$\{\{[^{}]*\}\}|\$\{[^{}]*\}|[^{}\[\],:"'])+/g)) {
                if (/^[ \t]*:/.test(payload.slice(token.index + token[0].length))) continue
                const raw = token[0].trimStart().trimEnd()
                if (raw) {
                  try { values.push(yamlScalar(raw)) } catch (_) { review = true }
                }
              }
            }
            for (const item of values) if (!simpleReference(item) && !/^(?:null|~|true|false|yes|no|on|off)$/i.test(item) && (sensitiveValue(item) || /\$/.test(item))) review = true
          }
          let handledEnd = -1
          for (const scalar of yamlFlowFields(payload)) {
            const at = start + scalar.start; const to = start + scalar.end
            if (at < handledEnd) continue
            try {
              if (/^(?:command|entrypoint)$/i.test(scalar.name || '')) { inspectInvocation(at, to, scalar.raw); handledEnd = to; continue }
              if (scriptField(scalar.name)) {
                inspectScript(at, to, scalar.raw)
                handledEnd = to; continue
              }
              if (scalar.assignment && options.compose) {
                const assignment = yamlScalar(scalar.raw)
                const child = inspectShell(assignment, credentialName, sensitiveValue, 'docker-data', spend, false, { compose: true })
                review ||= child.review
                edits.push({ start: at, end: to, value: '\n' + child.text + '\n' })
                continue
              }
              if (!scalar.name || !credentialName(scalar.name)) continue
              const raw = options.compose ? yamlScalar(scalar.raw) : scalar.raw
              if (simpleReference(raw)) edits.push({ start: at, end: to, value: '${TRONIDE_REFERENCE}' })
              else {
                if (/\$/.test(raw)) review = true
                // A flow scalar is still an owned value, even on the same line as
                // a previously rewritten command. Keep its literal classification.
                if (!/^[{[!&*]/.test(raw) && sensitiveValue(raw, scalar.name)) argvLiterals.push('\n' + scalar.name + '=' + JSON.stringify(yamlScalar(scalar.raw)))
              }
            } catch (error) { if (error.message === 'scan-work-budget') throw error; review = true }
          }
        }
        while (lineIndex + 1 < lines.length && lines[lineIndex + 1].index < end) lineIndex++
        continue
      }
      // A YAML credential scalar owns its whole RHS, including spaces and
      // command-looking suffixes. Non-field text may still be inspected for
      // credential sinks, but cannot acquire shell expansion exemptions.
      const inlineCommand = mode === 'yaml' && field?.[4] === '=' && /^(?:"(?:\\.|[^"\\])*"|'[^']*'|[^\s]+)[ \t]+(?:[\w./-]*\/)?(?:psql|mysql|mysqldump|mariadb|curl|wget|docker|podman|sh|bash)(?=[ \t]|$)/.test(value.slice(field[0].length))
      if (!field || inlineCommand || (field[4] === '=' && mode !== 'data' && !(mode === 'yaml' && credentialName(name)))) {
        if (mode !== 'data') commands.push({ start: line.index, end: line.index + value.length, shell: inlineCommand })
        continue
      }
      const at = line.index + field[0].length
      let raw = value.slice(field[0].length).trimEnd()
      let scalarEnd = line.index + value.length; let multiline = false
      if (mode === 'yaml' && credentialName(name)) {
        const indicator = yamlBlockIndent(raw)
        const ownerIndent = indentation + (/^[ \t]*-[ \t]+/.test(value) ? 2 : 0)
        const parts = []; let last = lineIndex + 1
        while (last < lines.length) {
          const next = lines[last]; const indent = /^[ \t]*/.exec(next[0])[0].length
          if (indent <= ownerIndent || (indicator && indent < ownerIndent + indicator)) break
          const part = (indicator !== null ? next[0] : yamlUncomment(next[0])).trimStart()
          if (indicator === null && (/^[\w"'][^\r\n]*:[ \t]/.test(part) || /^[\[{!&*]/.test(part))) break
          parts.push(part); scalarEnd = next.index + next[0].length; last++
        }
        if (parts.length && (raw === '' || indicator !== null || !/^["'[{!&*]/.test(raw))) {
          raw = (indicator === null && raw ? [raw, ...parts] : parts).join(indicator !== null && value[field[0].length] === '|' ? '\n' : ' ').trimEnd()
          multiline = true; lineIndex = last - 1
        }
      }
      if (mode === 'yaml' && options.compose && name === 'test' && raw && yamlBlockIndent(raw) === null) {
        try { inspectInvocation(at, at + raw.length, JSON.stringify(['sh', '-c', yamlScalar(raw)])) } catch (error) {
          if (error.message === 'scan-work-budget') throw error
          review = true
        }
        continue
      }
      if (mode === 'yaml' && (scriptField(name) || /^(?:command|entrypoint)$/i.test(name))) {
        const explicitIndent = yamlBlockIndent(raw)
        const ownerIndent = indentation + (/^[ \t]*-[ \t]+/.test(value) ? 2 : 0)
        // Compose/Kubernetes command and entrypoint do not implicitly invoke a
        // shell. Only an explicit shell -c argument gets shell interpretation.
        if (/^(?:command|entrypoint)$/i.test(name) && !(runMapping >= 0 && /^command$/i.test(name))) {
          if (!raw || explicitIndent !== null) invocation = { start: at, end: at + raw.length, indent: ownerIndent, minimum: ownerIndent + (explicitIndent || 1), kind: raw ? 'block' : 'list', payload: [], valid: true }
          else inspectInvocation(at, at + raw.length, raw)
          continue
        }
        if (!raw) { invocation = { start: at, end: at, indent: ownerIndent, minimum: ownerIndent + 1, kind: 'list', payload: [], valid: true, shell: true }; continue }
        if (explicitIndent !== null) { blockIndent = ownerIndent; blockMinimum = ownerIndent + (explicitIndent || 1) } else {
          const quoted = raw.length > 1 && /["']/.test(raw[0]) && raw.at(-1) === raw[0]
          if (quoted) {
            // The YAML scalar removes its quoting before the shell sees it.
            // Unsupported escapes remain unmasked for conservative inspection.
            let payload
            try { payload = raw[0] === '"' ? JSON.parse(raw) : raw.slice(1, -1).replace(/''/g, "'") } catch (_) { review = true; continue }
            const child = inspectShell(payload, credentialName, sensitiveValue, 'shell', spend)
            review ||= child.review
            edits.push({ start: at, end: at + raw.length, value: '\n' + child.text + '\n' })
            continue
          }
          commands.push({ start: at, end: at + raw.length, shell: true })
        }
      } else {
        dataRanges.push({ start: line.index, end: line.index + value.length })
        // Only a complete external variable/path reference is public data. In
        // particular `cmd` and $(cmd) here are literal characters, not execution.
        if (credentialName(name)) {
          // Inspect each possible delimiter once. A whitespace-run regex would
          // retry the same long non-comment suffix from every space.
          const comment = mode === 'yaml' ? null : /[ \t][#;]/.exec(raw)
          const bare = raw.slice(0, comment ? comment.index : raw.length).trimEnd()
          let referenceValue = bare
          if (mode === 'yaml' && options.compose) {
            try { referenceValue = yamlScalar(bare) } catch (_) { review = true }
          }
          // Only data-field prose gets the locale exception. Shell scripts,
          // Compose environment and normalized env entries retain credential semantics.
          let label = false
          if (!options.compose && (mode === 'yaml' || options.labels)) {
            try { const scalar = yamlScalar(bare); label = sensitiveValue(scalar, name) && !sensitiveValue(scalar, name, true) } catch (_) {}
          }
          if (label || simpleReference(referenceValue)) edits.push({ start: at, end: multiline ? scalarEnd : at + bare.length, value: '${TRONIDE_REFERENCE}' })
          else if (/\$/.test(bare)) review = true
          // Explicit YAML/TOML/INI content: a bare scalar is the value. Data
          // files are also blocked by the literal scanner; documentation fences
          // otherwise had no owner for an unquoted value. Quoted values and
          // YAML null/boolean/block/tag syntax keep their existing handling.
          else if (mode !== 'shell' && bare && !/^["'`|>!&*]/.test(bare) && !/^(?:null|~|true|false|yes|no|on|off)$/i.test(bare) && sensitiveValue(bare, name)) review = true
          if (mode === 'yaml' && !simpleReference(referenceValue) && (multiline || /^\$/.test(bare))) {
            // Keep ownership after folding multiline/plain YAML scalars. A
            // literal suffix cannot disappear behind the shared ${...} guard.
            const prefix = /^\$(?:[a-z_]\w*|\{[a-z_]\w*\})/i.exec(referenceValue)
            const literal = prefix ? referenceValue.slice(prefix[0].length).trimStart() : referenceValue
            if (literal && sensitiveValue(literal) && !/^(?:null|~|true|false|yes|no|on|off)$/i.test(literal)) argvLiterals.push('\n' + name + '=' + JSON.stringify(literal))
          }
        }
      }
    }
    if (invocation) {
      if (invocation.valid) (invocation.shell ? inspectScript : inspectInvocation)(invocation.start, invocation.end, invocation.payload, invocation.kind)
      else review = true
    }
    // Whole shell scopes retain multiline substitutions. Data ranges are blanked
    // only in the lexer view, never in the text passed to the raw literal scanner.
    let view = text
    if (wholeScope) view = patch(text, dataRanges.map(r => ({ ...r, value: ' '.repeat(r.end - r.start) })))
    const candidates = []; const outputLiterals = []; const unsafe = []; const assignedOutputs = []
    const regions = wholeScope ? [{ start: 0, end: view.length }] : commands
    // Adjacent lines in a YAML command block share quote/substitution scopes.
    for (let i = regions.length - 1; i > 0; i--) {
      if (regions[i - 1].shell === regions[i].shell && /^[\r\n]*$/.test(view.slice(regions[i - 1].end, regions[i].start))) {
        regions[i - 1].end = regions[i].end; regions.splice(i, 1)
      }
    }
    for (let regionIndex = 0; regionIndex < regions.length; regionIndex++) {
      const region = regions[regionIndex]
      spend(region.end - region.start)
      const { pairs, comments, scopes } = shellStructure(view, region.start, region.end, spend, make)
      const wordEnd = (at, end) => {
        while (at < end) {
          spend(1)
          if (/[\s;|&(){}<>]/.test(view[at])) break
          if (comments.has(at)) break
          if (view[at] === '\\') { at += 2; continue }
          const pair = pairs.get(at)
          if (pair && pair.end > at) at = pair.end
          else at++
        }
        return Math.min(at, end)
      }
      const unquote = (start, end) => {
        const pair = pairs.get(start)
        return pair?.kind === 'quote' && pair.closed && pair.end === end ? { start: start + 1, end: end - 1 } : { start, end }
      }
      const inspectCommand = (start, end) => {
        const bounds = unquote(start, end)
        if (bounds.start === start) return
        let payload = view.slice(bounds.start, bounds.end)
        if (options.json) payload = JSON.parse(view.slice(start, end))
        else if (view[start] === '"') payload = payload.replace(/\\(["$`\\])/g, '$1')
        if (options.references) payload = payload.replace(/\$\$/g, '$')
        spend(payload.length)
        const child = inspectShell(payload, credentialName, sensitiveValue, 'shell', spend)
        if (child.review || child.opaqueOutput) { review ||= child.review; unsafe.push(start) }
        edits.push({ start, end, value: '\n' + child.text + '\n' })
      }
      const executesShell = mode === 'shell' || make || region.shell
      const reference = (start, end) => {
        // Shell single quotes/escaped dollars are literal data, unlike the
        // external references explicitly permitted in configuration fields.
        if (view[start] === "'" && !(mode === 'argv' && options.references)) return false
        const bounds = unquote(start, end); start = bounds.start; end = bounds.end
        // Unowned YAML text does not execute $(...) or backticks, but a plain
        // $NAME there is still a reference (before_script/before_install items).
        if (mode === 'yaml' && !region.shell) return simpleReference(view.slice(start, end))
        // Kubernetes expands $(NAME) in command/args; Helm renders {{ .Values.x }}.
        if (options.manifest && /^\$\([a-z_]\w*\)$|^\{\{-?[ \t]*\.[a-z_][\w.]*[ \t]*-?\}\}$/i.test(view.slice(start, end))) return true
        if (mode === 'argv' || mode === 'docker-data') return (mode === 'docker-data' || options.references) && simpleReference(view.slice(start, end))
        const pair = pairs.get(start)
        if (pair?.kind === 'command' && pair.closed && pair.end === end) return true
        return simpleReference(view.slice(start, end))
      }
      const add = (start, end, owner, auth = false, singleQuoted = false) => {
        const quotedLiteral = (singleQuoted || view[start] === "'") && !(mode === 'argv' && options.references)
        let bounds = unquote(start, end)
        if (auth) {
          // curl user[:password]: the left side is a user name. Runtime pairs
          // do not become literals merely because ':' joins two references.
          let colon = bounds.start
          while (colon < bounds.end && view[colon] !== ':') {
            spend(1)
            const pair = pairs.get(colon)
            colon = pair?.closed ? pair.end : colon + 1
          }
          if (colon === bounds.end) return
          // key: with an empty password passes an API key as the user name
          // (curl -u sk_live_…:). A plain user name (qa:, deploy:) stays public.
          // Otherwise the password side is the secret.
          if (colon + 1 === bounds.end) {
            const user = view.slice(bounds.start, colon)
            if (!/^\$|^["']?\$/.test(user) && !userKey(user)) return
            start = bounds.start; end = colon
          } else { start = colon + 1; end = bounds.end }
          bounds = unquote(start, end)
        }
        // Preserve a proven empty shell word in the scan view. Otherwise the
        // downstream data scanner can consume the following command as its value.
        // Unlabelled examples may instead be source assignments split before
        // their RHS. Require a recognizable command there, not just whitespace.
        // Attached syntax (PASSWORD=(…), ={…}, =<<<…) is the value itself, and a
        // quoted/substituted word after the space is a mis-spaced value.
        let next = null
        if (bounds.start === bounds.end) { emptyNext.lastIndex = end; next = emptyNext.exec(view) }
        if (next?.[1] && next[3] !== undefined && !auth) { const word = end + next[1].length; return add(word, wordEnd(word, region.end), owner) }
        if (bounds.start === bounds.end && !next && !auth && /[({<]/.test(view[end] || '')) {
          let to = pairs.get(end)?.end > end ? pairs.get(end).end : end + 1
          if (view[end] === '<') { to = end; while (view[to] === '<') to++; to = wordEnd(to, region.end) }
          return add(end, to, owner)
        }
        if (next && inferred) inferredCommand.lastIndex = end
        const empty = !!next && next[3] === undefined && (mode !== 'yaml' || region.shell) &&
          (!inferred || inferredCommand.test(view))
        const safe = empty || (!quotedLiteral && reference(start, end))
        candidates.push({ start, end, safe, owner, bounds })
      }
      // An argument or option value NAME=value assigns NAME for another
      // program: docker -e, make VAR=, kubectl --from-literal=, helm --set.
      // Only the value is inspected; a reference stays public.
      const addAssignedArgument = (start, end, command) => {
        const bounds = unquote(start, end)
        const head = /^([a-z_][\w.-]*)=(?!=)/i.exec(view.slice(bounds.start, Math.min(bounds.end, bounds.start + 256)))
        if (!head) return
        const name = head[1].slice(head[1].lastIndexOf('.') + 1)
        const valueStart = bounds.start + head[0].length
        // An empty value followed by quoted words is an empty assignment, not a value.
        if (!credentialName(name) || valueStart >= bounds.end || /[ \t]/.test(view[valueStart])) return
        // printf formats are templates; their % directives are not values.
        if (command === 'printf' && /%/.test(view.slice(valueStart, bounds.end))) return
        add(valueStart, bounds.end, name, false, view[start] === "'")
      }
      for (const scope of scopes) {
        let command = ''; let wrapper = ''; let subcommand = ''; let declarations = false; let entrypoint = ''
        // A literal piped/here-string into an option that reads a credential
        // from standard input is that credential (echo x | docker login --password-stdin).
        let stageOutput = false; let stdinLiteral = false; let stdinCredential = false
        const reset = () => { command = ''; wrapper = ''; subcommand = ''; declarations = false; entrypoint = '' }
        let lineStart = scope.body
        const end = scope.closed ? scope.end - 1 : scope.end
        for (let at = scope.body; at < end;) {
          spend(1)
          if (comments.has(at)) { at = comments.get(at); continue }
          if (/[\r\n]/.test(view[at])) lineStart = at + 1
          if (/[\r\n;|&]/.test(view[at])) {
            const pipe = view[at] === '|' && view[at + 1] !== '|' && view[at - 1] !== '|'
            stdinLiteral = pipe && stageOutput; stageOutput = false; stdinCredential = false
            reset(); at++; continue
          }
          if (/[ \t]/.test(view[at])) { at++; continue }
          const group = pairs.get(at)
          if (group?.kind === 'group') { at = group.end; command = ''; continue }
          if (view[at] === '<' || view[at] === '>') {
            if (view.startsWith('<<', at)) unsafe.push(at)
            if (view.startsWith('<<<', at)) {
              at += 3
              while (at < end && /[ \t]/.test(view[at])) at++
              const wordStart = at; at = wordEnd(at, end)
              if (at > wordStart && !reference(wordStart, at)) stdinLiteral = true
            } else {
              if (view.startsWith('<<', at)) stdinLiteral = true
              at++
            }
            if (stdinLiteral && stdinCredential) review = true
            continue
          }
          // An unmatched ')' ends a case pattern; the next word is a command.
          if (view[at] === ')') { reset(); at++; continue }
          if (view[at] === '}') { at++; continue }
          const start = at; at = wordEnd(at, end)
          if (at <= start) { at++; continue }
          const bounds = unquote(start, at)
          // Examine an assignment head, not a whole nested value. No repeated
          // wholeReference scan from each ancestor of a command substitution.
          const makeAssignment = make && scope.kind === 'root' && view[lineStart] !== '\t'
          const head = makeAssignment
            ? /^([a-z_][\w-]*)[ \t]*(?::{1,3}=|[?+]?=)[ \t]*/i.exec(view.slice(start, end))
            : /^[a-z_][\w-]*[ \t]*(?::=|=(?!=))/i.exec(view.slice(start, at))
          if (head && (!command || declarations || (executesShell && command === 'alias'))) {
            const name = makeAssignment ? head[1] : head[0].replace(/[ \t]*:?=$/, '')
            if (executesShell && (name === 'CMD' || command === 'alias')) inspectCommand(start + head[0].length, at)
            if (makeAssignment) {
              // A Make variable owns its whole logical line, unlike a recipe's
              // shell environment prefix. Keep literal suffixes in the value.
              at = start + head[0].length
              while (at < end && !/[\r\n]/.test(view[at]) && !comments.has(at)) {
                spend(1)
                const pair = pairs.get(at)
                at = pair?.end > at ? pair.end : at + 1
              }
              while (at > start + head[0].length && /[ \t]/.test(view[at - 1])) at--
              edits.push({ start, end: start + head[0].length, value: name + '=' })
            }
            // Route scoped owners before consulting the generic name policy.
            // A Make token owns its whole RHS; a shell token may instead be
            // produced by a child command. MYSQL_PWD retains its CLI scope.
            const tokenOutputOwner = /(?:^|_)token$/i.test(name) && !/(?:^|_)access_token$/i.test(name)
            const genericOwner = name !== 'MYSQL_PWD' && !tokenOutputOwner && credentialName(name)
            const assignmentCredential = genericOwner || name === 'MYSQL_PWD' || (make && /(?:^|_)token$/i.test(name))
            const rhs = unquote(start + head[0].length, at)
            const expansion = pairs.get(rhs.start)
            if (executesShell && tokenOutputOwner &&
                view[start + head[0].length] !== "'" && expansion?.kind === 'command' && expansion.end === rhs.end) {
              // The shell produces this value. Keep its child command visible
              // and retain review for literal output, as for other service tokens.
              edits.push({ start, end: start + head[0].length, value: 'TRONIDE_RESULT=' })
              assignedOutputs.push({ start: rhs.start, end: rhs.end })
              continue
            }
            if (assignmentCredential) add(start + head[0].length, at, name)
            // TOKEN=$(echo value) in a shell command carries that literal, as
            // the Make owner rule above already requires for Make files. Other
            // public names (PUBLIC=$(echo documentation)) remain ordinary output.
            else if (!make && /(?:^|_)token$/i.test(name)) {
              // An output embedded in a larger word can also carry a literal
              // prefix/suffix. Keep both the named value and its producer.
              if (credentialName(name)) add(start + head[0].length, at, name)
              assignedOutputs.push({ start: start + head[0].length, end: at })
            }
            continue
          }
          if (pairs.get(bounds.start)?.kind === 'command' && pairs.get(bounds.start).end === bounds.end) {
            // Child command scope is independently inspected; no copying or
            // rescanning a potentially very large nested argument here.
            continue
          }
          spend(at - start)
          const word = view.slice(bounds.start, bounds.end)
          // \curl bypasses aliases; curl.exe is the Windows executable name.
          const executable = word.slice(word.lastIndexOf('/') + 1).replace(/^\\/, '').replace(/\.exe$/i, '')
          if (!command && make && (/^(?:override|private)$/.test(word) || /^[\w./%-]+:$/.test(word))) continue
          if (!command && make && scope.kind === 'command' && word === 'shell') continue
          if (!command && (word === '$' || controlWords.has(word))) continue
          if (!command && /^(?:export|local|declare|readonly|ENV|ARG)$/.test(word)) { declarations = true; continue }
          if (!command && wrappers.has(executable)) { wrapper = executable; continue }
          if (!command && wrapper === 'timeout' && /^\d+(?:\.\d+)?[smhd]?$/.test(word)) { wrapper = ''; continue }
          if (!command && !word.startsWith('-')) { command = shellCommands.has(executable) ? executable : 'other'; continue }
          // Container exec/run wrappers hand off after the container/image or
          // Compose service. Options still own their values before that boundary.
          const container = /^(?:docker|podman)$/.test(command)
          if (container && /^(?:compose|container)$/.test(subcommand) && /^(?:exec|run)$/.test(word)) { subcommand = word; continue }
          if (container && /^(?:exec|run)$/.test(subcommand) && !word.startsWith('-')) { const program = entrypoint; reset(); command = program; continue }
          if (executesShell && command === 'ssh' && !subcommand && !word.startsWith('-')) { subcommand = 'host'; continue }
          if (executesShell && (command === 'eval' || (command === 'ssh' && subcommand === 'host'))) inspectCommand(start, at)
          // Unknown runners (and the newly named quoted-command runners) still pass unquoted words to another command
          // (watch, ssh host, strace -f, proxychains, kubectl exec -- ...).
          if ((command === 'other' || /^(?:eval|su|ssh)$/.test(command)) && shellCommands.has(executable) && executable !== 'echo' && executable !== 'printf') { command = executable; subcommand = ''; continue }
          if (container && !word.startsWith('-') && !subcommand) { subcommand = word; continue }
          // After --, words belong to the program being run (npm run x -- --api-key=...):
          // keep generic credential options, not this command's short options.
          if (container && /^(?:exec|run)$/.test(subcommand) && word === '--') continue
          if (word === '--') { if (command) { command = 'other'; subcommand = '' } continue }
          if (!word.startsWith('-')) addAssignedArgument(start, at, command)
          const database = /^(?:mysql|mysqldump|mariadb|mysqladmin|mysqlimport|mysqlcheck|mariadb-dump)$/.test(command)
          const passwordShort = database || command === 'sshpass' || ((command === 'docker' || command === 'podman') && subcommand === 'login')
          // Known short options own the remainder of their word, including
          // punctuation/quotes. Long option names never consume that payload.
          const wrapperValue = !command && wrapperArguments[wrapper]?.includes(word[1])
          const attached = (passwordShort && /^(-p)([\s\S]+)$/.exec(word)) || (command === 'curl' && /^-[sSfLkIv]*([uU])([\s\S]*)$/.exec(word)) || (wrapperValue && /^(-[a-zA-Z])([\s\S]+)$/.exec(word))
          const option = attached ? [word, attached[1].startsWith('-') ? attached[1] : '-' + attached[1], attached[2] || undefined] : /^(-{1,2}[a-zA-Z][\w-]*)(?:=([\s\S]*))?$/.exec(word)
          if (!option) {
            if (command === 'echo' || command === 'printf') {
              if (!(command === 'printf' && /^%(?:s|b)(?:\\n)?$/.test(word)) && !reference(start, at)) { outputLiterals.push(start); stageOutput = true }
            }
            continue
          }
          const field = option[1]; const name = field.replace(/^--?/, '')
          // Ansible prompt switches have no following password argument. An
          // explicit =value is still inspected by the ordinary credential rule.
          if (/^--ask-(?:vault-|become-)?pass$/.test(field) && option[2] === undefined) continue
          // curl -K- reads a config file (user = name:password) from stdin.
          stdinDash.lastIndex = at
          const stdinConfig = command === 'curl' && (field === '-K-' || (/^(?:-K|--config)$/.test(field) && (option[2] === '-' || stdinDash.test(view))))
          if (stdinCredentialOption.test(field) || stdinConfig) { stdinCredential = true; if (stdinLiteral) review = true }
          const auth = /^(?:curl|wget)$/.test(command) && /^(?:-u|-U|--user|--proxy-user)$/.test(field)
          const short = passwordShort && field === '-p'
          const file = /-file$/.test(name)
          const secret = !file && (credentialName(name) || auth || short)
          let valueStart = -1; let valueEnd = at
          if (option[2] !== undefined) { valueStart = bounds.end - option[2].length; valueEnd = bounds.end } else if (!(database && (field === '-p' || field === '--password'))) {
            let next = at
            while (next < end && /[ \t]/.test(view[next])) next++
            // Boolean switches cannot turn the next option into a password.
            const reportedWrapperFlag = (container && ((!subcommand && /^(?:-D|--debug|--tls|--tlsverify)$/.test(field)) || (subcommand === 'compose' && field === '--dry-run') || (/^(?:exec|run)$/.test(subcommand) && /^(?:-[itdTPq]+|--(?:interactive|tty|detach|privileged|rm|init|read-only|sig-proxy|oom-kill-disable|publish-all|disable-content-trust|no-healthcheck|no-deps|service-ports|use-aliases|build|no-build|no-TTY|remove-orphans|quiet-pull|quiet|replace|rmi))$/.test(field)))) || (executesShell && command === 'ssh' && !subcommand && /^-[46AaCfGgKkMNnqsTtVvXxYy]+$/.test(field))
            const boolean = (reportedWrapperFlag || (wrapper && !command ? !wrapperValue && !/^--(?:user|group|unset|split-string|format|output|max-args|max-procs|max-lines|replace|arg-file|delimiter|adjustment|kill-after|signal|input|error)$/.test(field) : !container && command !== 'ssh' && /^-(?:v|q|f|i|n|s|S|L|k|I)$/.test(field))) && !auth && !short && !secret
            if (!boolean && next < end && !/[\r\n;|&<>(){}-]/.test(view[next])) {
              valueStart = next; valueEnd = wordEnd(next, end); at = valueEnd
            }
          }
          if (container && subcommand === 'run' && field === '--entrypoint' && valueStart >= 0) {
            const arg = unquote(valueStart, valueEnd)
            const name = view.slice(arg.start, arg.end).split('/').at(-1)
            entrypoint = shellCommands.has(name) ? name : 'other'
          }
          if (secret && valueStart >= 0 && valueEnd > valueStart) add(valueStart, valueEnd, name, auth)
          // A shell -c payload is a script, inspected as its own child below.
          else if (!secret && !file && valueStart >= 0 && valueEnd > valueStart && !(/^(?:sh|bash|zsh|dash|ksh)$/.test(command) && /^-[a-z]*c[a-z]*$/.test(field))) addAssignedArgument(valueStart, valueEnd, command)
          if (file && valueStart >= 0) edits.push({ start: valueStart, end: valueEnd, value: '${TRONIDE_REFERENCE}' })
          if (executesShell && command === 'su' && field === '-c' && valueStart >= 0) inspectCommand(valueStart, valueEnd)
          if (mode !== 'docker-data' && /^(?:sh|bash|zsh|dash|ksh)$/.test(command) && /^-[a-z]*c[a-z]*$/.test(field) && valueStart >= 0) {
            const b = unquote(valueStart, valueEnd)
            if (b.start !== valueStart) {
              // The outer shell removes one escape layer before passing -c to
              // its child. Do not classify escaped inner quotes as password data.
              let payload = view.slice(b.start, b.end)
              if (options.json) payload = JSON.parse(view.slice(valueStart, valueEnd))
              else if (view[valueStart] === '"') payload = payload.replace(/\\(["$`\\])/g, '$1')
              // Compose reduces $$ before argv reaches an explicitly invoked
              // shell. Without that second executor it remains literal data.
              if (options.references) payload = payload.replace(/\$\$/g, '$')
              spend(payload.length)
              const child = inspectShell(payload, credentialName, sensitiveValue, 'shell', spend)
              if (child.review || child.opaqueOutput) { review ||= child.review; unsafe.push(valueStart) }
              edits.push({ start: valueStart, end: valueEnd, value: '\n' + child.text + '\n' })
            }
          }
        }
      }
    }
    // Reverse source order means nested credential candidates are classified
    // before their parents. Range lookups avoid repeatedly walking deep trees.
    unsafe.sort((a, b) => a - b); outputLiterals.sort((a, b) => a - b)
    const hasInside = (positions, start, end) => {
      let low = 0; let high = positions.length
      while (low < high) { const mid = (low + high) >>> 1; if (positions[mid] <= start) low = mid + 1; else high = mid }
      return low < positions.length && positions[low] < end
    }
    for (const output of assignedOutputs) if (hasInside(outputLiterals, output.start, output.end)) review = true
    const literals = []
    for (const candidate of candidates.sort((a, b) => b.start - a.start)) {
      const { start, end, safe, bounds } = candidate
      const nested = hasInside(unsafe, start, end) || hasInside(outputLiterals, start, end) || (literals.length && literals.at(-1) < end && literals.at(-1) > start)
      if (safe && !nested) edits.push({ start, end, value: '${TRONIDE_REFERENCE}' })
      else {
        spend(end - start)
        const plain = view.slice(bounds.start, bounds.end)
        if (nested || sensitiveValue(plain, candidate.owner) || /\$/.test(plain)) {
          review = true; literals.push(start)
          // An argv credential sink receives literal data, not a shell
          // expression. Preserve that ownership for the shared literal guard.
          if (mode === 'argv') argvLiterals.push('\nPASSWORD=' + JSON.stringify(plain))
        } else if (sensitiveValue(plain)) {
          // A name-specific public flag owns only this argv value. Mask it
          // without hiding the next command/assignment from the raw scanner.
          edits.push({ start, end, value: '${TRONIDE_REFERENCE}' })
        }
      }
    }
    return { text: patch(text, edits) + argvLiterals.join(''), review, opaqueOutput: !!(outputLiterals.length || unsafe.length) }
  } catch (error) {
    if (error.message !== 'scan-work-budget') throw error
    return { text: original, review: true, opaqueOutput: true }
  }
}

export function prepareShellContent (text, path, credentialName, sensitiveValue) {
  if (typeof text !== 'string') return { text, review: false }
  const dialect = ciDialect(path)
  if (dialect && /\$|password|mysql|pg_dump|mariadb|psql|curl/i.test(text)) {
    const regions = dialect === 'jenkins' ? jenkinsCIRegions(text) : yamlCIRegions(text, dialect, credentialName)
    const edits = []; const scripts = []
    let review = false
    for (const { start, end, payload, macro, inspectOnly, review: opaqueCommand } of regions) {
      if (opaqueCommand) { review = true; continue }
      if (!macro) {
        const inspected = inspectShell(payload, credentialName, sensitiveValue)
        review ||= inspected.review
        // Leave unchanged commands in place. When a reference is normalized,
        // retain the entire inspected command so its other assignments survive.
        if (inspected.text === payload) continue
        scripts.push(inspected.text)
      }
      // An anchored command may also be used as literal data. Inspect its
      // shell semantics without erasing the original spelling in that case.
      if (!inspectOnly) edits.push({ start, end, value: '"${TRONIDE_REFERENCE}"' })
    }
    const remaining = patch(text, edits)
    const result = prepareBaseShellContent(remaining, path, credentialName, sensitiveValue)
    return { text: [result.text, ...scripts].join('\n'), review: review || result.review }
  }
  return prepareBaseShellContent(text, path, credentialName, sensitiveValue)
}

function prepareBaseShellContent (text, path, credentialName, sensitiveValue) {
  if (/(?:^|\/)(?:GNUmakefile|Makefile)(?:\.|$)|\.mk$/i.test(path)) return inspectShell(text, credentialName, sensitiveValue, 'make')
  if (/(?:^|\/)Dockerfile(?:\.[^/]*)?$/i.test(path)) return inspectDocker(text, credentialName, sensitiveValue)
  if (shellPath(path)) return inspectShell(text, credentialName, sensitiveValue)
  if (expansionDataPath(path)) return inspectShell(text, credentialName, sensitiveValue, /\.ya?ml$/i.test(path) ? 'yaml' : 'data', undefined, false, { compose: /(?:^|\/)(?:docker-)?compose(?:\.[^/]*)?\.ya?ml$/i.test(path) || composeDocument(text), labels: /\.properties$/i.test(path) })
  const regions = []; const fences = []
  // Shell-fenced examples have an explicit language; other fenced languages
  // keep their own parameter/reference rules.
  // Known command APIs: only a complete literal first argument, not a dynamic
  // expression. Preserve the rest of the source for the ordinary scanner.
  const commands = /\b(?:exec|execSync)\s*\(\s*(["'])/g
  let match
  while ((match = commands.exec(text))) {
    const start = commands.lastIndex - 1; const end = stringEnd(text, start)
    if (end < 0) break
    commands.lastIndex = end
    if (!/^\s*[,)]/.test(text.slice(end))) continue
    let payload = text.slice(start + 1, end - 1).replace(/\\(["'\\])/g, '$1')
    if (text[start] === '"') { try { payload = JSON.parse(text.slice(start, end)) } catch (_) {} }
    regions.push({ start, end, payload })
  }
  if (/(?:^|\/)package\.json$/i.test(path)) {
    // JSON tokenization (not execution) keeps script values distinct from an
    // ordinary password string elsewhere in package metadata.
    const tokens = /"(?:\\.|[^"\\])*"|[{}:[\],]/g
    const stack = []; let scriptsDepth = -1; let key = ''; let afterColon = false
    while ((match = tokens.exec(text))) {
      const token = match[0]
      if (token === '{' || token === '[') { stack.push(token); if (key === 'scripts' && afterColon && token === '{') scriptsDepth = stack.length; key = ''; afterColon = false } else if (token === '}' || token === ']') { if (stack.length === scriptsDepth) scriptsDepth = -1; stack.pop(); key = ''; afterColon = false } else if (token === ':') afterColon = true
      else if (token === ',') { key = ''; afterColon = false } else if (token[0] === '"') {
        let value; try { value = JSON.parse(token) } catch (_) { continue }
        if (!afterColon) key = value
        else if (scriptsDepth === stack.length) regions.push({ start: match.index, end: tokens.lastIndex, payload: value })
      }
    }
  }
  // Inline documentation or generator templates qualify only with shell
  // syntax. Do not turn every JS function body into a shell command group.
  for (let at = 0; at < text.length;) {
    if (text[at] !== '`') { at++; continue }
    let count = 1
    while (text[at + count] === '`') count++
    const delimiter = '`'.repeat(count)
    const close = text.indexOf(delimiter, at + count)
    const end = close < 0 ? text.length : close + count
    const payload = text.slice(at + count, close < 0 ? text.length : close)
    if (count >= 3) fences.push({ start: at, end })
    const owner = /([a-z_$][\w$]*)\s*=\s*$/i.exec(text.slice(Math.max(0, at - 100), at))
    const info = count >= 3 && /^[ \t]*(sh|shell|bash|zsh|console|shell-session|ya?ml|toml|make(?:file)?)(?:[ \t][^\r\n]*)?\r?\n/i.exec(payload)
    if (info && close >= 0) regions.push({ start: at, end, payload: payload.slice(info[0].length), mode: /^make/i.test(info[1]) ? 'make' : /^ya?ml$/i.test(info[1]) ? 'yaml' : /^toml$/i.test(info[1]) ? 'data' : 'shell' })
    else if (count < 3 && !(owner && credentialName(owner[1])) && shellExample(payload)) regions.push({ start: at, end, payload, inferred: true })
    else if (count >= 3 && /^[ \t]*\r?\n/.test(payload) && shellExample(payload)) regions.push({ start: at, end, payload, inferred: true })
    if (close < 0) break
    at = end
  }
  if (!regions.length && !/\.(?:[cm]?[jt]sx?|sol|py|json)$/i.test(path)) {
    // Explicit non-shell fences retain their own language: a JS string such
    // as "$PASSWORD" is literal data, not shell expansion. Only unfenced
    // documentation segments may use the fallback shell-syntax inference.
    if (!fences.length && shellExample(text)) {
      const result = inspectShell(text, credentialName, sensitiveValue, 'shell', undefined, true)
      // Untyped declarations can be JS literals or shell words. Keep them
      // exportable, but require the existing exact-file review before AI use.
      return { ...result, review: result.review || (result.text !== text && /\b(?:const|let|var)\s/.test(text)) }
    }
    let start = 0
    for (const fence of [...fences, { start: text.length, end: text.length }]) {
      const payload = text.slice(start, fence.start)
      if (payload && shellExample(payload)) regions.push({ start, end: fence.start, payload, inferred: true })
      start = fence.end
    }
  }
  const edits = []; let review = false; let last = -1
  for (const region of regions.sort((a, b) => a.start - b.start || b.end - a.end)) {
    if (region.start < last) continue
    last = region.end
    const result = inspectShell(region.payload, credentialName, sensitiveValue, region.mode, undefined, region.inferred, { compose: region.mode === 'yaml' && composeDocument(region.payload) })
    review ||= result.review || (result.text !== region.payload && (region.inferred && /\b(?:const|let|var)\s/.test(region.payload)))
    if (result.text === region.payload) continue
    edits.push({ ...region, value: '\n' + result.text + '\n' })
  }
  return { text: patch(text, edits), review }
}
