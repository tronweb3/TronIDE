const test = require('node:test'); const assert = require('node:assert/strict'); const fs = require('node:fs'); const Module = require('node:module'); const path = require('node:path')
const repo = path.resolve(__dirname, '../../..')
const native = path.join(repo, 'apps/remix-ide/test/workspace-bundle-integrity-test.js')
const source = fs.readFileSync(native, 'utf8')
const setup = source.slice(0, source.indexOf('\ntest(')) + source.slice(source.indexOf('\nfunction fixture'), source.indexOf("\ntest('QA220:"))
const m = new Module(native, module); m.filename = native; m.paths = Module._nodeModulePaths(path.dirname(native)); m._compile(setup + '\nmodule.exports={fixture,WorkspaceOperationJournal,loadSource}', native)
const { fixture, WorkspaceOperationJournal } = m.exports
const { createTronProjectBundle } = require(path.join(repo, 'libs/remix-code-reader/src/services/tron-project-bundle.js'))
for (const destination of ['qa', 'other-existing']) {
  test('QA269 name collision must not attach new recovery to ' + destination, async () => {
    const h = fixture(); const project = createTronProjectBundle({ workspace: h.bundle }); const values = new Map()
    h.manager._deps.browserExplorer = { exists: async path => { assert.equal(path, 'browser/.workspaces/' + destination); return h.dirs.has(path.slice(8)) || h.files.has(path.slice(8)) } }
    h.dirs.add('.workspaces/other-existing'); h.files.set('.workspaces/other-existing/A.sol', 'original other')
    const journal = h.manager._workspaceOperationJournal = new WorkspaceOperationJournal({ storage: { getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, value) } })
    const original = journal.begin({ operation: 'earlier unrelated', workspace: 'unrelated', paths: ['keep.txt'] })
    journal.fail(original.id, 'preserve this record')
    const unrelated = journal.list({ workspace: 'unrelated' })
    const files = [...h.files]; const dirs = [...h.dirs]; let calls = 0
    h.manager.call = async (plugin, method, name) => { assert.equal(plugin, 'filePanel'); assert.equal(method, 'createWorkspace'); assert.equal(name, destination); calls++; throw new Error('workspace already exists') }
    const preview = await h.manager.previewProjectBundle(project)
    await assert.rejects(h.manager.importProjectBundle(project, { previewId: preview.previewId, workspaceName: destination }), /workspace.*already exists/i)
    assert.equal(calls, 0); assert.deepEqual([...h.files], files); assert.deepEqual([...h.dirs], dirs); assert.equal(h.provider.getWorkspace(), 'qa'); assert.equal(h.manager._workspaceMutationOwner, null)
    const reloaded = new WorkspaceOperationJournal({ storage: { getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, value) } })
    assert.deepEqual(reloaded.list({ workspace: 'unrelated' }), unrelated)
    assert.equal(reloaded.recover({ workspace: destination }).length, 0)
  })
}

for (const mode of ['quota-unavailable', 'read-failure', 'stale-owner']) {
  test('QA269 existence preflight ' + mode + ' does not reserve or mutate a destination', async () => {
    const h = fixture(); const project = createTronProjectBundle({ workspace: h.bundle }); let writes = 0; let creates = 0
    h.manager._workspaceOperationJournal = new WorkspaceOperationJournal({ storage: { getItem: () => null, setItem: () => { writes++; throw Object.assign(new Error('synthetic quota'), { name: 'QuotaExceededError' }) } } })
    h.manager._deps.browserExplorer = {
      exists: async () => {
        if (mode === 'read-failure') throw new Error('synthetic existence read failed')
        if (mode === 'stale-owner')h.manager._workspaceMutationOwner = 99
        return mode === 'quota-unavailable'
      }
    }
    h.manager.call = async () => { creates++ }
    const p = await h.manager.previewProjectBundle(project); const files = [...h.files]
    await assert.rejects(h.manager.importProjectBundle(project, { previewId: p.previewId, workspaceName: 'qa' }), error => {
      if (mode === 'quota-unavailable') {
        const { uiErrorMessage, isUiError } = require(path.join(repo, 'libs/remix-ui/i18n/messages'))
        const { createI18n } = require(path.join(repo, 'libs/remix-ui/i18n'))
        assert.equal(isUiError(error), true)
        for (const [locale, message] of [['en', 'A workspace with this name already exists.'], ['zh-CN', '已存在同名工作区。'], ['zh-TW', '已存在同名工作區。']]) { const i18n = createI18n(); i18n.setLocale(locale); assert.equal(i18n.t(uiErrorMessage(error)), message) }
      } else assert.match(error.message, mode === 'read-failure' ? /synthetic existence read failed/ : /no longer active/)
      return true
    })
    assert.equal(writes, 0); assert.equal(creates, 0); assert.deepEqual([...h.files], files)
    assert.equal(h.manager._workspaceMutationOwner, mode === 'stale-owner' ? 99 : null)
  })
}

