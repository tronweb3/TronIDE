/*
 * Copyright 2026 [TronIDE]
 * Licensed under the Apache License, Version 2.0.
 */

'use strict'

import { uiError } from '../../../../../libs/remix-ui/i18n/messages.js'

let servicePromise
const loadService = () => {
  servicePromise ||= import(/* webpackChunkName: "tron-project-bundle-layer-storage" */ '../../../../../libs/remix-code-reader/src/services/tron-project-bundle.js')
    .catch(error => { servicePromise = null; throw error })
  return servicePromise
}

const rootFor = (bundleHash) => {
  const hash = String(bundleHash || '').trim().toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error('Project layer id must be a 64-character bundle hash.')
  return `.tronide/project-bundle/${hash}`
}

export async function readFiles (manager, bundleHash) {
  const root = rootFor(bundleHash)
  if (!await manager._exists(root)) return null
  const files = {}
  const walk = async (directory, depth = 0) => {
    if (depth > 6 || Object.keys(files).length > 270) throw new Error('Project bundle layer is too large or deeply nested.')
    const entries = await manager._readdir(directory) || {}
    for (const key of Object.keys(entries).sort()) {
      const entry = entries[key]
      const path = String(entry?.path || key).replace(/^\/+|\/+$/g, '')
      if (!path || (path !== root && !path.startsWith(root + '/'))) throw new Error('Project bundle layer escaped its managed directory.')
      if (entry?.isDirectory) await walk(path, depth + 1)
      else files[path] = String(await manager._readFile(path))
    }
  }
  await walk(root)
  return files
}

export async function list (manager) {
  const { restoreTronProjectBundleLayerFiles } = await loadService()
  const root = '.tronide/project-bundle'
  if (!await manager._exists(root)) return []
  const entries = await manager._readdir(root) || {}
  const result = []
  for (const key of Object.keys(entries).sort()) {
    const entry = entries[key]
    const raw = String(entry?.path || key).replace(/^\/+|\/+$/g, '')
    const id = raw.split('/').pop()
    if (!entry?.isDirectory || !/^[a-f0-9]{64}$/i.test(id)) continue
    try {
      const files = await readFiles(manager, id)
      const checked = restoreTronProjectBundleLayerFiles(files || {})
      result.push({ id: id.toLowerCase(), bundleHash: id.toLowerCase(), ok: checked.ok, complete: checked.complete, errors: checked.errors, missing: checked.missing, sourceContentHash: checked.manifest?.sourceContentHash || null, fileCount: Object.keys(files || {}).length })
    } catch (error) { result.push({ id: id.toLowerCase(), bundleHash: id.toLowerCase(), ok: false, complete: false, errors: [error.message || String(error)], missing: [], sourceContentHash: null, fileCount: 0 }) }
  }
  return result
}

export async function read (manager, input = {}) {
  const bundleHash = typeof input === 'string' ? input : (input?.id || input?.bundleHash)
  const root = rootFor(bundleHash)
  const before = manager._captureWorkspaceMutationContext('/')
  const files = await readFiles(manager, bundleHash)
  const after = manager._captureWorkspaceMutationContext('/')
  if (before && after && (before.workspace !== after.workspace || before.generation !== after.generation)) throw new Error('The workspace changed while reading the persisted project layer.')
  if (!files) return { ok: false, code: 'LAYER_NOT_FOUND', errors: [`Persisted project layer ${root} was not found.`], bundleHash: String(bundleHash).toLowerCase() }
  const { restoreTronProjectBundleLayerFiles } = await loadService()
  const checked = restoreTronProjectBundleLayerFiles(files)
  return { ...checked, id: String(bundleHash).toLowerCase(), bundleHash: String(bundleHash).toLowerCase(), workspace: after?.workspace || before?.workspace || null, files }
}

