'use strict'
const { uiError } = require('../../../../libs/remix-ui/i18n/messages')
require('./workspace-editor-transition-locales')

async function waitForReviewStorage (provider) {
  let timer
  const timeout = Object.assign(uiError('Workspace storage is still saving. Your editor contents were kept. Wait for saving to finish, then retry; do not reload or close this tab.'), { code: 'WORKSPACE_STORAGE_WAIT_TIMEOUT' })
  try {
    const storage = provider?._workspaceStorage?.()
    if (!storage) return
    await Promise.race([
      Promise.resolve().then(() => storage.whenIdle()),
      new Promise((resolve, reject) => { timer = setTimeout(() => reject(timeout), 30000) })
    ])
  } catch (cause) {
    if (cause === timeout) throw timeout
    throw Object.assign(uiError('Workspace storage failed. Your editor contents were kept. Choose Retry local save before continuing; do not reload or close this tab.'), { code: 'WORKSPACE_STORAGE_WAIT_FAILED', cause })
  } finally { clearTimeout(timer) }
}

// Loaded only for checked saves/navigation, not for the editor's cold start.
const read = (provider, file) => new Promise((resolve, reject) => provider.get(file, (error, content) => error ? reject(error) : resolve(content)))
const changed = () => new Error('The file changed while saving. Retry the workspace change.')

async function verifySavedReviewSnapshot (host, file, input, provider, context) {
  const assertCurrent = () => {
    if (!host._reviewMode || host._workspaceTransitionLock || host.currentFile() !== file ||
      host.editor.current() !== file || host.editor.get(file) !== input || !host._isFileReadContextCurrent(file, context)) throw changed()
  }
  assertCurrent()
  // A matching synchronous mirror is not proof of a successful durable save.
  await waitForReviewStorage(provider)
  assertCurrent()
  const saved = await read(provider, file)
  assertCurrent()
  if (saved !== input) throw Object.assign(uiError('Cannot save files while Review mode is enabled. Copy the workspace or turn Review mode off to save your edits.'), { code: 'REVIEW_MODE' })
  return true
}

async function prepareWorkspaceChange (host, { lock = false } = {}) {
  const editor = host.editor
  const file = host.currentFile()
  const provider = host.fileProviderOf(file || '')
  const context = host._captureFileReadContext(file, provider)
  const session = editor.current?.()
  const content = file ? editor.get(file) : undefined
  const review = host._getReviewModeState().enabled
  const assertCurrent = () => {
    if (host.currentFile() !== file || editor.current?.() !== session ||
      !host._isFileReadContextCurrent(file, context) || host._getReviewModeState().enabled !== review ||
      (file && editor.get(file) !== content)) throw changed()
  }

  if (review) {
    // Review can be enabled after typing. Keep these drafts visible in their
    // existing editor sessions, rather than hiding unsaved text in a separate
    // cross-workspace cache or persisting it without permission.
    // The mirror can match a reverted edit while its last transaction is
    // still pending. A clean marker is safe only after durable completion.
    if (host.mode === 'browser') await waitForReviewStorage(provider)
    assertCurrent()
    const clean = []
    for (const path of Object.keys(host.openedFiles)) {
      const input = editor.get(path)
      if (typeof input !== 'string') continue
      const source = host.fileProviderOf(path)
      const saved = await read(source, path)
      assertCurrent()
      if (editor.get(path) !== input) throw changed()
      if (saved !== input) throw new Error('Turn Review mode off and save your edits before switching workspaces.')
      clean.push({ path, input, session: editor.sessions?.[path] })
    }
    // Do not transfer a path-only dirty marker when an edit was undone before
    // entering Review. Check every buffer again before releasing any marker.
    for (const item of clean) if (editor.get(item.path) !== item.input || editor.sessions?.[item.path] !== item.session) throw changed()
    for (const item of clean) editor.unsavedSessions?.delete(item.path)
  } else if (file && content !== undefined && content !== null) {
    if (provider.isReadOnly(file) || editor.readOnlySessions?.[file]) {
      if (await read(provider, file) !== content) throw new Error('This file has unsaved changes. Save or copy your edits before closing it.')
    } else await host._saveCurrentFileChecked()
  }
  assertCurrent()
  if (!lock) return

  // Saving remains editable. Only the final root-move mutation is read-only;
  // otherwise a second edit/autosave could recreate the already-renamed root.
  host._workspaceTransitionLock = true
  host._publishReviewModeState()
  return () => {
    host._workspaceTransitionLock = false
    host._publishReviewModeState()
  }
}

