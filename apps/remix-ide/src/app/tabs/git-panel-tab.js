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

import { ViewPlugin } from '@remixproject/engine-web'
import * as packageJson from '../../../../../package.json'
import * as githubAuth from '../../lib/github-auth'

const { html: yo, i18nText } = require('../../../../../libs/remix-ui/i18n/dom')
const { helpTooltip } = require('../../../../../libs/remix-ui/helper-tooltip')
const { uiMessage, isUiMessage } = require('../../../../../libs/remix-ui/i18n/runtime')
const { uiError, uiErrorMessage } = require('../../../../../libs/remix-ui/i18n/messages')
const csjs = require('csjs-inject')
const { normalizeGithubRemoteUrl, redactRemoteUrl } = require('../../lib/git-url-security')

// Every dGitProvider call routes through isomorphic-git over BrowserFS. A wedged
// op (a corrupt index, a stuck BrowserFS read) never settles, so the awaiting
// button hangs forever with no feedback — the same zombie-bridge shape the
// wallet adapter solves with its connect timeout. Bound each call against a
// timer that REJECTS so the caller's catch/finally always runs and the busy
// guard releases. Generous: a real slow op (large repo, big diff) must never be
// cut short — only a genuinely dead op trips it. Network ops (clone/pull/push/
// fetch of a real repository over the CORS proxy) legitimately run for minutes,
// so they get a much longer budget than local index ops. NOTE: the timer cannot
// CANCEL the underlying op — a timed-out operation may still complete in the
// background. Checkout/pull therefore keep their editor safety lock and tell
// the user to reload rather than pretending it is safe to resume writes.
const GIT_OP_TIMEOUT_MS = 60000
const GIT_NETWORK_OP_TIMEOUT_MS = 300000
const GIT_NETWORK_OPS = ['clone', 'fetchRemote', 'pullRemote', 'pushRemote']
const GIT_AUTHOR_STORAGE_KEY = 'tronide.git.author'
const { isGeneratedGitPath } = require('../../lib/git-review')
const GIT_WORKSPACE_TIMEOUT_MESSAGE = 'Git could not read the active workspace yet. File Explorer may still be starting. Retry after it is ready.'

function readGitAuthor () {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(GIT_AUTHOR_STORAGE_KEY) || '{}')
    return {
      name: typeof parsed.name === 'string' ? parsed.name.slice(0, 100) : '',
      email: typeof parsed.email === 'string' ? parsed.email.slice(0, 200) : ''
    }
  } catch (e) {
    return { name: '', email: '' }
  }
}

function githubAuthor () {
  const login = String(githubAuth.getLogin() || '').trim()
  return login ? { name: login, email: `${login}@users.noreply.github.com` } : { name: '', email: '' }
}

function withTimeout (promise, ms, label) {
  let timer
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error((label || 'Git operation') + ' timed out after ' + Math.round(ms / 1000) + 's')), ms)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

function isWorkspaceIdentityTimeout (error) {
  const message = String((error && error.message) || error || '')
  return /workspaceidentity/i.test(message) && /timeout|timed out/i.test(message)
}

const icon = 'assets/img/git.svg'

const profile = {
  name: 'gitPanel',
  displayName: 'Git',
  methods: ['aiClone'],
  events: [],
  icon,
  description: 'Local Git version control for the current workspace.',
  // 'fileexplorer' groups the icon with the workspace tools; vertical-icons
  // only has a fixed set of kind buckets (no 'git' section) and would throw
  // on appendChild for an unknown kind.
  kind: 'fileexplorer',
  location: 'sidePanel',
  documentation: 'https://developers.tron.network/docs/tron-ide',
  version: packageJson.version
}

const css = csjs`
  .container {
    color: var(--text);
    padding: 0 16px 20px;
  }
  .reviewButton { text-align: left; width: 100%; color: var(--text); background: none; border-top: 0; border-right: 0; border-bottom: 0; }
  .intro {
    border: 1px solid var(--light);
    border-left: 4px solid #C8302D;
    background: var(--body-bg);
    padding: 10px 12px;
    margin-bottom: 12px;
    line-height: 1.4;
    font-size: 0.85rem;
  }
  .section {
    margin-bottom: 16px;
  }
  .sectionTitle {
    font-weight: 600;
    margin-bottom: 6px;
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 2px 0;
    font-size: 0.82rem;
  }
  .statusCode {
    font-family: monospace;
    width: 22px;
    flex-shrink: 0;
  }
  .filePath {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
    flex: 1;
  }
  .commitBox {
    width: 100%;
    margin-bottom: 6px;
  }
  .logEntry {
    border-left: 2px solid var(--secondary);
    padding: 2px 0 6px 8px;
    margin-bottom: 4px;
    font-size: 0.8rem;
  }
  .logMsg { font-weight: 500; }
  .logMeta { color: var(--text-info); font-size: 0.74rem; }
  .muted { color: var(--text-info); font-size: 0.82rem; }
  .remoteInput {
    width: 100%;
    margin-bottom: 6px;
    font-size: 0.82rem;
  }
  .fieldLabel {
    display: block;
    color: var(--text-info);
    font-size: 0.76rem;
    margin: 5px 0 3px;
  }
  .authorRow {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 4px;
    margin: 4px 0 8px;
  }
  .btnRow {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
    margin-top: 4px;
  }
  .statusRow {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .statusRetry {
    flex-shrink: 0;
  }
  .remoteUrl {
    font-family: monospace;
    font-size: 0.76rem;
    word-break: break-all;
    color: var(--text-info);
    margin-bottom: 6px;
  }
`