export async function rollback (manager, { items, states, mutationContext, token, journalEntry, createdDirs = [], written = [], error } = {}) {
  const rollbackErrors = []
  const rolledBack = []
  const contentByPath = new Map(items.map(item => [item.path, item.content]))
  for (const path of written.slice().reverse()) {
    try {
      manager.assertWorkspaceMutationToken(token)
      const before = states.get(path)
      const expected = { exists: true, saved: contentByPath.get(path), buffer: before.buffer === null ? null : contentByPath.get(path) }
      if (before.exists) await manager._applyWorkspaceBundleFile(path, before.saved, expected, mutationContext, before.buffer)
      else {
        if (JSON.stringify(manager._workspaceBundleFileState(path)) !== JSON.stringify(expected)) throw new Error('A later edit was preserved during rollback.')
        if (await manager.fileProviderOf(path).remove(path, mutationContext) === false) throw new Error('Rollback removal was not persisted.')
      }
      rolledBack.push(path)
    } catch (rollbackError) { rollbackErrors.push(path) }
  }
  for (const dir of createdDirs.slice().reverse()) {
    try {
      manager.assertWorkspaceMutationToken(token)
      const provider = manager.fileProviderOf(dir)
      const fs = window.remixFileSystem
      const diskPath = provider.removePrefix(dir)
      if (!fs.existsSync(diskPath)) continue
      if (!fs.statSync(diskPath).isDirectory() || fs.readdirSync(diskPath).length) throw new Error('Preserved a nonempty directory during rollback.')
      if (await provider.remove(dir, mutationContext) === false) throw new Error('Directory rollback was not persisted.')
    } catch (rollbackError) { rollbackErrors.push(dir) }
  }
  let storageFull = error?.code === 'WORKSPACE_JOURNAL_QUOTA'
  try { if (journalEntry) manager._getWorkspaceOperationJournal()?.record(journalEntry.id, 'rollback', { count: rolledBack.length, error: error?.message || String(error) }) } catch (journalError) { storageFull ||= journalError?.code === 'WORKSPACE_JOURNAL_QUOTA' }
  return Object.defineProperty({ ok: false, code: rollbackErrors.length ? 'IMPORT_PARTIAL' : 'IMPORT_ROLLED_BACK', storageFull, written: written.filter(path => !rolledBack.includes(path)), affected: written, rolledBack, rollbackErrors, error: error?.message || String(error), states, createdDirs }, 'cause', { value: error })
}

export { rootFor }

export async function applyItems (manager, items, { mutationContext, token, journalEntry, expectedStates } = {}) {
  const provider = manager._deps?.workspaceExplorer
  if (!provider) throw new Error('The browser workspace provider is not ready.')
  const createdDirs = []
  const written = []
  const states = expectedStates || new Map()
  // Directory creation is staged before the first file.  Every accepted
  // mutation still goes through the provider CAS writer, so a workspace
  // switch, Review-mode transition, or Git rewrite invalidates the lease.
  try {
    for (const item of items) {
      if (!states.has(item.path)) states.set(item.path, manager._workspaceBundleFileState(item.path))
    }
    for (const item of items) {
      if (JSON.stringify(manager._workspaceBundleFileState(item.path)) !== JSON.stringify(states.get(item.path))) throw uiError('Import target changed after preview: {path}. Preview the bundle again.', { path: item.path })
    }
    const dirs = new Set()
    for (const item of items) {
      const parts = item.path.split('/')
      parts.pop()
      for (let i = 1; i <= parts.length; i++) dirs.add(parts.slice(0, i).join('/'))
    }
    for (const dir of [...dirs].sort((a, b) => a.split('/').length - b.split('/').length)) {
      if (!await manager._exists(dir)) {
        manager.assertWorkspaceMutationToken(token)
        createdDirs.push(dir)
        await manager._mkdir(dir, mutationContext)
      }
    }
    if (journalEntry) manager._getWorkspaceOperationJournal()?.record(journalEntry.id, 'staging', { count: createdDirs.length })
    for (const item of items) {
      manager.assertWorkspaceMutationToken(token)
      if (journalEntry) manager._getWorkspaceOperationJournal()?.record(journalEntry.id, 'writing', { path: item.path, count: written.length + 1 })
      try {
        await manager._applyWorkspaceBundleFile(item.path, item.content, states.get(item.path), mutationContext, item.content)
      } catch (error) {
        if (error.fileWritten) written.push(item.path)
        throw error
      }
      written.push(item.path)
    }
    return { ok: true, written, createdDirs, states }
  } catch (error) {
    return manager._rollbackProjectBundleItems({ items, states, mutationContext, token, journalEntry, createdDirs, written, error })
  }
}

