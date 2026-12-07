/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const path = require('node:path')
const { createRequire } = require('node:module')
const { EventEmitter } = require('node:events')
const { execFileSync } = require('node:child_process')
const root = path.resolve(__dirname, '../../..')
const req = createRequire(path.join(root, 'package.json'))
const source = relative => process.env.QA210_R1_BASELINE === '1' ? execFileSync('git', ['show', 'HEAD:' + relative], { cwd: root, encoding: 'utf8' }) : fs.readFileSync(path.join(root, relative), 'utf8')
const filename = path.join(root, 'apps/remix-ide/src/app/components/secure-websocket-plugin.js')
const code = req('@babel/core').transformSync(source(path.relative(root, filename)), {
  filename,
  configFile: false,
  babelrc: false,
  plugins: [req.resolve('@babel/plugin-transform-modules-commonjs')]
}).code
const WebsocketPlugin = req(path.join(path.dirname(req.resolve('@remixproject/engine-web')), 'lib/ws.js')).WebsocketPlugin
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
function fixture (fetch) {
  const sockets = []
  class Socket {
    constructor (url) { this.url = url; this.events = {}; this.readyState = 1; sockets.push(this); queueMicrotask(() => this.emit('open', {})) }
    addEventListener (name, listener) { (this.events[name] ||= new Set()).add(listener) }
    removeEventListener (name, listener) { this.events[name]?.delete(listener) }
    emit (name, event) { for (const fn of [...(this.events[name] || [])]) fn(event) }
    close () { this.readyState = 3; this.emit('close', { code: 1000 }) }
    lose () { this.readyState = 3; this.emit('close', { code: 1006 }) }
  }
  const exports = {}
  vm.runInNewContext(code, {
    exports,
    require: name => name === '@remixproject/engine-web' ? { WebsocketPlugin } : req(name),
    URL,
    Date,
    setTimeout,
    clearTimeout,
    WebSocket: Socket,
    window: { location: { origin: 'https://qa.invalid' }, AbortController, fetch }
  }, { filename })
  const plugin = new exports.SecureWebsocketPlugin({ name: 'qa-fixture', methods: [], events: [] }, { reconnectDelay: 10 })
  // Transport lifecycle only: actual engine close/retry behavior, synthetic
  // handshake completion. This does not claim real daemon protocol coverage.
  plugin.handshake = async () => { plugin.loaded = true }
  return { sockets, plugin }
}
const response = token => ({ ok: true, json: async () => ({ token }) })

test('QA251 #38 successful reconnections replenish the retry budget', async () => {
  let requests = 0
  const { sockets, plugin } = fixture(async () => response(String(++requests).repeat(32)))
  try {
    await plugin.connectToLocalService('ws://127.0.0.1:65520', 100)
    for (let cycle = 1; cycle <= 4; cycle++) {
      sockets.at(-1).lose()
      for (let wait = 0; wait < 50 && !plugin.loaded; wait++) await delay(10)
      assert.equal(sockets.length, cycle + 1, 'successful recovery cycle ' + cycle)
      assert.equal(plugin.loaded, true)
      assert.equal(new URL(sockets.at(-1).url).searchParams.get('remixdToken'), String(cycle + 1).repeat(32))
    }
  } finally { await plugin.disconnect() }
})

test('QA251 #38 failed handshakes do not replenish the retry budget', async () => {
  const { sockets, plugin } = fixture(async () => response('a'.repeat(32)))
  try {
    await plugin.connectToLocalService('ws://127.0.0.1:65520', 100)
    let failures = 0
    plugin.handshake = async () => { failures++; throw new Error('synthetic handshake failure') }
    sockets[0].lose()
    await delay(150)
    assert.equal(failures, 3)
    assert.equal(sockets.length, 4, 'initial connection plus three failed handshakes')
    await delay(100)
    assert.equal(sockets.length, 4, 'a fourth failed reconnect must not be attempted')
    assert.equal(plugin.loaded, false)
  } finally { await plugin.disconnect() }
})

test('QA210 local reconnect obtains a new daemon session token', async () => {
  let requests = 0
  const { sockets, plugin } = fixture(async () => response(++requests === 1 ? 'a'.repeat(32) : 'b'.repeat(32)))
  try {
    await plugin.connectToLocalService('ws://127.0.0.1:65520', 100)
    sockets[0].lose()
    await delay(40)
    assert.equal(sockets.length, 2)
    assert.equal(requests, 2, 'daemon restart requires a new token fetch, not replay of old authenticated URL')
    assert.equal(new URL(sockets[1].url).searchParams.get('remixdToken'), 'b'.repeat(32))
  } finally { await plugin.disconnect() }
})

