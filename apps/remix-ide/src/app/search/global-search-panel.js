'use strict'

const { html: yo, i18nText } = require('../../../../../libs/remix-ui/i18n/dom')
const { uiMessage, t } = require('../../../../../libs/remix-ui/i18n')
const { uiErrorMessage } = require('../../../../../libs/remix-ui/i18n/messages')
const { SEARCH_WARNING_MESSAGES } = require('./workspace-search-messages')
const csjs = require('csjs-inject')
const {
  collectSearchableFiles,
  DEFAULT_LIMITS,
  DEFAULT_INCLUDE_PATTERN,
  DEFAULT_EXCLUDE_PATTERN
} = require('./workspace-search')
const { runWorkspaceSearch } = require('./workspace-search-runner')

const HISTORY_KEY = 'tronide.globalSearch.history'
const LONG_SEARCH_MS = 5000

function logGlobalSearchStorageError (action, error) {
  if (typeof console !== 'undefined' && console.debug) console.debug('[global-search] localStorage ' + action + ' failed', error)
}

const css = csjs`
  .globalSearchPanel {
    width: 100%;
    height: 100%;
    display: none;
    flex-direction: column;
    background: var(--body-bg);
    color: var(--text);
    overflow: hidden;
  }
  .floatingPanel {
    position: absolute;
    right: 16px;
    top: 44px;
    width: 380px;
    max-height: 70vh;
    z-index: 20;
    border: 1px solid var(--secondary);
    box-shadow: 0 6px 18px rgba(0, 0, 0, 0.25);
  }
  .searchHeader {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 10px 12px;
    border-bottom: 1px solid var(--secondary);
  }
  .title {
    font-size: 11px;
    letter-spacing: .08em;
    font-weight: 700;
  }
  .actions {
    display: flex;
    gap: 6px;
  }
  .actionButton {
    border: 1px solid var(--secondary);
    background: transparent;
    color: var(--text);
    border-radius: 3px;
    cursor: pointer;
    font-size: 12px;
    line-height: 20px;
    min-width: 24px;
  }
  .searchControls {
    padding: 10px 12px;
    border-bottom: 1px solid var(--secondary);
  }
  .actionButton:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }
  .inputWrap {
    position: relative;
  }
  .searchInput {
    width: 100%;
    padding-right: 96px;
  }
  .modifiers {
    position: absolute;
    right: 4px;
    top: 4px;
    display: flex;
    gap: 3px;
  }
  .modifier {
    border: 1px solid var(--secondary);
    background: var(--body-bg);
    color: var(--text);
    border-radius: 3px;
    font-size: 11px;
    height: 24px;
    min-width: 26px;
    cursor: pointer;
  }
  .modifierOn {
    background: var(--primary);
    border-color: var(--primary);
    color: var(--light);
  }
  .modifierDisabled {
    opacity: .45;
  }
  .filterBlock {
    margin-top: 8px;
  }
  .replaceRow {
    display: flex;
    gap: 6px;
    margin-top: 8px;
  }
  .replaceInput {
    flex: 1;
    font-size: 12px;
  }
  .filterBlock label {
    display: block;
    font-size: 11px;
    color: var(--text-muted);
    margin-bottom: 3px;
  }
  .filterInput {
    width: 100%;
    font-size: 12px;
  }
  .inlineError {
    margin-top: 5px;
    font-size: 12px;
    color: var(--danger);
  }
  .history {
    margin-top: 6px;
    border: 1px solid var(--secondary);
    border-radius: 4px;
    overflow: hidden;
  }
  .historyRow {
    width: 100%;
    border: 0;
    border-bottom: 1px solid var(--secondary);
    background: transparent;
    color: var(--text);
    padding: 6px 8px;
    text-align: left;
    cursor: pointer;
    font-size: 12px;
  }
  .historyClear {
    color: var(--text-muted);
  }
  .meta {
    padding: 7px 12px;
    font-size: 12px;
    color: var(--text-muted);
    border-bottom: 1px solid var(--secondary);
  }
  .progress {
    height: 2px;
    background: var(--primary);
    animation: globalSearchProgress 1.2s ease-in-out infinite;
    transform-origin: left;
  }
  .resultsWrap {
    position: relative;
    flex: 1;
    min-height: 0;
    overflow: hidden;
  }
  .results {
    height: 100%;
    overflow: auto;
    padding: 8px 0;
  }
  .dimmed {
    opacity: .45;
  }
  .state {
    padding: 28px 18px;
    text-align: center;
    color: var(--text-muted);
    font-size: 13px;
  }
  .stateTitle {
    color: var(--text);
    font-weight: 600;
    margin-bottom: 6px;
  }
  .fileGroup {
    border-bottom: 1px solid var(--secondary);
  }
  .fileHeader {
    width: 100%;
    border: 0;
    background: transparent;
    color: var(--text);
    padding: 7px 10px;
    display: flex;
    align-items: center;
    gap: 6px;
    cursor: pointer;
    text-align: left;
    font-size: 12px;
  }
  .filePath {
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-weight: 600;
  }
  .count {
    color: var(--text-muted);
  }
  .hit {
    width: 100%;
    display: flex;
    gap: 8px;
    border: 0;
    background: transparent;
    color: var(--text);
    padding: 5px 10px 5px 30px;
    cursor: pointer;
    text-align: left;
    font-size: 12px;
    border-left: 2px solid transparent;
  }
  .hit:hover, .historyRow:hover, .fileHeader:hover {
    background: var(--secondary);
  }
  .hitFlash {
    border-left-color: var(--primary);
  }
  .lineNo {
    color: var(--text-muted);
    min-width: 36px;
  }
  .preview {
    white-space: pre;
    min-width: 0;
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .highlight {
    background: var(--primary);
    color: var(--light);
    border-radius: 2px;
    padding: 0 1px;
  }
  .warning {
    margin: 8px 10px;
    padding: 8px;
    border: 1px solid var(--warning);
    color: var(--warning);
    border-radius: 4px;
    font-size: 12px;
  }
  .replacementBlock {
    white-space: normal;
  }
  .replacementDiff {
    display: block;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    font-family: monospace;
  }
  .removedText {
    color: var(--danger);
  }
  .addedText {
    color: var(--success);
  }
  .retryButton {
    margin-left: 8px;
  }
  @keyframes globalSearchProgress {
    0% { transform: scaleX(.15); opacity: .5; }
    50% { transform: scaleX(.75); opacity: 1; }
    100% { transform: scaleX(.15); opacity: .5; }
  }
`