async function leaveReviewMode (host, snapshot) {
  const editor = host.editor
  const { file, session, context } = snapshot
  const changed = () => new Error('The workspace or editor changed. Retry leaving Review mode.')
  const assertSnapshot = (expectedContext = context, review = true) => {
    if (host.currentFile() !== file || editor.current() !== session || host._reviewMode !== review ||
      !host._isFileReadContextCurrent(file || '', expectedContext)) throw changed()
  }
  assertSnapshot()
  const token = host.beginWorkspaceMutation('switch workspaces')
  const workspace = host._getReviewModeState().workspace
  const mode = host.mode
  const inputs = Object.keys(host.openedFiles).map(path => {
    const provider = host.fileProviderOf(path)
    return { path, content: editor.get(path), session: editor.sessions?.[path], provider, baseline: provider.type === 'localhost' ? provider.filesContent[path] : undefined, localEpoch: provider.type === 'localhost' ? provider._formatEpoch : undefined }
  })
  const localContexts = new Map()
  const assertInputs = () => {
    if (host._workspaceMutationOwner !== token || Object.keys(host.openedFiles).length !== inputs.length) throw changed()
    for (const input of inputs) {
      if (!host.openedFiles[input.path] || editor.get(input.path) !== input.content || editor.sessions?.[input.path] !== input.session || host.fileProviderOf(input.path) !== input.provider) throw changed()
    }
  }
  let unlocked = false
  let locked = false
  try {
    // A prior failed save may already match the synchronous mirror. Join its
    // durable checkpoint, rather than treating that mirror as a saved draft.
    if (mode === 'browser') await waitForReviewStorage(context.provider)
    assertSnapshot()
    const dirty = []
    for (const input of inputs) {
      if (typeof input.content !== 'string') continue
      if (input.provider.type === 'localhost' && input.baseline !== input.content && !localContexts.has(input.provider)) {
        localContexts.set(input.provider, await input.provider.captureFormatContext())
        assertSnapshot()
      }
      input.saved = await read(input.provider, input.path)
      assertSnapshot()
      assertInputs()
      if (input.provider.type === 'localhost') {
        // Clean local sessions need no write capability, including on legacy
        // read-only daemons. A native connection/root event still invalidates
        // their read, and a third external version must never become a draft.
        if (input.provider._formatEpoch !== input.localEpoch ||
          (input.saved !== input.baseline && input.saved !== input.content)) throw changed()
      }
      if (input.saved !== input.content) dirty.push(input)
    }
    assertInputs()
    for (const input of dirty) {
      const readOnly = typeof input.provider.isSourceReadOnly === 'function'
        ? input.provider.isSourceReadOnly(input.path)
        : input.provider.isReadOnly(input.path) || editor.readOnlySessions?.[input.path]
      if (readOnly) throw new Error('This file has unsaved changes. Save or copy your edits before closing it.')
    }
    if (dirty.length) {
      // The user explicitly requested normal writable mode. Keep the existing
      // editor lock until its pre-Review drafts are durable; never bypass the
      // provider's Review or permission guards to save a protected workspace.
      host._workspaceTransitionLock = true
      locked = true
      host._publishReviewModeState()
    }
    host._setReviewMode(false, snapshot.reviewTransitionId)
    unlocked = true
    const writeContext = host._captureFileReadContext(file || '', context.provider)
    for (const input of dirty) {
      assertSnapshot(writeContext, false)
      assertInputs()
      let mutation = host._captureWorkspaceMutationContext(input.path)
      let writer = input.provider
      if (typeof input.provider.setIfUnchanged === 'function') {
        writer = { set: (path, content, callback) => input.provider.setIfUnchanged(path, content, { exists: true, content: input.saved }, callback, mutation) }
      } else if (input.provider.type === 'localhost') {
        // get() can return a disconnected daemon's old cache. Only its native
        // compare-and-write may accept that baseline; never use ordinary set.
        mutation = await input.provider.captureFormatContext()
        const original = localContexts.get(input.provider)
        // Only this controller's Review-off epoch is expected. A replacement
        // root/connection with identical saved bytes is still a different file.
        if (mutation.token !== original.token || mutation.epoch !== original.epoch + 1) throw changed()
        assertSnapshot(writeContext, false)
        assertInputs()
        writer = { set: (path, content, callback) => input.provider.setFormattedIfUnchanged(path, content, { exists: true, content: input.saved }, callback, mutation) }
      }
      await saveCheckedSnapshot(host, input.path, input.content, writer, mutation)
      assertSnapshot(writeContext, false)
      assertInputs()
    }
    assertSnapshot(writeContext, false)
    for (const input of inputs) {
      // Every captured buffer now matches durable storage. Leaving a dirty
      // marker would let this path-only session overwrite another workspace
      // or a later Git checkout when Editor.open restores it.
      editor.unsavedSessions?.delete(input.path)
      // Local files first opened during Review inherit a temporary session
      // read-only bit. Source-level permissions remain authoritative.
      if (typeof input.provider.isSourceReadOnly === 'function' && !input.provider.isSourceReadOnly(input.path) && editor.readOnlySessions) editor.readOnlySessions[input.path] = false
    }
    return host._getReviewModeState()
  } catch (error) {
    // Successful writes remain saved; do not pretend to roll them back. The
    // unsaved sessions remain intact and Review is restored for a safe retry.
    if (unlocked && host.mode === mode && host._getReviewModeState().workspace === workspace) host._reviewMode = true
    throw error
  } finally {
    if (locked) host._workspaceTransitionLock = false
    host.endWorkspaceMutation(token)
    host._publishReviewModeState(snapshot.reviewTransitionId)
  }
}

