/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
require('@babel/register')({ cache: false, babelrc: false, configFile: false, plugins: ['@babel/plugin-transform-modules-commonjs'], ignore: [/node_modules/], extensions: ['.js'] })
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')
const normalizeGistId = require('../src/lib/normalize-gist-id')
const A = 'a'.repeat(32); const B = 'b'.repeat(32)
const tick = () => new Promise(resolve => setImmediate(resolve))
function deferred () { let finish; const promise = new Promise((resolve) => { finish = resolve }); return { promise, resolve: finish } }
function actualGist (fetch, alerts) {
  global.window = { fetch }
  const filename = path.resolve(__dirname, '../src/lib/gist-handler.js')
  const loaded = new Module(filename, module); loaded.filename = filename; loaded.paths = Module._nodeModulePaths(path.dirname(filename))
  const normal = loaded.require.bind(loaded)
  loaded.require = name => name === '../app/ui/modal-dialog-custom' ? { alert: (...args) => alerts.push(args) } : name === './github-auth' ? { getSession: () => '' } : normal(name)
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, filename)
  return loaded.exports
}
// Execute original constructor lifecycle statements and complete original methods,
// selected by AST, with only browser/provider/network boundaries substituted.
function panelFixture ({ startup = {}, pauseInit = false, actualHandler } = {}) {
  const filename = path.resolve(__dirname, '../src/app/panels/file-panel.js')
  const source = fs.readFileSync(filename, 'utf8'); const ast = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true)
  let klass
  const findClass = n => { if (ts.isClassExpression(n) || ts.isClassDeclaration(n)) klass = n; else ts.forEachChild(n, findClass) }
  findClass(ast); assert.ok(klass)
  const ctor = klass.members.find(n => ts.isConstructorDeclaration(n))
  const start = ctor.body.statements.findIndex(n => n.getText(ast).startsWith('this._workspaceInitPromise ='))
  assert.ok(start >= 0)
  const methods = ['getWorkspaces', 'initWorkspace', 'importDeepLink', 'render', '_consumeDeepLink'].map(name => klass.members.find(n => n.name && n.name.getText(ast) === name).getText(ast)).join('\n')
  let params = startup; const calls = []; const alerts = []; const init = deferred(); const imports = []
  const provider = { prepareWorkspace: async name => calls.push(['prepare', name]), setWorkspace: name => calls.push(['switch', name]), lastLoadedGistId: null }
  const Handler = actualHandler || class {
    loadFromGist (p) { calls.push(['load', p.gist]); const done = deferred(); imports.push({ id: p.gist, resolve: result => { if (result) provider.lastLoadedGistId = p.gist; done.resolve(result) } }); this.pendingLoad = done.promise; return true }
  }
  const QueryParams = class { get () { return { ...params } } remove (keys) { for (const key of keys) delete params[key]; return true } }
  // AST-selected repository methods only; never accepts runtime/user source.
  // eslint-disable-next-line no-new-func
  const Panel = new Function('requireUserPermission', 'QueryParams', 'GistHandler', 'normalizeGistId', 'modalDialogCustom', 'STORAGE_MARKER_PATH', 'lastWorkspace', 'require', `return class {constructor(){${ctor.body.statements.slice(start).map(n => n.getText(ast)).join('\n')}}\n${methods}}`)(() => {}, QueryParams, Handler, normalizeGistId, { alert: (...args) => alerts.push(args) }, '/storage-marker', { get: () => null }, require)
  const panel = new Panel()
  panel._deps = { fileProviders: { workspace: provider, browser: { resolveDirectory: (_path, cb) => cb(null, {}) } }, fileManager: { openedFiles: {}, restoreWorkspaceTabs: async () => {}, captureWorkspaceMutationContext: () => ({ generation: 1 }), getProvider: () => provider } }
  panel.request = { setWorkspace: async name => calls.push(['switch', name]) }; panel.renderComponent = () => {}; panel.appManager = { on () {} }; panel.removePluginActions = () => {}
  panel.createWorkspace = async name => { calls.push(['default', name]); if (pauseInit) await init.promise }
  panel.processCreateWorkspace = async name => calls.push(['create', name]); panel.getWorkspaces = async () => {}; panel.el = {}
  global.window = { ...(global.window || {}), addEventListener () {} }
  return { panel, provider, calls, imports, alerts, init, navigate: next => { params = next; panel._onDeepLinkHashChange() } }
}
test('a concurrent workspace listing on first launch recovers after the default files load', async () => {
  const { panel, provider, init, alerts } = panelFixture({ pauseInit: true })
  delete panel.getWorkspaces
  provider.workspacesPath = '.workspaces'
  let created = false
  panel._deps.fileProviders.browser.resolveDirectory = (path, done) => {
    if (path === '/') return done(null, {})
    assert.equal(path, '/.workspaces')
    if (!created) return done(Object.assign(new Error('missing workspace directory'), { code: 'ENOENT' }))
    done(null, { '.workspaces/default_workspace': { isDirectory: true } })
  }
  const startup = panel.initWorkspace()
  assert.deepEqual(await panel.getWorkspaces(), [])
  assert.deepEqual(alerts, [])
  created = true
  init.resolve()
  assert.equal(await startup, 'default_workspace')
  assert.deepEqual(await panel.getWorkspaces(), ['default_workspace'])
  assert.deepEqual(alerts, [])
})

