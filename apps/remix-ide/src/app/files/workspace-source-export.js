/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import { createWorkspaceBundle, MAX_WORKSPACE_BUNDLE_FILES, MAX_WORKSPACE_BUNDLE_FILE_CHARS, MAX_WORKSPACE_BUNDLE_TOTAL_CHARS, isWorkspaceBundlePathAllowed } from '../../../../../libs/remix-code-reader/src/services/tron-workspace-bundle.js'
import { hasCredentialLiteral, hasAmbiguousCredentialExpression } from '../../../../../libs/remix-code-reader/src/services/credential-content.js'
import { fileReviewWarning } from '../../../../../libs/remix-code-reader/src/services/fileReviewCopy.js'
import { uiError } from '../../../../../libs/remix-ui/i18n/messages.js'

// Cold, explicit export path only; startup and workspace imports do not load it.
export async function exportWorkspaceSource () {
  // A read-only export is useful in Review. A concurrent raw Git rewrite
  // is different: it would produce a mixed-revision package.
  if (this._workspaceRewriteLock) throw new Error('Wait for the Git workspace update before exporting.')
  const workspaceName = this._workspaceBundleName()
  if (!workspaceName) throw new Error('No browser workspace is active.')
  const sourceContext = this._captureWorkspaceMutationContext('/')
  if (!sourceContext) throw new Error('The workspace version could not be captured for export.')
  const collected = await this._collectWorkspaceBundleFiles('/', undefined, 0, true)
  const safetyWarnings = []
  let totalChars = 0
  const currentContext = this._captureWorkspaceMutationContext('/')
  if (!currentContext || currentContext.workspace !== sourceContext.workspace || currentContext.generation !== sourceContext.generation) throw new Error('The workspace changed during export; no mixed-workspace bundle was created.')
  // Copy current editor buffers too, without saving into the reviewed
  // source. Re-run the normal bundle content/credential checks below.
  for (const path of Object.keys(collected.files)) {
    if (this.openedFiles[path]) {
      const content = this.editor.get?.(path)
      if (typeof content === 'string') collected.files[path] = content
    }
    // Check the final editor bytes, not just saved content. Oversize files
    // are omitted explicitly; the shared import/format validator stays strict.
    if (collected.files[path].length > MAX_WORKSPACE_BUNDLE_FILE_CHARS) {
      delete collected.files[path]
      collected.skipped.push({ path, reason: `File exceeds the ${MAX_WORKSPACE_BUNDLE_FILE_CHARS}-character limit.` })
      continue
    }
    // Exclude a detected credential file with visible, path-only feedback;
    // retain the other sources instead of aborting the entire backup. Run
    // after reading editor buffers so unsaved credentials cannot slip in.
    if (hasCredentialLiteral(collected.files[path], { sourcePath: path, includeBareHex: false })) {
      delete collected.files[path]
      collected.skipped.push({ path, reason: 'credential-shaped content' })
      continue
    }
    if (totalChars + collected.files[path].length > MAX_WORKSPACE_BUNDLE_TOTAL_CHARS) {
      delete collected.files[path]
      collected.skipped.push({ path, reason: `File would exceed the ${MAX_WORKSPACE_BUNDLE_TOTAL_CHARS}-character workspace total limit.` })
      continue
    }
    totalChars += collected.files[path].length
    if (hasCredentialLiteral(collected.files[path], { sourcePath: path })) {
      safetyWarnings.push({ path, reason: 'Unprefixed 32-byte value: check that it is not a private key before sharing.' })
    }
    if (Object.hasOwn(collected.files, path) && hasAmbiguousCredentialExpression(collected.files[path], { sourcePath: path })) safetyWarnings.push(fileReviewWarning(path))
  }
  const currentFile = this.currentFile()
  const bundle = createWorkspaceBundle({
    workspaceName,
    files: collected.files,
    metadata: { currentFile }
  })
  return {
    ...bundle,
    warnings: collected.skipped,
    safetyWarnings,
    summary: { ...bundle.manifest, skippedCount: collected.skipped.length }
  }
}

export async function collectWorkspaceSource (dir = '/', result = { files: {}, paths: [], skipped: [] }, depth = 0, withContent = true) {
  if (depth > 12) throw uiError('Workspace backup exceeds the maximum directory depth (12). No backup was created.')
  let entries = {}
  try { entries = await this._readdir(dir) || {} } catch (error) {
    result.skipped.push({ path: String(dir || '/'), reason: 'directory could not be read' })
    return result
  }
  for (const key of Object.keys(entries).sort()) {
    const entry = entries[key]
    const relative = String(key || '').replace(/^\/+/, '')
    if (!relative) continue
    if (/^\.tronide\/project-bundle(?:\/|$)/i.test(relative)) {
      // IDE-managed recovery data is not a source omission.
      continue
    }
    if (entry && entry.isDirectory) {
      if (!isWorkspaceBundlePathAllowed(relative + '/placeholder')) {
        result.skipped.push({ path: relative + '/', reason: 'generated directory' })
        continue
      }
      await this._collectWorkspaceBundleFiles(key, result, depth + 1, withContent)
      continue
    }
    if (!isWorkspaceBundlePathAllowed(relative)) {
      result.skipped.push({ path: relative, reason: 'sensitive or generated path' })
      continue
    }
    if (result.paths.length >= MAX_WORKSPACE_BUNDLE_FILES) throw uiError(`Workspace backup exceeds the ${MAX_WORKSPACE_BUNDLE_FILES}-file limit. No backup was created.`)
    result.paths.push(relative)
    if (!withContent) continue
    try {
      const content = await this._readFile(key)
      if (typeof content !== 'string' || (content.startsWith('data:') && content.includes(';base64,'))) {
        result.skipped.push({ path: relative, reason: 'binary or non-text content' })
        continue
      }
      result.files[relative] = content
    } catch (error) {
      result.skipped.push({ path: relative, reason: 'file could not be read' })
    }
  }
  return result
}
