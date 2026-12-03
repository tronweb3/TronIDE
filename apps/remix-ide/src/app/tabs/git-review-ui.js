/* Copyright © 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
require('./git-review-locales')
const { html: yo, i18nText } = require('../../../../../libs/remix-ui/i18n/dom')
const { uiMessage } = require('../../../../../libs/remix-ui/i18n/runtime')
const { uiError, uiErrorMessage } = require('../../../../../libs/remix-ui/i18n/messages')
const modalDialog = require('../ui/modaldialog')
const { normalizeGithubRemoteUrl } = require('../../lib/git-url-security')
const { isGeneratedGitPath } = require('../../lib/git-review')
const { lineDiff } = require('../../lib/git-line-diff')
const githubAuth = require('../../lib/github-auth')

const reviewCss = require('csjs-inject')`
  .reviewText { max-height: 55vh; overflow: auto; white-space: pre-wrap; word-break: break-word; font-size: 0.8rem; }
  .added { color: var(--success); }
  .removed { color: var(--danger); }
`

function commitAuthor () {
  const nameInput = this.el && this.el.querySelector('[data-id="gitAuthorName"]')
  const emailInput = this.el && this.el.querySelector('[data-id="gitAuthorEmail"]')
  const login = String(githubAuth.getLogin() || '').trim()
  const suggested = login ? { name: login, email: `${login}@users.noreply.github.com` } : { name: '', email: '' }
  const name = String((nameInput && nameInput.value) || this.state.authorName || suggested.name || '').trim()
  const email = String((emailInput && emailInput.value) || this.state.authorEmail || suggested.email || '').trim()
  if (!name || !email) throw uiError('Enter a Git author name and email before committing or pulling.')
  if (name.length > 100 || /[\r\n\0]/.test(name)) throw uiError('Git author name must be 100 characters or fewer and stay on one line.')
  if (email.length > 200 || /[\r\n\0]/.test(email) || !/^[^\s@]+@[^\s@]+$/.test(email)) throw uiError('Enter a valid Git author email address.')
  const author = { name, email }
  Object.assign(this.state, { authorName: name, authorEmail: email })
  try { window.localStorage.setItem('tronide.git.author', JSON.stringify(author)) } catch (e) { console.debug('[gitPanel] failed to save author identity', e) }
  return author
}

// One field, one primary action. Validation failures keep the user's draft
// and focus in place; asynchronous failures are never silently dismissed.
export function inputDialog (css, title, label, value, action, submit, remove) {
  let pending = false
  const content = yo`<div>
    <label for="gitDialogInput">${i18nText(label)}</label>
    <input id="gitDialogInput" data-id="modalDialogCustomPromptText" class="form-control" value=${value} />
    ${remove ? yo`<p class="${css.muted} mt-2">${i18nText('Only this workspace changes. Local files and commits are kept.')}</p>` : ''}
    <div role="alert" data-id="gitDialogError" class="text-danger mt-2"></div>
    ${remove ? yo`<button type="button" class="btn btn-sm btn-outline-danger mt-2" data-id="gitRemoveRemote" onclick=${() => run(remove)}>${i18nText('Remove remote')}</button>` : ''}
  </div>`
  const input = content.querySelector('input')
  const errorBox = content.querySelector('[data-id="gitDialogError"]')
  const run = async (fn) => {
    if (pending || this.state.busy) return
    pending = true
    this.state.busy = true
    this.update()
    const controls = [...dialog.container.querySelectorAll('button, input')]
    controls.forEach(control => { control.disabled = true })
    errorBox.textContent = ''
    try {
      await fn(input.value)
      dialog.hide()
    } catch (error) {
      errorBox.replaceChildren(i18nText(uiErrorMessage(error)))
    } finally {
      pending = false
      this.state.busy = false
      this.update()
      controls.forEach(control => { control.disabled = false })
      if (input.isConnected) input.focus()
    }
  }
  const dialog = modalDialog(title, content, { label: action, keepOpen: true, fn: () => run(submit) }, { label: 'Cancel' }, '#gitDialogInput')
}

export async function editRemote (css) {
  const context = await this._gitMutationContext().catch(() => null)
  if (!this._requireRenderedGitContext(context, 'editing the remote') || !context.remote) return
  const change = async (url, remove = false) => {
    const clean = remove ? undefined : normalizeGithubRemoteUrl(url)
    try {
      await this._git('updateRemote', this._withGitRemoteContext({ name: context.remote.name, ...(remove ? { remove: true } : { url: clean }) }, context))
    } finally { await this.refresh() }
    this.setStatus(uiMessage(remove ? 'Remote removed. Local files and commits are kept.' : 'Remote updated. Use Fetch to load its branches.'))
  }
  inputDialog.call(this, css, 'Edit remote', 'Repository URL', context.remote.url, 'Save', change, () => change('', true))
}

function renderTextDiff (result) {
  const diff = result.unsupported ? null : lineDiff(result.before, result.after)
  return yo`<div>
    ${diff ? yo`<pre class="${reviewCss.reviewText}">${diff.lines.map(line => yo`<div class="${line[0] === '+' ? reviewCss.added : line[0] === '-' ? reviewCss.removed : ''}">${line}</div>`)}</pre>` : ''}
    ${result.parentUnavailable ? yo`<p>${i18nText('Changed files are not available in this shallow clone.')}</p>` : !diff ? yo`<p>${i18nText('Preview unavailable for binary, linked or large files (over 256 KB).')}</p>` : diff.limited ? yo`<p>${i18nText('Preview is limited. Review the full file before committing.')}</p>` : !diff.lines.length ? yo`<p>${i18nText('No text changes. The file may be empty or only its mode changed.')}</p>` : ''}
  </div>`
}

export async function reviewFile (css, filepath, staged) {
  await this._runOp('Diff', async () => {
    const context = await this._gitMutationContext()
    if (!this._requireRenderedGitContext(context, 'reviewing changes')) return
    if (!staged && !(await this.call('fileManager', 'getReviewMode')).enabled) await this.call('fileManager', 'saveCurrentFileChecked')
    const result = await this._git('fileDiff', this._withGitContext({ filepath, staged }, context))
    if (!this._requireRenderedGitContext(context, 'reviewing changes')) return
    const content = yo`<div data-id="gitDiffPreview">
      <p class="${css.remoteUrl}">${filepath}</p>
      <p>${i18nText(staged ? 'HEAD → Staged' : 'Staged → Working tree')}</p>
      ${renderTextDiff(result)}
    </div>`
    modalDialog('Diff', content, { label: 'Close' }, { label: '' })
  })
}

export async function reviewCommit (css, oid) {
  await this._runOp('Commit details', async () => {
    const context = await this._gitMutationContext()
    if (!this._requireRenderedGitContext(context, 'reviewing history')) return
    const details = await this._git('commitDetails', this._withGitContext({ oid }, context))
    if (!this._requireRenderedGitContext(context, 'reviewing history')) return
    const { commit, files } = details
    const fileRow = (file) => {
      const body = yo`<div data-id="gitCommitFileDiff" aria-live="polite"></div>`
      let loaded = false; let pending = false
      const row = yo`<details data-id="gitCommitFile"><summary>${file.code} · ${file.filepath}</summary>${body}</details>`
      row.ontoggle = async () => {
        if (!row.open || loaded || pending) return
        pending = true
        body.replaceChildren(i18nText('Loading diff…'))
        try {
          if (!this._requireRenderedGitContext(context, 'reviewing history')) throw uiError('Workspace or branch changed. Open commit details again.')
          const result = await this._git('fileDiff', this._withGitContext({ oid, filepath: file.filepath }, context))
          if (!row.isConnected) return
          if (!this._requireRenderedGitContext(context, 'reviewing history')) throw uiError('Workspace or branch changed. Open commit details again.')
          body.replaceChildren(renderTextDiff(result))
          loaded = true
        } catch (error) {
          body.replaceChildren(i18nText(uiErrorMessage(error)))
        } finally { pending = false }
      }
      return row
    }
    let commitUrl = ''
    try { commitUrl = normalizeGithubRemoteUrl(this._remoteUrl()).replace(/\.git$/, '') + '/commit/' + oid } catch (error) { /* local repository */ }
    const content = yo`<div data-id="gitCommitDetails" class="${reviewCss.reviewText}">
      <pre class="${reviewCss.reviewText}">${commit.message}</pre>
      <p data-id="gitCommitOid">${oid}</p>
      <p>${commit.author.name + ' <' + commit.author.email + '>'}<br/>${new Date(commit.author.timestamp * 1000).toLocaleString()}</p>
      ${commitUrl ? yo`<p><a href="${commitUrl}" target="_blank" rel="noopener noreferrer">${i18nText('View on GitHub')}</a></p>` : ''}
      <p>${i18nText(details.parentUnavailable ? 'Changed files are not available in this shallow clone.' : 'Changed files (compared with first parent)')}</p>
      ${files.map(fileRow)}
      ${details.limited ? yo`<p>${i18nText('Showing the first 500 changed files.')}</p>` : ''}
    </div>`
    modalDialog('Commit details', content, { label: 'Close' }, { label: '' })
  })
}