export async function exportBundle (manager, options, service) {
  const { createTronProjectBundle } = service
  const source = await manager._exportWorkspaceBundleSource()
  const sourceContext = manager._captureWorkspaceMutationContext('/')
  const artifacts = options.includeArtifacts === true ? await manager._collectProjectArtifacts() : { files: {}, skipped: [] }
  const collectedMetadata = options.collectMetadata === false ? { dependencies: [], remappings: [], skipped: [] } : await manager._collectProjectMetadata()
  const exportContext = manager._captureWorkspaceMutationContext('/')
  if (!exportContext || !sourceContext || exportContext.workspace !== sourceContext.workspace || exportContext.generation !== sourceContext.generation) throw new Error('The workspace changed while collecting project hand-off layers; no mixed-revision bundle was created.')
  const compiler = options.compiler || source.manifest.metadata?.compiler
  const missing = [...(Array.isArray(options.missing) ? options.missing : [])]
  if (options.includeArtifacts !== true) missing.push('compiled artifacts (opt-in)')
  else if (!Object.keys(artifacts.files).length) missing.push('No compiled artifacts are available.')
  if (artifacts.skipped.length) missing.push('Some compiled artifacts could not be included; inspect export warnings.')
  if (source.warnings?.length) missing.push('some source files were skipped; inspect export warnings')
  if (collectedMetadata.skipped?.length) missing.push('some dependency/remapping metadata was skipped; inspect export warnings')
  const bundle = createTronProjectBundle({
    workspace: source,
    compiler,
    dependencies: options.dependencies === undefined ? collectedMetadata.dependencies : options.dependencies,
    remappings: options.remappings === undefined ? collectedMetadata.remappings : options.remappings,
    artifacts: artifacts.files,
    recorder: options.recorder,
    vmSnapshot: options.vmSnapshot,
    delivery: options.delivery,
    verification: options.verification,
    missing,
    reproduction: options.reproduction
  })
  return { ...bundle, safetyWarnings: [...(source.safetyWarnings || []), ...(artifacts.safetyWarnings || [])], warnings: [...(source.warnings || []), ...(artifacts.skipped || []), ...(collectedMetadata.skipped || [])], summary: { ...bundle.manifest, skippedCount: (source.warnings || []).length + (artifacts.skipped || []).length + (collectedMetadata.skipped || []).length } }
}

export async function previewBundle (manager, bundle, options, service) {
  const { previewTronProjectBundle, createTronProjectBundleLayerFiles, prepareTronProjectBundleImport } = service
  const original = manager._normalizeWorkspaceBundleInput(bundle, { project: true })
  const prepared = prepareTronProjectBundleImport(original)
  if (!prepared.ok) return prepared
  const parsed = prepared.bundle
  const projectPreview = previewTronProjectBundle(parsed)
  projectPreview.warnings = [...new Set([...projectPreview.warnings, ...prepared.warnings])]
  if (!projectPreview.ok) return projectPreview
  const sourcePreview = await manager.previewWorkspaceBundle(parsed.source, options)
  if (!sourcePreview.ok) return { ...projectPreview, source: sourcePreview, ok: false, errors: sourcePreview.errors || ['The source workspace preview is unavailable.'] }
  // Capture all available layer baselines at preview time. The later
  // confirmation may select a subset, but it may never expand beyond the
  // reviewed paths or overwrite a file changed in the meantime.
  const previewLayers = createTronProjectBundleLayerFiles(parsed, { restoreLayers: options.restoreLayers === undefined ? 'all' : options.restoreLayers })
  const layerStates = new Map()
  for (const path of previewLayers.paths) layerStates.set(path, manager._workspaceBundleFileState(path))
  if (typeof globalThis.crypto?.randomUUID !== 'function') throw new Error('Secure project import preview IDs are unavailable in manager browser.')
  const previewId = globalThis.crypto.randomUUID()
  manager._projectBundlePreviews = manager._projectBundlePreviews || new Map()
  while (manager._projectBundlePreviews.size >= 8) manager._projectBundlePreviews.delete(manager._projectBundlePreviews.keys().next().value)
  manager._projectBundlePreviews.set(previewId, {
    contentHash: original.manifest.bundleHash,
    sourcePreviewId: sourcePreview.previewId,
    layerPaths: previewLayers.paths,
    layerStates,
    layerSelection: previewLayers.selection,
    context: manager._getReviewModeState(),
    caller: manager.currentRequest?.from || null,
    expiresAt: Date.now() + 120000
  })
  return { ...projectPreview, source: sourcePreview, previewId, expiresInSeconds: 120, destinations: ['new-workspace', 'active'], layers: { available: previewLayers.paths, selection: previewLayers.selection, manifest: previewLayers.manifest || null } }
}