class GlobalSearchPanel {
  constructor (fileManager, editor, opts = {}) {
    this.fileManager = fileManager
    this.editor = editor
    this.mode = opts.mode || 'floating'
    this.onClose = opts.onClose
    this.onOpenFileExplorer = opts.onOpenFileExplorer
    this.onStatusChanged = opts.onStatusChanged
    this.query = ''
    this.replacement = ''
    this.showReplace = false
    this.replacing = false
    this.replacePreview = null
    this.lastReplaceUndo = []
    this.replaceNotice = null
    this.includePattern = DEFAULT_INCLUDE_PATTERN
    this.excludePattern = DEFAULT_EXCLUDE_PATTERN
    this.matchCase = false
    this.matchWholeWord = false
    this.useRegex = false
    this.results = []
    this.groups = []
    this.totalMatches = 0
    this.fileMatches = 0
    this.scannedFiles = 0
    this.skippedFiles = 0
    this.warnings = []
    this.warningDetails = []
    this.error = null
    this.loading = false
    this.longSearch = false
    this.visible = this.mode === 'side'
    this.truncated = false
    this.durationMs = 0
    this.expandedGroups = {}
    this.history = this.loadHistory()
    this.showHistory = false
    this.searchTimer = null
    this.longSearchTimer = null
    this.searchRequestId = 0
    this.flashKey = ''
    this._view = null
    this._workspaceEpoch = 0
    this._activeSearchIdentity = null
    this._replaceIdentity = null
    this._lastReplaceIdentity = null
    this._workspaceEvents = null
    if (this.fileManager && this.fileManager.events && typeof this.fileManager.events.on === 'function') {
      this._workspaceEvents = () => this.invalidateWorkspaceContext()
      this.fileManager.events.on('filesAllClosed', this._workspaceEvents)
      this.fileManager.events.on('workspaceChanged', this._workspaceEvents)
    }
  }

  render () {
    if (this._view) return this._view
    this._view = yo`
      <div class="${css.globalSearchPanel} ${this.mode === 'floating' ? css.floatingPanel : ''}" data-id="globalSearchPanel" role="region" aria-labelledby="globalSearchTitle" style="display: ${this.visible ? 'flex' : 'none'}">
        ${this.renderHeader()}
        ${this.renderControls()}
        ${this.renderProgress()}
        ${this.renderMeta()}
        ${this.renderResultsArea()}
      </div>
    `
    return this._view
  }

  renderHeader () {
    return yo`
      <div class=${css.searchHeader}>
        <div class=${css.title} id="globalSearchTitle">${i18nText('SEARCH IN FILES')}</div>
        <div class=${css.actions}>
          <button class=${css.actionButton} disabled=${!this.query} data-i18n-title=${this.query ? 'Refresh search' : 'Type a keyword to search across workspace files'} title=${this.query ? 'Refresh search' : 'Type a keyword to search across workspace files'} data-i18n-aria-label="Refresh search" aria-label="Refresh search" data-id="globalSearchRefresh" onclick=${() => this.runSearchNow()}>↻</button>
          <button class=${css.actionButton} data-i18n-title="Collapse search panel" title="Collapse search panel" data-i18n-aria-label="Collapse search panel" aria-label="Collapse search panel" data-id="globalSearchClose" onclick=${() => this.hide()}>⌄</button>
        </div>
      </div>
    `
  }

