/*
 * Copyright 2026 [TronIDE]
 * Licensed under the Apache License, Version 2.0.
 */

import './tron-workspace-bundle-locales.cjs'
import sha256 from 'crypto-js/sha256.js'
import Hex from 'crypto-js/enc-hex.js'
import { hasCredentialLiteral } from './credential-content.js'
import { isCredentialPath } from './credential-path.js'
import { isSafeWorkspaceRelativePath } from './workspace-bundle-path.js'
export { isSafeWorkspaceRelativePath, MAX_WORKSPACE_BUNDLE_PATH_CHARS } from './workspace-bundle-path.js'

// A workspace hand-off is deliberately a text-only, data-only format. It is
// not a project runner, package installer, git archive, or wallet backup.
export const TRON_WORKSPACE_BUNDLE_SCHEMA_VERSION = 1
export const TRON_WORKSPACE_BUNDLE_KIND = 'tronide-workspace-bundle'
export const MAX_WORKSPACE_BUNDLE_FILES = 256
export const MAX_WORKSPACE_BUNDLE_FILE_CHARS = 400000
export const MAX_WORKSPACE_BUNDLE_TOTAL_CHARS = 12000000

// This is display/identity metadata, not a filesystem path. Never replace or
// truncate valid names: encrypted backup IDs are derived from this value.
// eslint-disable-next-line no-control-regex -- Reject control characters in portable workspace metadata.
const SAFE_WORKSPACE_NAME = /^[^\u0000-\u001f\u007f-\u009f]{1,1024}$/u
const SHA256 = /^[0-9a-f]{64}$/

// These names are excluded even when their contents happen to look harmless.
// The bundle is intended for source hand-off, not credential or machine-state
// transport. A caller gets an actionable error rather than a silent omission.
const SENSITIVE_DIR = /(?:^|\/)(?:\.git|node_modules|\.deps|artifacts|cache|dist|build|coverage)(?:\/|$)/i

const asText = (value, max = 1000) => String(value == null ? '' : value)
  // eslint-disable-next-line no-control-regex -- Replace non-whitespace C0 controls and DEL while preserving tabs and line breaks.
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
  .slice(0, max)

const normalizePath = (value) => {
  return isSafeWorkspaceRelativePath(value) ? value : null
}

export const isWorkspaceBundlePathAllowed = (value) => {
  const path = normalizePath(value)
  return Boolean(path && !SENSITIVE_DIR.test(path) && !isCredentialPath(path))
}

const normalizeWorkspaceName = (value) => {
  const name = value == null ? 'workspace' : String(value)
  if (!SAFE_WORKSPACE_NAME.test(name) || !name.trim()) throw new Error('Workspace name is invalid for a portable backup.')
  return name
}

const digest = (value) => sha256(String(value == null ? '' : value)).toString(Hex)

const canonicalFileEntries = (files) => Object.entries(files || {})
  .map(([path, content]) => ({ path: normalizePath(path), content: String(content == null ? '' : content) }))
  .filter((entry) => entry.path)
  .sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)

const safeMetadata = (metadata = {}) => {
  const output = {}
  if (metadata.sourceRevision && /^[0-9a-f]{7,64}$/i.test(String(metadata.sourceRevision))) output.sourceRevision = String(metadata.sourceRevision).toLowerCase()
  if (metadata.currentFile) {
    const currentFile = normalizePath(metadata.currentFile)
    if (currentFile) output.currentFile = currentFile
  }
  if (metadata.compiler && typeof metadata.compiler === 'object') {
    const compiler = {}
    if (/^\d+\.\d+\.\d+(?:\+[0-9a-z.-]+)?$/i.test(String(metadata.compiler.version || ''))) compiler.version = String(metadata.compiler.version)
    if (metadata.compiler.language === 'Solidity') compiler.language = 'Solidity'
    if (typeof metadata.compiler.optimize === 'boolean') compiler.optimize = metadata.compiler.optimize
    if (Number.isSafeInteger(metadata.compiler.runs) && metadata.compiler.runs >= 0 && metadata.compiler.runs <= 10000000) compiler.runs = metadata.compiler.runs
    if (Object.keys(compiler).length) output.compiler = compiler
  }
  if (metadata.network && typeof metadata.network === 'object') {
    const network = {}
    if (['mainnet', 'nile', 'shasta', 'unknown'].includes(metadata.network.id)) network.id = metadata.network.id
    if (metadata.network.endpoint && /^https:\/\//i.test(String(metadata.network.endpoint))) {
      try {
        const url = new URL(String(metadata.network.endpoint))
        if (!url.username && !url.password && !url.search && !url.hash) network.endpoint = `${url.origin}${url.pathname.replace(/\/$/, '')}`
      } catch (error) {}
    }
    if (Object.keys(network).length) output.network = network
  }
  return output
}

