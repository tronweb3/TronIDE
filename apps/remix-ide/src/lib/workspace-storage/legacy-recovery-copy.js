'use strict'

const { scanTree, synchronizeTree, portableLegacyTree, fingerprintManifest, readStorageMetadata, STORAGE_MARKER_PATH } = require('./migration')

function call (fs, method, ...args) {
  return new Promise((resolve, reject) => fs[method](...args, (error, value) => error ? reject(error) : resolve(value)))
}

async function recoverLegacyCopy ({ activeFs, migration, whenIdle, assertWritable, readLegacy, newId, expectedFingerprint, prepareWorkspace }) {
  const workspaces = []
  try {
    assertWritable()
    const metadata = await readStorageMetadata(activeFs, migration.targetStore)
    const legacy = await readLegacy()
    const source = await scanTree(legacy, '/', { legacyNames: true, includeContent: true })
    if (source.fingerprint !== expectedFingerprint) throw new Error('Legacy files changed after the recovery preview. Check again before copying.')
    if (source.fingerprint === (metadata.legacyRecoveryFingerprint || migration.sourceFingerprint)) return { workspaces, renamedPaths: [] }
    const portable = portableLegacyTree(source)
    const groups = new Map()
    for (const entry of portable.entries) {
      if (entry.path === STORAGE_MARKER_PATH.slice(1) || (entry.path === '.workspaces' && entry.type === 'directory')) continue
      const parts = entry.path.split('/')
      const inWorkspace = parts[0] === '.workspaces' && parts.length >= 2
      const group = inWorkspace ? parts[1] : ''
      if (!groups.has(group)) groups.set(group, [])
      const relative = inWorkspace ? parts.slice(2).join('/') : entry.path
      if (relative) groups.get(group).push({ ...entry, path: relative })
    }
    // Reject a concurrently changing legacy tree before making any copies.
    if ((await scanTree(legacy, '/', { legacyNames: true })).fingerprint !== source.fingerprint) throw new Error('Legacy files changed while reading. Check again before copying.')
    const destinations = new Map()
    const acknowledgedGroups = Object.create(null)
    try { await call(activeFs, 'mkdir', '/.workspaces') } catch (error) {
      if (!error || error.code !== 'EEXIST') throw error
    }
    for (const [name, entries] of groups) {
      const fingerprint = fingerprintManifest(entries)
      acknowledgedGroups[name] = fingerprint
      const previous = metadata.legacyRecoveryGroups
      if (previous && Object.hasOwn(previous, name) && previous[name] === fingerprint) continue
      // Older markers have only a whole-tree hash. Skip an unchanged sibling
      // only when its actual (possibly cold) active bytes prove it identical.
      if (!previous && name) {
        let exists = false
        try { exists = (await call(activeFs, 'stat', `/.workspaces/${name}`)).isDirectory() } catch (error) { if (error.code !== 'ENOENT') throw error }
        if (exists) {
          if (prepareWorkspace) await prepareWorkspace(name)
          if ((await scanTree(activeFs, `/.workspaces/${name}`)).fingerprint === fingerprint) continue
        }
      }
      const base = `${name || 'legacy-root'}-legacy-recovered-${newId()}`
      let target = base; let suffix = 1
      while (true) {
        try { await call(activeFs, 'mkdir', `/.workspaces/${target}`); break } catch (error) {
          if (!error || error.code !== 'EEXIST') throw error
          target = `${base}-${suffix++}`
        }
      }
      destinations.set(name, target)
      workspaces.push(target)
      const tree = {
        entries,
        fingerprint,
        fileCount: entries.filter(entry => entry.type === 'file').length,
        totalBytes: entries.reduce((sum, entry) => sum + entry.size, 0)
      }
      await synchronizeTree(activeFs, `/.workspaces/${target}`, tree)
      await whenIdle()
      const verified = await scanTree(activeFs, `/.workspaces/${target}`)
      if (verified.fingerprint !== tree.fingerprint) throw new Error('The recovered workspace could not be verified.')
    }
    if ((await scanTree(legacy, '/', { legacyNames: true })).fingerprint !== source.fingerprint) throw new Error('Legacy files changed during recovery. The copied workspaces were kept; check again for newer changes.')
    const renamedPaths = portable.renamedPaths.filter(item => item.to !== '.workspaces').flatMap(item => {
      const parts = item.to.split('/')
      const inWorkspace = parts[0] === '.workspaces' && parts.length >= 2
      const target = destinations.get(inWorkspace ? parts[1] : '')
      if (!target) return []
      const relative = inWorkspace ? parts.slice(2).join('/') : item.to
      return [{ from: item.from, to: ['.workspaces', target, relative].filter(Boolean).join('/') }]
    })
    await call(activeFs, 'writeFile', STORAGE_MARKER_PATH, JSON.stringify({ ...metadata, legacyRecoveryFingerprint: source.fingerprint, legacyRecoveryGroups: acknowledgedGroups, renamedPaths: [...metadata.renamedPaths, ...renamedPaths] }), 'utf8')
    await whenIdle()
    const acknowledged = await readStorageMetadata(activeFs, migration.targetStore)
    if (acknowledged.legacyRecoveryFingerprint !== source.fingerprint) throw new Error('Legacy recovery acknowledgement could not be verified.')
    return { workspaces, renamedPaths }
  } catch (error) {
    error.recoveredWorkspaces = workspaces
    throw error
  }
}

module.exports = { recoverLegacyCopy }
