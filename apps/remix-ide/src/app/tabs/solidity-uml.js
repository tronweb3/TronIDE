/*
 * Copyright © 2026 TronIDE
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/**
 * Generate a Mermaid `classDiagram` from Solidity source, browser-native via
 * @solidity-parser/parser (already bundled). This is the lightweight TronIDE
 * approach to contract visualization — it does NOT pull in `sol2uml` + graphviz
 * (heavy wasm) the way upstream Remix's UML generator does. Chain-agnostic, so
 * it works for TVM Solidity unchanged.
 *
 * Output is Mermaid text (caller renders it lazily). Pure + dependency-light, so
 * it is unit-testable directly in Node.
 */

const parser = require('@solidity-parser/parser')

// Mermaid is strict about characters in member lines: parentheses are fine (the
// method syntax), but `<`, `>`, `=>`, quotes etc. break parsing. Keep type/name
// rendering to a safe, simple subset.
function sanitize (s) {
  return String(s == null ? '' : s).replace(/[^A-Za-z0-9_$.[\]() ,]/g, '')
}

// Solidity permits '$'; Mermaid class names require backtick escaping for it.
const classIdentifier = name => name.includes('$') ? '`' + name + '`' : name

function typeToString (t) {
  if (!t) return 'var'
  switch (t.type) {
    case 'ElementaryTypeName': return t.name || 'var'
    case 'UserDefinedTypeName': return t.namePath || 'var'
    case 'ArrayTypeName': {
      // Preserve fixed dimensions; don't mislabel an unevaluated constant
      // expression as a dynamic array or strip its operators into a new value.
      const length = !t.length ? '' : t.length.number || t.length.name || 'fixed'
      return typeToString(t.baseTypeName) + '[' + length + ']'
    }
    // Square brackets keep this a field, not a Mermaid method or arrow.
    case 'Mapping': return `mapping[${typeToString(t.keyType)} to ${typeToString(t.valueType)}]`
    case 'FunctionTypeName': return 'function'
    default: return 'var'
  }
}

// public/external -> + ; internal -> # ; private -> - ; default -> + (fn) / # (state)
function visSymbol (visibility, kind) {
  switch (visibility) {
    case 'public':
    case 'external': return '+'
    case 'private': return '-'
    case 'internal': return '#'
    default: return kind === 'state' ? '#' : '+'
  }
}

function stereotype (node) {
  if (node.kind === 'interface') return '<<interface>>'
  if (node.kind === 'library') return '<<library>>'
  if (node.kind === 'abstract' || node.isAbstract) return '<<abstract>>'
  return ''
}

/**
 * @param {string} source Solidity source (may contain multiple contracts)
 * @returns {string} Mermaid classDiagram text (starts with "classDiagram")
 */
function solToMermaidResult (source) {
  const lines = ['classDiagram']
  if (!source || !source.trim()) return { mermaid: lines.join('\n'), partial: false }

  let ast
  try {
    ast = parser.parse(source, { tolerant: true })
  } catch (e) {
    return { mermaid: lines.join('\n'), partial: true }
  }

  const edges = []
  const defined = new Set()

  parser.visit(ast, {
    ContractDefinition (node) {
      const name = sanitize(node.name)
      if (!name) return
      defined.add(name)
      const members = []
      const st = stereotype(node)
      if (st) members.push('    ' + st)

      for (const sub of node.subNodes || []) {
        if (sub.type === 'StateVariableDeclaration') {
          for (const v of sub.variables || []) {
            members.push(`    ${visSymbol(v.visibility, 'state')}${sanitize(typeToString(v.typeName))} ${sanitize(v.name)}`)
          }
        } else if (sub.type === 'FunctionDefinition') {
          let fname = sub.name
          if (sub.isConstructor) fname = 'constructor'
          else if (sub.isFallback) fname = 'fallback'
          else if (sub.isReceiveEther) fname = 'receive'
          fname = sanitize(fname) || 'fn'
          const params = (sub.parameters || []).map((p) => sanitize(typeToString(p.typeName) + (p.name ? ' ' + p.name : ''))).join(', ')
          const rets = (sub.returnParameters || []).map((p) => sanitize(typeToString(p.typeName))).join(', ')
          const detail = [rets, ['view', 'pure', 'payable'].includes(sub.stateMutability) ? sub.stateMutability : ''].filter(Boolean).join(' ')
          const retStr = detail ? ' ' + detail : ''
          members.push(`    ${visSymbol(sub.visibility, 'fn')}${fname}(${params})${retStr}`)
        } else if (sub.type === 'EventDefinition' || sub.type === 'ModifierDefinition') {
          const params = (sub.parameters || []).map(p => sanitize(typeToString(p.typeName) + (p.name ? ' ' + p.name : ''))).join(', ')
          members.push(`    ${sub.type === 'EventDefinition' ? '+' : '#'}${sanitize(sub.name)}(${params}) ${sub.type === 'EventDefinition' ? 'event' : 'modifier'}`)
        }
      }

      lines.push(`class ${classIdentifier(name)} {`)
      lines.push(...members)
      lines.push('}')

      // inheritance edges: Base <|-- Derived
      for (const base of node.baseContracts || []) {
        const bn = sanitize(base.baseName && base.baseName.namePath)
        if (bn) edges.push(`${classIdentifier(bn)} <|-- ${classIdentifier(name)}`)
      }
    }
  })

  // de-dupe edges, keep stable order
  const seen = new Set()
  for (const e of edges) { if (!seen.has(e)) { seen.add(e); lines.push(e) } }

  return { mermaid: lines.join('\n'), partial: Boolean(ast.errors?.length) }
}

function solToMermaid (source) {
  return solToMermaidResult(source).mermaid
}

// sanitize is exported for the unit tests only: parseable Solidity identifiers
// can never carry unsafe characters, so the strip behavior is not reachable
// through solToMermaid with well-formed input — it guards parser-recovered
// (tolerant-mode) fragments and must stay pinned directly.
module.exports = { solToMermaid, solToMermaidResult, sanitize }
