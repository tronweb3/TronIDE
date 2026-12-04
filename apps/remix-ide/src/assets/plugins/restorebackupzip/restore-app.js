/* global module */
// The vendor bundle supplies the ZIP reader and plugin bridge. Keep archive
// validation and the restore UI readable and independently testable here.
;(function (root) {
  'use strict'

  function planRestore (entries, archiveName, { onSkippedEntry = () => {} } = {}) {
    const fallback = (String(archiveName || '').match(/^tronideBackup-(.+)-\d{8}T\d{9}Z\.zip$/) || [])[1] || 'Restored workspace'
    const workspaces = new Map()
    const files = new Set()
    // Validate even ignored metadata before relaxing the supported layout.
    for (const entry of entries) {
      const path = entry.filename
      if (typeof path !== 'string' || /[\\\0]/.test(path) || path.startsWith('/') || /^[a-z]:\//i.test(path) || path.replace(/\/$/, '').split('/').some(p => !p || p === '..' || p === '.')) {
        throw new Error('Unsafe path in backup zip')
      }
    }
    const isFinderMetadata = (path, entry) => path === '__MACOSX/' || path.startsWith('__MACOSX/') || (!entry.directory && path.split('/').pop() === '.DS_Store')
    const content = entries.filter(entry => !isFinderMetadata(entry.filename, entry))
    const first = content.find(entry => entry.filename.includes('/.workspaces/'))
    const candidate = first && first.filename.split('/')[0]
    // Accept exactly one enclosing folder, only when every non-metadata entry
    // is its directory marker or belongs to the canonical .workspaces tree.
    const wrapper = candidate && candidate !== '.workspaces' && content.every(entry => {
      const path = entry.filename
      return (entry.directory && path === candidate + '/') || (path.startsWith(candidate + '/') && (
        path.slice(candidate.length + 1).startsWith('.workspaces/') || isFinderMetadata(path.slice(candidate.length + 1), entry)
      ))
    }) ? candidate + '/' : ''
    for (const entry of entries) {
      let path = entry.filename
      if (isFinderMetadata(path, entry)) { onSkippedEntry(path); continue }
      if (wrapper && path === wrapper && entry.directory) continue
      if (wrapper && path.startsWith(wrapper)) path = path.slice(wrapper.length)
      if (isFinderMetadata(path, entry)) { onSkippedEntry(entry.filename); continue }
      if (path.startsWith('tronideBackup')) {
        const suffix = path.slice('tronideBackup'.length)
        if (!suffix || suffix === '/') {
          if (entry.directory) continue
          throw new Error('Unsupported backup layout')
        }
        if (suffix.startsWith('.workspaces/') || suffix.startsWith('/.workspaces/')) path = suffix.replace(/^\//, '')
        else if (suffix.startsWith('/')) path = '.workspaces' + suffix
        // Older header backups omitted the separator AND the workspace name.
        else path = `.workspaces/${fallback}/${suffix}`
      }
      if (path === '.workspaces/' && entry.directory) continue
      const parts = path.replace(/\/$/, '').split('/')
      if (parts[0] !== '.workspaces' || !parts[1] || parts.some(p => !p || p === '.' || p === '..') || (!entry.directory && parts.length < 3)) {
        throw new Error('Unsupported backup layout: expected .workspaces/<workspace>/<file>')
      }
      const name = parts[1]
      if (!workspaces.has(name)) workspaces.set(name, { name, entries: [] })
      if (parts.length > 2) {
        const relative = parts.slice(2).join('/')
        const key = `${name}/${relative}`
        if (files.has(key)) throw new Error('Duplicate path in backup zip: ' + key)
        files.add(key)
        workspaces.get(name).entries.push({ path: relative, directory: !!entry.directory, entry })
      }
    }
    if (!workspaces.size) throw new Error('No supported workspaces found in this zip')
    return Array.from(workspaces.values())
  }

  function nextWorkspaceName (name, existing) {
    let suffix = ''
    while (existing.includes(name + suffix)) suffix = Number(suffix) + 1
    return name + suffix
  }

  async function restoreDirectory (client, path, mutationContext) {
    try {
      await client.call('fileManager', 'mkdir', path, mutationContext)
    } catch (error) {
      // New workspaces already contain Git directories. Only reuse an existing
      // directory; permission failures and file/directory collisions must fail.
      const message = String(error.message || error)
      if (error.code !== 'EEXIST' && !/^(?:Error: |Error from IDE : )*File already exists(?: |$)/.test(message)) throw error
      await client.call('fileManager', 'readdir', path)
    }
  }

  function start ({ client, readEntries, readContent }) {
    const i18n = root.TronIDERestoreI18n
    const t = i18n ? i18n.t : (message, values = {}) => message.replace(/\{(\w+)\}/g, (match, key) => Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : match)
    const input = document.getElementById('file-input')
    const list = document.getElementById('file-list')
    const log = document.getElementById('log-entry')
    const status = document.getElementById('restore-status')
    let generation = 0
    let importing = false
    let skippedMetadata = []
    let currentStatus
    const buttons = new Map()
    const updateLanguage = () => {
      if (currentStatus) status.textContent = t(currentStatus.message, currentStatus.values)
      buttons.forEach((name, button) => {
        button.textContent = t('Import')
        button.setAttribute('aria-label', t('Import {name}', { name }))
      })
    }
    if (i18n) i18n.subscribe(updateLanguage)
    const showStatus = (message, failed = false, values = {}) => {
      currentStatus = { message, values }
      status.textContent = t(message, values)
      status.className = failed ? 'alert alert-danger mt-2' : 'alert alert-info mt-2'
      status.hidden = false
    }
    const logEntry = (text, failed = false) => {
      const li = document.createElement('li')
      li.textContent = text
      if (failed) li.className = 'text-danger'
      log.appendChild(li)
    }
    const logSkippedMetadata = () => {
      if (skippedMetadata.length) document.getElementById('log').style.display = ''
      skippedMetadata.forEach(path => logEntry(t('Skipped Finder metadata: {path}', { path })))
    }
    const restore = async (workspace) => {
      if (importing) return
      importing = true
      input.disabled = true
      list.querySelectorAll('button').forEach(button => { button.disabled = true })
      document.getElementById('log').style.display = ''
      log.textContent = ''
      logSkippedMetadata()
      showStatus('Restoring {name}… Approve the requested permissions to continue.', false, { name: workspace.name })
      let succeeded = 0
      let failed = 0
      try {
        const target = nextWorkspaceName(workspace.name, await client.call('filePanel', 'getWorkspaces'))
        await client.call('filePanel', 'createWorkspace', target, false)
        // Keep every entry bound to the new workspace across ZIP decoding and
        // permission awaits. FileManager/provider validate this at the write.
        const mutationContext = await client.call('fileManager', 'captureWorkspaceMutationContext')
        if (!mutationContext || mutationContext.workspace !== target) throw new Error(t('Workspace changed. Import the backup again.'))
        for (const item of workspace.entries) {
          try {
            if (item.directory) await restoreDirectory(client, item.path, mutationContext)
            else await client.call('fileManager', 'writeFile', item.path, await readContent(item.entry), mutationContext)
            succeeded++
            logEntry(t('imported {path} into {target} (source {source})', { path: item.path, target, source: `${workspace.name}/${item.path}` }))
          } catch (error) {
            failed++
            logEntry(`${item.path}: ${error.message || error}`, true)
          }
        }
        showStatus(failed ? 'Restore incomplete: {succeeded} entries imported, {failed} failed. See the log below.' : 'Restore completed into {target}: {succeeded} entries imported.', !!failed, { target, succeeded, failed })
      } catch (error) {
        logEntry(String(error.message || error), true)
        showStatus('Restore failed: {error}', true, { error: error.message || String(error) })
      } finally {
        importing = false
        input.disabled = false
        list.querySelectorAll('button').forEach(button => { button.disabled = false })
      }
    }
    input.onchange = async () => {
      if (importing) return
      const id = ++generation
      list.textContent = ''
      buttons.clear()
      log.textContent = ''
      skippedMetadata = []
      document.getElementById('files').style.display = 'none'
      document.getElementById('log').style.display = 'none'
      const file = input.files && input.files[0]
      if (!file) { status.hidden = true; return }
      showStatus('Reading backup zip…')
      try {
        const skipped = []
        const workspaces = planRestore(await readEntries(file), file.name, { onSkippedEntry: path => skipped.push(path) })
        if (id !== generation) return
        skippedMetadata = skipped
        logSkippedMetadata()
        for (const workspace of workspaces) {
          const li = document.createElement('li')
          const button = document.createElement('button')
          button.type = 'button'
          button.className = 'btn btn-primary mb-1 importfile'
          buttons.set(button, workspace.name)
          button.textContent = t('Import')
          button.setAttribute('aria-label', t('Import {name}', { name: workspace.name }))
          button.onclick = () => restore(workspace)
          li.append(button, document.createTextNode(' ' + workspace.name))
          list.appendChild(li)
        }
        document.getElementById('files').style.display = ''
        showStatus('{count} workspace(s) ready. Import creates a new workspace without overwriting existing workspaces.', false, { count: workspaces.length })
      } catch (error) {
        if (id === generation) showStatus('Cannot read backup zip: {error}', true, { error: error.message || String(error) })
      }
    }
  }

  const api = { planRestore, nextWorkspaceName, restoreDirectory, start }
  if (typeof module !== 'undefined' && module.exports) module.exports = api
  else root.TronIDEBackupRestore = api
})(typeof window === 'undefined' ? globalThis : window)