test('QA210 explicit disconnect cancels scheduled reconnect', async () => {
  const { sockets, plugin } = fixture(async () => response('a'.repeat(32)))
  try {
    await plugin.connectToLocalService('ws://127.0.0.1:65520', 100)
    sockets[0].lose()
    await plugin.disconnect()
    await delay(40)
    assert.equal(sockets.length, 1, 'no new socket may open after explicit disconnect')
  } finally { await plugin.disconnect() }
})

test('QA210 disconnect during token retrieval invalidates the late continuation', async () => {
  let release
  const { sockets, plugin } = fixture(() => new Promise(resolve => { release = resolve }))
  const pending = plugin.connectToLocalService('ws://127.0.0.1:65520', 100).catch(error => error)
  await plugin.disconnect()
  release(response('a'.repeat(32)))
  await pending
  assert.equal(sockets.length, 0, 'late token must not revive a deliberately disconnected connection')
  await plugin.disconnect()
})

test('QA210 retry budget stops after exactly three failed reconnections', async () => {
  let requests = 0
  const { sockets, plugin } = fixture(async () => {
    if (++requests > 1) throw new Error('daemon offline')
    return response('a'.repeat(32))
  })
  try {
    await plugin.connectToLocalService('ws://127.0.0.1:65520', 100)
    sockets[0].lose()
    await delay(150)
    assert.equal(requests, 4, 'one initial request plus three retries')
    await delay(100)
    assert.equal(requests, 4, 'a fourth retry must never be scheduled')
    assert.equal(plugin.loaded, false)
  } finally { await plugin.disconnect() }
})

test('QA210 disconnect cancels token body and pending handshake promptly', async () => {
  for (const stage of ['body', 'handshake']) {
    let requested
    const entered = new Promise(resolve => { requested = resolve })
    const { plugin } = fixture(async () => stage === 'body'
      ? { ok: true, json: () => { requested(); return new Promise(() => {}) } }
      : response('a'.repeat(32)))
    if (stage === 'handshake') plugin.handshake = () => { requested(); return new Promise(() => {}) }
    const pending = plugin.connectToLocalService('ws://127.0.0.1:65520', 1000).catch(error => error)
    await entered
    await plugin.disconnect()
    const result = await Promise.race([pending, delay(50).then(() => 'still pending')])
    assert.notEqual(result, 'still pending', stage)
    assert.match(result.message, /cancel|disconnect/i)
    assert.equal(plugin.loaded, false)
  }
})

test('QA210 workspace owner can stop automatic reconnect and explicitly request a fresh session', async () => {
  let requests = 0; let lost = 0
  const { sockets, plugin } = fixture(async () => response((++requests === 1 ? 'a' : 'b').repeat(32)))
  plugin.onLocalConnectionLost = () => { lost++; return plugin.disconnect() }
  try {
    await plugin.connectToLocalService('ws://127.0.0.1:65520', 100)
    sockets[0].lose()
    await delay(40)
    assert.equal(lost, 1)
    assert.equal(sockets.length, 1, 'filesystem owner must explicitly reconnect after a possible root change')
    await plugin.connectToLocalService('ws://127.0.0.1:65520', 100)
    assert.equal(requests, 2)
    assert.equal(new URL(sockets[1].url).searchParams.get('remixdToken'), 'b'.repeat(32))
  } finally { await plugin.disconnect() }
})

test('QA210 remote WebSocket reconnection retains its URL without local token negotiation', async () => {
  let requests = 0
  const { sockets, plugin } = fixture(async () => { requests++; throw new Error('unexpected token request') })
  try {
    await plugin.connect('wss://remote.invalid/plugin?qa=synthetic')
    sockets[0].lose()
    await delay(40)
    assert.equal(sockets.length, 2)
    assert.equal(sockets[1].url, 'wss://remote.invalid/plugin?qa=synthetic')
    assert.equal(requests, 0)
  } finally { await plugin.disconnect() }
})