  renderControls () {
    return yo`
      <div class=${css.searchControls}>
        <div class=${css.inputWrap}>
          <label class="sr-only" for="globalSearchInput">${i18nText('Search workspace files')}</label>
          <input id="globalSearchInput" data-i18n-aria-label="Search workspace files" aria-label="Search workspace files" class="form-control ${css.searchInput}" data-id="globalSearchInput" data-i18n-placeholder="Type to search" placeholder="Type to search" value=${this.query} onfocus=${() => this.onInputFocus()} onkeydown=${(event) => this.onInputKeydown(event)} oninput=${(event) => this.onQueryInput(event.target.value)} />
          <div class=${css.modifiers}>
            ${this.renderModifier('Aa', 'Match Case', 'matchCase')}
            ${this.renderModifier('ab', 'Match Whole Word', 'matchWholeWord', this.useRegex)}
            ${this.renderModifier('.*', 'Use Regular Expression', 'useRegex')}
          </div>
        </div>
        <div class=${css.replaceRow}>
          <button class="btn btn-sm btn-secondary" data-id="globalSearchToggleReplace" onclick=${() => this.toggleReplace()}>${this.showReplace ? i18nText('Hide Replace') : i18nText('Replace')}</button>
          ${this.showReplace ? yo`<input class="form-control ${css.replaceInput}" data-id="globalSearchReplaceInput" data-i18n-aria-label="Replace matches with" aria-label="Replace matches with" data-i18n-placeholder="Replace with" placeholder="Replace with" value=${this.replacement} oninput=${(event) => this.onReplacementInput(event.target.value)} />` : ''}
          ${this.showReplace ? yo`<button class="btn btn-sm btn-primary" data-id="globalSearchApplyReplace" disabled=${this.replacing || !this.replacePreview || !this.replacePreview.canApply} onclick=${() => this.applyReplace()}>${i18nText('Apply')}</button>` : ''}
          ${this.showReplace ? yo`<button class="btn btn-sm btn-secondary" data-id="globalSearchUndoReplace" disabled=${this.replacing || !this.lastReplaceUndo.length} onclick=${() => this.undoReplace()}>${i18nText('Undo')}</button>` : ''}
        </div>
        ${this.showReplace && this.replaceNotice ? yo`<div class=${css.warning} role="alert" data-id="globalSearchReplaceNotice">${i18nText(this.replaceNotice)}</div>` : ''}
        ${this.showReplace && this.replacePreview ? yo`<div class=${css.meta} data-id="globalSearchReplaceMeta">${i18nText('Replace preview: {matches} matches in {files} files.', { matches: this.replacePreview.totalMatches, files: this.replacePreview.fileMatches })}</div>` : ''}
        ${this.showReplace && this.replacePreview && (this.replacePreview.truncated || this.replacePreview.skippedFiles) ? yo`<div class=${css.warning} data-id="globalSearchReplaceIncomplete">${i18nText('Replace is disabled because the search is incomplete. Narrow the search or resolve skipped files, then try again.')}</div>` : ''}
        ${this.error && this.error.type === 'regex' ? yo`<div class=${css.inlineError}>${i18nText('⚠ Regex error: {error}', { error: this.error.message })}</div>` : ''}
        ${this.renderHistory()}
        <div class=${css.filterBlock}>
          <label for="globalSearchInclude">${i18nText('Files to include')}</label>
          <input id="globalSearchInclude" class="form-control ${css.filterInput}" data-id="globalSearchInclude" value=${this.includePattern} oninput=${(event) => this.onFilterInput('includePattern', event.target.value)} />
          ${this.error && this.error.type === 'glob' ? yo`<div class=${css.inlineError}>${i18nText('⚠ Invalid glob pattern')}</div>` : ''}
        </div>
        <div class=${css.filterBlock}>
          <label for="globalSearchExclude">${i18nText('Files to exclude')}</label>
          <input id="globalSearchExclude" class="form-control ${css.filterInput}" data-id="globalSearchExclude" value=${this.excludePattern} oninput=${(event) => this.onFilterInput('excludePattern', event.target.value)} />
        </div>
      </div>
    `
  }

  renderModifier (label, title, prop, disabled) {
    const active = this[prop] && !disabled
    const classes = `${css.modifier} ${active ? css.modifierOn : ''} ${disabled ? css.modifierDisabled : ''}`
    if (disabled) {
      return yo`
        <button class=${classes} data-i18n-title=${title} title=${title} data-i18n-aria-label=${title} aria-label=${title} aria-pressed=${active ? 'true' : 'false'} disabled onclick=${() => this.toggleModifier(prop)}>${label}</button>
      `
    }
    return yo`
      <button class=${classes} data-i18n-title=${title} title=${title} data-i18n-aria-label=${title} aria-label=${title} aria-pressed=${active ? 'true' : 'false'} onclick=${() => this.toggleModifier(prop)}>${label}</button>
    `
  }

  renderHistory () {
    if (!this.showHistory || this.query || !this.history.length) return ''
    return yo`
      <div class=${css.history} data-id="globalSearchHistory">
        ${this.history.map((item) => yo`<button class=${css.historyRow} onclick=${() => this.useHistory(item)}>${item}</button>`)}
        <button class="${css.historyRow} ${css.historyClear}" onclick=${() => this.clearHistory()}>${i18nText('Clear search history')}</button>
      </div>
    `
  }

  renderProgress () {
    return this.loading ? yo`<div class=${css.progress}></div>` : yo`<div></div>`
  }

  renderMeta () {
    let message = 'Type a keyword to search across workspace files'
    if (this.loading) message = this.longSearch ? 'Still searching…' : 'Searching workspace files…'
    else if (this.error && this.error.type === 'network') message = 'Search failed. Please try again.'
    else if (this.error && this.error.type === 'workspace') message = 'Workspace changed. Search again.'
    else if (this.error && this.error.type === 'regex') message = 'Search paused until the regular expression is valid.'
    else if (this.error && this.error.type === 'glob') message = 'Search paused until the file pattern is valid.'
    else if (this.error) message = 'Search stopped.'
    else if (this.query) {
      message = uiMessage('{matches} results in {files} files · {duration}ms{skipped}', {
        matches: `${this.totalMatches}${this.truncated ? '+' : ''}`,
        files: `${this.fileMatches}${this.truncated ? '+' : ''}`,
        duration: this.durationMs || 0,
        skipped: this.skippedFiles ? uiMessage(' · skipped {count} files', { count: this.skippedFiles }) : ''
      })
    }
    return yo`
      <div class=${css.meta} data-id="globalSearchMeta">
        ${i18nText(message)}
        ${this.loading ? yo`<button class="btn btn-sm btn-secondary ${css.retryButton}" data-id="globalSearchCancel" onclick=${() => this.cancelSearch()}>${i18nText('Cancel')}</button>` : ''}
      </div>
    `
  }

