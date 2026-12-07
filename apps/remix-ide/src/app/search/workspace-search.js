'use strict'

const { addSearchWarning } = require('./workspace-search-messages')

const DEFAULT_LIMITS = {
  maxFiles: 200,
  maxFileSize: 300 * 1024,
  maxResults: 1000,
  maxDurationMs: 1500,
  previewRadius: 40
}

// The collector already restricts input to supported text files.
const DEFAULT_INCLUDE_PATTERN = '*'
const DEFAULT_EXCLUDE_PATTERN = '.*/**/*, **/artifacts/**, **/node_modules/**, lib/**, **/build/**'

function searchWorkspaceFiles (files, queryOrOptions, options = {}) {
  const searchOptions = normalizeSearchOptions(queryOrOptions, options)
  const limits = Object.assign({}, DEFAULT_LIMITS, searchOptions.limits || {})
  const startedAt = Date.now()
  const normalizedQuery = typeof searchOptions.query === 'string' ? searchOptions.query : ''
  const results = []
  const groups = []
  const groupByPath = new Map()
  const warnings = []
  const warningDetails = []
  let scannedFiles = 0
  let skippedFiles = searchOptions.skippedFiles || 0
  let truncated = !!searchOptions.truncated

  if (!normalizedQuery) {
    return createResult({ results, groups, scannedFiles, skippedFiles, warnings, warningDetails, truncated, durationMs: 0 })
  }

  const globValidation = validateGlobPatterns(searchOptions.includePattern, searchOptions.excludePattern)
  if (globValidation) {
    return createResult({
      results,
      groups,
      scannedFiles,
      skippedFiles,
      warnings,
      warningDetails,
      truncated,
      durationMs: Date.now() - startedAt,
      error: globValidation
    })
  }

  const matcher = createMatcher(normalizedQuery, searchOptions)
  if (matcher.error) {
    return createResult({
      results,
      groups,
      scannedFiles,
      skippedFiles,
      warnings,
      warningDetails,
      truncated,
      durationMs: Date.now() - startedAt,
      error: matcher.error
    })
  }

  const sortedFiles = (files || []).slice().sort(sortSearchFiles)
  const includePatterns = parseGlobList(searchOptions.includePattern || DEFAULT_INCLUDE_PATTERN)
  const excludePatterns = parseGlobList(searchOptions.excludePattern ?? DEFAULT_EXCLUDE_PATTERN)

  for (const file of sortedFiles) {
    const path = String(file.path || '')
    if (!matchesAnyGlob(path, includePatterns) || matchesAnyGlob(path, excludePatterns, false)) continue

    if (scannedFiles >= limits.maxFiles) {
      truncated = true
      addSearchWarning(warnings, warningDetails, 'files', { count: limits.maxFiles })
      break
    }
    if (Date.now() - startedAt > limits.maxDurationMs) {
      truncated = true
      addSearchWarning(warnings, warningDetails, 'duration', { duration: limits.maxDurationMs })
      break
    }

    const content = typeof file.content === 'string' ? file.content : ''
    if (content.length > limits.maxFileSize) {
      skippedFiles++
      addSearchWarning(warnings, warningDetails, 'size', { path, size: limits.maxFileSize })
      continue
    }

    scannedFiles++
    const lines = content.split(/\r\n|\r|\n/)
    for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
      const line = lines[lineIndex]
      const lineMatches = matcher.find(line)
      let lineResult
      for (const range of lineMatches) {
        if (results.length >= limits.maxResults) {
          truncated = true
          addSearchWarning(warnings, warningDetails, 'matches', { count: limits.maxResults })
          return createResult({ results, groups, scannedFiles, skippedFiles, warnings, warningDetails, truncated, durationMs: Date.now() - startedAt })
        }
        const preview = createPreview(line, range.start, range.end - range.start, limits.previewRadius)
        const match = {
          path,
          line: lineIndex + 1,
          column: range.start + 1,
          preview: preview.text,
          previewMatch: { start: preview.matchStart, length: preview.matchLength },
          ranges: [{ start: range.start, end: range.end }]
        }
        results.push(match)
        if (!lineResult) {
          const start = Math.max(0, lineMatches[0].start - limits.previewRadius)
          const end = Math.min(line.length, lineMatches[lineMatches.length - 1].end + limits.previewRadius)
          const prefix = start > 0 ? '…' : ''
          lineResult = {
            path,
            line: lineIndex + 1,
            column: range.start + 1,
            preview: prefix + line.slice(start, end) + (end < line.length ? '…' : ''),
            previewOffset: prefix.length - start,
            previewMatches: [],
            matchCount: 0
          }
        }
        lineResult.previewMatches.push({ start: range.start + lineResult.previewOffset, length: range.end - range.start })
        lineResult.matchCount++
        addGroupMatch(groups, groupByPath, path, match, lineResult)
      }
    }
  }

  return createResult({ results, groups, scannedFiles, skippedFiles, warnings, warningDetails, truncated, durationMs: Date.now() - startedAt })
}