test('QA269 native late name collision clears only its unused reservation', async () => {
  const h = fixture(); const project = createTronProjectBundle({ workspace: h.bundle }); const values = new Map()
  const journal = h.manager._workspaceOperationJournal = new WorkspaceOperationJournal({ storage: { getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, value) } })
  const preserved = journal.begin({ operation: 'earlier', workspace: 'qa', paths: ['A.sol'] })
  journal.fail(preserved.id, 'existing evidence')
  const before = journal.list({ workspace: 'qa' })
  const helper = fs.readFileSync(path.join(repo, 'apps/remix-ide/test/workspace-navigation-durability-test.js'), 'utf8')
  const begin = helper.indexOf('function loadFilePanel ()')
  const end = helper.indexOf('\ntest(', begin)
  Object.defineProperty(global, 'navigator', { configurable: true, writable: true, value: window.navigator })
  const panelHarness = new Module(native, module)
  panelHarness.filename = native; panelHarness.paths = m.paths; panelHarness.loadSource = m.exports.loadSource
  panelHarness._compile('const loadSource = module.loadSource;\n' + helper.slice(begin, end) + '\nmodule.exports = loadFilePanel()', native)
  const Panel = panelHarness.exports
  const panel = Object.create(Panel.prototype)
  panel._workspaceMutation = (_action, token) => { h.manager.assertWorkspaceMutationToken(token); return { token, owned: false } }
  panel.workspaceExists = async () => true
  h.manager._deps.browserExplorer = { exists: async () => false }
  h.manager.call = async (_plugin, method, ...args) => panel[method](...args)
  const p = await h.manager.previewProjectBundle(project)
  await assert.rejects(h.manager.importProjectBundle(project, { previewId: p.previewId, workspaceName: 'qa' }), /workspace.*already exists/i)
  assert.deepEqual(journal.list({ workspace: 'qa' }), before)
  assert.equal(h.manager._workspaceMutationOwner, null)
  assert.equal(h.read('A.sol'), 'original A')
})

test('QA269 creation refusal evidence requires its original error and exact destination', () => {
  const { workspaceAlreadyExists, isWorkspaceCreationRejected } = require(path.join(repo, 'apps/remix-ide/src/lib/workspace-creation-rejection'))
  const error = workspaceAlreadyExists('qa')
  assert.equal(isWorkspaceCreationRejected(error, 'qa'), true)
  for (const [value, name] of [[error, 'other'], [new Error(error.message), 'qa'], [{ message: error.message, code: 'WORKSPACE_EXISTS' }, 'qa'], [new Error('unknown'), undefined], [null, 'qa']]) assert.equal(isWorkspaceCreationRejected(value, name), false)
})

for (const mode of ['unknown', 'wrong-destination', 'revised']) {
  test('QA269 ' + mode + ' creation failure preserves possibly active recovery evidence', async () => {
    const { workspaceAlreadyExists } = require(path.join(repo, 'apps/remix-ide/src/lib/workspace-creation-rejection'))
    const h = fixture(); const values = new Map(); const project = createTronProjectBundle({ workspace: h.bundle })
    const journal = h.manager._workspaceOperationJournal = new WorkspaceOperationJournal({ storage: { getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, value) } })
    h.manager._deps.browserExplorer = { exists: async () => false }
    let revised
    h.manager.call = async () => {
      if (mode === 'revised') { journal.record(journal.list()[0].id, 'newer owner progress'); revised = journal.list() }
      throw mode === 'unknown' ? new Error('A workspace with this name already exists.') : workspaceAlreadyExists(mode === 'wrong-destination' ? 'other' : 'qa')
    }
    const p = await h.manager.previewProjectBundle(project)
    await assert.rejects(h.manager.importProjectBundle(project, { previewId: p.previewId, workspaceName: 'qa' }), /already exists/)
    assert.equal(journal.list().length, 1)
    if (revised) assert.deepEqual(journal.list(), revised)
    else assert.equal(journal.list()[0].state, 'failed')
    assert.equal(h.read('A.sol'), 'original A'); assert.equal(h.manager._workspaceMutationOwner, null)
  })
}