export class GitPanelTab extends ViewPlugin {
  constructor () {
    super(profile)
    const savedAuthor = readGitAuthor()
    const suggestedAuthor = githubAuthor()
    this.el = null
    this._refreshGeneration = 0
    this._refreshPromise = null
    this._refreshQueued = false
    this._githubConnectionListenerInstalled = false
    this._onSidePanelFocusChanged = (name) => {
      // File-manager events keep the open panel reactive, but a hidden panel
      // can miss direct filesystem/plugin mutations. Git users expect a fresh
      // worktree snapshot whenever they return to the view.
      if (name === profile.name) this.refresh().catch((e) => console.error('[gitPanel] refresh failed:', e))
    }
    this._onGithubConnectionChanged = () => {
      if (!this.state.authorName && !this.state.authorEmail) {
        const suggested = githubAuthor()
        Object.assign(this.state, { authorName: suggested.name, authorEmail: suggested.email })
      }
      this.update()
    }
    this.state = {
      // Every rendered row/button is a snapshot of this exact workspace. Keep
      // it blank until refresh publishes an identity-checked snapshot so a
      // delayed refresh from workspace A can never drive an action in B.
      workspaceIdentity: '',
      initialized: false,
      currentBranch: '',
      branches: [],
      localBranches: [],
      remoteBranches: [],
      hasHead: false,
      unstaged: [],
      staged: [],
      log: [],
      historyDepth: 12,
      hasMoreHistory: false,
      status: '',
      refreshRetry: false,
      refreshNotice: false,
      loading: true,
      busy: false,
      remotes: [],
      // Mirrors the commit-message textarea. The panel re-renders on every
      // status/busy change AND on the debounced reactive refresh (editor
      // autosave fires fileSaved every few seconds), and yo-yo's morphdom
      // resets an uncontrolled TEXTAREA to the template's value on each
      // update — without this mirror the user's half-typed message is wiped.
      commitMsg: '',
      authorName: savedAuthor.name || suggestedAuthor.name,
      authorEmail: savedAuthor.email || suggestedAuthor.email
    }
  }

  // True when this tab has an opaque BFF session. Push/Pull/private-clone need
  // it; we only point users at the existing Connect GitHub flow rather than
  // reimplementing authentication here.
  _hasGithubToken () {
    try { return githubAuth.isConnected() } catch (e) { return false }
  }

  // The first remote's URL (origin if present), or '' if no remote configured.
  _remoteUrl () {
    if (!this.state.remotes.length) return ''
    const origin = this.state.remotes.find((r) => r.remote === 'origin')
    return redactRemoteUrl((origin || this.state.remotes[0]).url || '')
  }

  // Build a GitHub compare/PR URL for the current branch from an https/ssh
  // remote URL. Returns '' if it isn't a github.com remote.
  _prUrl () {
    const url = this._remoteUrl()
    const branch = this.state.currentBranch
    if (!url || !branch || !this.state.hasHead) return ''
    // match git@github.com:owner/repo(.git) or https://github.com/owner/repo(.git)
    const m = url.match(/github\.com[/:]([^/]+)\/([^/]+?)(?:\.git)?\/?$/)
    if (!m) return ''
    return `https://github.com/${m[1]}/${m[2]}/compare/${encodeURIComponent(branch)}?expand=1`
  }

  // Single in-flight guard for write ops: disables the action buttons while a
  // call is live and ALWAYS releases in finally (even on error/timeout) so a
  // wedged op can never leave the panel permanently stuck. Returns false if an
  // op is already running so callers can bail without double-firing.
  async _runOp (label, fn) {
    if (this.state.busy) return false
    this.state.busy = true
    this.update()
    try {
      await fn()
      return true
    } catch (e) {
      this.setStatus(uiMessage('{action} failed: {error}', { action: uiMessage(label), error: uiErrorMessage(e) }))
      return false
    } finally {
      this.state.busy = false
      this.update()
    }
  }

  _git (method, ...args) {
    const ms = GIT_NETWORK_OPS.includes(method) ? GIT_NETWORK_OP_TIMEOUT_MS : GIT_OP_TIMEOUT_MS
    return withTimeout(this.call('dGitProvider', method, ...args), ms, 'Git ' + method).catch((error) => {
      if ((method === 'checkout' || method === 'pullRemote') && /timed out/i.test(String((error && error.message) || error))) {
        error.message += ' The underlying operation cannot be cancelled safely; reload TronIDE if the editor remains protected.'
      }
      throw error
    })
  }

  render () {
    try {
      if (this.el) return this.el
      this.el = this.renderComponent()
      return this.el
    } catch (e) {
      console.error('[gitPanel] render failed:', e)
      this.el = yo`<div class="${css.container}">${i18nText('Git panel failed to render.')}</div>`
      return this.el
    }
  }