  renderResultsArea () {
    return yo`
      <div class=${css.resultsWrap}>
        <div class="${css.results} ${this.loading && this.groups.length ? css.dimmed : ''}">
          ${this.renderStateOrResults()}
        </div>
      </div>
    `
  }

  renderStateOrResults () {
    if (this.error && ['timeout', 'worker', 'worker-startup'].includes(this.error.type)) {
      return yo`<div class=${css.state} role="alert"><div class=${css.stateTitle}>${i18nText('Search stopped')}</div><div>${i18nText(this.error.uiMessage || this.error.message)}</div><button class="btn btn-sm btn-primary" data-id="globalSearchRetry" onclick=${() => this.runSearchNow()}>${i18nText('Retry')}</button>${this.useRegex ? yo`<button class="btn btn-sm btn-secondary" data-id="globalSearchDisableRegex" onclick=${() => this.toggleModifier('useRegex')}>${i18nText('Turn off Regular Expression')}</button>` : ''}</div>`
    }
    if (!this.query) {
      return yo`<div class=${css.state}><div class=${css.stateTitle}>${i18nText('Type a keyword to search across workspace files')}</div><div>${i18nText('Shortcut: Ctrl/Cmd + Shift + F')}</div>${!this.history.length ? yo`<div style="margin-top:10px">${i18nText('First search — no history yet')}</div>` : ''}</div>`
    }
    if (this.error && this.error.type === 'network') {
      return yo`<div class=${css.state}><div class=${css.stateTitle}>${i18nText('Search failed. Please try again.')}</div><button class="btn btn-sm btn-primary" onclick=${() => this.runSearchNow()}>${i18nText('Retry')}</button></div>`
    }
    if (this.error && this.error.type === 'workspace') {
      return yo`<div class=${css.state}><div class=${css.stateTitle}>${i18nText('Workspace changed')}</div><div>${i18nText('Run the search again in the current workspace.')}</div></div>`
    }
    if (this.error && this.error.type === 'regex') {
      return yo`<div class=${css.state}><div class=${css.stateTitle}>${i18nText('Invalid regular expression')}</div><div>${i18nText('Fix the expression to run a new search. Previous results were cleared.')}</div></div>`
    }
    if (this.error && this.error.type === 'glob') {
      return yo`<div class=${css.state}><div class=${css.stateTitle}>${i18nText('Invalid glob pattern')}</div><div>${i18nText('Adjust Include / Exclude and search again.')}</div></div>`
    }
    if (this.error) {
      return yo`<div class=${css.state} role="alert"><div class=${css.stateTitle}>${i18nText('Search failed. Please try again.')}</div><div>${this.error.uiMessage ? i18nText(this.error.uiMessage) : this.error.message}</div><button class="btn btn-sm btn-primary" data-id="globalSearchRetry" onclick=${() => this.runSearchNow()}>${i18nText('Retry')}</button></div>`
    }
    if (this.groups.length) {
      return yo`<div>${this.groups.map((group) => this.renderGroup(group))}${this.renderWarnings()}</div>`
    }
    if (this.loading) {
      return yo`<div class=${css.state}><div class=${css.stateTitle}>${i18nText('Searching workspace files…')}</div><div>${this.history.length ? i18nText('Previous results will remain while searching.') : i18nText('First search — no history yet')}</div></div>`
    }
    if (this.scannedFiles === 0 && !this.error) {
      const filtered = this.includePattern !== DEFAULT_INCLUDE_PATTERN || this.excludePattern !== DEFAULT_EXCLUDE_PATTERN
      return yo`<div class=${css.state}>
        <div class=${css.stateTitle}>${i18nText(filtered ? 'No files match the current filters.' : 'No searchable files in current Workspace')}</div>
        ${filtered
          ? yo`<button class="btn btn-sm btn-primary" data-id="globalSearchResetFilters" onclick=${() => this.resetFilters()}>${i18nText('Reset file filters')}</button>`
          : this.onOpenFileExplorer ? yo`<button class="btn btn-sm btn-primary" data-id="globalSearchOpenFiles" onclick=${() => this.onOpenFileExplorer()}>${i18nText('Open File Explorer')}</button>` : ''}
        ${this.renderWarnings()}
      </div>`
    }
    return yo`<div class=${css.state}><div class=${css.stateTitle}>${i18nText('No results matched "{query}"', { query: this.query })}</div><div>${i18nText('Try adjusting Include / Exclude, or turn off Match Case.')}</div>${this.renderWarnings()}</div>`
  }

  renderWarnings () {
    return yo`
      <div>
        ${this.truncated ? yo`<div class=${css.warning}>${i18nText('⚠ Results truncated to first')} <b>1,000</b> ${i18nText('hits /')} <b>200</b> ${i18nText('files. Narrow your search.')}</div>` : ''}
        ${this.warnings.map((warning, index) => {
          const detail = this.warningDetails[index]
          return yo`<div class=${css.warning}>${detail && Object.prototype.hasOwnProperty.call(SEARCH_WARNING_MESSAGES, detail.code) ? i18nText(SEARCH_WARNING_MESSAGES[detail.code], detail.values) : warning}</div>`
        })}
      </div>
    `
  }