test('QA269 cleanup storage denial preserves its pending reservation and existing files', async () => {
  const { workspaceAlreadyExists } = require(path.join(repo, 'apps/remix-ide/src/lib/workspace-creation-rejection'))
  const h = fixture(); const values = new Map(); const project = createTronProjectBundle({ workspace: h.bundle })
  let denied = false; let reserved
  const journal = h.manager._workspaceOperationJournal = new WorkspaceOperationJournal({
    storage: {
      getItem: key => values.get(key) || null,
      setItem: (key, value) => {
        if (denied) throw Object.assign(new Error('synthetic cleanup quota'), { name: 'QuotaExceededError' })
        values.set(key, value)
      }
    }
  })
  h.manager._deps.browserExplorer = { exists: async () => false }
  h.manager.call = async () => { reserved = journal.list(); denied = true; throw workspaceAlreadyExists('qa') }
  const files = [...h.files]; const dirs = [...h.dirs]; const p = await h.manager.previewProjectBundle(project)
  await assert.rejects(h.manager.importProjectBundle(project, { previewId: p.previewId, workspaceName: 'qa' }), /already exists/)
  assert.deepEqual(journal.list(), reserved); assert.equal(journal.list()[0].state, 'pending')
  assert.deepEqual([...h.files], files); assert.deepEqual([...h.dirs], dirs)
  assert.equal(h.provider.getWorkspace(), 'qa'); assert.equal(h.manager._workspaceMutationOwner, null)
})

// TRONIDE-251 #70/#71: exercise the real BrowserFS/lazy-storage producers,
// rather than telling the existence checks that an unchanged directory vanished.
async function nativeCollisionFixture () {
  const h = fixture()
  const BrowserFS = require('../src/assets/js/browserfs.min.js')
  const { createInMemoryFileSystem, createDetachedFileSystem } = require('../src/lib/workspace-storage/browserfs-factory')
  const { createWorkspaceMirror } = require('../src/lib/workspace-storage/lazy-workspaces')
  const { DurableMirrorController } = require('../src/lib/workspace-storage/durable-mirror')
  const { createStorageService } = require('../src/lib/workspace-storage/bootstrap')
  const backend = await createInMemoryFileSystem(BrowserFS)
  const durable = createDetachedFileSystem(BrowserFS, backend)
  for (const name of ['/.workspaces', '/.workspaces/qa', '/.workspaces/cold-sibling']) durable.mkdirSync(name)
  for (const [name, text] of [['qa/A.sol', 'original A'], ['qa/B.sol', 'original B'], ['cold-sibling/Keep.txt', 'cold sibling bytes']]) durable.writeFileSync('/.workspaces/' + name, text)
  const reads = []; const writes = []
  for (const method of ['stat', 'readdir', 'readFile']) {
    const original = backend[method].bind(backend)
    backend[method] = (...args) => {
      reads.push([method, args[0]])
      const callback = args.pop()
      return original(...args, (...result) => queueMicrotask(() => callback(...result)))
    }
  }
  for (const method of ['writeFile', 'mkdir', 'rename', 'unlink', 'rmdir']) {
    const original = backend[method].bind(backend)
    backend[method] = (...args) => { writes.push([method, args[0]]); return original(...args) }
  }
  const mirror = await createWorkspaceMirror(BrowserFS, backend)
  const fileSystem = createDetachedFileSystem(BrowserFS, mirror)
  const controller = new DurableMirrorController(backend).install(mirror)
  const loader = mirror.workspaceLoader
  loader.setDurabilityBarrier(() => controller.whenIdle())
  await loader.prepareWorkspace('qa')
  window.remixFileSystem = fileSystem
  window.tronideWorkspaceStorage = createStorageService({ mode: 'indexeddb-mirror', controller, workspaceLoader: loader })
  const BrowserProvider = Object.getPrototypeOf(h.provider.constructor)
  const browser = new BrowserProvider('browser')
  const existence = []
  const exists = browser.exists.bind(browser)
  browser.exists = async name => { const result = await exists(name); existence.push({ name, result }); return result }
  h.manager._deps.browserExplorer = browser
  const helper = fs.readFileSync(path.join(repo, 'apps/remix-ide/test/workspace-navigation-durability-test.js'), 'utf8')
  const start = helper.indexOf('function loadFilePanel ()')
  Object.defineProperty(global, 'navigator', { configurable: true, writable: true, value: window.navigator })
  const panelModule = new Module(native, module)
  panelModule.filename = native; panelModule.paths = m.paths; panelModule.loadSource = m.exports.loadSource
  panelModule._compile('const loadSource = module.loadSource;\n' + helper.slice(start, helper.indexOf('\ntest(', start)) + '\nmodule.exports = loadFilePanel()', native)
  const panel = Object.create(panelModule.exports.prototype)
  panel._deps = { fileManager: h.manager, fileProviders: { workspace: h.provider, browser } }
  h.manager.workspaceEditorSessions = { forget () {} }
  panel.request = { setWorkspace: async (name, token) => { h.manager.assertWorkspaceMutationToken(token); await h.provider.prepareWorkspace(name); h.provider.setWorkspace(name) } }
  const values = new Map()
  const storage = { getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, value) }
  const journal = h.manager._workspaceOperationJournal = new WorkspaceOperationJournal({ storage })
  const earlier = journal.begin({ operation: 'earlier failure', workspace: 'qa', paths: ['A.sol'] })
  journal.fail(earlier.id, 'keep existing evidence')
  const before = journal.list()
  const calls = []
  let beforeCreate = async () => {}
  h.manager.call = async (plugin, method, ...args) => {
    assert.equal(plugin, 'filePanel'); assert.equal(method, 'createWorkspace')
    calls.push(args)
    await beforeCreate(args[0])
    return panel[method](...args)
  }
  const project = createTronProjectBundle({ workspace: h.bundle })
  const runImport = async name => h.manager.importProjectBundle(project, { previewId: (await h.manager.previewProjectBundle(project)).previewId, workspaceName: name })
  return { ...h, panel, fileSystem, durable, loader, controller, reads, writes, existence, calls, journal, before, storage, runImport, beforeCreate: fn => { beforeCreate = fn } }
}

