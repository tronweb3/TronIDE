'use strict'

function workspaceBackupName (workspace, now = new Date()) {
  const safe = Array.from(String(workspace || 'workspace').normalize('NFC')
    // Control characters are deliberately rejected in filenames.
    // eslint-disable-next-line no-control-regex
    .replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, '_').trim().replace(/[. ]+$/g, '')).slice(0, 48).join('') || 'workspace'
  // UTC and milliseconds distinguish quick consecutive backups; the prefix
  // also avoids reserved Windows names such as CON. Limit Unicode code points
  // so the complete filename stays below the 255-byte filesystem limit.
  const stamp = now.toISOString().replace(/[-:.]/g, '')
  return `tronideBackup-${safe}-${stamp}.zip`
}

// Keep the workspace level in the archive, not just in the download's name.
// Restore Backup Zip also understands this layout in legacy backups.
function workspaceBackupPath (workspace, path) {
  const name = String(workspace || '')
  const relative = String(path || '').replace(/^\/+/, '')
  if (!name || /[/\\\0]/.test(name) || name === '.' || name === '..' ||
      !relative || relative.split('/').some(part => part === '.' || part === '..') || /[\\\0]/.test(relative)) {
    throw new Error('Invalid workspace backup path')
  }
  return `.workspaces/${name}/${relative}`
}

function addWorkspaceBackupFile (zip, path, content) {
  // Upload/restore wraps only non-UTF-8 bytes in this data URL. Ordinary
  // text files can also contain data URLs: never decode them by prefix alone.
  const prefix = 'data:application/octet-stream;base64,'
  if (typeof content === 'string' && content.startsWith(prefix)) {
    let bytes
    try { bytes = Uint8Array.from(atob(content.slice(prefix.length)), char => char.charCodeAt(0)) } catch (_) {}
    if (bytes) {
      try { new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch (_) {
        zip.file(path, bytes)
        return
      }
    }
  }
  zip.file(path, content)
}

async function populateWorkspaceBackup (zip, provider, workspace, snapshotContent) {
  const root = workspaceBackupPath(workspace, '__root__').slice(0, -'__root__'.length)
  zip.folder(root)
  await provider.copyFolderToJson('/', ({ path, content, rawBytes }) => {
    const savedText = content
    if (snapshotContent) content = snapshotContent(path, content)
    if (content === savedText && rawBytes instanceof Uint8Array) {
      // An unchanged lossy text view must not replace raw legacy/Git bytes.
      // Valid text still follows the existing upload-wrapper and BOM rules;
      // an actually edited snapshot continues to take precedence.
      try { new TextDecoder('utf-8', { fatal: true }).decode(rawBytes) } catch (_) { content = rawBytes }
    }
    const target = workspaceBackupPath(workspace, path)
    addWorkspaceBackupFile(zip, target, content)
  }, ({ path }) => {
    // The provider emits its absolute root but workspace-relative descendants.
    const relative = String(path || '').replace(/^\/+|\/+$/g, '')
    if (!relative || relative === root.replace(/\/$/, '')) return
    zip.folder(workspaceBackupPath(workspace, relative))
  })
}

module.exports = { workspaceBackupName, workspaceBackupPath, populateWorkspaceBackup, addWorkspaceBackupFile }