  onActivation () {
    // never let panel bootstrapping reject the activation chain
    setTimeout(() => { this.refresh().catch((e) => console.error('[gitPanel] refresh failed:', e)) }, 0)
    if (!this._githubConnectionListenerInstalled) {
      window.addEventListener('tronideGithubConnectionChanged', this._onGithubConnectionChanged)
      this._githubConnectionListenerInstalled = true
    }
    // Keep the panel reactive: it was previously only refreshed on activation /
    // after a git op, so an edit saved while the panel was open never showed as
    // dirty, and a workspace switch (incl. a freshly cloned one) showed stale
    // state. Refresh (debounced) on file saves, tree changes, and ws switches.
    const debouncedRefresh = () => {
      if (this._reactiveTimer) clearTimeout(this._reactiveTimer)
      this._reactiveTimer = setTimeout(() => { this.refresh().catch(() => {}) }, 500)
    }
    this.off('sidePanel', 'focusChanged')
    this.on('sidePanel', 'focusChanged', this._onSidePanelFocusChanged)
    this.on('fileManager', 'fileSaved', debouncedRefresh)
    // Direct provider overwrites (for example File Explorer upload-overwrite)
    // emit fileChanged -> currentFileChanged rather than fileSaved.
    this.on('fileManager', 'currentFileChanged', debouncedRefresh)
    this.on('fileManager', 'fileAdded', debouncedRefresh)
    this.on('fileManager', 'fileRemoved', debouncedRefresh)
    this.on('fileManager', 'fileRenamed', debouncedRefresh)
    // Git mutations can change only the index or refs and therefore emit no
    // fileManager event. This also covers AI/direct provider calls while the
    // panel is already visible.
    this.on('dGitProvider', 'gitChanged', debouncedRefresh)
    this.on('filePanel', 'setWorkspace', () => {
      // The file-panel event and the provider switch are not atomic. Invalidate
      // the old snapshot immediately, then let the debounce read the new one.
      // Mutation handlers also compare their live context with this identity,
      // so there is no clickable stale-A -> mutate-B window.
      this._refreshGeneration++
      Object.assign(this.state, {
        workspaceIdentity: '',
        initialized: false,
        currentBranch: '',
        branches: [],
        localBranches: [],
        remoteBranches: [],
        hasHead: false,
        unstaged: [],
        staged: [],
        log: [],
        historyDepth: 12,
        hasMoreHistory: false,
        remotes: [],
        // Operation feedback belongs to the workspace where it was produced.
        // Keeping it while the panel already renders another repository makes
        // a stale failure look like a problem in the newly selected workspace.
        status: '',
        refreshRetry: false,
        refreshNotice: false,
        loading: true,
        commitMsg: ''
      })
      this.update()
      debouncedRefresh()
    })
  }

  onDeactivation () {
    this.off('sidePanel', 'focusChanged')
    if (this._reactiveTimer) clearTimeout(this._reactiveTimer)
  }

  update () {
    if (this.el) yo.update(this.el, this.renderComponent())
  }

  setStatus (msg) {
    this.state.status = msg
    this.update()
    // Feedback must be visible even after the user has scrolled through history.
    const status = this.el && this.el.querySelector('[data-id="gitStatus"]')
    if (status) status.scrollIntoView({ block: 'nearest' })
  }

  async loadMoreHistory () {
    await this._runOp('Load more', async () => {
      this.state.historyDepth += 12
      await this.refresh()
    })
  }

  async refresh () {
    // Side-panel focus, file-manager events, and provider events can all land
    // in the same tick. Serialise those reads instead of queueing several
    // workspaceIdentity RPCs behind the engine's per-plugin timer. A request
    // arriving during a refresh schedules one follow-up pass for the latest
    // workspace without duplicating the in-flight calls.
    if (this._refreshPromise) {
      this._refreshQueued = true
      return this._refreshPromise
    }
    this._refreshPromise = (async () => {
      do {
        this._refreshQueued = false
        await this._refreshOnce()
      } while (this._refreshQueued)
    })()
    try {
      return await this._refreshPromise
    } finally {
      this._refreshPromise = null
      this._refreshQueued = false
    }
  }

  async _refreshOnce () {
    const generation = ++this._refreshGeneration
    let workspaceIdentity = ''
    try {
      workspaceIdentity = await this._git('workspaceIdentity')
      let branch = ''
      try {
        branch = await this._git('currentbranch')
      } catch (e) {
        branch = ''
      }
      const initialized = !!branch || await this._hasGit()
      if (!initialized) {
        await this._publishRefresh(generation, workspaceIdentity, {
          initialized: false,
          currentBranch: '',
          unstaged: [],
          staged: [],
          branches: [],
          localBranches: [],
          remoteBranches: [],
          hasHead: false,
          log: [],
          remotes: []
        })
        return
      }
      // status() may repair missing unborn HEAD metadata. Publish its new
      // branch, not the empty identity read before that repair.
      const currentBranch = branch || await this._git('currentbranch').catch(() => '') || ''
      const hasHead = await this._git('resolveref', { ref: 'HEAD' }).then((oid) => !!oid).catch(() => false)
      const localBranches = await this._git('branches').catch(() => [])
      const remotes = await this._git('listRemotes').catch(() => [])
      const origin = remotes.find((remote) => remote.remote === 'origin')
      const remoteName = origin ? origin.remote : (remotes[0] && remotes[0].remote)
      const listedRemoteBranches = remoteName
        ? await this._git('branches', { remote: remoteName }).catch(() => [])
        : []
      const remoteBranches = listedRemoteBranches.filter((name) => name && name !== 'HEAD')
      const branches = [...new Set([...localBranches, ...remoteBranches])]
      const matrix = await this._git('status', {}).catch(() => [])
      const unstaged = []
      const staged = []
      // statusMatrix row: [filepath, head, workdir, stage]. Git semantics: the
      // file has a STAGED part iff index differs from HEAD, and an UNSTAGED
      // part iff workdir differs from index — a file staged and then edited
      // again ([1,2,3]) legitimately appears in BOTH lists (like real git
      // status), so the staged snapshot stays visible and committable.
      for (const row of matrix) {
        const [filepath, head, workdir, stage] = row
        if (head === 1 && workdir === 1 && stage === 1) continue // unmodified
        // Each column describes a different delta. In mixed states such as a
        // staged deletion followed by a recreated worktree file ([1,2,0]), the
        // staged side is D while the unstaged side is A — one shared badge
        // would misrepresent what the next commit actually records.
        if (stage !== head) staged.push({ filepath, code: this._statusCode(head, stage) })
        if (workdir !== stage) unstaged.push({ filepath, code: this._statusCode(stage, workdir) })
      }
      const historyDepth = currentBranch === this.state.currentBranch ? this.state.historyDepth : 12
      const history = hasHead ? await this._git('log', { depth: historyDepth + 1, expectedWorkspace: workspaceIdentity, expectedBranch: currentBranch }) : []
      const log = history.slice(0, historyDepth)
      await this._publishRefresh(generation, workspaceIdentity, {
        initialized: true,
        currentBranch,
        hasHead,
        localBranches,
        remoteBranches,
        branches,
        remotes,
        unstaged,
        staged,
        log,
        historyDepth,
        hasMoreHistory: history.length > historyDepth
      })
    } catch (e) {
      // A superseded refresh must not replace the status/state of the newer
      // workspace. If this is still current, retain the last safe snapshot;
      // mutation handlers remain bound to its workspace+branch identity.
      if (generation === this._refreshGeneration) {
        this.state.loading = false
        const workspaceTimeout = isWorkspaceIdentityTimeout(e)
        this.state.refreshRetry = workspaceTimeout
        this.state.refreshNotice = true
        this.setStatus(workspaceTimeout
          ? uiMessage(GIT_WORKSPACE_TIMEOUT_MESSAGE)
          : uiMessage('Git refresh failed: {error}', { error: uiErrorMessage(e) }))
      }
    }
  }