  renderGroup (group) {
    const expanded = this.expandedGroups[group.path] !== false
    return yo`
      <div class=${css.fileGroup}>
        <button class=${css.fileHeader} onclick=${() => this.toggleGroup(group.path)}>
          <span>${expanded ? '▼' : '▶'}</span><span>📄</span><span class=${css.filePath}>${group.path}</span><span class=${css.count}>${group.matchCount}</span>
        </button>
        ${expanded ? yo`<div>${(group.lines || group.matches).map((result) => this.renderHit(result))}</div>` : ''}
      </div>
    `
  }

  renderHit (result) {
    const key = `${result.path}:${result.line}:${result.column}`
    const diff = this.showReplace && this.replacePreview && result.replacementPreview
    return yo`
      <button class="${css.hit} ${this.flashKey === key ? css.hitFlash : ''}" data-id="globalSearchResultItem" onclick=${() => this.openResult(result)}>
        <span class=${css.lineNo}>L${result.line}</span>
        <span class=${css.preview}>${diff ? yo`<span class=${css.replacementBlock} data-id="globalSearchReplacementDiff">
          <span class="${css.replacementDiff} ${css.removedText}" data-i18n-title="Before replacement" title="Before replacement">${document.createTextNode(`− ${diff.before}`)}</span>
          <span class="${css.replacementDiff} ${css.addedText}" data-i18n-title="After replacement" title="After replacement">${document.createTextNode(`+ ${diff.after}`)}</span>
        </span>` : this.renderHighlightedPreview(result)}</span>
        ${result.matchCount > 1 ? yo`<span class=${css.count}>${result.matchCount}</span>` : ''}
      </button>
    `
  }

  renderHighlightedPreview (result) {
    const preview = result.preview || ''
    const query = this.query
    if (!query) return preview
    if (result.previewMatches) {
      let offset = 0
      const node = yo`<span></span>`
      for (const range of result.previewMatches) {
        node.appendChild(document.createTextNode(preview.slice(offset, range.start)))
        const highlight = yo`<span class=${css.highlight}></span>`
        // Preserve boundary whitespace: tagged-template interpolation trims it.
        highlight.textContent = preview.slice(range.start, range.start + range.length)
        node.appendChild(highlight)
        offset = range.start + range.length
      }
      node.appendChild(document.createTextNode(preview.slice(offset)))
      return node
    }
    // Highlight the specific occurrence this result was split from, using the
    // per-match offset computed at search time. Each match on the same line is
    // a separate result, so each must highlight its own match — not the first
    // occurrence found by indexOf, which would highlight match #1 for every row.
    const previewMatch = result.previewMatch
    let index
    let length
    if (previewMatch) {
      if (previewMatch.length === 0) return preview
      index = previewMatch.start
      length = previewMatch.length
    } else {
      if (this.useRegex) return preview
      const haystack = this.matchCase ? preview : preview.toLowerCase()
      const needle = this.matchCase ? query : query.toLowerCase()
      index = haystack.indexOf(needle)
      length = query.length
    }
    if (index < 0 || index > preview.length) return preview
    return yo`<span>${preview.slice(0, index)}<span class=${css.highlight}>${preview.slice(index, index + length)}</span>${preview.slice(index + length)}</span>`
  }

  show () {
    this.history = this.loadHistory()
    this.visible = true
    this.render().style.display = 'flex'
    this.focusInput()
  }

  hide () {
    this.visible = false
    if (this.mode === 'floating') this.render().style.display = 'none'
    if (this.onClose) this.onClose()
  }

  toggle () {
    if (this.visible) this.hide()
    else this.show()
  }

  focusInput () {
    window.setTimeout(() => {
      const input = this.render().querySelector('[data-id="globalSearchInput"]')
      if (input) input.focus()
    }, 0)
  }

  onInputFocus () {
    this.history = this.loadHistory()
    this.showHistory = true
    this.update()
  }

  onInputKeydown (event) {
    if (event.key === 'Enter') {
      event.preventDefault()
      this.runSearchNow()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      if (this.query) this.onQueryInput('')
      else if (this.editor && this.editor.focus) this.editor.focus()
    }
  }

  onQueryInput (query) {
    this.query = query
    this.showHistory = !query
    if (!query) {
      this.history = this.loadHistory()
      this.cancelSearch()
      this.replacePreview = null
      this._activeSearchIdentity = null
      this._replaceIdentity = null
      this.updateState({ groups: [], results: [], totalMatches: 0, fileMatches: 0, scannedFiles: 0, skippedFiles: 0, warnings: [], error: null, loading: false, truncated: false })
      return
    }
    this.scheduleSearch()
  }

  onFilterInput (prop, value) {
    this[prop] = value
    if (this.query) this.scheduleSearch()
    else this.update()
  }

  resetFilters () {
    this.includePattern = DEFAULT_INCLUDE_PATTERN
    this.excludePattern = DEFAULT_EXCLUDE_PATTERN
    return this.runSearchNow()
  }

  toggleModifier (prop) {
    this[prop] = !this[prop]
    if (prop === 'useRegex' && this.useRegex) this.matchWholeWord = false
    if (this.query) this.runSearchNow()
    else this.update()
  }