test('Gist navigation waits for default workspace initialization', async () => {
  const h = panelFixture({ pauseInit: true }); h.panel.render(); h.navigate({ gist: A }); await tick()
  assert.deepEqual(h.calls, [['default', 'default_workspace']])
  h.init.resolve(); await h.panel._workspaceInitPromise; await tick()
  assert.deepEqual(h.calls.filter(c => c[0] === 'load'), [['load', A]])
  h.imports[0].resolve(true); await h.panel._deepLinkQueue
})
test('Gist startup waits for durable completion and compiler hash changes do not repeat it', async () => {
  const h = panelFixture({ startup: { gist: A } }); let settled = false
  h.panel.render(); h.panel._workspaceInitPromise.then(() => { settled = true }); await tick()
  assert.equal(settled, false); assert.equal(h.imports.length, 1)
  h.navigate({ gist: A, version: 'compiler-changed' }); await tick(); assert.equal(h.imports.length, 1)
  h.imports[0].resolve(false); await h.panel._workspaceInitPromise; await tick()
  assert.equal(h.imports.length, 1, 'cancelled startup is not repeated by its own compiler hash event')
})
test('Gist pending duplicates coalesce, distinct A B A requests retain order after cancellation', async () => {
  const h = panelFixture(); h.panel._workspaceInitPromise = Promise.resolve()
  h.navigate({ gist: A }); await tick(); h.navigate({ gist: A, version: 'x' }); h.navigate({ gist: B }); h.navigate({ gist: A }); await tick()
  assert.deepEqual(h.imports.map(i => i.id), [A])
  h.imports[0].resolve(false); await tick(); assert.deepEqual(h.imports.map(i => i.id), [A, B])
  h.imports[1].resolve(true); await tick(); assert.deepEqual(h.imports.map(i => i.id), [A, B, A])
  h.imports[2].resolve(true); await h.panel._deepLinkQueue
  h.navigate({ gist: A, theme: 'dark' }); await tick(); assert.equal(h.imports.length, 3); await h.panel._deepLinkQueue
})
test('Invalid Gist never creates or switches a workspace and reports actionable error', async () => {
  const h = panelFixture(); h.panel._workspaceInitPromise = Promise.resolve()
  h.navigate({ gist: 'bad-id' }); await h.panel._deepLinkQueue
  assert.deepEqual(h.calls, []); assert.equal(h.alerts.length, 1); assert.match(String(h.alerts[0]), /valid Gist ID or URL/)
})
test('Invalid startup Gist is consumed without suppressing a separate code import', async () => {
  const h = panelFixture({ startup: { gist: 'bad-id', code: 'independent-code-command' } })
  const original = h.panel.importDeepLink.bind(h.panel)
  const consumed = []
  h.panel.importDeepLink = async (params, query) => {
    if (!params.gist && params.code) { consumed.push(params.code); return true }
    return original(params, query)
  }
  h.panel.render(); await h.panel._workspaceInitPromise
  assert.deepEqual(h.calls, []); assert.deepEqual(consumed, ['independent-code-command'])
  assert.equal(h.alerts.length, 1); assert.match(String(h.alerts[0]), /valid Gist ID or URL/)
})
for (const outcome of ['success', 'cancel', 'callback-error', 'fetch-error', 'missing-files', 'capture-throw', 'capture-reject']) {
  test('Actual Gist completion settles only on durable callback: ' + outcome, async () => {
    const alerts = []; const fetched = deferred(); const written = deferred(); let callback; const provider = { lastLoadedGistId: 'previous' }
    const Handler = actualGist(async () => { await fetched.promise; if (outcome === 'fetch-error') throw Error('synthetic fetch failure'); return Response.json(outcome === 'missing-files' ? {} : { files: { 'A.sol': { content: 'contract A {}' } } }) }, alerts)
    const manager = { captureWorkspaceMutationContext () { if (outcome === 'capture-throw') throw Error('capture failed'); if (outcome === 'capture-reject') return Promise.reject(Error('capture failed')); return { generation: 1 } }, getProvider: () => provider, setBatchFiles (_files, _target, _overwrite, cb) { callback = cb; written.resolve() } }
    const handler = new Handler(); assert.equal(handler.loadFromGist({ gist: A }, manager), true)
    assert.ok(handler.pendingLoad instanceof Promise)
    let settled = false; handler.pendingLoad.then(() => { settled = true }); await tick()
    if (!outcome.startsWith('capture-')) assert.equal(settled, false)
    fetched.resolve()
    if (['success', 'cancel', 'callback-error'].includes(outcome)) { await written.promise; await tick(); assert.equal(settled, false); assert.equal(provider.lastLoadedGistId, 'previous'); callback(outcome === 'callback-error' ? Error('durability failed') : null, outcome !== 'cancel') }
    assert.equal(await handler.pendingLoad, outcome === 'success'); assert.equal(provider.lastLoadedGistId, outcome === 'success' ? A : 'previous')
    assert.equal(alerts.length, ['success', 'cancel'].includes(outcome) ? 0 : 1)
  })
}
