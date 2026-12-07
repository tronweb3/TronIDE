/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const fs = require('node:fs'); const path = require('node:path'); const Module = require('node:module'); const test = require('node:test'); const assert = require('node:assert/strict')
const root = path.resolve(__dirname, '../../..'); const native = path.join(root, 'apps/remix-ide/test/gist-deep-link-lifecycle-test.js'); const req = Module.createRequire(native); const ts = req('typescript')
require('@babel/register')({ cache: false, babelrc: false, configFile: false, plugins: ['@babel/plugin-transform-modules-commonjs'], ignore: [/node_modules/], extensions: ['.js'] })
const A = 'a'.repeat(32); const B = 'b'.repeat(32); const tick = () => new Promise(resolve => setImmediate(resolve))
function actualGist (fetch, alerts) {
  global.window = { fetch }
  const filename = path.resolve(__dirname, '../src/lib/gist-handler.js')
  const loaded = new Module(filename, module); loaded.filename = filename; loaded.paths = Module._nodeModulePaths(path.dirname(filename))
  const normal = loaded.require.bind(loaded)
  loaded.require = name => name === '../app/ui/modal-dialog-custom' ? { alert: (...args) => alerts.push(args) } : name === './github-auth' ? { getSession: () => '' } : normal(name)
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, filename)
  return loaded.exports
}
const file = path.join(root, 'apps/remix-ide/src/app/panels/file-panel.js'); const source = fs.readFileSync(file, 'utf8'); const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true); let klass
function visit (node) { if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) klass = node; else ts.forEachChild(node, visit) } visit(ast)
const ctor = klass.members.find(ts.isConstructorDeclaration); const index = ctor.body.statements.findIndex(n => n.getText(ast).startsWith('this._workspaceInitPromise =')); assert.ok(index >= 0)
const methods = ['render', 'initWorkspace', 'importDeepLink', ...(klass.members.some(n => n.name?.getText(ast) === '_consumeDeepLink') ? ['_consumeDeepLink'] : [])].map(name => klass.members.find(n => n.name?.getText(ast) === name).getText(ast)).join('\n')
const QueryParams = req('../src/lib/query-params'); const lastWorkspace = req('../src/lib/last-workspace'); const normalizeGistId = req('../src/lib/normalize-gist-id'); const { normalizeUrlImport } = req('../src/lib/url-param-security'); const { decodeUrlBase64, DEEP_LINK_LIMITS } = req('../src/lib/url-base64'); const { bufferToHex, keccakFromString } = req('ethereumjs-util')
const providerFile = path.join(root, 'apps/remix-ide/src/app/files/workspaceFileProvider.js'); const providerText = fs.readFileSync(providerFile, 'utf8'); const providerAst = ts.createSourceFile(providerFile, providerText, ts.ScriptTarget.Latest, true); const providerClass = providerAst.statements.find(ts.isClassDeclaration); const normalizer = providerAst.statements.find(n => ts.isFunctionDeclaration(n) && n.name?.text === 'normalizeWorkspaceName'); const setter = providerClass.members.find(n => n.name?.getText(providerAst) === 'setWorkspace')
// AST-selected repository code only; browser/provider boundaries are synthetic.
// eslint-disable-next-line no-new-func
const nativeSetWorkspace = new Function('lastWorkspace', normalizer.getText(providerAst) + '\nreturn ({' + setter.getText(providerAst) + '}).setWorkspace')(lastWorkspace)
const URL_A = 'https://raw.githubusercontent.com/example/repository/main/A.sol'; const CODE_A = Buffer.from('contract A {}').toString('base64'); const CODE_B = Buffer.from('contract B {}').toString('base64')
function fixture ({ startup = {}, pause = false, urlError = false, gistOutcomes = {}, gistFailure } = {}) {
  const alerts = []; const requests = []; const writes = []; const opens = []; const creates = []; const files = new Map(); let release
  const Handler = actualGist(async url => { const id = url.split('/').pop(); requests.push({ kind: 'gist', id }); if (gistFailure === 'network') throw Error('synthetic network failure'); if (gistFailure === '404') return Response.json({ message: 'Not Found' }, { status: 404 }); return Response.json({ files: { 'README.md': { content: 'remote-' + id } } }) }, alerts)
  const transport = global.window.fetch; const session = new Map(); const location = { hash: '', pathname: '/', search: '' }
  const win = { fetch: transport, location, document: { title: 'isolated QA281' }, addEventListener () {}, sessionStorage: { getItem: k => session.get(k) || null, setItem: (k, v) => session.set(k, v) }, localStorage: { getItem: () => null, setItem () {} }, history: { state: null, replaceState (_s, _t, next) { location.hash = new URL(next, 'https://qa.invalid').hash } } }; global.window = win
  const setHash = params => { const oldURL = 'https://qa.invalid/' + location.hash; location.hash = '#' + Object.entries(params).map(([k, v]) => k + '=' + v).join('&'); return { oldURL, newURL: 'https://qa.invalid/' + location.hash } }; setHash(startup)
  const provider = {
    workspace: 'default_workspace',
    _writeGeneration: 0,
    _assertGitWriteAllowed () {},
    _workspaceStorage: () => null,
    event: { emit () {} },
    prepareWorkspace: async () => {},
    captureMutationContext () { return { workspace: this.workspace, generation: this._writeGeneration } },
    setWorkspace: nativeSetWorkspace,
    set (name, content, callback) { writes.push({ name, content }); files.set(name, content); if (pause && writes.length === 1 && !requests.some(r => r.kind === 'url')) release = () => callback(null); else callback(null) }
  }
  const localRequire = name => name === '../../lib/last-workspace' ? lastWorkspace : req(name)
  // AST-selected complete repository methods, not a copy or user-supplied code.
  // eslint-disable-next-line no-new-func
  const Panel = new Function('QueryParams', 'GistHandler', 'normalizeGistId', 'normalizeUrlImport', 'decodeUrlBase64', 'DEEP_LINK_LIMITS', 'bufferToHex', 'keccakFromString', 'modalDialogCustom', 'STORAGE_MARKER_PATH', 'lastWorkspace', 'require', `return class {constructor(){${ctor.body.statements.slice(index).map(n => n.getText(ast)).join('\n')}}\n${methods}}`)(QueryParams, Handler, normalizeGistId, normalizeUrlImport, decodeUrlBase64, DEEP_LINK_LIMITS, bufferToHex, keccakFromString, { alert: (...a) => alerts.push(a) }, '/marker', lastWorkspace, localRequire)
  const panel = new Panel(); panel.el = {}; panel.renderComponent = () => {}; panel.getWorkspaces = async () => {}; panel.removePluginActions = () => {}; panel.appManager = { on () {} }
  panel.processCreateWorkspace = async name => creates.push(name); panel.createWorkspace = async name => { creates.push(name); provider.setWorkspace(name) }
  panel.request = { setWorkspace: async name => provider.setWorkspace(name) }
  panel._deps = { fileProviders: { workspace: provider, browser: { resolveDirectory: (_p, cb) => cb(null, {}) } }, fileManager: { openedFiles: {}, restoreWorkspaceTabs: async () => {}, captureWorkspaceMutationContext: () => provider.captureMutationContext(), getProvider: () => provider, openFile: async name => opens.push(name), setBatchFiles (batch, _p, _o, callback) { const id = Object.keys(batch)[0].split('/')[1].replace('gist-', ''); const accepted = gistOutcomes[id] !== false; if (accepted) for (const [name, value] of Object.entries(batch)) files.set(name, value.content); callback(null, accepted) } } }
  panel.call = async (plugin, method, url) => {
    assert.equal(plugin, 'contentImport'); assert.equal(method, 'resolve'); requests.push({ kind: 'url', url })
    if (urlError) throw Error('synthetic URL import failed')
    if (pause && requests.filter(r => r.kind === 'url').length === 1) await new Promise(resolve => { release = resolve })
    return { cleanUrl: 'A.sol', content: 'remote A source' }
  }
  return { panel, provider, requests, writes, opens, alerts, creates, files, setHash, hash: () => location.hash, release: () => { assert.equal(typeof release, 'function'); release() }, navigate (params) { panel._onDeepLinkHashChange(setHash(params)) }, async ready () { panel.render(); await panel._workspaceInitPromise } }
}