for (const arrival of ['mkdir', 'rename']) {
  test('QA251 #70 actual ' + arrival + ' after preflight preserves raced-in files and clears only its reservation', async () => {
    const h = await nativeCollisionFixture()
    const destination = 'late-' + arrival
    const target = '/.workspaces/' + destination
    const staging = '/.workspaces/staged-' + arrival
    if (arrival === 'rename') {
      h.fileSystem.mkdirSync(staging)
      h.fileSystem.writeFileSync(staging + '/Keep.txt', 'raced-in original bytes')
      await h.controller.whenIdle()
    }
    assert.equal(h.fileSystem.existsSync(target), false)
    h.beforeCreate(async name => {
      assert.equal(name, destination)
      assert.equal(h.fileSystem.existsSync(target), false, 'no directory exists until after the actual preflight')
      assert.deepEqual(h.existence, [{ name: 'browser/.workspaces/' + destination, result: false }])
      assert.equal(h.journal.list({ workspace: destination }).length, 1, 'race occurs after recovery is reserved')
      if (arrival === 'rename') h.fileSystem.renameSync(staging, target)
      else { h.fileSystem.mkdirSync(target); h.fileSystem.writeFileSync(target + '/Keep.txt', 'raced-in original bytes') }
      await h.controller.whenIdle()
    })
    await assert.rejects(h.runImport(destination), /workspace.*already exists/i)
    assert.deepEqual(h.existence.map(entry => entry.result), [false, true], 'both observed results came from the actual filesystem')
    assert.equal(h.calls.length, 1)
    assert.deepEqual(h.fileSystem.readdirSync(target), ['Keep.txt'])
    assert.equal(h.durable.readFileSync(target + '/Keep.txt', 'utf8'), 'raced-in original bytes')
    if (arrival === 'rename') assert.equal(h.durable.existsSync(staging), false)
    for (const [name, content] of [['A.sol', 'original A'], ['B.sol', 'original B']]) assert.equal(h.durable.readFileSync('/.workspaces/qa/' + name, 'utf8'), content)
    assert.equal(h.provider.getWorkspace(), 'qa'); assert.equal(h.buffer(), 'original A')
    assert.equal(h.manager._workspaceMutationOwner, null)
    assert.deepEqual(new WorkspaceOperationJournal({ storage: h.storage }).list(), h.before)
    h.beforeCreate(async () => {})
    let result
    await assert.doesNotReject(async () => { result = await h.runImport('retry-' + arrival) })
    assert.equal(result.ok, true, 'the native rejection releases the lease for a legitimate new workspace')
    await h.controller.whenIdle()
    assert.equal(h.durable.readFileSync('/.workspaces/retry-' + arrival + '/A.sol', 'utf8'), 'imported A')
    assert.equal(h.durable.readFileSync(target + '/Keep.txt', 'utf8'), 'raced-in original bytes')
    assert.deepEqual(h.journal.list({ workspace: 'qa' }), h.before)
  })
}

