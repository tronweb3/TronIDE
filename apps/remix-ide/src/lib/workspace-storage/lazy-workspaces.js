'use strict'

const { createAsyncMirror, createDetachedFileSystem } = require('./browserfs-factory')

const WORKSPACE_NOT_LOADED = 'TRONIDE_WORKSPACE_NOT_LOADED'
const WORKSPACE_PREFIX = '/.workspaces/'
const FACADE_GUARD = Symbol('workspace-exists-guard')
const call = (fs, method, ...args) => new Promise((resolve, reject) => fs[method](...args, (error, value) => error ? reject(error) : resolve(value)))

async function createWorkspaceMirror (browserFS, asyncFileSystem) {
  const paths = browserFS.BFSRequire('path')
  const cold = new Set()
  const pending = new Map()
  let whenIdle = () => Promise.resolve()
  const normalize = name => typeof name === 'string' ? paths.resolve('/', name) : ''
  const workspaceRoot = name => {
    if (typeof name !== 'string' || !name || name === '.' || name === '..' || /[/\\\0]/.test(name)) throw new Error('Workspace name must be a single safe path segment.')
    return WORKSPACE_PREFIX + name
  }
  // AsyncMirror's initial scan still creates the catalog's directory nodes,
  // but skips their contents. All other root metadata uses the normal reader.
  const hydrationView = new Proxy(asyncFileSystem, {
    get (target, property) {
      if (property === 'readdir') {
        return (name, callback) => {
          if (/^\/\.workspaces\/[^/]+$/.test(name)) {
            cold.add(name)
            callback(null, [])
          } else target.readdir(name, callback)
        }
      }
      const value = target[property]
      return typeof value === 'function' ? value.bind(target) : value
    }
  })
  const mirror = await createAsyncMirror(browserFS, hydrationView)
  // Filtering is only for initial hydration, never for the persistence queue.
  mirror._async = asyncFileSystem
  const source = createDetachedFileSystem(browserFS, asyncFileSystem)
  const memory = createDetachedFileSystem(browserFS, mirror._sync)

  function affectedRoots (name, { metadata = false, recursive = false } = {}) {
    const path = normalize(name)
    return [...cold].filter(root => (path === root && !metadata) || path.startsWith(root + '/') || (recursive && root.startsWith(path.replace(/\/$/, '') + '/')))
  }

  function assertPathReady (name, options) {
    if (!affectedRoots(name, options).length) return
    const error = new Error('Workspace files have not been loaded. Select the workspace or retry the read before editing.')
    error.code = WORKSPACE_NOT_LOADED
    throw error
  }

  function removeMemoryChildren (root) {
    for (const child of memory.readdirSync(root)) {
      const name = root + '/' + child
      if (memory.statSync(name).isDirectory()) {
        removeMemoryChildren(name)
        memory.rmdirSync(name)
      } else memory.unlinkSync(name)
    }
  }

  function load (root) {
    if (!cold.has(root)) return Promise.resolve()
    if (pending.has(root)) return pending.get(root)
    const promise = (async () => {
      // A pending rename or file write must reach its native commit before a
      // second view reads from the backing store. No cold mutation can pass
      // the guards below while this read is in flight.
      await whenIdle()
      const entries = []
      async function read (name) {
        const stat = await call(source, 'stat', name)
        if (stat.isDirectory()) {
          if (name !== root) entries.push({ name, mode: stat.mode, directory: true })
          for (const child of (await call(source, 'readdir', name)).slice().sort()) await read(name + '/' + child)
        } else if (stat.isFile()) {
          entries.push({ name, mode: stat.mode, content: await call(source, 'readFile', name) })
        } else throw new Error('Unsupported workspace entry type during loading.')
      }
      await read(root)
      // Publish in one synchronous stack only after every read succeeds. A
      // failed memory copy remains guarded; retry clears only that partial
      // in-memory view, never any authoritative IndexedDB data.
      removeMemoryChildren(root)
      for (const entry of entries) {
        if (entry.directory) memory.mkdirSync(entry.name, entry.mode)
        else memory.writeFileSync(entry.name, entry.content, { mode: entry.mode })
      }
      cold.delete(root)
    })().finally(() => { if (pending.get(root) === promise) pending.delete(root) })
    pending.set(root, promise)
    return promise
  }

  function preparePath (name, options) {
    const roots = affectedRoots(name, options)
    return roots.length === 1 ? load(roots[0]) : Promise.all(roots.map(load))
  }

  // Metadata about the catalog node is already available. Its children are
  // not: treating the placeholder as empty would lose files during deletion,
  // rename, backups or compare-and-write checks.
  const metadataMethods = new Set(['stat', 'exists', 'realpath'])
  const recursiveMethods = new Set(['rename', 'rmdir', 'unlink'])
  const methods = ['stat', 'exists', 'realpath', 'open', 'readdir', 'readFile', 'writeFile', 'appendFile', 'truncate', 'mkdir', 'rmdir', 'unlink', 'rename', 'chmod', 'chown', 'utimes']
  for (const method of methods) {
    const options = { metadata: metadataMethods.has(method) || method === 'mkdir', recursive: recursiveMethods.has(method) }
    const names = args => method === 'rename' ? args.slice(0, 2) : args.slice(0, 1)
    const sync = mirror[method + 'Sync']
    if (typeof sync === 'function') {
      mirror[method + 'Sync'] = function (...args) {
        for (const name of names(args)) assertPathReady(name, options)
        return sync.apply(this, args)
      }
    }
    // exists has an absence-only callback, so it cannot safely report a load
    // failure. Its public facade requires explicit preparation instead.
    if (method === 'exists') continue
    const original = mirror[method]
    if (typeof original === 'function') {
      mirror[method] = function (...args) {
        const callback = args.at(-1)
        Promise.all(names(args).map(name => preparePath(name, options))).then(() => original.apply(this, args), error => callback(error))
      }
    }
  }

  function installFacade (fs) {
    if (fs[FACADE_GUARD]) return
    Object.defineProperty(fs, FACADE_GUARD, { value: true })
    // BrowserFS's Node facade catches *all* exists errors and returns false.
    // Check before that catch, looking up the current root on every call so
    // reinitializing the shared facade cannot retain a stale loader closure.
    for (const method of ['exists', 'existsSync']) {
      const original = fs[method]
      fs[method] = function (name, ...args) {
        const loader = fs.getRootFS()?.workspaceLoader
        if (loader) loader.assertPathReady(name, { metadata: true })
        return original.call(this, name, ...args)
      }
    }
  }

  Object.defineProperty(mirror, 'workspaceLoader', {
    value: Object.freeze({
      preparePath,
      assertPathReady,
      prepareWorkspace: name => load(workspaceRoot(name)),
      isWorkspaceReady: name => !cold.has(workspaceRoot(name)),
      setDurabilityBarrier: barrier => { if (typeof barrier !== 'function') throw new TypeError('A durability barrier is required.'); whenIdle = barrier },
      installFacade
    })
  })
  return mirror
}

module.exports = { WORKSPACE_NOT_LOADED, createWorkspaceMirror }