  async _publishRefresh (generation, workspaceIdentity, snapshot) {
    if (generation !== this._refreshGeneration) return false
    let liveWorkspace
    try {
      liveWorkspace = await this._git('workspaceIdentity')
    } catch (e) {
      // A workspace switch supersedes this snapshot and should stay silent;
      // otherwise surface the same actionable timeout fallback as the initial
      // identity read instead of leaving the panel in an endless loading state.
      if (generation !== this._refreshGeneration) return false
      throw e
    }
    if (generation !== this._refreshGeneration || liveWorkspace !== workspaceIdentity) return false
    const refreshFeedback = this.state.refreshNotice ? { status: '', refreshRetry: false, refreshNotice: false } : {}
    Object.assign(this.state, snapshot, { workspaceIdentity, loading: false }, refreshFeedback)
    this.update()
    return true
  }

  retryRefresh () {
    this.state.loading = true
    this.state.refreshRetry = false
    this.state.refreshNotice = true
    this.state.status = uiMessage('Refreshing Git…')
    this.update()
    this.refresh().catch((e) => console.error('[gitPanel] refresh retry failed:', e))
  }

  renderStatus () {
    const s = this.state
    if (!s.status) return ''
    return yo`
      <div class="${css.muted} ${css.statusRow} mt-2" data-id="gitStatus" role="status" aria-live="polite">
        <span>${isUiMessage(s.status) ? i18nText(s.status) : s.status}</span>
        ${s.refreshRetry ? yo`<button class="btn btn-sm btn-link p-0 ${css.statusRetry}" data-id="gitRefreshRetry" type="button" title="${i18nText('Retry')}" onclick=${() => this.retryRefresh()}>${i18nText('Retry')}</button>` : ''}
      </div>`
  }

  async _hasGit () {
    try {
      const files = await this._git('status', {})
      return Array.isArray(files)
    } catch (e) {
      return false
    }
  }

  _statusCode (from, to) {
    if (from === 0 && to !== 0) return 'A'
    if (from !== 0 && to === 0) return 'D'
    if (from !== to) return 'M'
    return '?'
  }

  _isDirtyRow (row) {
    const [, head, workdir, stage] = row
    return stage !== head || workdir !== stage
  }

  async _gitMutationContext () {
    const workspace = await this._git('workspaceIdentity')
    let branch = ''
    try {
      const current = await this._git('currentbranch', {})
      branch = (current && current.name) || (typeof current === 'string' ? current : '')
    } catch (e) { branch = '' }
    let remotes = []
    try { remotes = await this._git('listRemotes') || [] } catch (e) { remotes = [] }
    const remote = remotes.find((entry) => entry && entry.remote === 'origin') || remotes[0]
    return {
      workspace,
      branch,
      remote: remote && remote.remote && remote.url
        ? { name: remote.remote, url: redactRemoteUrl(remote.url) }
        : null
    }
  }

  _withGitContext (cmd, context) {
    return { ...cmd, expectedWorkspace: context.workspace, expectedBranch: context.branch }
  }

  _withGitRemoteContext (cmd, context) {
    return { ...this._withGitContext(cmd, context), expectedRemote: context.remote }
  }

  _requireRenderedGitContext (context, action) {
    const renderedBranch = this.state.currentBranch || ''
    if (context && this.state.workspaceIdentity &&
      context.workspace === this.state.workspaceIdentity &&
      context.branch === renderedBranch) return true

    this.setStatus(uiMessage('Workspace or branch changed before {action}. Git was refreshed; nothing was changed.', { action: uiMessage(action) }))
    this.refresh().catch(() => {})
    return false
  }