for (const destination of ['cold-sibling', 'fresh-destination']) {
  test('QA251 #71 real lazy noncurrent workspace ' + (destination === 'cold-sibling' ? 'collision is rejected without loading or writing' : 'does not block a fresh destination'), async () => {
    const h = await nativeCollisionFixture()
    assert.equal(h.loader.isWorkspaceReady('cold-sibling'), false)
    assert.equal(h.fileSystem.existsSync('/.workspaces/cold-sibling'), true, 'the cold catalog node is real')
    assert.throws(() => h.fileSystem.readFileSync('/.workspaces/cold-sibling/Keep.txt'), error => error.code === 'TRONIDE_WORKSPACE_NOT_LOADED')
    if (destination === 'cold-sibling') {
      await assert.rejects(h.runImport(destination), /workspace.*already exists/i)
      assert.deepEqual(h.calls, [], 'FileManager preflight must reject before reserving or calling FilePanel')
      assert.deepEqual(h.writes, [], 'neither existing workspace was mutated')
      assert.deepEqual(new WorkspaceOperationJournal({ storage: h.storage }).list(), h.before)
      assert.equal(h.provider.getWorkspace(), 'qa'); assert.equal(h.buffer(), 'original A')
    } else {
      let result
      await assert.doesNotReject(async () => { result = await h.runImport(destination) })
      assert.equal(result.ok, true)
      await h.controller.whenIdle()
      assert.equal(h.durable.readFileSync('/.workspaces/fresh-destination/A.sol', 'utf8'), 'imported A')
      assert.equal(h.journal.list({ workspace: destination, includeCompleted: true })[0].state, 'completed')
      assert.deepEqual(h.journal.list({ workspace: 'qa' }), h.before)
    }
    assert.equal(h.loader.isWorkspaceReady('cold-sibling'), false, 'metadata existence must not hydrate the noncurrent workspace')
    assert.equal(h.reads.some(([, name]) => name.startsWith('/.workspaces/cold-sibling/')), false)
    assert.equal(h.durable.readFileSync('/.workspaces/cold-sibling/Keep.txt', 'utf8'), 'cold sibling bytes')
    assert.deepEqual(h.durable.readdirSync('/.workspaces/cold-sibling'), ['Keep.txt'])
    assert.equal(h.durable.readFileSync('/.workspaces/qa/A.sol', 'utf8'), 'original A')
    assert.equal(h.manager._workspaceMutationOwner, null)
  })
}

for (const name of ['cold-sibling', 'manual-fresh']) {
  test('QA251 #70 native ordinary workspace creator keeps its own collision guard: ' + name, async () => {
    const h = await nativeCollisionFixture()
    assert.equal(h.loader.isWorkspaceReady('cold-sibling'), false)
    if (name === 'cold-sibling') {
      await assert.rejects(h.panel.createWorkspace(name, false), /workspace.*already exists/i)
      assert.equal(h.provider.getWorkspace(), 'qa', 'an ordinary duplicate must not select or hydrate the existing workspace')
      assert.equal(h.loader.isWorkspaceReady('cold-sibling'), false)
      assert.deepEqual(h.writes, [], 'duplicate selection must be rejected before any native mutation')
      assert.equal(h.reads.some(([, file]) => file.startsWith('/.workspaces/cold-sibling/')), false)
    } else {
      await assert.doesNotReject(h.panel.createWorkspace(name, false))
      await h.controller.whenIdle()
      assert.equal(h.fileSystem.existsSync('/.workspaces/' + name), true)
      assert.equal(h.provider.getWorkspace(), name, 'a legitimate empty workspace is still selectable')
    }
    assert.equal(h.manager._workspaceMutationOwner, null)
    assert.deepEqual(new WorkspaceOperationJournal({ storage: h.storage }).list(), h.before)
    assert.equal(h.durable.readFileSync('/.workspaces/cold-sibling/Keep.txt', 'utf8'), 'cold sibling bytes')
    assert.equal(h.durable.readFileSync('/.workspaces/qa/A.sol', 'utf8'), 'original A')
    assert.equal(h.durable.readFileSync('/.workspaces/qa/B.sol', 'utf8'), 'original B')
    assert.equal(h.buffer(), 'original A')
  })
}