const validateFiles = (files, { throwOnError = false, checkSensitive = true } = {}) => {
  const errors = []
  const warnings = []
  if (!files || typeof files !== 'object' || Array.isArray(files)) errors.push('files must be an object keyed by workspace-relative path.')
  const entries = files && typeof files === 'object' && !Array.isArray(files) ? Object.entries(files) : []
  if (entries.length > MAX_WORKSPACE_BUNDLE_FILES) errors.push(`Bundle contains ${entries.length} files; maximum is ${MAX_WORKSPACE_BUNDLE_FILES}.`)
  let totalChars = 0
  const normalized = {}
  for (const [rawPath, rawContent] of entries.slice(0, MAX_WORKSPACE_BUNDLE_FILES)) {
    const path = normalizePath(rawPath)
    if (!path) { errors.push(`Invalid workspace path: ${String(rawPath).slice(0, 120)}.`); continue }
    if (checkSensitive && (SENSITIVE_DIR.test(path) || isCredentialPath(path))) { errors.push(`Sensitive or generated path is not allowed in a workspace bundle: ${path}.`); continue }
    if (typeof rawContent !== 'string') { errors.push(`File ${path} is not text.`); continue }
    if (rawContent.length > MAX_WORKSPACE_BUNDLE_FILE_CHARS) { errors.push(`File ${path} exceeds the ${MAX_WORKSPACE_BUNDLE_FILE_CHARS}-character limit.`); continue }
    if (checkSensitive && hasCredentialLiteral(rawContent, { sourcePath: path, includeBareHex: false })) { errors.push(`Credential-shaped content was found in ${path}; remove it before exporting or importing.`); continue }
    if (Object.prototype.hasOwnProperty.call(normalized, path)) { errors.push(`Duplicate normalized path: ${path}.`); continue }
    normalized[path] = rawContent
    totalChars += rawContent.length
  }
  if (totalChars > MAX_WORKSPACE_BUNDLE_TOTAL_CHARS) errors.push(`Bundle exceeds the ${MAX_WORKSPACE_BUNDLE_TOTAL_CHARS}-character total limit.`)
  if (!Object.keys(normalized).length && !errors.length) warnings.push('The bundle contains no files.')
  if (throwOnError && errors.length) throw new Error(errors.join(' '))
  return { errors, warnings, files: normalized, totalChars }
}

export const createWorkspaceBundle = ({ workspaceName, files, metadata = {}, createdAt = new Date().toISOString() } = {}) => {
  const checked = validateFiles(files, { throwOnError: true })
  const entries = canonicalFileEntries(checked.files)
  const fileManifest = entries.map(({ path, content }) => ({ path, chars: content.length, sha256: digest(content) }))
  const contentHash = digest(entries.map(({ path, content }) => `${path}\u0000${content}`).join('\u0001'))
  const manifest = {
    kind: TRON_WORKSPACE_BUNDLE_KIND,
    schemaVersion: TRON_WORKSPACE_BUNDLE_SCHEMA_VERSION,
    generatedBy: 'TronIDE 2.4.0',
    createdAt: asText(createdAt, 64),
    workspaceName: normalizeWorkspaceName(workspaceName),
    fileCount: entries.length,
    totalChars: checked.totalChars,
    contentHash,
    hashOrder: 'path-utf16',
    files: fileManifest,
    metadata: safeMetadata(metadata)
  }
  return Object.freeze({ manifest: Object.freeze(manifest), files: Object.freeze(Object.fromEntries(entries.map(({ path, content }) => [path, content]))) })
}

