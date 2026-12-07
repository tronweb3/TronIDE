/*
 * Copyright 2026 [TronIDE]
 * Licensed under the Apache License, Version 2.0.
 */

'use strict'

const MAX_FILES = 256
const MAX_FILE_CHARS = 200000
const SAFE_PATH = /^(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+$/

function bounded (value, max = 256) {
  const text = String(value == null ? '' : value).trim()
  return text.slice(0, max)
}

function projectPath (path) {
  const normalized = bounded(path, 512).replace(/^\/+/, '').replace(/\\/g, '/')
  const segments = normalized.split('/')
  if (!SAFE_PATH.test(normalized) || segments.some((segment) => segment === '.' || segment === '..')) return null
  if (segments.some((segment) => /^(?:\.env(?:\.|$)|.*(?:key|keystore).*\.(?:json|txt|pem|key|yaml|yml))$/i.test(segment))) return null
  return normalized
}

function parseJson (text) {
  try { return JSON.parse(text) } catch (error) { return null }
}

function firstMatch (text, patterns) {
  for (const pattern of patterns) {
    const match = String(text || '').match(pattern)
    if (match && match[1]) return bounded(match[1], 128)
  }
  return null
}

function inspectTronBoxProject (files = {}) {
  const entries = Object.entries(files || {})
    .map(([path, content]) => ({ path: projectPath(path), content: String(content == null ? '' : content).slice(0, MAX_FILE_CHARS) }))
    .filter((entry) => entry.path)
    .slice(0, MAX_FILES)
  const byPath = new Map(entries.map((entry) => [entry.path, entry.content]))
  const configPath = entries.find((entry) => /(?:^|\/)tronbox-config\.js$/i.test(entry.path))?.path || null
  const packagePath = entries.find((entry) => /(?:^|\/)package\.json$/i.test(entry.path))?.path || null
  const config = configPath ? byPath.get(configPath) : ''
  const packageJson = packagePath ? parseJson(byPath.get(packagePath)) : null
  const dependencies = {
    ...(packageJson && packageJson.dependencies ? packageJson.dependencies : {}),
    ...(packageJson && packageJson.devDependencies ? packageJson.devDependencies : {})
  }
  const tronboxVersion = dependencies.tronbox || dependencies['@tronprotocol/tron-box'] || null
  const solcVersion = firstMatch(config, [
    /solc\s*:\s*['"]([^'"]+)['"]/i,
    /compiler\s*:\s*['"]([^'"]+)['"]/i,
    /version\s*:\s*['"](v?\d+\.\d+\.\d+(?:\+[^'"]+)?)['"]/i
  ]) || (packageJson && packageJson.dependencies && packageJson.dependencies.solc) || null
  const networks = Array.from(new Set([
    ...Array.from(String(config || '').matchAll(/(?:^|[,{]\s*)([A-Za-z][A-Za-z0-9_-]*)\s*:\s*\{(?=[^{}]{0,800}(?:fullNode|network_id|networkId|privateKey))/g), (match) => match[1]),
    ...Array.from(String(config || '').matchAll(/network_id\s*:\s*['"]?([^,'"\s}]+)/g), (match) => match[1])
  ])).filter((name) => !/^(?:networks|compilers|compiler|solc)$/i.test(name)).slice(0, 32)
  const contractFiles = entries.filter((entry) => /(?:^|\/)contracts\/.*\.sol$/i.test(entry.path)).map((entry) => entry.path)
  const migrationFiles = entries.filter((entry) => /(?:^|\/)migrations\/.*\.(?:js|ts)$/i.test(entry.path)).map((entry) => entry.path)
  const testFiles = entries.filter((entry) => /(?:^|\/)(?:test|tests)\/.*\.(?:js|ts|sol)$/i.test(entry.path)).map((entry) => entry.path)
  const remappings = Array.from(String(config || '').matchAll(/['"]([^'"\s:=?#]+\/=[^'"\s?#]+)['"]/g), (match) => bounded(match[1], 256)).slice(0, 64)
  const warnings = []
  if (!configPath) warnings.push('tronbox-config.js was not found; network/compiler settings cannot be verified.')
  if (!packagePath) warnings.push('package.json was not found; dependency versions cannot be verified.')
  if (!contractFiles.length) warnings.push('No Solidity contract under contracts/ was found.')
  if (!migrationFiles.length) warnings.push('No migration under migrations/ was found.')
  if (entries.length >= MAX_FILES) warnings.push(`Only the first ${MAX_FILES} files were inspected.`)
  if (Object.keys(files || {}).length !== entries.length) warnings.push('Some paths were rejected or clipped; no files were modified.')

  return {
    schemaVersion: 1,
    readOnly: true,
    project: {
      configPath,
      packagePath,
      tronboxVersion: bounded(tronboxVersion, 128) || null,
      solcVersion: bounded(solcVersion, 128) || null,
      networks,
      remappings,
      contractFiles,
      migrationFiles,
      testFiles,
      fileCount: entries.length
    },
    compatibility: {
      boundary: 'workspace-files-only',
      tvmRuntimeVerified: false,
      nodeVerified: false,
      note: 'This report parses project files without executing JavaScript, shell commands, migrations, or network writes.'
    },
    warnings
  }
}

export { MAX_FILES, MAX_FILE_CHARS, inspectTronBoxProject }