  async _requireCleanWorktree (action) {
    let matrix
    try {
      await this.call('fileManager', 'saveCurrentFileChecked')
      matrix = await this._git('status', {})
    } catch (e) {
      this.setStatus(uiMessage('Could not verify that the working tree is clean. {action} cancelled; retry after refreshing Git.', { action: uiMessage(action) }))
      return false
    }
    if (matrix.some((row) => this._isDirtyRow(row))) {
      this.setStatus(uiMessage('Commit or discard all changes before {action}. Staging alone does not protect changes during this operation.', { action: uiMessage(action.toLowerCase()) }))
      return false
    }
    return true
  }

  async _stageStatusRow (row, context) {
    const [filepath, , workdir, stage] = row
    if (!filepath || workdir === stage) return
    // `git.add` cannot stage a missing worktree path. Removing the index entry
    // is how Git records both a tracked deletion ([1,0,1]) and a staged-new
    // file that was deleted again ([0,0,3]).
    await this._git(workdir === 0 && stage !== 0 ? 'rm' : 'add', this._withGitContext({ filepath }, context))
  }

  async doInit () {
    this.setStatus(uiMessage('Initializing repository…'))
    await this._runOp('Init', async () => {
      const context = await this._gitMutationContext().catch(() => null)
      if (!this._requireRenderedGitContext(context, 'initializing')) return
      await this._git('init', context ? this._withGitContext({}, context) : {})
      this.setStatus(uiMessage('Repository initialized.'))
      await this.refresh()
    })
  }

  stage (filepath) { return this._reviewUI('stage', 'Stage', filepath) }
  unstage (filepath) { return this._reviewUI('unstage', 'Unstage', filepath) }
  stageAll () { return this._reviewUI('stageAll', 'Stage all') }
  doCommit () { return this._reviewUI('doCommit', 'Commit') }

  createBranch () { return this._reviewUI('createBranch', 'New branch') }

  unstageAll () { return this._reviewUI('unstageAll', 'Unstage all') }

  async _reviewUI (method, label, ...args) {
    const opener = document.activeElement
    const context = { workspace: this.state.workspaceIdentity, branch: this.state.currentBranch }
    let review
    const loaded = await this._runOp(label, async () => {
      review = await withTimeout(import(/* webpackChunkName: "git-review-ui" */ './git-review-ui'), GIT_OP_TIMEOUT_MS, label)
    })
    if (loaded && this._requireRenderedGitContext(context, 'opening Git details')) {
      // Loading disables the opener and blurs it before the modal captures focus.
      if (document.activeElement === document.body && opener?.isConnected && !opener.disabled) opener.focus()
      return review[method].call(this, css, ...args)
    }
  }

  editRemote () { return this._reviewUI('editRemote', 'Edit remote') }
  reviewFile (filepath, staged) { return this._reviewUI('reviewFile', 'Diff', filepath, staged) }
  reviewCommit (oid) { return this._reviewUI('reviewCommit', 'Commit details', oid) }

  async switchBranch (ref) {
    if (!ref || (ref === this.state.currentBranch && this.state.hasHead)) return
    let context
    try { context = await this._gitMutationContext() } catch (e) { return this.setStatus(uiMessage('Could not identify the Git workspace. Branch switch cancelled.')) }
    if (!this._requireRenderedGitContext(context, 'switching branches')) return
    // Do not offer a dangerous "continue anyway" path. isomorphic-git 1.36
    // protects some unstaged edits, but silently overwrites staged changes and
    // unstaged deletions during checkout. With no stash UI, clean-only is the
    // only data-safe branch-switch policy.
    if (!await this._requireCleanWorktree('Switch branch')) return
    const doSwitch = async () => {
      const ok = await this._runOp('Checkout', async () => {
        await this._git('checkout', this._withGitContext({ ref }, context))
        this.setStatus(uiMessage('Switched to {branch}', { branch: ref }))
        await this.refresh()
      })
      // re-sync the panel after a failed/timed-out checkout so the branch
      // select reflects the real (unchanged) HEAD rather than the picked option
      if (!ok) await this.refresh().catch(() => {})
    }
    await doSwitch()
  }

  // --- Remote (GitHub) operations -------------------------------------------
  // All route through _git() so the timeout + busy guard apply, and surface
  // failures via setStatus rather than hanging silently.

  _repoNameFromUrl (url) {
    const base = String(url).trim().replace(/\.git$/i, '').replace(/\/+$/, '').split('/').pop() || 'cloned-repo'
    return base.replace(/[^A-Za-z0-9_-]/g, '-') || 'cloned-repo'
  }

  async _uniqueWorkspaceName (base) {
    let list = []
    try { list = await this.call('filePanel', 'getWorkspaces') } catch (e) { list = [] }
    const names = (Array.isArray(list) ? list : []).map((w) => (w && (w.name || w)) || '')
    if (!names.includes(base)) return base
    let i = 2
    while (names.includes(`${base}-${i}`)) i++
    return `${base}-${i}`
  }

  // Validate a clone URL (https only). Returns the trimmed url or throws with a
  // user-facing message — shared by the UI and the AI tool.
  _validateCloneUrl (raw) {
    try { return normalizeGithubRemoteUrl(String(raw || '')) } catch (e) {
      if (!String(raw || '').trim()) throw uiError('Enter a repository URL to clone.')
      throw e
    }
  }

  // Core clone: create a fresh empty workspace, clone into it, and roll back
  // to the previous workspace on failure. Returns the new workspace name, or
  // throws with an actionable message. Shared by doClone (UI) and aiClone.
  async _cloneUrl (url, transitionId) {
    const { cloneUrl } = await import(/* webpackChunkName: "git-clone-workflow" */ './git-clone-workflow')
    return cloneUrl.call(this, url, transitionId)
  }