function loadProduct (relative, stubs) {
  const filename = path.join(root, relative)
  const code = req('typescript').transpileModule(source(relative), { compilerOptions: { target: 7, module: 1, esModuleInterop: true } }).outputText
  const output = { exports: {} }
  const local = createRequire(filename)
  vm.runInNewContext(code, { module: output, exports: output.exports, require: name => Object.hasOwn(stubs, name) ? stubs[name] : local(name), console, setTimeout, clearTimeout, clearInterval }, { filename })
  return output.exports
}
const Provider = loadProduct('apps/remix-ide/src/app/files/remixDProvider.js', { './fileProvider': class { constructor () { this.event = new EventEmitter(); this.type = 'localhost' } } })
test('QA210 a late provider initialization cannot restore a disconnected workspace', async () => {
  let release; let connected = 0
  const provider = new Provider({ on: () => {}, call: () => new Promise(resolve => { release = resolve }) })
  provider.event.on('connected', () => { connected++ })
  const pending = new Promise(resolve => provider.init(resolve))
  provider.close(() => {})
  release(false)
  const error = await pending
  assert.match(error?.message || '', /connection changed/)
  assert.equal(connected, 0)
  assert.equal(provider.isConnected(), false)
})

test('QA210 a delayed old file read is not returned or cached after disconnect/reconnect', async () => {
  let release
  const provider = new Provider({ call: () => new Promise(resolve => { release = resolve }) })
  provider._isReady = true
  provider.filesContent['localhost/File.sol'] = 'original editor baseline'
  const pending = new Promise(resolve => provider.get('localhost/File.sol', (error, content) => resolve({ error, content })))
  provider.close(() => {})
  provider._isReady = true // A new explicitly initialized connection.
  release({ content: 'late old daemon bytes' })
  const result = await pending
  assert.match(result.error?.message || '', /connection changed/)
  assert.equal(result.content, undefined)
  assert.equal(provider.filesContent['localhost/File.sol'], 'original editor baseline')
})

test('QA210 Remixd loss invalidates the provider, deactivates the plugin and requires manual reconnect', async () => {
  let disconnected = 0; let toggled = 0
  const alerts = []
  class Connector {
    constructor (profile) { this.profile = profile; this.name = profile.name }
    async disconnect () { disconnected++ }
    async deactivate () { return this.disconnect() }
  }
  const { RemixdHandle } = loadProduct('apps/remix-ide/src/app/files/remixd-handle.js', {
    '../components/secure-websocket-plugin': { SecureWebsocketPlugin: Connector },
    '../ui/modaldialog': {},
    '../ui/modal-dialog-custom': { alert: text => alerts.push(text) },
    '../ui/copy-to-clipboard': {},
    '../../../../../libs/remix-ui/i18n/dom': {},
    'csjs-inject': () => ({})
  })
  const provider = new Provider({ on: () => {}, call: async () => false })
  provider._isReady = true
  const manager = { actives: ['remixd'], event: new EventEmitter(), toggleActive: async () => { toggled++; await handle.deactivate(); manager.actives = [] } }
  const handle = new RemixdHandle(provider, manager, () => ({ enabled: false }))
  handle._pendingActivation = true
  handle.onLocalConnectionLost()
  assert.equal(provider.isConnected(), false, 'reads/writes must fail immediately, before asynchronous manager teardown')
  await delay(0)
  assert.equal(toggled, 1)
  assert.ok(disconnected >= 1)
  assert.equal(manager.actives.length, 0)
  assert.equal(handle._pendingActivation, false)
  assert.match(alerts.join(' '), /Reconnect explicitly.*shared folder.*unsaved/)
  await assert.rejects(handle.whenReady(), /not connected/)
})

for (const successAt of [2, 3]) {
  test('QA210 reconnection may recover at permitted retry ' + successAt, async () => {
    let requests = 0
    const { sockets, plugin } = fixture(async () => {
      requests++
      if (requests > 1 && requests < successAt + 1) throw new Error('daemon starting')
      return response((requests === 1 ? 'a' : 'b').repeat(32))
    })
    try {
      await plugin.connectToLocalService('ws://127.0.0.1:65520', 100)
      sockets[0].lose()
      await delay(150)
      assert.equal(requests, successAt + 1)
      assert.equal(sockets.length, 2)
      assert.equal(plugin.loaded, true)
      assert.equal(new URL(sockets[1].url).searchParams.get('remixdToken'), 'b'.repeat(32))
    } finally { await plugin.disconnect() }
  })
}
