/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
// Only establish direct parameter bindings; unknown syntax requires review.
import { parse as parseJS, tokenizer } from 'acorn'
const MAX_BINDING_SOURCE_CHARS = 65536
const functionKinds = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression', 'FunctionDefinition'])
function * nodes (root) {
  const stack = [{ node: root, parent: null, functionDepth: 0 }]
  while (stack.length) {
    const item = stack.pop(); const node = item.node
    if (!node || typeof node !== 'object' || typeof node.type !== 'string') continue
    yield item
    const functionDepth = item.functionDepth + (functionKinds.has(node.type) ? 1 : 0)
    for (const key of Object.keys(node)) {
      const value = node[key]
      if (Array.isArray(value)) {
        for (let i = value.length - 1; i >= 0; i--) if (value[i] && typeof value[i] === 'object') stack.push({ node: value[i], parent: node, functionDepth })
      } else if (value && typeof value === 'object') stack.push({ node: value, parent: node, functionDepth })
    }
  }
}
function declarations (node) {
  if (node.type === 'VariableDeclaration' && typeof node.name === 'string') return [node.name]
  if (node.type === 'VariableDeclarator') return [...nodes(node.id)].filter(x => x.node.type === 'Identifier').map(x => x.node.name)
  if (node.type === 'CatchClause') return [...nodes(node.param)].filter(x => x.node.type === 'Identifier').map(x => x.node.name)
  return []
}
// Destructuring and loop targets can invoke the same setters as plain `=`.
// Inspect only assignment targets, never ordinary member reads on the RHS.
function writesMember (node) {
  const target = node.type === 'AssignmentExpression' || node.type === 'ForOfStatement' || node.type === 'ForInStatement'
    ? node.left : node.type === 'UpdateExpression' ? node.argument : null
  const pending = [target]
  while (pending.length) {
    const item = pending.pop()
    if (!item) continue
    if (item.type === 'MemberExpression') return true
    if (item.type === 'ArrayPattern') pending.push(...item.elements)
    else if (item.type === 'ObjectPattern') for (const property of item.properties) pending.push(property.type === 'RestElement' ? property.argument : property.value)
    else if (item.type === 'AssignmentPattern') pending.push(item.left)
    else if (item.type === 'RestElement') pending.push(item.argument)
  }
  return false
}
function collect (ast, offset, result) {
  // Calls in a different scope may feed literals/defaults into this setter.
  // Capture one effect span, not a quadratic call-by-function cross product.
  let firstEffect = Infinity; let lastEffect = -Infinity
  for (const { node, functionDepth } of nodes(ast)) {
    if (functionDepth === 0 && writesMember(node)) {
      firstEffect = Math.min(firstEffect, node.start); lastEffect = Math.max(lastEffect, node.end)
    }
    if (/^(?:CallExpression|NewExpression|TaggedTemplateExpression|ImportExpression|WithStatement|AwaitExpression|YieldExpression)$/.test(node.type)) {
      firstEffect = Math.min(firstEffect, node.start)
      lastEffect = Math.max(lastEffect, node.end)
    }
  }
  for (const { node: fn, functionDepth } of nodes(ast)) {
    if (functionDepth > 0) continue
    if (!functionKinds.has(fn.type) || !fn.body || (fn.modifiers && fn.modifiers.length)) continue
    if (firstEffect < fn.body.start || lastEffect > fn.body.end) continue
    const params = fn.params || fn.parameters || []
    if (!params.length || params.some(p => fn.type === 'FunctionDefinition' ? !p.name || p.expression : p.type !== 'Identifier')) continue
    const names = params.map(p => p.name)
    if (new Set(names).size !== names.length) continue
    const bindings = new Set(names); const unsafe = new Set(); const references = new Map(names.map(name => [name, []]))
    let unsafeFunction = false
    for (const { node, parent } of nodes(fn.body)) {
      if (functionKinds.has(node.type) || /^(?:CallExpression|NewExpression|FunctionCall|TaggedTemplateExpression|ImportExpression|WithStatement|AwaitExpression|YieldExpression|InlineAssemblyStatement|Assembly.*)$/.test(node.type)) { unsafeFunction = true; break }
      for (const name of declarations(node)) if (bindings.has(name)) unsafe.add(name)
      if (node.type !== 'Identifier' || !bindings.has(node.name)) continue
      if (parent?.type === 'MemberExpression' && parent.property === node && !parent.computed) continue
      if ((parent?.type === 'Property' || parent?.type === 'MethodDefinition') && parent.key === node && !parent.computed && !parent.shorthand) continue
      const assignment = parent && (parent.type === 'AssignmentExpression' || parent.type === 'BinaryOperation') && parent.operator === '=' && parent.right === node
      const position = typeof node.start === 'number' ? node.start : node.range?.[0]
      if (!assignment || !Number.isSafeInteger(position)) unsafe.add(node.name)
      else references.get(node.name).push(position + offset)
    }
    if (unsafeFunction) continue
    for (const [name, positions] of references) if (!unsafe.has(name)) for (const position of positions) if (position >= 0) result.add(position)
  }
}
// Project only a conservative Solidity function grammar to JavaScript.
// Every replacement preserves character offsets. The untouched raw document
// still goes through all literal/fallback checks; this projection proves only
// direct parameter references, never that an entire file is public.
function solidityFunctions (source, result) {
  const tokens = []; const pairs = new Map(); const stack = []
  const input = tokenizer(source, { ecmaVersion: 2022, sourceType: 'module' })
  for (;;) {
    const token = input.getToken()
    if (token.type.label === 'eof') break
    tokens.push(token)
    const label = token.type.label; const at = tokens.length - 1
    if (['(', '[', '{'].includes(label)) stack.push(at)
    else if ([')', ']', '}'].includes(label)) {
      const open = stack.pop()
      if (open !== undefined && tokens[open].type.label === ({ ')': '(', ']': '[', '}': '{' })[label]) pairs.set(open, at)
    }
  }
  // Other invocations/casts/constructors are not a declarative parameter
  // example. Unknown provenance falls back to file review, never a whitelist.
  if (tokens.some((token, at) => token.type.label === '(' && !(tokens[at - 1]?.type.label === 'name' && tokens[at - 2]?.type.label === 'function'))) return
  const builtin = /^(?:address|bool|string|bytes(?:[1-9]|[12]\d|3[0-2])?|u?int(?:8|16|24|32|40|48|56|64|72|80|88|96|104|112|120|128|136|144|152|160|168|176|184|192|200|208|216|224|232|240|248|256)?)$/
  for (let index = 0; index < tokens.length; index++) {
    if (tokens[index].type.label !== 'function' || tokens[index + 1]?.type.label !== 'name' || tokens[index + 2]?.type.label !== '(') continue
    const open = index + 2; const close = pairs.get(open)
    if (close === undefined) continue
    const params = []; let start = open + 1
    for (let cursor = start; cursor <= close; cursor++) {
      if (cursor === close || tokens[cursor].type.label === ',') { params.push(tokens.slice(start, cursor)); start = cursor + 1 }
    }
    if (!params.length || params.some(param => {
      if (param.length < 2 || param.at(-1).type.label !== 'name' || !builtin.test(String(param[0].value))) return true
      let cursor = 1
      if (param[0].value === 'address' && param[cursor]?.value === 'payable') cursor++
      while (param[cursor]?.type.label === '[') {
        cursor++
        if (param[cursor]?.type.label === 'num' && Number.isSafeInteger(param[cursor].value) && param[cursor].value >= 0) cursor++
        if (param[cursor]?.type.label !== ']') return true
        cursor++
      }
      if (['memory', 'calldata', 'storage'].includes(param[cursor]?.value)) cursor++
      return cursor !== param.length - 1
    })) continue
    let body = close + 1
    while (tokens[body]?.type.label === 'name' && /^(?:public|external|internal|private|view|pure|payable|virtual|override)$/.test(tokens[body].value)) body++
    if (tokens[body]?.type.label !== '{' || !pairs.has(body)) continue
    const end = pairs.get(body); const first = tokens[index].start; const last = tokens[end].end
    // Solidity has no nested function declarations. Never recover a second
    // apparent function from an unsupported outer body; parse disjoint spans.
    index = end
    if (tokens.slice(body, end).some(token => ['`', '${', 'template'].includes(token.type.label))) continue
    const chars = source.slice(first, last).split('')
    const erase = (from, to) => { for (let at = from; at < to; at++) if (!/[\r\n]/.test(source[at])) chars[at - first] = ' ' }
    erase(tokens[open].end, tokens[close].start)
    for (const param of params) {
      const name = param.at(-1)
      for (let at = name.start; at < name.end; at++) chars[at - first] = source[at]
    }
    for (let cursor = open + 1; cursor < close; cursor++) if (tokens[cursor].type.label === ',') chars[tokens[cursor].start - first] = ','
    erase(tokens[close].end, tokens[body].start)
    const local = new Set()
    try { collect(parseJS(chars.join(''), { ecmaVersion: 2022, sourceType: 'module' }), first, local) } catch (_) { continue }
    for (const position of local) result.add(position)
  }
}
function boundParameterReferences (text) {
  const result = new Set()
  if (typeof text !== 'string' || text.length > MAX_BINDING_SOURCE_CHARS || !/\b(?:function|class|constructor)\b|=>/.test(text)) return result
  let source = text; let syntax = ''
  const language = /^\s*([a-z][\w-]*)[ \t]*\r?\n/i.exec(text)
  if (language) {
    if (!/^(?:js|javascript|sol|solidity)$/i.test(language[1])) return result
    syntax = /^(?:sol|solidity)$/i.test(language[1]) ? 'solidity' : 'js'
    source = language[0].replace(/[^\r\n]/g, ' ') + text.slice(language[0].length)
  }
  if (syntax !== 'solidity') {
    try { collect(parseJS(source, { ecmaVersion: 2022, sourceType: 'module', allowReturnOutsideFunction: true }), 0, result); return result } catch (_) { result.clear() }
  }
  if (syntax === 'js') return result
  try { solidityFunctions(source, result) } catch (_) { result.clear() }
  return result
}
// File-wide effect evidence, shared across disjoint documentation islands.
// Unknown syntax is conservative; this never executes an example.
function hasBindingEffects (text) {
  if (MAX_BINDING_SOURCE_CHARS < text.length) return true
  const source = text.replace(/^\s*(?:js|javascript|sol|solidity)[ \t]*\r?\n/i, '')
  try {
    for (const { node, functionDepth } of nodes(parseJS(source, { ecmaVersion: 2022, sourceType: 'module', allowReturnOutsideFunction: true }))) {
      if (/^(?:CallExpression|NewExpression|TaggedTemplateExpression|ImportExpression|WithStatement|AwaitExpression|YieldExpression)$/.test(node.type) ||
        (functionDepth === 0 && writesMember(node))) return true
    }
    return false
  } catch (_) {
    // Equivalent signature omission, but an unclosed signature is scanned
    // only once instead of retrying the same suffix for every `function`.
    const heads = /\bfunction[ \t]+[a-z_$][\w$]*[ \t]*\(/gi
    const pieces = []; let cursor = 0; let head
    while ((head = heads.exec(source))) {
      const end = source.indexOf(')', heads.lastIndex)
      if (end < 0) break
      pieces.push(source.slice(cursor, head.index)); cursor = end + 1
      heads.lastIndex = cursor
    }
    pieces.push(source.slice(cursor))
    const withoutSignatures = pieces.join('')
    // Token boundaries, not overlapping dotted-name suffixes. A long invalid
    // `a.a.a...` island must not retry a complete member chain at every dot.
    let previous = ''; let before = ''
    for (const token of withoutSignatures.matchAll(/[a-z_$][\w$]*|[^\s]/gi)) {
      const value = token[0]
      if ((value === '(' || value === '`') && /^[a-z_$]/i.test(previous)) return true
      if (value === '=' && withoutSignatures[token.index + 1] !== '=' && (previous === ']' || (before === '.' && /^[a-z_$]/i.test(previous)))) return true
      before = previous; previous = value
    }
    return false
  }
}
export { boundParameterReferences, hasBindingEffects, MAX_BINDING_SOURCE_CHARS }
