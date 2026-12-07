/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test'); const assert = require('node:assert/strict'); const fs = require('node:fs'); const path = require('node:path'); const { createRequire } = require('node:module'); const { EventEmitter } = require('node:events')
const filename = path.resolve(__dirname, '../src/app/files/remixd-handle.js'); const local = createRequire(filename); const loaded = { exports: {} }
class Connector { constructor (profile) { this.name = profile.name } }
const stubs = { '../components/secure-websocket-plugin': { SecureWebsocketPlugin: Connector }, '../ui/modaldialog': {}, '../ui/modal-dialog-custom': {} }
const code = require('typescript').transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { target: 7, module: 1, esModuleInterop: true } }).outputText
// eslint-disable-next-line no-new-func
new Function('require', 'module', 'exports', code)(name => Object.hasOwn(stubs, name) ? stubs[name] : local(name), loaded, loaded.exports)
function fixture (context) {
  let finish; const calls = []; const provider = { event: new EventEmitter(), init: cb => { finish = cb }, _resumeVerifiedWorkspace: async () => context.current?.provider === 'localhost' }
  const handle = new loaded.exports.RemixdHandle(provider, { event: new EventEmitter() }, () => context.current)
  handle.call = async (...args) => { calls.push(args) }
  return { handle, provider, calls, finish: error => finish(error) }
}
for (const provider of ['localhost', 'browser', undefined]) {
  test(`QA250 reconnect verified current provider=${provider} publishes only when changing workspace`, async () => {
    const f = fixture({ current: { enabled: false, provider } }); const ready = f.handle._initialiseProvider(0)
    assert.deepEqual(f.calls, [], 'provider validation must finish first'); f.finish(); await ready
    const navigation = f.calls.filter(call => call[0] === 'filePanel')
    assert.equal(navigation.length, provider === 'localhost' ? 0 : 1)
    if (navigation.length) assert.deepEqual(navigation[0].slice(1), ['setWorkspace', { name: ' - connect to localhost - ', isLocalhost: true }, true, true])
    assert.deepEqual(f.calls.filter(call => call[0] === 'manager').map(call => call[2]), ['hardhat', 'slither'])
  })
}
for (const current of ['localhost', 'browser']) {
  test(`QA250 reconnect uses provider after awaited validation: ${current}`, async () => {
    const state = { current: { provider: current === 'localhost' ? 'browser' : 'localhost' } }; const f = fixture(state)
    const ready = f.handle._initialiseProvider(0); state.current = { provider: current }; f.finish(); await ready
    assert.equal(f.calls.filter(call => call[0] === 'filePanel').length, current === 'localhost' ? 0 : 1)
  })
}
for (const provider of ['localhost', 'browser']) {
  test(`QA250 reconnect failed validation never publishes or enables tools: ${provider}`, async () => {
    const f = fixture({ current: { provider } }); const error = new Error('synthetic validation failure'); const ready = f.handle._initialiseProvider(0)
    f.finish(error); await assert.rejects(ready, cause => cause === error); assert.deepEqual(f.calls, [])
  })
}
test('QA250 reconnect canceled activation cannot publish after validation', async () => {
  const f = fixture({ current: { provider: 'browser' } }); const ready = f.handle._initialiseProvider(0)
  f.handle._activationGeneration++; f.finish(); await ready; assert.deepEqual(f.calls, [])
})
test('QA250 reconnect caller-owned workspace activation does not publish twice', async () => {
  const f = fixture({ current: { provider: 'browser' } }); f.handle.requestWorkspaceActivation()
  const ready = f.handle._initialiseProvider(0); f.finish(); await ready
  assert.equal(f.calls.filter(call => call[0] === 'filePanel').length, 0)
})

test('QA250 reconnect absent review context still publishes the selected workspace', async () => {
  const f = fixture({ current: undefined }); const ready = f.handle._initialiseProvider(0)
  f.finish(); await ready; assert.equal(f.calls.filter(call => call[0] === 'filePanel').length, 1)
})

for (const outcome of ['saved', 'failed', 'canceled']) {
  test('QA250 reconnect awaits native draft persistence before activating tools: ' + outcome, async () => {
    const f = fixture({ current: { provider: 'localhost' } }); let release; const failure = new Error('synthetic draft save failure')
    f.provider._resumeVerifiedWorkspace = () => new Promise((resolve, reject) => { release = () => outcome === 'failed' ? reject(failure) : resolve(true) })
    const ready = f.handle._initialiseProvider(0); f.finish(); await new Promise(resolve => setImmediate(resolve))
    assert.equal(typeof release, 'function'); assert.deepEqual(f.calls, [])
    if (outcome === 'canceled') f.handle._activationGeneration++
    release()
    if (outcome === 'failed') await assert.rejects(ready, error => error === failure)
    else await ready
    assert.equal(f.calls.length, outcome === 'saved' ? 2 : 0)
  })
}