export async function doAddRemote (css) {
  const input = this.el && this.el.querySelector('[data-id="gitAddRemoteUrl"]')
  let url
  try { url = normalizeGithubRemoteUrl(input ? input.value : '') } catch (e) { return this.setStatus(uiErrorMessage(e)) }
  let context
  try { context = await this._gitMutationContext() } catch (e) { return this.setStatus(uiMessage('Could not identify the Git workspace. Add remote cancelled.')) }
  if (!this._requireRenderedGitContext(context, 'adding a remote')) return
  await this._runOp('Add remote', async () => {
    await this._git('addRemote', this._withGitContext({ name: 'origin', url }, context))
    this.setStatus(uiMessage('Remote "origin" added. Fetching branches…'))
    let fetchError = null
    try {
      const remoteContext = await this._gitMutationContext()
      await this._git('fetchRemote', this._withGitRemoteContext({ remote: 'origin' }, remoteContext))
    } catch (e) {
      fetchError = e
    }
    await this.refresh()
    if (fetchError) {
      this.setStatus(uiMessage('Remote "origin" added, but fetching branches failed: {error}. Use Fetch to retry.', { error: uiErrorMessage(fetchError) }))
    } else {
      this.setStatus(uiMessage('Remote "origin" added and branches fetched.'))
    }
  })
}