function createWorkspaceReplacePreview (files, queryOrOptions, replacement, options = {}) {
  const searchOptions = normalizeSearchOptions(queryOrOptions, options)
  const searchResult = searchWorkspaceFiles(files, searchOptions)
  if (searchResult.error || searchResult.truncated || searchResult.skippedFiles) {
    return Object.assign({}, searchResult, { replacement, updates: [], canApply: false })
  }
  const updatesByPath = new Map()

  for (const file of files || []) {
    const path = String(file.path || '')
    if (!searchResult.groups.some((group) => group.path === path)) continue
    const content = typeof file.content === 'string' ? file.content : ''
    const nextContent = replaceContent(content, searchOptions.query, replacement, searchOptions)
    if (nextContent !== content) {
      updatesByPath.set(path, { path, content: nextContent, previousContent: content })
    }
    const lines = content.split(/\r\n|\r|\n/)
    const group = searchResult.groups.find(group => group.path === path)
    for (const hit of group.lines) {
      const before = lines[hit.line - 1]
      const after = replaceContent(before, searchOptions.query, replacement, searchOptions)
      if (before !== after) hit.replacementPreview = { before, after }
    }
  }

  return Object.assign({}, searchResult, {
    replacement,
    updates: Array.from(updatesByPath.values()),
    canApply: updatesByPath.size > 0 && searchResult.totalMatches > 0
  })
}

function runSearchJob ({ files, options, replacement }) {
  const replacePreview = replacement === undefined ? null : createWorkspaceReplacePreview(files, options, replacement)
  // A replace preview already contains the complete search result. Do not run
  // the same potentially expensive expression a second time just for the UI.
  const searchResult = replacePreview || searchWorkspaceFiles(files, options)
  return { searchResult, replacePreview }
}

function normalizeSearchOptions (queryOrOptions, options) {
  if (queryOrOptions && typeof queryOrOptions === 'object' && !Array.isArray(queryOrOptions)) {
    return Object.assign({}, queryOrOptions, {
      limits: Object.assign({}, options || {}, queryOrOptions.limits || {})
    })
  }
  return Object.assign({}, options || {}, {
    query: queryOrOptions,
    limits: options || {}
  })
}

function createResult ({ results, groups, scannedFiles, skippedFiles, warnings, warningDetails, truncated, durationMs, error }) {
  return {
    results,
    groups,
    totalMatches: results.length,
    fileMatches: groups.length,
    scannedFiles,
    skippedFiles,
    warnings,
    warningDetails,
    truncated,
    durationMs,
    error
  }
}

function sortSearchFiles (a, b) {
  const sourceRoot = path => /^(?:localhost\/)?(?:contracts|src)\//.test(normalizePath(path))
  const aContracts = sourceRoot(a.path)
  const bContracts = sourceRoot(b.path)
  if (aContracts !== bContracts) return aContracts ? -1 : 1
  return String(a.path).localeCompare(String(b.path))
}

