const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')
const BrowserFS = require('../src/assets/js/browserfs.min.js')
const { uiErrorMessage } = require('../../../libs/remix-ui/i18n/messages')
const i18n = require('../../../libs/remix-ui/i18n/runtime')
const facade = BrowserFS.BFSRequire('fs')
const nativeMethods = { writeFileSync: facade.writeFileSync, rmdirSync: facade.rmdirSync }
const providerHarnessPath = path.join(__dirname, 'workspace-storage-write-barrier-test.js')
const providerSource = fs.readFileSync(providerHarnessPath, 'utf8')
const providerHarness = new Module(providerHarnessPath, module)
providerHarness.filename = providerHarnessPath; providerHarness.paths = Module._nodeModulePaths(path.dirname(providerHarnessPath))
providerHarness._compile(providerSource.slice(0, providerSource.indexOf('\nfunction persistenceHarness')) + '\nmodule.exports = loadFileProvider;', providerHarnessPath)
const entry = path.join(__dirname, '../src/migrateFileSystem.js')
const migration = new Module(entry, module); migration.filename = entry; migration.paths = Module._nodeModulePaths(path.dirname(entry))
const normalRequire = migration.require.bind(migration)
migration.require = name => name === '@remix-project/remix-lib' ? {} : name === './lib/helper' ? { joinPath: (...p) => p.map(p => p.replace(/^\/|\/$/g, '')).join('/') } : normalRequire(name)
migration._compile(ts.transpileModule(fs.readFileSync(entry, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText, entry)
const { migrateToWorkspace } = migration.exports

async function fixture ({ files = { '/z.txt': 'ORIGINAL Z' }, dirs = [], failWrite = true } = {}) {
  Object.assign(facade, nativeMethods)
  await new Promise((resolve, reject) => BrowserFS.configure({ fs: 'InMemory' }, error => error ? reject(error) : resolve()))
  const disk = BrowserFS.BFSRequire('fs')
  const FileProvider = providerHarness.exports({ remixFileSystem: disk, tronideWorkspaceStorage: null })
  const provider = new FileProvider('browser')
  await provider.createDir('browser/.workspaces')
  for (const dir of dirs) await provider.createDir('browser/' + dir)
  for (const [name, text] of Object.entries(files)) await provider.set('browser' + name, text)
  let owner = null; let sequence = 0; let selected = null; let allowed = true
  const events = []; const refreshes = []
  const manager = {
    getProvider: name => name === 'browser' ? provider : { workspacesPath: '.workspaces' },
    beginWorkspaceMutation: () => { assert.equal(owner, null); if (!allowed) throw new Error('Review prevents changes'); owner = ++sequence; return owner },
    assertWorkspaceMutationToken: token => { if (owner !== token || !allowed) throw new Error('Migration lease changed') },
    endWorkspaceMutation: token => { if (owner === token) owner = null }
  }
  const panel = {
    processCreateWorkspace: async name => provider.createDir('browser/.workspaces/' + name),
    getWorkspaces: async () => refreshes.push(disk.readdirSync('/.workspaces')),
    setWorkspace: async (name, _event, _sync, token) => { if (token !== undefined) manager.assertWorkspaceMutationToken(token); selected = name; events.push('selected') }
  }
  const nativeWrite = disk.writeFileSync.bind(disk)
  disk.writeFileSync = (name, ...args) => {
    if (failWrite && /^\/?\.workspaces\/workspace_migrated_[^/]+\/z\.txt$/.test(name)) throw new Error('QA250 synthetic migration write failure')
    const result = nativeWrite(name, ...args); events.push('write:' + name); return result
  }
  const names = () => disk.readdirSync('/.workspaces').filter(n => n.startsWith('workspace_migrated_'))
  return { disk, provider, manager, panel, names, events, refreshes, selected: () => selected, owner: () => owner, invalidate: () => { allowed = false }, run: options => migrateToWorkspace(manager, panel, options) }
}
for (const depth of [0, 1, 2]) {
  test(`QA250 #93 failed migration removes only its empty directories at depth ${depth}`, async () => {
    const h = await fixture({ dirs: depth ? [Array.from({ length: depth }, (_, i) => 'dir' + i).join('/')] : [] })
    for (let attempt = 0; attempt < 2; attempt++) await assert.rejects(h.run(), /synthetic migration write failure/)
    assert.deepEqual(h.names(), [])
    assert.equal(h.disk.readFileSync('/z.txt', 'utf8'), 'ORIGINAL Z')
    assert.equal(h.selected(), null); assert.equal(h.owner(), null)
  })
}
for (const count of [1, 2]) {
  test(`QA250 #93 partial migration retains ${count} copied files and recovery guidance`, async () => {
    const files = Object.fromEntries(Array.from({ length: count }, (_, i) => ['/a' + i + '.txt', 'ORIGINAL ' + i])); files['/z.txt'] = 'ORIGINAL Z'
    const h = await fixture({ files })
    let error; try { await h.run() } catch (value) { error = value }
    assert.match(error.message, /synthetic migration write failure/)
    assert.equal(h.names().length, 1)
    assert.match(error.message, /retained for recovery/); assert.ok(error.message.includes(h.names()[0]))
    for (const [name, text] of Object.entries(files)) {
      assert.equal(h.disk.readFileSync(name, 'utf8'), text)
      if (name !== '/z.txt') assert.equal(h.disk.readFileSync('/.workspaces/' + h.names()[0] + name, 'utf8'), text)
    }
    assert.equal(h.selected(), null); assert.equal(h.owner(), null)
  })
}
test('QA250 #93 a colliding workspace is neither overwritten nor removed', async () => {
  const h = await fixture({ files: { '/a.txt': 'NEW A', '/z.txt': 'ORIGINAL Z' } })
  const now = Date.now; Date.now = () => 214
  try {
    h.disk.mkdirSync('/.workspaces/workspace_migrated_214'); h.disk.writeFileSync('/.workspaces/workspace_migrated_214/a.txt', 'EXISTING A')
    await assert.rejects(h.run())
    assert.equal(h.disk.readFileSync('/.workspaces/workspace_migrated_214/a.txt', 'utf8'), 'EXISTING A')
  } finally { Date.now = now }
})

test('QA251 #40 legacy migration refuses a destination file created after directory reservation', async () => {
  const h = await fixture({ failWrite: false, files: { '/a.txt': 'LEGACY A' } })
  const complete = h.provider._completeStorageMutation.bind(h.provider)
  let destination
  h.provider._completeStorageMutation = async (...args) => {
    const result = await complete(...args)
    const name = h.names()[0]
    if (name && !destination) {
      destination = '/.workspaces/' + name + '/a.txt'
      h.disk.writeFileSync(destination, 'LATE DESTINATION EDIT')
    }
    return result
  }
  await assert.rejects(h.run(), /destination changed before copying/)
  assert.equal(h.disk.readFileSync(destination, 'utf8'), 'LATE DESTINATION EDIT')
  assert.equal(h.disk.readFileSync('/a.txt', 'utf8'), 'LEGACY A')
  assert.equal(h.selected(), null)
  assert.equal(h.owner(), null)
})
test('QA250 #93 atomic empty-directory cleanup preserves a late file', async () => {
  const h = await fixture(); const remove = h.disk.rmdirSync.bind(h.disk)
  h.disk.rmdirSync = name => { h.disk.writeFileSync(name + '/late.txt', 'LATER EDIT'); return remove(name) }
  await assert.rejects(h.run(), /synthetic migration write failure/)
  assert.equal(h.names().length, 1)
  assert.equal(h.disk.readFileSync('/.workspaces/' + h.names()[0] + '/late.txt', 'utf8'), 'LATER EDIT')
})
test('QA250 #93 invalidated lease prevents cleanup without hiding recovery data', async () => {
  const h = await fixture(); const write = h.disk.writeFileSync
  h.disk.writeFileSync = (...args) => { if (args[0].includes('/.workspaces/')) h.invalidate(); return write(...args) }
  await assert.rejects(h.run(), /retained for recovery/)
  assert.equal(h.names().length, 1); assert.equal(h.owner(), null)
})
test('QA250 #93 cleanup persistence failure does not claim that rollback succeeded', async () => {
  const h = await fixture(); const complete = h.provider._completeStorageMutation.bind(h.provider); let removing = false
  const remove = h.disk.rmdirSync.bind(h.disk); h.disk.rmdirSync = name => { removing = true; return remove(name) }
  h.provider._completeStorageMutation = (...args) => removing ? Promise.reject(new Error('cleanup commit failed')) : complete(...args)
  await assert.rejects(h.run(), /retained for recovery/)
  assert.equal(h.disk.readFileSync('/z.txt', 'utf8'), 'ORIGINAL Z'); assert.equal(h.owner(), null)
})
test('QA250 #93 successful nested migration preserves full source paths and fingerprint idempotency', async () => {
  const h = await fixture({ failWrite: false, files: { '/dir/nested/a.txt': 'NESTED A', '/z.txt': 'ORIGINAL Z' }, dirs: ['dir/nested', 'empty'] })
  const result = await h.run()
  assert.equal(h.selected(), result.workspaceName); assert.equal(h.owner(), null)
  assert.equal(h.disk.readFileSync('/.workspaces/' + result.workspaceName + '/dir/nested/a.txt', 'utf8'), 'NESTED A')
  assert.equal(h.disk.readFileSync('/dir/nested/a.txt', 'utf8'), 'NESTED A')
  assert.deepEqual(h.disk.readdirSync('/.workspaces/' + result.workspaceName + '/empty'), [])
  await assert.rejects(h.run({ previousFingerprint: result.sourceFingerprint }), e => e.code === 'MIGRATION_ALREADY_CURRENT')
  assert.equal(h.names().length, 1)
})
test('QA250 #93 empty legacy source does not allocate or select a workspace', async () => {
  const h = await fixture({ files: {} }); await assert.rejects(h.run(), /No file to migrate/)
  assert.deepEqual(h.names(), []); assert.equal(h.selected(), null)
})
test('QA250 #93 localized failure guidance preserves unknown diagnostic text literally', async () => {
  const h = await fixture(); let error; try { await h.run() } catch (value) { error = value }
  for (const [locale, text] of [['en', 'Download all files'], ['zh-CN', '下载全部文件'], ['zh-TW', '下載全部檔案']]) {
    i18n.setLocale(locale); const rendered = i18n.t(uiErrorMessage(error)); assert.ok(rendered.includes(text), rendered); assert.match(rendered, /QA250 synthetic migration write failure/)
  }
  i18n.setLocale('en')
})

for (const mode of ['false', 'throw', 'async']) {
  test(`QA250 #93 ${mode} provider refusal stops before selection and fingerprint publication`, async () => {
    const h = await fixture({ failWrite: false })
    h.provider.set = (_path, _value, callback) => {
      if (mode === 'throw') throw new Error('refused')
      if (mode === 'false') return false
      return new Promise(resolve => setImmediate(() => { callback(new Error('refused')); resolve(false) }))
    }
    await assert.rejects(h.run(), /refused/)
    assert.equal(h.selected(), null); assert.deepEqual(h.names(), []); assert.equal(h.owner(), null)
  })
}
test('QA250 #93 selection waits for provider durability while retaining the operation lease', async () => {
  const h = await fixture({ failWrite: false }); const set = h.provider.set.bind(h.provider); let release; let accepted
  const started = new Promise(resolve => { accepted = resolve })
  h.provider.set = (name, text, callback) => {
    set(name, text)
    return new Promise(resolve => { release = () => { callback(); resolve(true) }; accepted() })
  }
  const pending = h.run()
  await started
  assert.equal(h.selected(), null); assert.notEqual(h.owner(), null)
  assert.throws(() => h.manager.beginWorkspaceMutation(), /strictly equal/)
  release(); const result = await pending
  assert.equal(h.selected(), result.workspaceName); assert.equal(h.owner(), null)
})
test('QA250 #93 both manual and automatic failure toasts use the owned recovery descriptor', async () => {
  const h = await fixture(); let failure; try { await h.run() } catch (error) { failure = error }
  const source = fs.readFileSync(path.join(__dirname, '../src/app/ui/landing-page/landing-page.js'), 'utf8')
  const ast = ts.createSourceFile('landing.js', source, ts.ScriptTarget.Latest, true)
  let manual; let automatic
  const visit = node => {
    if (ts.isVariableDeclaration(node) && node.name.getText(ast) === 'migrate' && node.initializer?.getText(ast).includes('LEGACY_MIGRATION_ALREADY_CURRENT')) manual = node.initializer.getText(ast)
    if (ts.isMethodDeclaration(node) && node.name.getText(ast) === 'autoMigrate') automatic = node.getText(ast)
    ts.forEachChild(node, visit)
  }
  visit(ast); assert.ok(manual); assert.ok(automatic)
  const messages = []; const timers = []; let handler
  const context = {
    uiMessage: i18n.uiMessage,
    tooltip: value => messages.push(value),
    migrateToWorkspace: async () => { throw failure },
    window: { localStorage: { getItem: () => null } },
    LEGACY_MIGRATION_FINGERPRINT_KEY: 'fixture',
    LEGACY_MIGRATION_ALREADY_CURRENT: 'MIGRATION_ALREADY_CURRENT',
    setTimeout: callback => { timers.push(callback); return 214 }
  }
  const vm = require('node:vm')
  await vm.runInNewContext(`let migrationInProgress = false; let migrationModal; (${manual})`, context)()
  assert.equal(messages.at(-1), failure.migrationMessage)
  const Auto = vm.runInNewContext(`(class { ${automatic} })`, context)
  const auto = new Auto(); auto._autoMigrateTimers = []; auto._landingActive = true; auto.appManager = { event: { on: (_name, callback) => { handler = callback } } }
  auto.autoMigrate(); await handler({ name: 'fileManager' }); timers[0]()
  assert.equal(messages.at(-1), failure.migrationMessage)
})

test('QA250 #93 a failed writable store refuses retries before allocating more empty workspaces', async () => {
  const h = await fixture(); let failed = false
  h.provider._assertStorageWritable = () => { if (failed) throw new Error('storage unavailable') }
  h.provider.set = (_path, _value, callback) => { failed = true; callback(new Error('durable write failed')); return false }
  await assert.rejects(h.run(), /retained for recovery/)
  const names = h.names(); assert.equal(names.length, 1)
  await assert.rejects(h.run(), /storage unavailable/)
  assert.deepEqual(h.names(), names); assert.equal(h.owner(), null)
})
test('QA250 #93 lazy module load failure remains actionable without starting migration', async () => {
  const isolated = new Module(entry, module); isolated.filename = entry; isolated.paths = migration.paths
  const require = migration.require.bind(migration)
  isolated.require = name => { if (name === './lib/legacy-workspace-migration.cjs') throw new Error('Loading chunk synthetic failed'); return require(name) }
  isolated._compile(ts.transpileModule(fs.readFileSync(entry, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText, entry)
  await assert.rejects(isolated.exports.migrateToWorkspace({}, {}), error => {
    assert.match(error.message, /Loading chunk/)
    assert.equal(i18n.t(error.migrationMessage), 'This feature could not load. Check your connection and try again, or refresh the page.')
    return true
  })
})