export async function doFetch (css) {
  let context
  try { context = await this._gitMutationContext() } catch (e) { return this.setStatus(uiMessage('Could not identify the Git workspace. Fetch cancelled.')) }
  if (!this._requireRenderedGitContext(context, 'fetching')) return
  await this._runOp('Fetch', async () => {
    await this._git('fetchRemote', this._withGitRemoteContext({ remote: 'origin' }, context))
    this.setStatus(uiMessage('Fetched all branches from remote.'))
    await this.refresh()
  })
}

export async function doPull (css) {
  if (!this.state.hasHead) return this.setStatus(uiMessage('Check out a remote branch or create the first commit before pulling.'))
  if (!this._hasGithubToken()) return this.setStatus(uiMessage('Connect to GitHub first (use the "Connect to GitHub" button) to pull.'))
  let author
  try { author = commitAuthor.call(this) } catch (e) { return this.setStatus(uiErrorMessage(e)) }
  let context
  try { context = await this._gitMutationContext() } catch (e) { return this.setStatus(uiMessage('Could not identify the Git workspace. Pull cancelled.')) }
  if (!this._requireRenderedGitContext(context, 'pulling')) return
  if (!await this._requireCleanWorktree('Pull')) return
  await this._runOp('Pull', async () => {
    await this._git('pullRemote', this._withGitRemoteContext({ branch: context.branch, author }, context))
    this.setStatus(uiMessage('Pulled from remote.'))
    await this.refresh()
  })
}