function createMatcher (query, options) {
  if (options.useRegex) {
    try {
      const flags = options.matchCase ? 'g' : 'gi'
      const regex = new RegExp(query, flags)
      return {
        find: (line) => findRegexMatches(line, regex)
      }
    } catch (error) {
      return { error: { type: 'regex', message: error.message || String(error) } }
    }
  }

  // Lowercasing the whole line can change its UTF-16 length (for example İ),
  // shifting every later match/replace offset. An escaped literal regex keeps
  // indices in the original text; all regex metacharacters are escaped.
  const literal = new RegExp(escapeRegex(query), options.matchCase ? 'gu' : 'giu')
  return {
    find: (line) => findTextMatches(line, literal, options)
  }
}

function findRegexMatches (line, regex) {
  const matches = []
  regex.lastIndex = 0
  let match = regex.exec(line)
  while (match) {
    const text = match[0]
    const start = match.index
    const end = start + text.length
    matches.push({ start, end })
    regex.lastIndex = end > start ? regex.lastIndex : regex.lastIndex + 1
    match = regex.exec(line)
  }
  return matches
}

function findTextMatches (line, literal, options) {
  return findRegexMatches(line, literal).filter(({ start, end }) => !options.matchWholeWord || isWholeWordMatch(line, start, end))
}

function replaceContent (content, query, replacement, options = {}) {
  const normalizedQuery = typeof query === 'string' ? query : ''
  if (!normalizedQuery) return content
  if (options.useRegex) {
    const flags = options.matchCase ? 'g' : 'gi'
    // Search runs on individual lines. Preserve separators but never let a
    // replacement match cross a line boundary that the preview cannot match.
    const regex = new RegExp(normalizedQuery, flags)
    return content.split(/(\r\n|\r|\n)/).map((line, index) => index % 2 ? line : line.replace(regex, (...args) => expandRegexReplacement(replacement, args))).join('')
  }
  const matcher = createMatcher(normalizedQuery, options)
  return content.split(/(\r\n|\r|\n)/).map((line, index) => {
    if (index % 2) return line
    const matches = matcher.find(line)
    let end = 0
    let next = ''
    for (const match of matches) {
      next += line.slice(end, match.start) + replacement
      end = match.end
    }
    return next + line.slice(end)
  }).join('')
}

function expandRegexReplacement (replacement, args) {
  const groups = typeof args[args.length - 1] === 'object' ? args.pop() : undefined
  const input = args.pop()
  const offset = args.pop()
  const [match, ...captures] = args
  return String(replacement).replace(/\$(\$|&|`|'|<[^>]*>|\d{1,2})/g, (token, key) => {
    if (key === '$') return '$'
    if (key === '&') return match
    if (key === '`') return input.slice(0, offset)
    if (key === "'") return input.slice(offset + match.length)
    if (key[0] === '<') return groups ? (groups[key.slice(1, -1)] || '') : token
    const capture = Number(key)
    if (capture > 0 && capture <= captures.length) return captures[capture - 1] || ''
    const firstDigit = Number(key[0])
    if (key.length === 2 && firstDigit > 0 && firstDigit <= captures.length) return (captures[firstDigit - 1] || '') + key[1]
    return token
  })
}

function isWholeWordMatch (line, start, end) {
  // Inspect complete code points on either side, including astral letters and
  // combining marks. UTF-16 indexing must still match the editor's offsets.
  return !/[\p{L}\p{N}\p{M}\p{Pc}\u200c\u200d]$/u.test(line.slice(Math.max(0, start - 2), start)) &&
    !/^[\p{L}\p{N}\p{M}\p{Pc}\u200c\u200d]/u.test(line.slice(end, end + 2))
}

function addGroupMatch (groups, groupByPath, path, match, lineResult) {
  let group = groupByPath.get(path)
  if (!group) {
    group = { path, matchCount: 0, matches: [], lines: [] }
    groupByPath.set(path, group)
    groups.push(group)
  }
  group.matchCount++
  group.matches.push(match)
  if (group.lines[group.lines.length - 1] !== lineResult) group.lines.push(lineResult)
}