  async doClone () {
    const input = this.el && this.el.querySelector('[data-id="gitCloneUrl"]')
    let url
    // Validate the URL BEFORE creating any workspace: a typo must not strand
    // the user in a junk empty workspace.
    try { url = this._validateCloneUrl(input ? input.value : '') } catch (e) { return this.setStatus(uiErrorMessage(e)) }
    await this._runOp('Clone', async () => { await this._cloneUrl(url) })
  }

  // Programmatic clone for the AI assistant. Validates the URL, then runs the
  // same workspace-create → clone → rollback flow as the panel button.
  async aiClone ({ url, transitionId } = {}) {
    let clean
    try { clean = this._validateCloneUrl(url) } catch (e) { return { ok: false, message: (e && e.message) || String(e) } }
    if (this.state.busy) return { ok: false, message: 'A git operation is already running — wait for it to finish.' }
    this.state.busy = true
    this.update()
    try {
      const name = await this._cloneUrl(clean, this.currentRequest?.from === 'aiPanel' ? transitionId : null)
      return { ok: true, workspace: name }
    } catch (e) {
      return { ok: false, message: (e && e.message) || String(e) }
    } finally {
      this.state.busy = false
      this.update()
    }
  }

  doAddRemote () { return this._reviewUI('doAddRemote', 'Add remote') }
  doFetch () { return this._reviewUI('doFetch', 'Fetch') }
  doPull () { return this._reviewUI('doPull', 'Pull') }
  doPush (...args) { return this._reviewUI('doPush', 'Push', ...args) }
  confirmForcePush () { return this._reviewUI('confirmForcePush', 'Force push') }

  openPR () {
    const url = this._prUrl()
    if (!url) return this.setStatus(uiMessage('No GitHub remote configured for a pull request.'))
    try { window.open(url, '_blank', 'noopener') } catch (e) { this.setStatus(uiMessage('Could not open PR page: {error}', { error: uiErrorMessage(e) })) }
  }

  renderRemoteSection () {
    const s = this.state
    const remoteUrl = this._remoteUrl()
    const connected = this._hasGithubToken()
    const prUrl = this._prUrl()
    const needsHead = !s.hasHead
    const syncDisabled = s.busy || needsHead
    return yo`
      <div class="${css.section}" data-id="gitRemoteSection">
        <div class="${css.sectionTitle}"><span>${i18nText('Remote')}</span>${remoteUrl ? yo`<button class="btn btn-sm btn-link p-0" data-id="gitEditRemote" ${s.busy ? 'disabled' : ''} onclick=${() => this.editRemote()}>${i18nText('Edit')}</button>` : ''}</div>
        ${!connected ? yo`<div class="${css.muted}" data-id="gitRemoteAuthHint">${i18nText('Not connected to GitHub. Use Connect GitHub in the top bar to push, pull or clone private repositories.')}</div>` : ''}
        ${remoteUrl
          ? yo`
            <div class="${css.remoteUrl}" data-id="gitRemoteUrl" title="${remoteUrl}">${remoteUrl}</div>
            <div class="${css.btnRow}">
              <button class="btn btn-sm btn-primary py-0" data-id="gitPush" ${syncDisabled ? 'disabled' : ''} data-i18n-title="${needsHead ? 'Check out a branch or create the first commit before pushing.' : ''}" title="${needsHead ? 'Check out a branch or create the first commit before pushing.' : ''}" onclick=${() => this.doPush(false)}>${i18nText('Push')}</button>
              <button class="btn btn-sm btn-outline-secondary py-0" data-id="gitPull" ${syncDisabled ? 'disabled' : ''} data-i18n-title="${needsHead ? 'Check out a branch or create the first commit before pulling.' : ''}" title="${needsHead ? 'Check out a branch or create the first commit before pulling.' : ''}" onclick=${() => this.doPull()}>${i18nText('Pull')}</button>
              <button class="btn btn-sm btn-outline-secondary py-0" data-id="gitFetch" ${s.busy ? 'disabled' : ''} onclick=${() => this.doFetch()}>${i18nText('Fetch')}</button>
              <button class="btn btn-sm btn-outline-warning py-0" data-id="gitForcePush" ${syncDisabled ? 'disabled' : ''} data-i18n-title="${needsHead ? 'Check out a branch or create the first commit before force pushing.' : ''}" title="${needsHead ? 'Check out a branch or create the first commit before force pushing.' : ''}" onclick=${() => this.confirmForcePush()}>${i18nText('Force push')}</button>
              ${prUrl ? yo`<a class="btn btn-sm btn-link py-0" data-id="gitOpenPR" href="${prUrl}" target="_blank" rel="noopener">${i18nText('Open PR')}</a>` : ''}
            </div>`
          : yo`
            <div class="${css.muted}" data-id="gitNoRemote">${i18nText('No remote configured. Add one to push/pull, or clone a repository.')}</div>
            <label class="${css.fieldLabel}" for="gitAddRemoteUrl">${i18nText('Remote repository URL')}</label>
            <input id="gitAddRemoteUrl" data-i18n-aria-label="Remote repository URL" aria-label="Remote repository URL" class="form-control ${css.remoteInput}" type="url" placeholder="https://github.com/owner/repo.git" data-id="gitAddRemoteUrl" />
            <div class="${css.btnRow}">
              <button class="btn btn-sm btn-outline-primary py-0" data-id="gitAddRemote" ${s.busy ? 'disabled' : ''} onclick=${() => this.doAddRemote()}>${i18nText('Add remote')}</button>
            </div>`}
      </div>`
  }