function saveCheckedSnapshot (host, currentFile, input, provider, rewriteToken) {
  return new Promise((resolve, reject) => {
    let settled = false
    let invoking = true
    let promiseReturned = false
    let callbackSucceeded = false
    const fail = (error) => {
      if (settled) return
      settled = true
      reject(error instanceof Error ? error : new Error(String(error || `Could not save ${currentFile}.`)))
    }
    const succeed = () => {
      if (settled) return
      try {
        host.emit('fileSaved', currentFile)
      } catch (error) {
        return fail(error)
      }
      settled = true
      resolve(true)
    }
    const callback = (error, result) => {
      if (error || result === false) return fail(error || `Could not save ${currentFile}.`)
      // Inspect a synchronous return value before accepting a synchronous
      // success callback, and let a returned Promise remain authoritative.
      if (invoking || promiseReturned) {
        callbackSucceeded = true
        return
      }
      succeed()
    }

    try {
      // The workspace provider enforces the same rewrite token at the final
      // synchronous BrowserFS mutation boundary. Other providers ignore the
      // extra argument.
      const returned = provider.set(currentFile, input, callback, rewriteToken)
      invoking = false
      promiseReturned = Boolean(returned && typeof returned.then === 'function')
      if (returned === false) return fail(`Could not save ${currentFile}.`)
      if (promiseReturned) {
        returned.then((result) => {
          if (result === false) return fail(`Could not save ${currentFile}.`)
          succeed()
        }).catch(fail)
      } else if (callbackSucceeded || returned !== undefined || provider.set.length < 3) {
        succeed()
      }
    } catch (error) {
      invoking = false
      fail(error)
    }
  })
}

module.exports = { prepareWorkspaceChange, leaveReviewMode, saveCheckedSnapshot, verifySavedReviewSnapshot, waitForReviewStorage }