export async function doPush (css, force, branch = null, approvedContext = null) {
  if (!this.state.hasHead) return this.setStatus(uiMessage('Check out a remote branch or create the first commit before pushing.'))
  if (!this._hasGithubToken()) return this.setStatus(uiMessage('Connect to GitHub first (use the "Connect to GitHub" button) to push.'))
  let context = approvedContext
  if (!context) {
    try { context = await this._gitMutationContext() } catch (e) { return this.setStatus(uiMessage('Could not identify the Git workspace. Push cancelled.')) }
  }
  if (!this._requireRenderedGitContext(context, 'pushing')) return
  const targetBranch = branch || context.branch
  await this._runOp('Push', async () => {
    await this._git('pushRemote', this._withGitRemoteContext({ branch: targetBranch, force: !!force }, context))
    this.setStatus(uiMessage('Pushed {branch} to remote.', { branch: targetBranch }))
    await this.refresh()
  })
}

export async function confirmForcePush (css) {
  if (!this.state.hasHead) return this.setStatus(uiMessage('Check out a remote branch or create the first commit before force pushing.'))
  let context
  try { context = await this._gitMutationContext() } catch (e) { return this.setStatus(uiMessage('Could not identify the Git workspace. Force push cancelled.')) }
  if (!this._requireRenderedGitContext(context, 'force pushing')) return
  const branch = context.branch
  const branchLabel = branch || uiMessage('current branch')
  const remoteUrl = this._remoteUrl()
  modalDialog(
    uiMessage('Force push "{branch}"?', { branch: branchLabel }),
    yo`<div><p>${i18nText('Force pushing can overwrite commits on the remote and disrupt collaborators. This action cannot be undone from TronIDE. Continue?')}</p><p class="${css.remoteUrl}">${remoteUrl}</p><p>${i18nText('Branch')}: ${i18nText(uiMessage('{branch}', { branch: branchLabel }))}</p></div>`,
    {
      label: 'Force push',
      fn: () => {
      // Approval is for this exact branch/remote pair. An async refresh or
      // branch switch while the modal is open must not redirect a destructive
      // force push to a target the user never approved.
        if (this.state.currentBranch !== branch || this._remoteUrl() !== remoteUrl) {
          return this.setStatus(uiMessage('Branch or remote changed while force-push confirmation was open. Force push cancelled.'))
        }
        return this.doPush(true, branch, context)
      }
    },
    { label: 'Cancel' },
    '#modal-footer-cancel'
  )
}

export async function createBranch (css) {
  if (!this.state.hasHead) return this.setStatus(uiMessage('Create the first commit or check out a remote branch before creating another branch.'))
  let context
  try { context = await this._gitMutationContext() } catch (e) { return this.setStatus(uiMessage('Could not identify the Git workspace. Branch creation cancelled.')) }
  if (!this._requireRenderedGitContext(context, 'branch creation')) return
  inputDialog.call(this, css, 'New branch', 'Branch name', '', 'Create branch', async (name) => {
    if (!name.trim()) throw uiError('Enter a branch name.')
    await this._git('branch', this._withGitContext({ ref: name.trim(), checkout: true }, context))
    this.setStatus(uiMessage('Created and switched to {branch}', { branch: name.trim() }))
    await this.refresh()
  })
}