  renderComponent () {
    const s = this.state

    if (!s.initialized) {
      return yo`
        <div class="${css.container}" data-id="gitPanel">
          <div class="${css.intro}">${i18nText('Initialize or clone a repository to start.')}${helpTooltip('Local Git for this workspace, plus Clone / Push / Pull with a remote GitHub repository. Track changes, commit, switch branches, and sync — in the browser.')}</div>
          ${this.renderCloneSection()}
          <button class="btn btn-sm btn-outline-secondary" data-id="gitInit" ${s.busy || s.loading ? 'disabled' : ''} onclick=${() => this.doInit()}>${s.busy ? i18nText('Working…') : (s.loading ? i18nText('Loading Git…') : i18nText('Initialize empty Git repository'))}</button>
          ${this.renderStatus()}
        </div>`
    }

    return this.renderInitialized()
  }

  // Clone is reachable in BOTH states: every Remix workspace is auto-git-inited,
  // so a "clone only when uninitialized" affordance would never appear. Cloning
  // always targets a fresh workspace (see doClone), so it is safe to offer here.
  renderCloneSection () {
    const s = this.state
    const cloneConnected = this._hasGithubToken()
    return yo`
      <div class="${css.section}">
        <div class="${css.sectionTitle}"><span>${i18nText('Clone a repository')}</span></div>
        <label class="${css.fieldLabel}" for="gitCloneUrl">${i18nText('Repository URL to clone')}</label>
        <input id="gitCloneUrl" data-i18n-aria-label="Repository URL to clone" aria-label="Repository URL to clone" class="form-control ${css.remoteInput}" type="url" placeholder="https://github.com/owner/repo.git" data-id="gitCloneUrl" />
        <div class="${css.muted}">${i18nText('Clones into a new workspace.')}${helpTooltip('Clones into a new workspace. For private repositories, use Connect GitHub in the top bar first.', { dataId: 'gitCloneHelp' })}</div>
        ${!cloneConnected ? yo`<div class="${css.muted}" data-id="gitCloneAuthHint">${i18nText('Clones into a new workspace. For private repositories, use Connect GitHub in the top bar first.')}</div>` : ''}
        <div class="${css.btnRow}">
          <button class="btn btn-sm btn-primary" data-id="gitClone" ${s.busy || s.loading ? 'disabled' : ''} onclick=${() => this.doClone()}>${s.busy ? i18nText('Working…') : (s.loading ? i18nText('Loading…') : i18nText('Clone'))}</button>
        </div>
      </div>`
  }