  toggleReplace () {
    this.showReplace = !this.showReplace
    if (!this.showReplace) {
      this.replacePreview = null
      this._replaceIdentity = null
    }
    if (this.showReplace && this.query) this.runSearchNow()
    else this.update()
  }

  onReplacementInput (replacement) {
    this.replacement = replacement
    if (this.showReplace && this.query) this.runSearchNow()
    else this.update()
  }

  toggleGroup (path) {
    this.expandedGroups[path] = this.expandedGroups[path] === false
    this.update()
  }

  scheduleSearch () {
    this.cancelSearch()
    window.clearTimeout(this.searchTimer)
    this.searchTimer = window.setTimeout(() => this.runSearchNow(), 300)
    this.update()
  }

  async runSearchNow () {
    this.cancelSearch()
    window.clearTimeout(this.searchTimer)
    const query = this.query
    if (!query) {
      this.replacePreview = null
      this._activeSearchIdentity = null
      this._replaceIdentity = null
      this.updateState({ groups: [], results: [], totalMatches: 0, fileMatches: 0, scannedFiles: 0, warnings: [], error: null, loading: false, truncated: false })
      return
    }

    const requestId = ++this.searchRequestId
    const controller = new AbortController()
    this.searchController = controller
    const searchEpoch = this._workspaceEpoch
    const searchIdentity = this._captureWorkspaceIdentity()
    this._activeSearchIdentity = { identity: searchIdentity, epoch: searchEpoch }
    this.longSearch = false
    this.updateState({ loading: true, error: null, warnings: [] })
    window.clearTimeout(this.longSearchTimer)
    this.longSearchTimer = window.setTimeout(() => {
      if (this.loading && requestId === this.searchRequestId) {
        this.longSearch = true
        this.update()
      }
    }, LONG_SEARCH_MS)

    try {
      const { files, skippedFiles, warnings, warningDetails = [], truncated } = await this.collectWorkspaceFiles()
      if (requestId !== this.searchRequestId) return
      if (!this._isSearchContextCurrent(searchIdentity, searchEpoch)) {
        this.invalidateWorkspaceContext()
        return
      }
      const { searchResult, replacePreview } = await runWorkspaceSearch(files, {
        query,
        includePattern: this.includePattern,
        excludePattern: this.excludePattern,
        matchCase: this.matchCase,
        matchWholeWord: this.matchWholeWord,
        useRegex: this.useRegex,
        skippedFiles,
        truncated,
        limits: DEFAULT_LIMITS
      }, { replacement: this.showReplace ? this.replacement : undefined, signal: controller.signal })
      searchResult.warnings = warnings.concat(searchResult.warnings || [])
      searchResult.warningDetails = warnings.map((_, index) => warningDetails[index]).concat(searchResult.warningDetails || [])
      if (requestId !== this.searchRequestId) return
      if (!this._isSearchContextCurrent(searchIdentity, searchEpoch)) {
        this.invalidateWorkspaceContext()
        return
      }
      this.applySearchResult(searchResult)
      this.replacePreview = replacePreview
      this._replaceIdentity = replacePreview ? { identity: searchIdentity, epoch: searchEpoch } : null
      this.update()
      if (!searchResult.error) this.saveHistory(query)
    } catch (error) {
      if (requestId !== this.searchRequestId) return
      if (error.name === 'AbortError') return
      this.updateState({ error: { type: error.type || 'network', message: error.message || String(error), uiMessage: uiErrorMessage(error) }, loading: false, longSearch: false })
    } finally {
      if (requestId === this.searchRequestId) {
        this.searchController = null
        window.clearTimeout(this.longSearchTimer)
      }
    }
  }

  applySearchResult (searchResult) {
    const state = Object.assign({}, searchResult, { loading: false, longSearch: false })
    this.updateState(state)
  }

  cancelSearch () {
    if (this.searchController) this.searchController.abort()
    this.searchController = null
    this.replacePreview = null
    this._replaceIdentity = null
    window.clearTimeout(this.searchTimer)
    window.clearTimeout(this.longSearchTimer)
    this.searchRequestId++
    this.loading = false
    this.longSearch = false
    this.update()
  }

  _captureWorkspaceIdentity () {
    try {
      const provider = this.fileManager && typeof this.fileManager.fileProviderOf === 'function'
        ? this.fileManager.fileProviderOf('/')
        : null
      const context = provider && typeof provider.captureMutationContext === 'function'
        ? provider.captureMutationContext()
        : null
      return { provider, context, localEpoch: provider?.type === 'localhost' ? provider._formatEpoch : undefined, bound: Boolean(provider) }
    } catch (error) {
      return { provider: null, context: null, bound: false }
    }
  }

  _isWorkspaceIdentityCurrent (identity) {
    if (!identity) return false
    const current = this._captureWorkspaceIdentity()
    if (identity.bound !== current.bound) return false
    if (identity.bound && identity.provider !== current.provider) return false
    if (identity.localEpoch !== current.localEpoch) return false
    if (identity.context || current.context) {
      return Boolean(identity.context && current.context &&
        identity.context.workspace === current.context.workspace &&
        identity.context.generation === current.context.generation)
    }
    return true
  }

  _isSearchContextCurrent (identity, epoch) {
    return epoch === this._workspaceEpoch && this._isWorkspaceIdentityCurrent(identity)
  }

