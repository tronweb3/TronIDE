/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')
const { execFileSync } = require('node:child_process')
const root = path.resolve(__dirname, '../../..')
function load (relative, stubs = {}) {
  const file = path.join(root, relative)
  const source = process.env.QA209_BASELINE === '1' ? execFileSync('git', ['show', 'HEAD:' + relative], { cwd: root, encoding: 'utf8' }) : fs.readFileSync(file, 'utf8')
  const m = new Module(file, module); m.filename = file; m.paths = Module._nodeModulePaths(path.dirname(file))
  const normal = m.require.bind(m); m.require = name => Object.hasOwn(stubs, name) ? stubs[name] : normal(name)
  m._compile(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText, file)
  return m.exports
}
const { Web3ProviderModule } = load('apps/remix-ide/src/app/tabs/web3-provider.js', {
  '@remixproject/engine': { Plugin: class {} }, '@remix-project/remix-lib': {}, '../ui/permission-security': {}
})
for (const caller of [undefined, 'scriptRunner']) test('QA209 Review restricts trusted provider writes but not reads: ' + caller, async () => {
  let enabled = true; const dispatched = []
  const bridge = new Web3ProviderModule({ web3: () => ({ currentProvider: { sendAsync: (payload, cb) => { dispatched.push(payload.method); cb(null, { result: 42 }) } } }) }, () => ({ enabled }))
  bridge.currentRequest = caller ? { from: caller } : null
  bridge.call = async () => ({ name: 'scriptRunner' }) // manager-owned native scriptRunner profile
  await assert.rejects(bridge.sendAsync({ method: 'eth_sendTransaction', params: [] }), e => e.code === 'REVIEW_MODE')
  await assert.rejects(bridge.sendAsync({ method: 'wallet/broadcasttransaction', params: [] }), e => e.code === 'REVIEW_MODE')
  assert.deepEqual(dispatched, [])
  assert.equal((await bridge.sendAsync({ method: 'eth_getBalance', params: [] })).result, 42)
  enabled = false
  await bridge.sendAsync({ method: 'eth_sendTransaction', params: [] })
  assert.deepEqual(dispatched, ['eth_getBalance', 'eth_sendTransaction'])
  bridge.assertExternalRpcAllowed = async () => { enabled = true }
  await assert.rejects(bridge.sendAsync({ method: 'eth_sendTransaction' }), e => e.code === 'REVIEW_MODE')
  assert.equal(dispatched.length, 2, 'late Review activation prevents dispatch')
})
const forwarded = []
const { RemixdHandle } = load('apps/remix-ide/src/app/files/remixd-handle.js', {
  '../components/secure-websocket-plugin': { SecureWebsocketPlugin: class { callPluginMethod (key, args) { forwarded.push({ key, args }); return 'daemon result' } } },
  '../ui/modaldialog': {}, '../ui/modal-dialog-custom': {}, '../ui/copy-to-clipboard': {},
  'csjs-inject': () => ({})
})
test('QA209 direct remixd mutators respect both workspace Review and localhost Review', () => {
  const handle = Object.create(RemixdHandle.prototype)
  let activeReview = true; let localReview = false
  handle.getReviewContext = () => ({ enabled: activeReview })
  handle.localhostProvider = { _assertReviewWritable () { if (localReview) throw Object.assign(new Error('local Review'), { code: 'REVIEW_MODE' }) } }
  forwarded.length = 0
  for (const method of ['set', 'setIfUnchanged', 'rename', 'remove', 'createDir']) assert.throws(() => handle.callPluginMethod(method, ['fixture']), e => e.code === 'REVIEW_MODE')
  assert.equal(forwarded.length, 0)
  assert.equal(handle.callPluginMethod('get', ['fixture']), 'daemon result')
  activeReview = false; localReview = true
  assert.throws(() => handle.callPluginMethod('set', ['fixture', 'new']), e => e.code === 'REVIEW_MODE')
  localReview = false
  assert.equal(handle.callPluginMethod('set', ['fixture', 'new']), 'daemon result')
  assert.deepEqual(forwarded.map(x => x.key), ['get', 'set'])
})
const pluginSecurity = load('libs/remix-lib/src/workspace/pluginSecurity.ts')
test('QA209 local plugin validators reject CSP-incompatible IPv6 while preserving supported loopback transports', () => {
  for (const [scheme, transport] of [['http', 'iframe'], ['https', 'iframe'], ['ws', 'ws'], ['wss', 'ws']]) {
    const rejected = pluginSecurity.validateLocalPluginUrl(`${scheme}://[::1]:39117`, transport)
    assert.equal(rejected.ok, false); assert.match(rejected.errors.join(' '), /IPv6/)
    for (const host of ['localhost', '127.0.0.1']) assert.equal(pluginSecurity.validateLocalPluginUrl(`${scheme}://${host}:39117`, transport).ok, true)
  }
})