  renderInitialized () {
    const s = this.state
    const branchPlaceholder = s.remoteBranches.length ? 'Select a remote branch…' : 'No branches yet'
    const generatedUnstaged = s.unstaged.filter(file => isGeneratedGitPath(file.filepath))
    const sourceUnstaged = s.unstaged.filter(file => !isGeneratedGitPath(file.filepath))
    const generatedUnstagedCount = generatedUnstaged.length

    const fileRow = (f, action, actionLabel, actionId) => yo`
      <div class="${css.row}" data-id="gitFileRow">
        <span class="${css.statusCode} badge badge-secondary">${f.code}</span>
        <button class="btn btn-sm btn-link p-0 ${css.filePath}" data-id="gitReviewFile" title="${f.filepath}" ${s.busy ? 'disabled' : ''} onclick=${() => this.reviewFile(f.filepath, actionId === 'gitUnstageFile')}>${f.filepath}</button>
        <button class="btn btn-sm btn-link p-0" data-id="${actionId}" ${s.busy ? 'disabled' : ''} onclick=${() => action(f.filepath)}>${i18nText(actionLabel)}</button>
      </div>`

    return yo`
      <div class="${css.container}" data-id="gitPanel">
        ${this.renderStatus()}
        <div class="${css.section}">
          <div class="${css.sectionTitle}">
            <span>${i18nText('Branch')}</span>
            <button class="btn btn-sm btn-outline-secondary py-0" data-id="gitNewBranch" ${s.busy || !s.hasHead ? 'disabled' : ''} data-i18n-title="${!s.hasHead ? 'Create the first commit or check out a remote branch first.' : ''}" title="${!s.hasHead ? 'Create the first commit or check out a remote branch first.' : ''}" onclick=${() => this.createBranch()}>${i18nText('+ New')}</button>
          </div>
          <label class="sr-only" for="gitBranchSelect">${i18nText('Current Git branch')}</label>
          <select id="gitBranchSelect" data-i18n-aria-label="Current Git branch" aria-label="Current Git branch" class="form-control custom-select" data-id="gitBranchSelect" ${s.busy || !s.branches.length ? 'disabled' : ''} onchange=${(e) => this.switchBranch(e.target.value)}>
            ${!s.hasHead ? yo`<option value="" selected disabled>${i18nText(branchPlaceholder)}</option>` : ''}
            <optgroup label="Local branches" data-i18n-label="Local branches">${s.localBranches.map((b) => yo`<option value="${b}" ${s.hasHead && b === s.currentBranch ? 'selected' : ''}>${b}</option>`)}</optgroup>
            <optgroup label="Remote branches" data-i18n-label="Remote branches">${s.remoteBranches.filter(b => !s.localBranches.includes(b)).map(b => yo`<option value="${b}">${(s.remotes.find(r => r.remote === 'origin') || s.remotes[0] || {}).remote}/${b}</option>`)}</optgroup>
          </select>
          ${!s.hasHead ? yo`<div class="${css.muted} mt-1" data-id="gitBranchHint">${s.remoteBranches.length ? i18nText('Select a remote branch to check it out.') : i18nText('Create the first commit before creating another branch.')}</div>` : ''}
        </div>

        ${this.renderRemoteSection()}

        ${this.renderCloneSection()}

        <div class="${css.section}">
          <div class="${css.sectionTitle}">
            <span>${i18nText('Changes ({count})', { count: s.unstaged.length })}</span>
            ${s.unstaged.length ? yo`<button class="btn btn-sm btn-link p-0" data-id="gitStageAll" data-i18n-title="${generatedUnstagedCount ? 'Generated and dependency files are skipped; stage them individually if needed.' : 'Stage all changes'}" title="${generatedUnstagedCount ? 'Generated and dependency files are skipped; stage them individually if needed.' : 'Stage all changes'}" ${s.busy ? 'disabled' : ''} onclick=${() => this.stageAll()}>${generatedUnstagedCount ? i18nText('Stage source files') : i18nText('Stage all')}</button>` : ''}
          </div>
          ${generatedUnstagedCount ? yo`<div class="${css.muted}" data-id="gitGeneratedFilesHint">${i18nText('Generated/dependency files excluded from bulk staging: {count}.', { count: generatedUnstagedCount })}</div>` : ''}
          ${sourceUnstaged.map(f => fileRow(f, p => this.stage(p), 'Stage', 'gitStageFile'))}
          ${generatedUnstagedCount ? yo`<details data-id="gitGeneratedFiles" open=${!!s.showGeneratedFiles} ontoggle=${event => { this.state.showGeneratedFiles = event.target.open }}>
            <summary class="${css.muted}">${i18nText('Generated/dependency files ({count})', { count: generatedUnstagedCount })}</summary>
            ${generatedUnstaged.map(f => fileRow(f, p => this.stage(p), 'Stage', 'gitStageFile'))}
          </details>` : ''}
          ${!s.unstaged.length ? yo`<div class="${css.muted}">${i18nText('No unstaged changes.')}</div>` : ''}
        </div>

        <div class="${css.section}">
          <div class="${css.sectionTitle}"><span>${i18nText('Staged ({count})', { count: s.staged.length })}</span>${s.staged.length ? yo`<button class="btn btn-sm btn-link p-0" data-id="gitUnstageAll" ${s.busy ? 'disabled' : ''} onclick=${() => this.unstageAll()}>${i18nText('Unstage all')}</button>` : ''}</div>
          ${s.staged.length ? s.staged.map((f) => fileRow(f, (p) => this.unstage(p), 'Unstage', 'gitUnstageFile')) : yo`<div class="${css.muted}">${i18nText('Nothing staged.')}</div>`}
          <div class="${css.authorRow}" data-id="gitAuthorFields">
            <label class="${css.fieldLabel}" for="gitAuthorName">${i18nText('Author name')}</label>
            <input id="gitAuthorName" class="form-control ${css.remoteInput}" type="text" maxlength="100" value=${s.authorName || ''} data-id="gitAuthorName" oninput=${(e) => { this.state.authorName = e.target.value }} />
            <label class="${css.fieldLabel}" for="gitAuthorEmail">${i18nText('Author email')}</label>
            <input id="gitAuthorEmail" class="form-control ${css.remoteInput}" type="email" maxlength="200" value=${s.authorEmail || ''} data-id="gitAuthorEmail" oninput=${(e) => { this.state.authorEmail = e.target.value }} />
          </div>
          <label class="${css.fieldLabel}" for="gitCommitMessage">${i18nText('Commit message')}</label>
          <textarea id="gitCommitMessage" data-i18n-aria-label="Commit message" aria-label="Commit message" class="form-control ${css.commitBox}" rows="2" data-i18n-placeholder="Commit message" placeholder="Commit message" data-id="gitCommitMessage" oninput=${(e) => { this.state.commitMsg = e.target.value }}>${s.commitMsg || ''}</textarea>
          <button class="btn btn-sm btn-primary" data-id="gitCommit" ${s.busy ? 'disabled' : ''} onclick=${() => this.doCommit()}>${s.busy ? i18nText('Working…') : i18nText('Commit')}</button>
        </div>

        <div class="${css.section}">
          <div class="${css.sectionTitle}"><span>${i18nText('History')}</span></div>
          ${s.log.length ? s.log.map((c) => yo`
            <button class="${css.logEntry} ${css.reviewButton}" data-id="gitLogEntry" title="Commit details" data-i18n-title="Commit details" ${s.busy ? 'disabled' : ''} onclick=${() => this.reviewCommit(c.oid)}>
              <div class="${css.logMsg}">${(c.commit && c.commit.message ? c.commit.message : '').trim() || i18nText('(no message)')}</div>
              <div class="${css.logMeta}">${(c.oid || '').slice(0, 7)} · ${c.commit && c.commit.author ? c.commit.author.name : ''} · ${c.commit && c.commit.author ? new Date(c.commit.author.timestamp * 1000).toLocaleDateString() : ''}</div>
            </button>`) : yo`<div class="${css.muted}">${i18nText('No commits yet.')}</div>`}
          ${s.hasMoreHistory ? yo`<button class="btn btn-sm btn-link p-0" data-id="gitLoadMoreHistory" ${s.busy ? 'disabled' : ''} onclick=${() => this.loadMoreHistory()}>${i18nText('Load more')}</button>` : ''}
        </div>

        ${s.busy ? yo`<div class="${css.muted}" data-id="gitBusy">${i18nText('Git operation in progress…')}</div>` : ''}
      </div>`
  }
}