for (const [name, params, options] of [['bad code', { code: '%%%' }, {}], ['blocked URL', { url: 'https://example.invalid/A.sol' }, {}], ['failed URL resolution', { url: URL_A }, { urlError: true }]]) {
  test('related: runtime ' + name + ' must not repeat on compiler-only hash changes', async () => {
    const h = fixture(options); await h.ready(); h.navigate(params); await h.panel._deepLinkQueue; assert.equal(h.alerts.length, 1)
    h.navigate({ ...params, optimize: 'true' }); await h.panel._deepLinkQueue
    assert.equal(h.alerts.length, 1)
  })
}
for (const key of ['code', 'url']) {
  const params = key === 'code' ? { code: CODE_A } : { url: URL_A }
  test('related: runtime in-flight ' + key + ' command must coalesce compiler changes', async () => {
    const h = fixture({ pause: true }); await h.ready(); h.navigate(params); await tick(); assert.equal(h.provider.workspace, 'code-sample')
    h.navigate({ ...params, runs: '201' }); h.release(); await h.panel._deepLinkQueue
    assert.equal(h.writes.length, 1)
  })
  test('control: startup in-flight ' + key + ' consumes its command once', async () => {
    const h = fixture({ startup: params, pause: true }); h.panel.render(); await tick(); h.navigate({ ...params, version: 'builtin' }); h.release(); await h.panel._workspaceInitPromise; await tick(); await h.panel._deepLinkQueue
    assert.equal(h.writes.length, 1); assert.ok(!new QueryParams().get()[key])
  })
}
for (const middleSuccess of [false, true]) {
  test((middleSuccess ? 'control' : 'related') + ': successful Gist A then ' + (middleSuccess ? 'successful' : 'canceled') + ' B then explicit A', async () => {
    const h = fixture({ startup: { gist: A }, gistOutcomes: { [B]: middleSuccess } }); await h.ready(); h.navigate({ gist: B }); await h.panel._deepLinkQueue; h.navigate({ gist: A }); await h.panel._deepLinkQueue
    const ids = h.requests.map(r => r.id); assert.deepEqual(ids, [A, B, A])
  })
}
test('related: successful Gist then switching workspace and removing/readding its link must reopen it', async () => {
  const h = fixture({ startup: { gist: A } }); await h.ready(); h.navigate({}); await h.panel._deepLinkQueue; h.provider.setWorkspace('other-workspace'); assert.equal(h.provider.lastLoadedGistId, A)
  h.navigate({ gist: A }); await h.panel._deepLinkQueue
  assert.equal(h.provider.workspace, 'gist-sample'); assert.equal(h.requests.length, 2)
})
test('conditional scheduling probe: older URL cleanup must not consume a new code command before its event is handled', async () => {
  const h = fixture({ pause: true }); await h.ready(); h.navigate({ url: URL_A }); await tick()
  // Browser hashchange delivery is a separate task. This probe controls that
  // boundary only; browser reachability/order is NOT claimed by this test.
  h.setHash({ code: CODE_B, optimize: 'true' }); h.release(); await h.panel._deepLinkQueue
  const remaining = new QueryParams().get(); assert.equal(remaining.code, CODE_B)
})
for (const cold of [true, false]) {
  for (const outcome of ['cancel', '404', 'network', 'success']) {
    test(`QA281 Gist ${outcome} cold=${cold}: settled compiler changes are not commands`, async () => {
      const h = fixture({ startup: cold ? { gist: A } : {}, gistFailure: outcome, gistOutcomes: { [A]: outcome !== 'cancel' } })
      await h.ready(); if (!cold) { h.navigate({ gist: A }); await h.panel._deepLinkQueue }
      assert.equal(h.requests.length, 1)
      for (const [key, value] of Object.entries({ optimize: 'true', runs: '201', evmVersion: 'london', version: 'builtin' })) {
        h.navigate({ ...new QueryParams().get(), [key]: value }); await h.panel._deepLinkQueue
        assert.equal(h.requests.length, 1, key + ' cannot repeat the import')
      }
      assert.equal(h.alerts.length, ['404', 'network'].includes(outcome) ? 1 : 0)
      assert.equal(h.provider.lastLoadedGistId, outcome === 'success' ? A : undefined)
    })
  }
}
test('QA281 native queued events retain A B A provenance instead of reading latest location', async () => {
  const h = fixture(); await h.ready()
  const events = [h.setHash({ gist: A }), h.setHash({ gist: B }), h.setHash({ gist: A })]
  for (const event of events) h.panel._onDeepLinkHashChange(event)
  await h.panel._deepLinkQueue
  assert.deepEqual(h.requests.map(r => r.id), [A, B, A])
})
test('QA281 old URL completion keeps newer remaps and flags until its queued import commits', async () => {
  const h = fixture({ pause: true }); await h.ready(); h.navigate({ url: URL_A }); await tick()
  const remaps = Buffer.from('@qa=./qa').toString('base64')
  h.navigate({ code: CODE_B, remaps, deployProxy: 'true', runs: '201' }); h.release(); await h.panel._deepLinkQueue
  assert.deepEqual(h.writes.map(w => w.content), ['remote A source', 'contract B {}', '@qa=./qa'])
  assert.deepEqual(new QueryParams().get(), { deployProxy: 'true', runs: '201' })
})
test('QA281 consumed source can be explicitly retried; stale compiler event never replays it', async () => {
  const h = fixture(); await h.ready()
  h.navigate({ code: CODE_A }); const stale = h.setHash({ code: CODE_A, runs: '201' }); await h.panel._deepLinkQueue
  h.panel._onDeepLinkHashChange(stale); await h.panel._deepLinkQueue; assert.equal(h.writes.length, 1)
  h.navigate({ code: CODE_A }); await h.panel._deepLinkQueue; assert.equal(h.writes.length, 2)
})
test('QA281 old completion does not consume an explicitly reselected identical URL command', async () => {
  const h = fixture({ pause: true }); await h.ready(); h.navigate({ url: URL_A }); await tick()
  h.navigate({}); h.navigate({ url: URL_A })
  let hashBeforeSecond; const call = h.panel.call.bind(h.panel)
  h.panel.call = async (...args) => { hashBeforeSecond = h.hash(); return call(...args) }
  h.release(); await h.panel._deepLinkQueue
  assert.match(hashBeforeSecond, /url=/); assert.equal(h.requests.length, 2)
})

for (const command of [{ code: '%%%' }, { url: 'https://example.invalid/blocked.sol' }]) {
  test('QA281 rejected cold ' + Object.keys(command)[0] + ' consumes only its command and creates a default workspace', async () => {
    const h = fixture({ startup: { ...command, runs: '201' } }); await h.ready()
    assert.deepEqual(h.creates, ['default_workspace'])
    assert.equal(h.alerts.length, 1); assert.equal(h.writes.length, 0)
    assert.deepEqual(new QueryParams().get(), { runs: '201' })
  })
}