function createPreview (line, columnIndex, queryLength, radius) {
  const start = Math.max(0, columnIndex - radius)
  const end = Math.min(line.length, columnIndex + queryLength + radius)
  const prefix = start > 0 ? '…' : ''
  const suffix = end < line.length ? '…' : ''
  const windowText = line.slice(start, end)
  const trimmedText = windowText.trim()
  const text = `${prefix}${trimmedText}${suffix}`
  // Offset of this match's start within the produced preview string, so the
  // renderer can highlight the exact occurrence this result was split from
  // (rather than the first occurrence on the line). Account for the leading
  // ellipsis and the whitespace stripped by trim().
  const leadingTrimmed = windowText.length - windowText.trimStart().length
  const rawOffset = prefix.length + (columnIndex - start) - leadingTrimmed
  const maxOffset = prefix.length + trimmedText.length
  const matchStart = Math.min(Math.max(rawOffset, prefix.length), maxOffset)
  const matchEnd = Math.min(Math.max(rawOffset + queryLength, prefix.length), maxOffset)
  const matchLength = Math.max(0, matchEnd - matchStart)
  return { text, matchStart, matchLength }
}

function parseGlobList (pattern) {
  return String(pattern || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
}

function validateGlobPatterns (...patterns) {
  for (const patternList of patterns) {
    for (const pattern of parseGlobList(patternList)) {
      if (hasUnclosedBracket(pattern)) return { type: 'glob', message: 'Invalid glob pattern' }
    }
  }
  return null
}

function hasUnclosedBracket (pattern) {
  let open = false
  for (const char of pattern) {
    if (char === '[') open = true
    if (char === ']' && open) open = false
  }
  return open
}

function matchesAnyGlob (path, patterns, emptyMatch = true) {
  if (!patterns.length) return emptyMatch
  return patterns.some((pattern) => matchesGlob(path, pattern))
}

function matchesGlob (path, pattern) {
  const normalizedPath = normalizePath(path)
  const normalizedPattern = normalizePath(pattern)
  const pathParts = normalizedPath.split('/').filter(Boolean)
  const patternParts = normalizedPattern.split('/').filter(Boolean)

  if (patternParts.length === 1 && normalizedPattern.indexOf('/') === -1) {
    return matchSegment(pathParts[pathParts.length - 1] || normalizedPath, normalizedPattern)
  }
  return matchPathParts(pathParts, patternParts)
}

function normalizePath (path) {
  return String(path || '').replace(/^\/+/, '').replace(/\\/g, '/')
}

function matchPathParts (pathParts, patternParts) {
  // Each path/pattern pair is visited once, without recursion or exponential
  // backtracking. The collector also calls this on the UI thread.
  let matches = new Array(pathParts.length + 1).fill(false)
  matches[0] = true
  for (const part of patternParts) {
    const next = new Array(pathParts.length + 1).fill(false)
    next[0] = part === '**' && matches[0]
    for (let i = 1; i <= pathParts.length; i++) {
      next[i] = part === '**'
        ? matches[i] || next[i - 1]
        : matches[i - 1] && matchSegment(pathParts[i - 1], part)
    }
    matches = next
  }
  return matches[pathParts.length]
}

function matchSegment (segment, pattern) {
  // A single segment can also backtrack exponentially (e.g. *a*a*...b).
  // Match literal characters, ? and * with the same bounded DP approach.
  let matches = new Array(segment.length + 1).fill(false)
  matches[0] = true
  for (let p = 0; p < pattern.length; p++) {
    const token = pattern[p]
    const next = new Array(segment.length + 1).fill(false)
    next[0] = token === '*' && matches[0]
    for (let i = 1; i <= segment.length; i++) {
      next[i] = token === '*'
        ? matches[i] || next[i - 1]
        : matches[i - 1] && (token === '?' || token === segment[i - 1])
    }
    matches = next
  }
  return matches[segment.length]
}

function escapeRegex (value) {
  return String(value).replace(/[|\\{}()[\]^$+*?.]/g, '\\$&')
}

// Text-ish files worth scanning; everything else (images, wasm, artifacts
// blobs) is skipped at collection time.
const SEARCHABLE_FILE_RE = /\.(sol|js|ts|tsx|json|md|txt|yul|move|rs|py|css|html)$/i

// Walk the current workspace through a fileManager-like host (readdir/readFile)
// and collect searchable files for searchWorkspaceFiles. UI-free on purpose:
// shared by the Search panel and the AI assistant's search_workspace tool.
// Collection-side skips/warnings are RETURNED (not pushed into caller state).
async function collectSearchableFiles (fileManager, limits = DEFAULT_LIMITS, options = {}) {
  const files = []
  const warnings = []
  const warningDetails = []
  let skippedFiles = 0
  let truncated = false
  const includePatterns = parseGlobList(options.includePattern || DEFAULT_INCLUDE_PATTERN)
  const excludePatterns = parseGlobList(options.excludePattern ?? DEFAULT_EXCLUDE_PATTERN)
  const excludedDirectory = path => {
    // localhost is a provider label only in that mode. A browser workspace
    // may legitimately own localhost/lib; never hide that nested directory.
    if (fileManager.mode === 'localhost' && (options.excludePattern ?? DEFAULT_EXCLUDE_PATTERN) === DEFAULT_EXCLUDE_PATTERN && normalizePath(path) === 'localhost/lib') return true
    return excludePatterns.some(pattern => {
      // Only prune a directory when the glob excludes its entire subtree.
      const prefix = pattern.replace(/\/\*\*(?:\/\*)?$/, '')
      return prefix !== pattern && matchPathParts(normalizePath(path).split('/'), normalizePath(prefix).split('/'))
    })
  }
  const walk = async (dir) => {
    const entries = await fileManager.readdir(dir || '/')
    // Prioritize source directories before enforcing the collection cap, not
    // only after dependencies have already exhausted it.
    const names = Object.keys(entries || {}).sort((a, b) => sortSearchFiles(
      { path: ((entries[a] && entries[a].path) || a) + (entries[a]?.isDirectory ? '/' : '') },
      { path: ((entries[b] && entries[b].path) || b) + (entries[b]?.isDirectory ? '/' : '') }
    ))
    for (const name of names) {
      const entry = entries[name]
      const path = (entry && entry.path) || name
      if (entry && entry.isDirectory) {
        if (!excludedDirectory(path)) await walk(path)
        if (truncated) return
      } else if (SEARCHABLE_FILE_RE.test(path) && matchesAnyGlob(path, includePatterns) && !matchesAnyGlob(path, excludePatterns, false)) {
        if (files.length >= limits.maxFiles) { truncated = true; return }
        try {
          const content = await fileManager.readFile(path)
          // Review retains pre-existing drafts when their tabs are hidden.
          // Read first so permissions/context failures still reject; overlay
          // only sessions owned by this workspace, without saving the draft
          // or changing the shared FileManager read contract for other tools.
          const draft = fileManager._reviewMode && fileManager.openedFiles?.[path]
            ? fileManager.editor?.get?.(path)
            : undefined
          files.push({ path, content: typeof draft === 'string' ? draft : content })
        } catch (error) {
          skippedFiles++
          addSearchWarning(warnings, warningDetails, 'unreadable', { path, error: String((error && error.message) || error) })
        }
      }
    }
  }
  // The localhost provider's '/' is a virtual { localhost: {} } label, not
  // the daemon's directory listing. Both Search and AI must enter that root.
  await walk(fileManager.mode === 'localhost' ? 'localhost' : '')
  return { files, skippedFiles, warnings, warningDetails, truncated }
}

module.exports = {
  runSearchJob,
  searchWorkspaceFiles,
  createWorkspaceReplacePreview,
  collectSearchableFiles,
  SEARCHABLE_FILE_RE,
  DEFAULT_LIMITS,
  DEFAULT_INCLUDE_PATTERN,
  DEFAULT_EXCLUDE_PATTERN,
  parseGlobList,
  matchesGlob
}
