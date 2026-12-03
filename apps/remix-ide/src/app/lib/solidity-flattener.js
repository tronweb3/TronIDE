/* Copyright © 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'

const { scanSolidity } = require('./solidity-source-scanner')
const { uiError } = require('../../../../../libs/remix-ui/i18n/messages')

function walk (node, visit) {
  if (!node || typeof node !== 'object') return
  if (visit(node) === false) return
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) value.forEach(child => walk(child, visit))
    else if (value && typeof value === 'object') walk(value, visit)
  }
}

// solc AST offsets are UTF-8 bytes, while JavaScript slices use UTF-16 units.
function sourceRanges (source) {
  const positions = new Map()
  let bytes = 0
  let chars = 0
  for (const character of source) {
    positions.set(bytes, chars)
    const code = character.codePointAt(0)
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4
    chars += character.length
  }
  positions.set(bytes, chars)
  return src => {
    const [offset, length] = String(src).split(':').map(Number)
    const start = positions.get(offset)
    const end = positions.get(offset + length)
    if (start === undefined || end === undefined) throw new Error('Invalid compiler source range. Compile again before flattening.')
    return { start, end }
  }
}

function flattenSolidity ({ sources, asts = {}, entry, resolveImport, compilerVersion }) {
  const keys = Object.keys(sources)
  const scanned = Object.fromEntries(keys.map(path => [path, scanSolidity(sources[path].content || '')]))
  const order = []
  const visiting = new Set()
  const done = new Set()
  function visit (path) {
    if (done.has(path)) return
    if (visiting.has(path)) throw new Error(`Circular import detected at ${path}; cannot flatten.`)
    visiting.add(path)
    const rangeOf = sourceRanges(sources[path].content || '')
    for (const statement of scanned[path].directives.filter(d => d.kind === 'import')) {
      const spec = statement.tokens.find(token => token.string)?.text.slice(1, -1)
      // Compiler paths are decoded and remapped already. Match the directive
      // by its source location, not an escaped literal versus a decoded name.
      const directive = asts[path]?.ast?.nodes?.find(n => n.nodeType === 'ImportDirective' && rangeOf(n.src).start === statement.start)
      const dependency = sources[directive?.absolutePath] ? directive.absolutePath : resolveImport(path, spec)
      if (!sources[dependency]) throw new Error(`Cannot resolve import "${spec}" in ${path}. Download JSON to keep the original sources.`)
      visit(dependency)
    }
    visiting.delete(path); done.add(path); order.push(path)
  }
  visit(entry)

  // A non-global using directive belongs to one source unit. Concatenation
  // would extend it to every imported file, changing lookup or making it
  // ambiguous. Keep the existing JSON hand-off instead of rewriting Solidity.
  const hasFileScopedUsing = path => {
    const nodes = asts[path]?.ast?.nodes
    if (nodes) return nodes.some(node => node.nodeType === 'UsingForDirective' && !node.global)
    let depth = 0
    const tokens = scanned[path].tokens
    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i].string) continue
      if (depth === 0 && tokens[i].text === 'using') {
        while (i < tokens.length && tokens[i].text !== ';') i++
        if (tokens[i - 1]?.text !== 'global') return true
      } else if (tokens[i].text === '{') depth++
      else if (tokens[i].text === '}') depth--
    }
    return false
  }
  if (order.length > 1 && order.some(hasFileScopedUsing)) throw uiError('Cannot safely flatten file-scoped using directives across imports. Download JSON to preserve the original scopes.')

  // ABI coder pragmas are file-scoped, including an implicit compiler default.
  // A flattened source cannot preserve differing coder choices.
  const version = /^(\d+)\.(\d+)/.exec(compilerVersion || '')
  const defaultCoder = version ? (Number(version[1]) > 0 || Number(version[2]) >= 8 ? 'v2' : 'v1') : null
  const coderDirectives = new Set()
  const coders = order.map(path => {
    const directives = scanned[path].directives.filter(d => d.kind === 'pragma')
    const coder = directives.find(d => d.tokens[1]?.text === 'abicoder' || (d.tokens[1]?.text === 'experimental' && d.tokens[2]?.text === 'ABIEncoderV2'))
    if (!coder) return defaultCoder
    coderDirectives.add(coder)
    return coder.tokens[1].text === 'abicoder' ? coder.tokens[2]?.text : 'v2'
  })
  if (coderDirectives.size && new Set(coders).size > 1) throw uiError('Cannot safely flatten sources with different ABI coder settings. Download JSON to preserve the original sources.')

  const declarations = new Map()
  const names = new Map()
  const namespaces = new Map()
  for (const path of order) {
    const ast = asts[path]?.ast
    for (const node of ast?.nodes || []) {
      if (node.nodeType === 'ImportDirective' && node.unitAlias) namespaces.set(node.id, node.absolutePath)
      if (!node.name || ['ImportDirective', 'PragmaDirective'].includes(node.nodeType)) continue
      if (names.has(node.name) && names.get(node.name) !== path) throw new Error(`Cannot safely flatten duplicate name "${node.name}". Download JSON to preserve file scopes.`)
      names.set(node.name, path)
      declarations.set(node.id, node.name)
      walk(node, child => {
        if (child.canonicalName && ['StructDefinition', 'EnumDefinition', 'UserDefinedValueTypeDefinition'].includes(child.nodeType)) declarations.set(child.id, child.canonicalName)
      })
    }
  }

  const licenses = new Map()
  const pragmas = new Set()
  const bodies = []
  let includedCoder = false
  for (const path of order) {
    const raw = sources[path].content || ''
    const { comments, directives } = scanned[path]
    const edits = directives.map(d => ({ start: d.start, end: d.end, text: '' }))
    for (const d of directives.filter(d => d.kind === 'pragma')) {
      if (coderDirectives.has(d)) {
        if (includedCoder) continue
        includedCoder = true
      }
      pragmas.add(d.tokens.map((t, i) => (i && t.start > d.tokens[i - 1].end ? ' ' : '') + t.text).join(''))
    }
    const fileLicenses = []
    for (const comment of comments) {
      const license = comment.text.match(/SPDX-License-Identifier:[\t ]*([^\r\n]*?)(?=\*\/|[\r\n]|$)/)?.[1]?.trim()
      if (!license) continue
      fileLicenses.push(license)
      // Preserve surrounding comment text, including copyright notices.
      edits.push({ start: comment.start, end: comment.end, text: comment.text.replace(/SPDX-License-Identifier:[^\r\n]*?(?=\*\/|[\r\n]|$)/, '').replace(/^\/\/\/?\s*$/, '').replace(/^\/\*\s*\*\/$/, '') })
    }
    licenses.set(path, [...new Set(fileLicenses)])
    const ast = asts[path]?.ast
    if (!ast && directives.some(d => d.kind === 'import' && d.tokens.some(t => t.text === 'as'))) throw new Error('Compile again before flattening import aliases, or download JSON with the original sources.')
    const rangeOf = sourceRanges(raw)
    const aliases = new Map()
    // exportedSymbols also contains imported/re-exported names. Namespace
    // symbols refer to ImportDirective ids rather than contract declarations.
    const addExports = (sourcePath, prefix = '', seen = new Set()) => {
      if (seen.has(sourcePath)) return
      const visited = new Set([...seen, sourcePath])
      for (const [name, ids] of Object.entries(asts[sourcePath]?.ast?.exportedSymbols || {})) {
        if (ids.length !== 1) continue
        const canonical = declarations.get(ids[0])
        if (canonical) aliases.set(prefix + name, canonical)
        else if (namespaces.has(ids[0])) addExports(namespaces.get(ids[0]), prefix + name + '.', visited)
      }
    }
    addExports(path)
    for (const directive of ast?.nodes || []) {
      if (directive.nodeType !== 'ImportDirective') continue
      for (const alias of directive.symbolAliases || []) {
        const name = declarations.get(alias.foreign.referencedDeclaration)
        if (name) aliases.set(alias.local || alias.foreign.name, name)
      }
      if (directive.unitAlias) {
        for (const node of asts[directive.absolutePath]?.ast?.nodes || []) {
          if (declarations.has(node.id)) aliases.set(`${directive.unitAlias}.${node.name}`, declarations.get(node.id))
        }
      }
    }
    walk(ast, node => {
      if (node.nodeType === 'ImportDirective') return false
      if (node.nodeType === 'StructuredDocumentation' && node.src) {
        const range = rangeOf(node.src)
        let text = raw.slice(range.start, range.end)
        // Apply contained SPDX edits within the documentation replacement,
        // not again to the full source using offsets invalidated by that edit.
        const contained = edits.filter(edit => edit.start >= range.start && edit.end <= range.end)
        for (const edit of contained.sort((a, b) => b.start - a.start)) {
          text = text.slice(0, edit.start - range.start) + edit.text + text.slice(edit.end - range.start)
          edits.splice(edits.indexOf(edit), 1)
        }
        text = text.replace(/(@inheritdoc[\t ]+)([\w$.]+)/g, (tag, prefix, name) => aliases.has(name) ? prefix + aliases.get(name) : tag)
        edits.push({ ...range, text })
        return false
      }
      if (!['Identifier', 'IdentifierPath', 'UserDefinedTypeName', 'MemberAccess'].includes(node.nodeType)) return
      const name = declarations.get(node.referencedDeclaration)
      if (!name || !node.src) return
      const range = rangeOf(node.src)
      const original = raw.slice(range.start, range.end)
      // Only identifier paths are replaceable; never replace an expression or
      // a shadowing local variable. referencedDeclaration is compiler-resolved.
      if (/^[\w$]+(?:\s*\.\s*[\w$]+)*$/.test(original) && original !== name) {
        edits.push({ ...range, text: name })
        return false
      }
    })
    let body = raw
    for (const edit of edits.sort((a, b) => b.start - a.start)) body = body.slice(0, edit.start) + edit.text + body.slice(edit.end)
    bodies.push({ path, body: body.trim() })
  }
  const uniqueLicenses = [...new Set([...licenses.values()].flat())]
  const mixed = uniqueLicenses.length > 1 || (uniqueLicenses.length === 1 && [...licenses.values()].some(values => !values.length))
  const header = [
    ...(!mixed && uniqueLicenses.length ? [`// SPDX-License-Identifier: ${uniqueLicenses[0]}`] : []),
    ...pragmas,
    '',
    `// Flattened by TronIDE from ${entry.replace(/[\r\n]/g, ' ')}. Imports inlined in dependency order.`,
    ...(mixed ? ['// Multiple source licenses; see each file below. No combined license is inferred.'] : []),
    ''
  ].join('\n')
  return {
    content: header + '\n' + bodies.map(({ path, body }) => `// File: ${path.replace(/[\r\n]/g, ' ')}\n${mixed ? '// Original license: ' + (licenses.get(path).join(' ; ') || 'not specified') + '\n' : ''}${body}`).join('\n\n') + '\n',
    mixedLicenses: mixed
  }
}
module.exports = { flattenSolidity }
