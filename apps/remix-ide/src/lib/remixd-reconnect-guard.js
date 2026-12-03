/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const { uiError } = require('../../../../libs/remix-ui/i18n/messages')
const message = 'The local folder or saved file changed, or its identity could not be verified. Your draft was kept and nothing was written. Copy your unsaved edits to a safe place, then reload the IDE before connecting to this folder.'
const savedMessage = 'The draft was saved, but the local editor or connection changed. Reconnect before continuing; newer edits were kept.'
const reopenMessage = 'Local folder connected. Open a file from the file tree to edit. Previous editor buffers were kept.'
require('../../../../libs/remix-ui/i18n/runtime').registerMessages({
  'zh-CN': { [savedMessage]: '草稿已保存，但本地编辑器或连接已变化。请重新连接后再继续；较新的编辑已保留。', [message]: '本地目录或已保存文件已变化，或无法核实其身份。草稿已保留，未写入任何内容。请先将未保存的编辑复制到安全位置，再刷新 IDE 并连接此目录。', [reopenMessage]: '本地目录已连接。请从文件树打开文件后编辑，之前的编辑器缓冲区已保留。' },
  'zh-TW': { [savedMessage]: '草稿已儲存，但本機編輯器或連線已變更。請重新連線後再繼續；較新的編輯已保留。', [message]: '本機目錄或已儲存檔案已變更，或無法確認其身分。草稿已保留，未寫入任何內容。請先將未儲存的編輯複製到安全位置，再重新整理 IDE 並連線至此目錄。', [reopenMessage]: '本機目錄已連線。請從檔案樹開啟檔案後編輯，先前的編輯器緩衝區已保留。' }
})

async function prepareLocalReconnect (host, provider) {
  const fail = () => { throw Object.assign(uiError(message), { code: 'LOCAL_DRAFT_RECOVERY' }) }
  const editor = host.editor
  const paths = () => Object.keys(editor.sessions || {}).filter(path => {
    if (host.mode === 'localhost') return host.openedFiles[path] || Object.prototype.hasOwnProperty.call(provider.filesContent, path)
    const retained = provider._retainedLocalSessions?.get(path)
    return retained && retained.session === editor.sessions[path] && retained.content === editor.get(path)
  })
  const inputs = paths().map(path => ({ path, session: editor.sessions[path], content: editor.get(path), baseline: provider.filesContent[path] }))
  const selected = inputs.find(input => input.path === editor.current?.())
  const mode = host.mode
  const epoch = provider._connectionEpoch
  const assertCurrent = () => {
    if (epoch !== provider._connectionEpoch || host.mode !== mode || paths().length !== inputs.length) fail()
    for (const input of inputs) {
      if (editor.sessions[input.path] !== input.session || editor.get(input.path) !== input.content || provider.filesContent[input.path] !== input.baseline) fail()
    }
  }
  let identity
  try { identity = await provider._appManager.call('remixd', 'getSharedFolderIdentity') } catch (_) { /* older helpers have no stable directory identity */ }
  identity = typeof identity === 'string' && /^[a-f0-9]{64}$/.test(identity) ? identity : null
  assertCurrent()
  const sameRoot = identity && identity === provider._sharedFolderIdentity
  const pending = new Map()
  let token
  for (const input of inputs) {
    if (input.content === input.baseline) continue
    if (!sameRoot || typeof input.baseline !== 'string') fail()
    if (!token) {
      try { token = await provider._appManager.call('remixd', 'getMutationContext') } catch (_) { fail() }
      if (typeof token !== 'string' || !token) fail()
    }
    let saved
    try { saved = await provider._appManager.call('remixd', 'get', { path: provider.removePrefix(input.path) }) } catch (_) { fail() }
    assertCurrent()
    // A save may have reached disk before its acknowledgement was lost.
    // Either original baseline or the exact retained draft is safe to resume;
    // later saves still compare against the bytes actually read here.
    if (saved?.content !== input.baseline && saved?.content !== input.content) fail()
    pending.set(input.path, saved.content)
  }
  assertCurrent()
  // Only a verified draft may keep its old editor buffer. A clean tab can be
  // stale even at the same root: retire it so reopening reads the current disk
  // and a removed file cannot be recreated by a later editor autosave.
  for (const input of inputs) {
    if (!sameRoot || input.content === input.baseline) {
      editor.discard(input.path)
      host.closeFile(input.path)
      delete provider.filesContent[input.path]
      delete provider._readOnlyFiles[input.path]
    }
  }
  // A foreign browser buffer is kept, but its old local cache is not ownership
  // evidence. Otherwise a second disconnect while localhost is selected would
  // capture that buffer as local again, even without opening a local file.
  const retainedPaths = new Set(inputs.map(input => input.path))
  for (const path of Object.keys(provider.filesContent)) {
    if (!retainedPaths.has(path)) {
      delete provider.filesContent[path]
      delete provider._readOnlyFiles[path]
    }
  }
  if (!sameRoot) {
    provider.filesContent = {}
    provider._readOnlyFiles = {}
  }
  provider._retainedLocalSessions = new Map(inputs.filter(input => editor.sessions[input.path] === input.session).map(input => [input.path, { session: input.session, content: input.content }]))
  // Workspace fallback clears openedFiles and changes mode to browser after a
  // disconnect. Ace can reuse the same object for a browser file with the same
  // name: record local bytes too, and never refresh ownership in fallback mode.
  provider._rememberLocalSessions = () => {
    if (host.mode !== 'localhost') return
    provider._retainedLocalSessions = new Map(paths().map(path => [path, { session: editor.sessions[path], content: editor.get(path) }]))
  }
  provider._sharedFolderIdentity = identity
  // A disk edit can occur after validation but before the deferred autosave.
  // The first recovered save uses the daemon's atomic compare-and-write.
  provider._reconnectSave = (path, content) => {
    if (!pending.has(path)) return null
    return provider._appManager.call('remixd', 'setIfUnchanged', { path: provider.removePrefix(path), content, expectedContent: pending.get(path), mutationToken: token, expectedRoot: identity }).then(written => {
      if (written !== true) fail()
      pending.delete(path)
      return true
    })
  }
  // Workspace publication closes the old tabs after provider validation. Rebind
  // only the still-visible, verified dirty session after localhost is active;
  // merely retaining its Ace buffer leaves currentFile empty and drops edits.
  const resumeSelection = sameRoot && selected && pending.has(selected.path)
  // Do not turn a verified, still-bound localhost draft into a navigation.
  // Recheck ownership when the handshake completes; provider mode alone is
  // insufficient if the file binding or Ace session changed in the meantime.
  provider._isVerifiedWorkspaceCurrent = () => Boolean(resumeSelection && mode === 'localhost' &&
    epoch === provider._connectionEpoch && provider.isConnected() && host.mode === 'localhost' &&
    host.currentFile() === selected.path && editor.current() === selected.path && editor.sessions[selected.path] === selected.session && !provider.isReadOnly(selected.path))
  provider._resumeVerifiedWorkspace = async () => {
    if (!provider._isVerifiedWorkspaceCurrent()) return false
    const content = editor.get(selected.path)
    const written = await provider.set(selected.path, content, (error, result) => {
      if (error) throw error
      return result
    })
    if (written !== true) fail()
    if (!provider._isVerifiedWorkspaceCurrent()) throw Object.assign(uiError(savedMessage), { code: 'LOCAL_DRAFT_RECOVERY', fileWritten: true })
    // Newer typing stays dirty; successful persistence of the captured bytes
    // is not a reason to disconnect or overwrite that newer editor snapshot.
    if (editor.get(selected.path) === content) editor.unsavedSessions?.delete(selected.path)
    host.emit('fileSaved', selected.path)
    return true
  }
  if (resumeSelection || mode !== 'localhost') {
    host.events.once('workspaceChanged', () => {
      if (epoch !== provider._connectionEpoch || !provider.isConnected() || host.mode !== 'localhost' || host.currentFile()) return
      if (resumeSelection && editor.current() === selected.path && editor.sessions[selected.path] === selected.session &&
        (mode === 'localhost' || editor.get(selected.path) === selected.content)) {
        host.openFileContent(selected.path, editor.get(selected.path))
      } else if (mode !== 'localhost') {
        // Retain foreign sessions, but do not invite edits with no save target.
        editor.displayEmptyReadOnlySession()
        editor._notify(require('../../../../libs/remix-ui/i18n/runtime').uiMessage(reopenMessage))
      }
    })
  }
}