  invalidateWorkspaceContext () {
    this.cancelSearch()
    this._workspaceEpoch++
    this.searchRequestId++
    window.clearTimeout(this.searchTimer)
    window.clearTimeout(this.longSearchTimer)
    this.loading = false
    this.longSearch = false
    this._activeSearchIdentity = null
    this._replaceIdentity = null
    this._lastReplaceIdentity = null
    this.replaceNotice = null
    this.replacePreview = null
    this.lastReplaceUndo = []
    this.results = []
    this.groups = []
    this.history = this.loadHistory()
    this.totalMatches = 0
    this.fileMatches = 0
    this.scannedFiles = 0
    this.skippedFiles = 0
    this.warnings = []
    this.error = this.query ? { type: 'workspace', message: 'Workspace changed. Search again.' } : null
    this.notifyStatus()
    this.update()
  }

  updateState (state) {
    Object.assign(this, state)
    this.notifyStatus()
    this.update()
  }

  update () {
    if (!this._view) return
    yo.update(this._view.children[0], this.renderHeader())
    yo.update(this._view.children[1], this.renderControls())
    yo.update(this._view.children[2], this.renderProgress())
    yo.update(this._view.children[3], this.renderMeta())
    yo.update(this._view.children[4], this.renderResultsArea())
  }

  notifyStatus () {
    if (this.onStatusChanged) this.onStatusChanged(this.getBadge())
  }

  getBadge () {
    if (!this.query || !this.totalMatches) return ''
    return String(this.totalMatches) + (this.truncated ? '+' : '')
  }

  async collectWorkspaceFiles () {
    // Shared UI-free collector (also used by the AI search_workspace tool);
    // merge its returned skips/warnings into this panel's state exactly like
    // the old inline walker mutated them.
    return collectSearchableFiles(this.fileManager, DEFAULT_LIMITS, { includePattern: this.includePattern, excludePattern: this.excludePattern })
  }

  async checkReplaceContents (updates, identity) {
    // Preflight the whole batch so an already-stale preview changes no files.
    // The conditional writer repeats this check atomically for each write.
    for (const update of updates) {
      if (!this._isSearchContextCurrent(identity.identity, identity.epoch)) throw new Error('Workspace changed.')
      try {
        const provider = identity.identity.provider
        const visible = await this.fileManager.readFile(update.path)
        const saved = typeof provider?.get === 'function'
          ? await new Promise((resolve, reject) => provider.get(update.path, (error, content) => error ? reject(error) : resolve(content)))
          : visible
        if (visible !== update.previousContent || saved !== update.previousContent) {
          const error = new Error('The file changed after the replacement was previewed.')
          error.code = 'AI_FILE_CHANGED'
          throw error
        }
      } catch (error) {
        error.replacePath = update.path
        throw error
      }
    }
  }

  async captureReplaceContext (identity) {
    const provider = identity.identity.provider
    const context = provider?.type === 'localhost'
      ? await provider.captureFormatContext()
      : identity.identity.context
    if (!this._isSearchContextCurrent(identity.identity, identity.epoch)) throw new Error('Workspace changed.')
    return context
  }

  replaceFailureMessage (error, path, undo = false) {
    if (error.code === 'AI_FILE_CHANGED' && undo) return uiMessage('{path} changed after replacement. Undo did not overwrite your later edits. Review the file before retrying Undo.', { path })
    if (error.code === 'AI_FILE_CHANGED') return uiMessage('{path} changed. Save your edits and refresh the preview before trying again. No later edits were overwritten.', { path })
    if (error.code === 'REPLACE_PROVIDER_UNSUPPORTED') return uiMessage('Safe replacement is unavailable for this file provider.')
    if (error.code === 'FORMAT_PROVIDER_UNSUPPORTED') return uiMessage('Safe replacement requires an updated remixd. Update remixd and reconnect.')
    return uiMessage('Could not write {path}: {error}', { path, error: error.message || String(error) })
  }

  async applyReplace () {
    if (this.replacing || !this.replacePreview || !this.replacePreview.canApply) return
    const replaceIdentity = this._replaceIdentity
    if (!replaceIdentity || !this._isSearchContextCurrent(replaceIdentity.identity, replaceIdentity.epoch)) {
      this.invalidateWorkspaceContext()
      return
    }
    const updates = this.replacePreview.updates || []
    const ok = window.confirm(t('Replace {matches} matches in {files} files?', { matches: this.replacePreview.totalMatches, files: updates.length }))
    if (!ok) return
    this.replacing = true
    this.replaceNotice = null
    this.replacePreview = null
    this.update()
    const undo = []
    let currentPath = ''
    const recordWrite = (update) => {
      undo.push({ path: update.path, content: update.previousContent, previousContent: update.content })
      this.lastReplaceUndo = undo
      this._lastReplaceIdentity = replaceIdentity
    }
    try {
      const mutationContext = await this.captureReplaceContext(replaceIdentity)
      await this.checkReplaceContents(updates, replaceIdentity)
      for (const update of updates) {
        currentPath = update.path
        if (!this._isSearchContextCurrent(replaceIdentity.identity, replaceIdentity.epoch)) {
          this.invalidateWorkspaceContext()
          return
        }
        try {
          await this.fileManager._writeFileIfUnchanged(update.path, update.content, update.previousContent, mutationContext)
        } catch (error) {
          if (error.fileWritten && this._isSearchContextCurrent(replaceIdentity.identity, replaceIdentity.epoch)) recordWrite(update)
          throw error
        }
        if (!this._isSearchContextCurrent(replaceIdentity.identity, replaceIdentity.epoch)) {
          this.invalidateWorkspaceContext()
          return
        }
        recordWrite(update)
      }
      await this.runSearchNow()
    } catch (error) {
      if (!this._isSearchContextCurrent(replaceIdentity.identity, replaceIdentity.epoch)) {
        this.invalidateWorkspaceContext()
      } else {
        this.replacePreview = null
        this._replaceIdentity = null
        this.replaceNotice = uiMessage('Replacement stopped. {count} files changed; Undo is available for those files. {reason}', {
          count: undo.length, reason: this.replaceFailureMessage(error, error.replacePath || currentPath)
        })
        if (!undo.length) this.replaceNotice = uiMessage('Replacement stopped. No files changed. {reason}', { reason: this.replaceFailureMessage(error, error.replacePath || currentPath) })
      }
    } finally {
      this.replacing = false
      this.update()
    }
  }