export async function stage (css, filepath) {
  await this._runOp('Stage', async () => {
    try {
      const context = await this._gitMutationContext()
      if (!this._requireRenderedGitContext(context, 'staging')) return
      // Ace saves on a debounce. Flush and verify the active buffer first so
      // an immediate Stage click cannot put the previous on-disk version in
      // the index and report a false success.
      await this.call('fileManager', 'saveCurrentFileChecked')
      const matrix = await this._git('status', {})
      const row = matrix.find((entry) => entry[0] === filepath)
      if (row) await this._stageStatusRow(row, context)
    } finally {
      // A raced file change or a failed index update may still have changed
      // status. Never leave the panel showing the pre-click snapshot.
      await this.refresh()
    }
  })
}

export async function unstage (css, filepath) {
  await this._runOp('Unstage', async () => {
    const context = await this._gitMutationContext()
    if (!this._requireRenderedGitContext(context, 'unstaging')) return
    // resetIndex puts the file's INDEX entry back to HEAD (removes it for a
    // newly-added file) — real unstage semantics. `rm` (git.remove) would
    // delete the index entry even for a tracked modified file, silently
    // staging a DELETION that a later commit+push publishes. Do NOT swallow
    // the error — a failed unstage that silently "refreshes" looks
    // successful to the user; let it propagate so _runOp surfaces it.
    await this._git('resetIndex', this._withGitContext({ filepath }, context))
    await this.refresh()
  })
}

export async function stageAll (css) {
  await this._runOp('Stage all', async () => {
    let stagedCount = 0
    let skippedCount = 0
    try {
      const context = await this._gitMutationContext()
      if (!this._requireRenderedGitContext(context, 'staging')) return
      await this.call('fileManager', 'saveCurrentFileChecked')
      // Use one LIVE matrix rather than cached rows: saves/deletes can land
      // between a render and this click. Only workdir-vs-index changes belong
      // in Stage all; clean and already-staged rows are left untouched.
      const matrix = await this._git('status', {})
      for (const row of matrix.filter((entry) => entry[2] !== entry[3])) {
        if (isGeneratedGitPath(row[0])) {
          skippedCount++
          continue
        }
        await this._stageStatusRow(row, context)
        stagedCount++
      }
    } finally {
      await this.refresh()
    }
    if (skippedCount) this.setStatus(uiMessage('Source files staged: {staged}; generated/dependency files skipped: {skipped}. Stage skipped files individually if needed.', { staged: stagedCount, skipped: skippedCount }))
  })
}

export async function doCommit (css) {
  const box = this.el && this.el.querySelector('[data-id="gitCommitMessage"]')
  const message = ((box && box.value) || this.state.commitMsg || '').trim()
  if (!message) return this.setStatus(uiMessage('Enter a commit message first.'))
  let author
  try { author = commitAuthor.call(this) } catch (e) { return this.setStatus(uiErrorMessage(e)) }
  await this._runOp('Commit', async () => {
    const context = await this._gitMutationContext()
    if (!this._requireRenderedGitContext(context, 'committing')) return
    if (!this.state.staged.length) return this.setStatus(uiMessage('Stage at least one change before committing.'))
    const sha = await this._git('commit', this._withGitContext({
      message,
      author
    }, context))
    // Verify a commit object was actually created before reporting success.
    if (!sha) throw new Error('no commit was created (see the browser console for the underlying git error)')
    if (context.workspace === this.state.workspaceIdentity && context.branch === (this.state.currentBranch || '')) {
      this.state.commitMsg = ''
      this.setStatus(uiMessage('Committed: {message}', { message }))
    }
    await this.refresh()
  })
}

export async function unstageAll (css) {
  await this._runOp('Unstage all', async () => {
    const context = await this._gitMutationContext()
    if (!this._requireRenderedGitContext(context, 'unstaging')) return
    try {
      const rows = await this._git('status', this._withGitContext({}, context))
      for (const [filepath, head, , stage] of rows) {
        if (head !== stage) await this._git('resetIndex', this._withGitContext({ filepath }, context))
      }
    } finally { await this.refresh() }
  })
}
