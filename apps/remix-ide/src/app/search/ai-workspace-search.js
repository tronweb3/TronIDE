/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import { isPrivateAIFile } from '../../../../../libs/remix-code-reader/src/services/aiFilePrivacy.js'
const { collectSearchableFiles, DEFAULT_LIMITS: SEARCH_LIMITS, DEFAULT_EXCLUDE_PATTERN: SEARCH_EXCLUDE } = require('./workspace-search')
const { runWorkspaceSearch } = require('./workspace-search-runner')

export async function aiSearchWorkspace (fileManager, options) {
  const { files, skippedFiles, warnings, truncated } = await collectSearchableFiles(fileManager, SEARCH_LIMITS, options)
  const { searchResult: result } = await runWorkspaceSearch(files.filter(file => !isPrivateAIFile(file.path, file.content)), {
    query: String(options.query || ''),
    includePattern: options.includePattern ? String(options.includePattern) : '*',
    excludePattern: options.excludePattern == null ? SEARCH_EXCLUDE : String(options.excludePattern),
    matchCase: !!options.matchCase,
    matchWholeWord: !!options.matchWholeWord,
    useRegex: !!options.useRegex,
    skippedFiles,
    truncated,
    limits: SEARCH_LIMITS
  })
  if (warnings.length) result.warnings = warnings.concat(result.warnings || [])
  return result
}