  async undoReplace () {
    if (this.replacing || !this.lastReplaceUndo.length) return
    const undoIdentity = this._lastReplaceIdentity
    if (!undoIdentity || !this._isSearchContextCurrent(undoIdentity.identity, undoIdentity.epoch)) {
      this.invalidateWorkspaceContext()
      return
    }
    const undo = this.lastReplaceUndo.slice()
    this.replacing = true
    this.replaceNotice = null
    this.update()
    let currentPath = ''
    let restored = 0
    try {
      const mutationContext = await this.captureReplaceContext(undoIdentity)
      await this.checkReplaceContents(undo, undoIdentity)
      for (const update of undo) {
        currentPath = update.path
        if (!this._isSearchContextCurrent(undoIdentity.identity, undoIdentity.epoch)) {
          this.invalidateWorkspaceContext()
          return
        }
        try {
          await this.fileManager._writeFileIfUnchanged(update.path, update.content, update.previousContent, mutationContext)
        } catch (error) {
          if (error.fileWritten && this._isSearchContextCurrent(undoIdentity.identity, undoIdentity.epoch)) {
            this.lastReplaceUndo.shift()
            restored++
          }
          throw error
        }
        if (!this._isSearchContextCurrent(undoIdentity.identity, undoIdentity.epoch)) {
          this.invalidateWorkspaceContext()
          return
        }
        this.lastReplaceUndo.shift()
        restored++
      }
      this._lastReplaceIdentity = null
      await this.runSearchNow()
    } catch (error) {
      if (!this._isSearchContextCurrent(undoIdentity.identity, undoIdentity.epoch)) {
        this.invalidateWorkspaceContext()
      } else {
        this.replacePreview = null
        this._replaceIdentity = null
        this.replaceNotice = uiMessage('Undo stopped. {restored} files restored; {remaining} files remain in Undo. {reason}', {
          restored, remaining: this.lastReplaceUndo.length, reason: this.replaceFailureMessage(error, error.replacePath || currentPath, true)
        })
      }
    } finally {
      this.replacing = false
      this.update()
    }
  }

  async openResult (result) {
    const identity = this._captureWorkspaceIdentity()
    const epoch = this._workspaceEpoch
    try {
      const opened = await this.fileManager.open(result.path)
      if (!this._isSearchContextCurrent(identity, epoch)) return
      if (opened === false) throw new Error('The file could not be opened.')
    } catch (error) {
      if (!this._isSearchContextCurrent(identity, epoch)) return
      // Results can outlive a file rename/delete. Keep this a recoverable
      // search state instead of an unhandled rejection and silent click.
      this.updateState({ error: { type: 'open', uiMessage: uiMessage('Could not open {path}. Refresh the search results and try again.', { path: result.path }) } })
      return
    }
    this.editor.gotoLine(result.line - 1, result.column)
    if (this.editor.focus) this.editor.focus()
    const key = `${result.path}:${result.line}:${result.column}`
    this.flashKey = key
    this.update()
    window.setTimeout(() => {
      if (this.flashKey === key) {
        this.flashKey = ''
        this.update()
      }
    }, 200)
  }

  useHistory (query) {
    this.query = query
    this.showHistory = false
    this.runSearchNow()
  }

  saveHistory (query) {
    this.history = this.loadHistory()
    this.history = [query].concat(this.history.filter((item) => item !== query)).slice(0, 5)
    const key = this.historyKey()
    if (key) try { window.localStorage.setItem(key, JSON.stringify(this.history)) } catch (error) { logGlobalSearchStorageError('save', error) }
  }

  historyKey () {
    const { provider, context } = this._captureWorkspaceIdentity()
    const workspace = (context && context.workspace) || (provider && provider.workspace)
    // Do not mix unidentified/localhost sessions or inherit legacy global history.
    return workspace ? `${HISTORY_KEY}.workspace.${encodeURIComponent(workspace)}` : null
  }

  loadHistory () {
    try {
      const key = this.historyKey()
      const history = JSON.parse((key && window.localStorage.getItem(key)) || '[]')
      return Array.isArray(history) ? history.filter((item) => typeof item === 'string').slice(0, 5) : []
    } catch (error) {
      logGlobalSearchStorageError('load', error)
      return []
    }
  }

  clearHistory () {
    this.history = []
    const key = this.historyKey()
    if (key) try { window.localStorage.removeItem(key) } catch (error) { logGlobalSearchStorageError('clear', error) }
    this.update()
  }
}

module.exports = GlobalSearchPanel
