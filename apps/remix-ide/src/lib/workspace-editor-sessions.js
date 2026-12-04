'use strict'

// Navigation only: keep filenames in this tab's sessionStorage, never source
// text or wallet state. Restore only files that still exist in that workspace.
const STORAGE_KEY = 'tronide.editor-tabs.v1'
const safeFile = file => typeof file === 'string' && file.length > 0 && file.length <= 1024 &&
  // eslint-disable-next-line no-control-regex -- Persisted editor paths must reject control characters.
  !/^(?:[a-z]+:|\/|localhost\/)/i.test(file) && !/[\u0000-\u001f\\]/.test(file) && !file.split('/').some(part => part === '..')
function tabStorage () {
  try { return typeof window !== 'undefined' ? window.sessionStorage : null } catch (_) { return null }
}
class WorkspaceEditorSessions {
  constructor (storage = tabStorage()) {
    this.storage = storage
    this.sessions = new Map()
    try {
      const saved = JSON.parse(storage?.getItem(STORAGE_KEY) || '[]')
      if (!Array.isArray(saved)) return
      for (const [workspace, session] of saved.slice(-50)) {
        if (typeof workspace !== 'string' || workspace.length > 256 || !Array.isArray(session?.files)) continue
        const files = session.files.filter(safeFile).slice(0, 100)
        this.sessions.set(workspace, { files, active: files.includes(session.active) ? session.active : '' })
      }
    } catch (_) { /* Unavailable or corrupt navigation state must not block files. */ }
  }

  persist () {
    try { this.storage?.setItem(STORAGE_KEY, JSON.stringify([...this.sessions].slice(-50))) } catch (_) { /* memory-only fallback */ }
  }

  remember (workspace, openedFiles, active) {
    if (!workspace) return
    this.sessions.set(workspace, { files: Object.keys(openedFiles).filter(safeFile).slice(0, 100), active })
    this.persist()
  }

  rename (from, to) {
    if (this.sessions.has(from)) this.sessions.set(to, this.sessions.get(from))
    this.sessions.delete(from)
    this.persist()
  }

  forget (workspace) {
    this.sessions.delete(workspace)
    this.persist()
  }

  async restore (workspace, host, isCurrent) {
    const session = this.sessions.get(workspace)
    if (!session) return
    const opened = []
    // Open sequentially; FileManager intentionally invalidates overlapping reads.
    for (const file of session.files) {
      if (!isCurrent()) return
      try {
        const exists = await host.isFile(file)
        if (!isCurrent()) return
        if (exists && await host.openFile(file)) opened.push(file)
      } catch (error) {
        // A renamed/deleted/unreadable file must not block the workspace switch.
        console.debug('[workspace-tabs] could not reopen', file, error)
      }
    }
    if (isCurrent() && opened.includes(session.active) && host.currentFile() !== session.active) {
      await host.openFile(session.active)
    }
  }
}

module.exports = { WorkspaceEditorSessions }
