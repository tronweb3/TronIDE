/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'

const path = require('path').posix
const { scanSolidity } = require('../../../lib/solidity-source-scanner')

function parseRemappings (remappingsText) {
  return String(remappingsText || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean).map(line => {
    const equals = line.indexOf('=')
    const from = line.slice(0, equals)
    const colon = from.indexOf(':')
    if (equals < 1) throw new Error('Invalid remappings.txt. Compile the workspace before exporting.')
    return { context: colon < 0 ? '' : from.slice(0, colon), prefix: from.slice(colon + 1), target: line.slice(equals + 1) }
  })
}

function resolveWorkspaceImport (file, imported, mappings) {
  const resolved = imported.startsWith('.') ? path.normalize(path.join(path.dirname(file), imported)) : imported
  const mapping = mappings.filter(item => file.startsWith(item.context) && resolved.startsWith(item.prefix))
    .sort((a, b) => b.context.length - a.context.length || b.prefix.length - a.prefix.length)[0]
  return {
    target: path.normalize(mapping ? mapping.target + resolved.slice(mapping.prefix.length) : resolved).replace(/^\.\//, ''),
    remapped: Boolean(mapping)
  }
}

// TronBox resolves imports before invoking solc and does not apply Solidity
// remappings there. Rewrite only real import tokens in the exported copy.
function rewriteWorkspaceImports (sources, remappingsText) {
  const mappings = parseRemappings(remappingsText)
  const result = { ...sources }
  for (const [file, source] of Object.entries(sources)) {
    const edits = []
    for (const directive of scanSolidity(source).directives.filter(item => item.kind === 'import')) {
      const token = directive.tokens.find(item => item.string)
      if (!token) continue
      const imported = token.text.slice(1, -1)
      const { target, remapped } = resolveWorkspaceImport(file, imported, mappings)
      if (!remapped) continue
      if (!Object.prototype.hasOwnProperty.call(sources, target)) throw new Error(`Remapped source is not included in this export: ${target}. Copy it into the workspace before exporting.`)
      const relative = path.relative(path.dirname(file), target)
      edits.push({ start: token.start, end: token.end, text: JSON.stringify(relative.startsWith('.') ? relative : './' + relative) })
    }
    for (const edit of edits.reverse()) result[file] = result[file].slice(0, edit.start) + edit.text + result[file].slice(edit.end)
  }
  return result
}

// Loaded only during export; source scanning must not slow the IDE cold start.
async function addWorkspaceSources (files, fileManager) {
  // Preserve the source tree, including src/ and lib/, so relative imports
  // still resolve. Keep the familiar layout for contracts-only workspaces.
  // Do not re-export earlier generated projects or IDE-only source copies.
  const sources = {}
  let remappings = ''
  const exports = []
  const provider = fileManager.fileProviderOf('/')
  if (provider && provider.copyFolderToJson) {
    await provider.copyFolderToJson('/', ({ path, content }) => {
      const rel = (path || '').replace(/^\//, '')
      const buffer = fileManager.openedFiles?.[rel] ? fileManager.editor?.get?.(rel) : null
      if (rel === 'remappings.txt') remappings = typeof buffer === 'string' ? buffer : content
      if (rel.endsWith('/tronide-export.json')) exports.push(rel.slice(0, -'tronide-export.json'.length))
      if (!rel.toLowerCase().endsWith('.sol')) return
      if (rel.split('/').some(part => ['flattened', '.deps', 'artifacts', 'build', 'node_modules', '.git', '..'].includes(part))) return
      sources[rel] = typeof buffer === 'string' ? buffer : content
    })
  }
  const available = Object.keys(sources).filter(path => !exports.some(prefix => path.startsWith(prefix)))
  const candidates = new Set(available)
  const paths = available.filter(path => !path.split('/').includes('tests'))
  const included = new Set(paths)
  const mappings = parseRemappings(remappings)
  // Tests are not export roots, but a normal source may depend on a helper
  // there. Follow its current imports (including editor buffers), not a stale
  // compilation snapshot, and keep unrelated test suites out of TronBox.
  for (let index = 0; index < paths.length; index++) {
    const file = paths[index]
    for (const directive of scanSolidity(sources[file]).directives.filter(item => item.kind === 'import')) {
      const token = directive.tokens.find(item => item.string)
      if (!token) continue
      const { target } = resolveWorkspaceImport(file, token.text.slice(1, -1), mappings)
      if (!candidates.has(target) || included.has(target)) continue
      included.add(target)
      paths.push(target)
    }
  }
  const prefix = paths.every(path => path.startsWith('contracts/')) ? 'contracts/' : ''
  // A filename is not an artifact identity. Scan declarations (not comments
  // or strings), preserve a real user Migrations contract, and never overwrite
  // an unrelated source that happens to occupy the scaffold path.
  const declarations = new Map()
  const migrations = paths.filter(path => {
    const tokens = scanSolidity(sources[path]).tokens
    for (let index = 0; index < tokens.length - 1; index++) {
      if (tokens[index].string || !['contract', 'interface', 'library'].includes(tokens[index].text)) continue
      const name = tokens[index + 1].text
      if (declarations.has(name)) throw new Error(`Duplicate contract name "${name}" in ${declarations.get(name)} and ${path}. Rename one before exporting: TronBox stores artifacts by contract name.`)
      declarations.set(name, path)
    }
    return tokens.some((token, index) => !token.string && token.text === 'contract' && tokens[index + 1]?.text === 'Migrations')
  })
  if (migrations.length > 1) throw new Error('Multiple Migrations contracts were found. Keep one migration contract before exporting.')
  if (migrations.length) delete files['contracts/Migrations.sol']
  else if (paths.some(path => path.slice(prefix.length) === 'Migrations.sol')) throw new Error('Migrations.sol does not declare the Migrations contract. Rename this file before exporting; your source was not changed.')
  const exported = rewriteWorkspaceImports(Object.fromEntries(paths.map(path => [path, sources[path]])), remappings)
  for (const path of paths) files['contracts/' + path.slice(prefix.length)] = exported[path]
}

module.exports = { rewriteWorkspaceImports, addWorkspaceSources }