// Connection-only guidance stays with the recovery chunk, not cold startup.
function remixdDialog () {
  const { html: yo, i18nText } = require('../../../../libs/remix-ui/i18n/dom')
  const copyToClipboard = require('../app/ui/copy-to-clipboard')
  var csjs = require('csjs-inject')

  var css = csjs`
    .dialog {
      display: flex;
      flex-direction: column;
    }
    .dialogParagraph {
      margin-bottom: 2em;
      word-break: break-word;
    }
  `

  const commandText = `pnpm nx serve remixd --folder="<path-to-the-shared-folder>" --remixide=${window.location.origin}`
  return yo`
    <div class=${css.dialog}>
      <div class=${css.dialogParagraph}> ${i18nText('Use the authenticated connection helper included with this TronIDE release. The upstream remixd package is not compatible.')}
      </div>
      <div class=${css.dialogParagraph}> ${i18nText('From a matching TronIDE source checkout with dependencies installed, run:')} <br><br><b>${commandText}</b>
        <span class="">${copyToClipboard(() => commandText)}</span>
      </div>
      <div class=${css.dialogParagraph}> ${i18nText('Keep the helper running, then click Connect. If you do not have the matching source checkout, import your files into a browser workspace instead.')} </div>
      <div class=${css.dialogParagraph}> ${i18nText('When connected, a session will be started between')} <em>${window.location.origin}</em> ${i18nText('and your local file system at')} <i>ws://127.0.0.1:65520</i>${i18nText('. The shared folder will be in the "File Explorers" workspace named "localhost".')} <br/>${i18nText('If your browser asks for Local Network Access, choose')} <b>${i18nText('Allow')}</b>${i18nText('. If it was denied earlier, enable it for this site in the browser\'s site settings and retry.')}
      </div>
      <div class=${css.dialogParagraph}> ${i18nText('This feature is still in Alpha. We recommend to keep a backup of the shared folder.')} </div>
    </div>
  `
}

module.exports = { prepareLocalReconnect, remixdDialog }