export const validateWorkspaceBundle = (bundle, { excludeSensitive = false } = {}) => {
  const errors = []
  const warnings = []
  if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle)) errors.push('Bundle must be a JSON object.')
  const manifest = bundle && bundle.manifest
  if (!manifest || typeof manifest !== 'object') errors.push('Bundle manifest is missing.')
  if (manifest?.kind !== TRON_WORKSPACE_BUNDLE_KIND) errors.push('Unsupported workspace bundle kind.')
  if (manifest?.schemaVersion !== TRON_WORKSPACE_BUNDLE_SCHEMA_VERSION) errors.push('Unsupported workspace bundle schema version.')
  if (manifest?.hashOrder !== undefined && manifest.hashOrder !== 'path-utf16') errors.push('Unsupported workspace bundle hash order.')
  if (manifest && (typeof manifest.workspaceName !== 'string' || !SAFE_WORKSPACE_NAME.test(manifest.workspaceName) || !manifest.workspaceName.trim())) errors.push('Manifest workspaceName is invalid.')
  if (manifest && (!SHA256.test(String(manifest.contentHash || '')) || !Number.isSafeInteger(manifest.fileCount) || manifest.fileCount < 0 || manifest.fileCount > MAX_WORKSPACE_BUNDLE_FILES)) errors.push('Manifest file count or content hash is invalid.')
  const checked = validateFiles(bundle?.files, { checkSensitive: !excludeSensitive })
  errors.push(...checked.errors)
  warnings.push(...checked.warnings)
  const entries = canonicalFileEntries(checked.files)
  // Legacy v1 bundles used localeCompare but already recorded the exact hash
  // order in manifest.files. Use that declared order only for legacy reading;
  // the path/count/per-file hashes below must still all match. New exports
  // use UTF-16 code-unit ordering, independent of the browser locale.
  const hashEntries = manifest?.hashOrder === undefined && Array.isArray(manifest?.files)
    ? manifest.files.map(item => ({ path: item?.path, content: checked.files[item?.path] }))
    : entries
  const actualHash = digest(hashEntries.map(({ path, content }) => `${path}\u0000${content}`).join('\u0001'))
  if (manifest && actualHash !== manifest.contentHash) errors.push('Bundle content hash does not match its files.')
  if (manifest && manifest.fileCount !== entries.length) errors.push('Manifest fileCount does not match its files.')
  if (Array.isArray(manifest?.files)) {
    if (manifest.files.length !== entries.length) errors.push('Manifest file list length does not match its files.')
    if (new Set(manifest.files.map((item) => item?.path)).size !== manifest.files.length) errors.push('Manifest file list contains duplicate paths.')
    const declared = new Map(manifest.files.map((item) => [item?.path, item]))
    for (const entry of entries) {
      const item = declared.get(entry.path)
      if (!item || item.chars !== entry.content.length || item.sha256 !== digest(entry.content)) errors.push(`File manifest integrity check failed for ${entry.path}.`)
    }
    if (declared.size !== entries.length) errors.push('Manifest file list does not match its files.')
  } else errors.push('Manifest file list is missing.')
  // Validate the original bytes and every manifest entry BEFORE applying a
  // newer import policy. Omission must never hide tampering or malformed paths.
  const importFiles = { ...checked.files }
  if (excludeSensitive && !errors.length) {
    for (const [path, content] of Object.entries(importFiles)) {
      const reason = SENSITIVE_DIR.test(path) || isCredentialPath(path)
        ? 'sensitive or generated path'
        : hasCredentialLiteral(content, { sourcePath: path, includeBareHex: false }) ? 'credential-shaped content' : null
      if (reason) {
        delete importFiles[path]
        warnings.push(`Excluded ${path}: ${reason}.`)
      }
    }
  }
  return {
    ok: errors.length === 0,
    errors: errors.slice(0, 64),
    warnings: warnings.slice(0, MAX_WORKSPACE_BUNDLE_FILES),
    manifest: manifest || null,
    files: importFiles,
    summary: { fileCount: Object.keys(importFiles).length, totalChars: Object.values(importFiles).reduce((sum, value) => sum + value.length, 0), contentHash: actualHash }
  }
}

const normalizeExistingPaths = (existingFiles) => {
  if (Array.isArray(existingFiles)) return new Set(existingFiles.map(normalizePath).filter(Boolean))
  return new Set(Object.keys(existingFiles || {}).map(normalizePath).filter(Boolean))
}

export const previewWorkspaceBundleImport = (existingFiles, bundle, { targetPrefix = '' } = {}) => {
  const validation = validateWorkspaceBundle(bundle, { excludeSensitive: true })
  if (!validation.ok) return { ok: false, errors: validation.errors, warnings: validation.warnings, conflicts: [], additions: [], replacements: [], files: [] }
  const prefix = String(targetPrefix || '').trim().replace(/^\/+|\/+$/g, '')
  if (prefix && !normalizePath(prefix + '/placeholder')) return { ok: false, errors: ['targetPrefix is not a safe workspace-relative directory.'], warnings: [], conflicts: [], additions: [], replacements: [], files: [] }
  const existing = normalizeExistingPaths(existingFiles)
  const files = Object.keys(validation.files).sort().map((sourcePath) => {
    const targetPath = prefix ? `${prefix}/${sourcePath}` : sourcePath
    return { sourcePath, targetPath, chars: validation.files[sourcePath].length, conflict: existing.has(targetPath) }
  })
  return {
    ok: true,
    errors: [],
    warnings: validation.warnings,
    manifest: validation.manifest,
    files,
    additions: files.filter((item) => !item.conflict).map((item) => item.targetPath),
    replacements: files.filter((item) => item.conflict).map((item) => item.targetPath),
    conflicts: files.filter((item) => item.conflict).map((item) => item.targetPath),
    summary: { fileCount: files.length, additions: files.filter((item) => !item.conflict).length, replacements: files.filter((item) => item.conflict).length }
  }
}

export const selectWorkspaceBundleFiles = (bundle, existingFiles, { targetPrefix = '', conflict = 'fail' } = {}) => {
  const preview = previewWorkspaceBundleImport(existingFiles, bundle, { targetPrefix })
  if (!preview.ok) return preview
  if (!['fail', 'replace', 'skip'].includes(conflict)) return { ...preview, ok: false, errors: ['conflict must be fail, replace, or skip.'] }
  if (conflict === 'fail' && preview.conflicts.length) return { ...preview, ok: false, errors: [`Import has ${preview.conflicts.length} conflicting file(s); choose replace or skip explicitly.`] }
  const selected = preview.files.filter((item) => conflict !== 'skip' || !item.conflict)
    .map((item) => ({ ...item, content: bundle.files[item.sourcePath] }))
  return { ...preview, ok: true, selected, skipped: preview.files.filter((item) => conflict === 'skip' && item.conflict).map((item) => item.targetPath) }
}
