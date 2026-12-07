/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { createRequire } = require('node:module')
const ts = require('typescript')

const incomplete = 'GitHub connection was not completed. No authorization result was received. Please reconnect.'
const unavailable = 'GitHub connection is temporarily unavailable. Please try again later.'
const rateLimited = 'Too many GitHub connection attempts. Wait as indicated in the popup, then try again.'
const flush = () => new Promise(resolve => setImmediate(resolve))

// Execute the real OAuth client, BFF capabilities check and session store.
// Only browser primitives, the HTTP transport and time are controlled here.
function fixture () {
  let now = 0
  let nextId = 0
  const timers = new Map()
  const listeners = new Set()
  const popups = []
  const values = new Map()
  const schedule = (fn, ms, repeat) => {
    const id = ++nextId
    timers.set(id, { fn, at: now + ms, repeat: repeat ? ms : 0 })
    return id
  }
  const clear = id => timers.delete(id)
  const window = {
    location: { origin: 'https://ide.fixture.test' },
    screenX: 0,
    screenY: 0,
    outerWidth: 1200,
    outerHeight: 900,
    crypto: require('node:crypto').webcrypto,
    sessionStorage: { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) },
    localStorage: { removeItem () {} },
    addEventListener: (_type, fn) => listeners.add(fn),
    removeEventListener: (_type, fn) => listeners.delete(fn),
    open (_url, name) {
      const popup = {
        closed: false,
        channel: name.slice('tronide-github-oauth-'.length),
        url: '',
        close () { this.closed = true },
        location: { replace: url => { popup.url = url } }
      }
      popups.push(popup)
      return popup
    },
    fetch: async () => Response.json({ authMode: 'bff-v1', githubTokenInBrowser: false, authProvider: 'oauth_app', repositoryInstallationRequired: false })
  }
  const context = vm.createContext({
    window,
    URL,
    URLSearchParams,
    Headers,
    Uint8Array,
    console,
    process: { env: { TRONIDE_GITHUB_BFF_ORIGIN: 'https://bff.fixture.test/prefix' } },
    setInterval: (fn, ms) => schedule(fn, ms, true),
    clearInterval: clear,
    setTimeout: (fn, ms) => schedule(fn, ms, false),
    clearTimeout: clear
  })
  const modules = new Map()
  function load (filename) {
    if (modules.has(filename)) return modules.get(filename).exports
    const module = { exports: {} }
    modules.set(filename, module)
    const localRequire = createRequire(filename)
    const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2018 }, fileName: filename
    }).outputText
    vm.runInContext(`(function(require, module, exports) { ${code}\n})`, context, { filename })(
      id => /github-(auth|bff)(\.js)?$/.test(id) ? load(localRequire.resolve(id)) : localRequire(id), module, module.exports)
    return module.exports
  }
  const root = path.resolve(__dirname, '../src/lib')
  const api = load(path.join(root, 'github-oauth.js'))
  const auth = load(path.join(root, 'github-auth.js'))
  return {
    api,
    auth,
    window,
    popups,
    timers,
    listeners,
    message (popup, data, overrides = {}) {
      const event = {
        origin: 'https://bff.fixture.test',
        source: popup,
        data: { source: 'tronide-github-oauth', channel: popup.channel, ...data },
        ...overrides
      }
      for (const listener of [...listeners]) listener(event)
    },
    tick (ms) {
      const end = now + ms
      while (true) {
        const next = [...timers.entries()].filter(([, item]) => item.at <= end).sort((a, b) => a[1].at - b[1].at)[0]
        if (!next) break
        const [id, item] = next
        now = item.at
        if (item.repeat) item.at += item.repeat
        else timers.delete(id)
        item.fn()
      }
      now = end
    }
  }
}

test('closing without an OAuth result reports incomplete, not user cancellation', async () => {
  const f = fixture()
  const pending = f.api.connectWithGithubOAuth()
  const result = assert.rejects(pending, { message: incomplete })
  await flush()
  f.popups[0].close()
  f.tick(500)
  await result
  assert.equal(f.timers.size, 0)
  assert.equal(f.listeners.size, 0)
})

for (const [code, expected] of [
  ['rate_limited', rateLimited], ['rate_limit_unavailable', unavailable],
  ['oauth_storage_unavailable', unavailable], ['session_unavailable', unavailable],
  ['unknown_code', 'GitHub authorization failed.'], [{ message: 'untrusted text' }, 'GitHub authorization failed.']
]) {
  test('trusted error is readable and keeps the popup open: ' + JSON.stringify(code), async () => {
    const f = fixture()
    f.auth.setSession('synthetic-existing-session', 'existing-user')
    const pending = f.api.connectWithGithubOAuth()
    const result = assert.rejects(pending, { message: expected })
    await flush()
    const popup = f.popups[0]
    f.message(popup, { error: code })
    await result
    assert.equal(popup.closed, false)
    assert.equal(f.timers.size, 0)
    assert.equal(f.listeners.size, 0)
    popup.close()
    f.tick(120000)
    f.message(popup, { error: 'rate_limited' })
    assert.equal(f.auth.getSession(), 'synthetic-existing-session')
  })
}

test('closing while capabilities is pending has the same neutral result and never navigates later', async () => {
  const f = fixture()
  let ready
  const capabilities = f.window.fetch
  f.window.fetch = () => new Promise(resolve => { ready = resolve })
  const pending = f.api.connectWithGithubOAuth()
  const result = assert.rejects(pending, { message: incomplete })
  f.popups[0].close()
  ready(await capabilities())
  await result
  assert.equal(f.popups[0].url, '')
  assert.equal(f.timers.size, 0)
})

test('OAuth waits for the BFF ten-minute attempt window before timing out', async () => {
  const f = fixture()
  let settlements = 0
  const pending = f.api.connectWithGithubOAuth().catch(error => { settlements++; throw error })
  const result = assert.rejects(pending, { message: 'GitHub connection timed out.' })
  await flush()
  f.tick(599999)
  await flush()
  assert.equal(settlements, 0)
  f.tick(1)
  await result
  assert.equal(f.popups[0].closed, true)
  assert.equal(f.timers.size, 0)
  assert.equal(f.listeners.size, 0)
  f.tick(120000)
  f.message(f.popups[0], { error: 'session_unavailable' })
  assert.equal(settlements, 1)
})

test('untrusted and stale messages cannot finish a connection; success still closes its popup', async () => {
  const f = fixture()
  let settled = false
  const pending = f.api.connectWithGithubOAuth().then(result => { settled = true; return result })
  await flush()
  const popup = f.popups[0]
  f.message(popup, { error: 'session_unavailable' }, { origin: 'https://evil.example' })
  f.message(popup, { error: 'session_unavailable' }, { source: {} })
  f.message(popup, { error: 'session_unavailable', source: 'untrusted' })
  f.message(popup, { error: 'session_unavailable', channel: 'old-channel' })
  await flush()
  assert.equal(settled, false)
  const session = 'a'.repeat(43)
  f.message(popup, { session, login: 'synthetic-user', userId: 7 })
  assert.equal((await pending).session, session)
  assert.equal(popup.closed, true)
  assert.equal(f.listeners.size, 0)
  assert.equal(f.timers.size, 0)
})

test('capabilities failure closes the blank popup and preserves its own error', async () => {
  const f = fixture()
  f.window.fetch = async () => { throw new TypeError('synthetic offline') }
  await assert.rejects(f.api.connectWithGithubOAuth(), /connection service is unavailable/)
  assert.equal(f.popups[0].closed, true)
  assert.equal(f.popups[0].url, '')
  assert.equal(f.timers.size, 0)
})

test('an old error popup cannot complete or cancel a new connection', async () => {
  const f = fixture()
  const first = assert.rejects(f.api.connectWithGithubOAuth(), { message: unavailable })
  await flush()
  const oldPopup = f.popups[0]
  f.message(oldPopup, { error: 'session_unavailable' })
  await first

  let settled = false
  const second = f.api.connectWithGithubOAuth().then(result => { settled = true; return result })
  await flush()
  const newPopup = f.popups[1]
  const success = { session: 'b'.repeat(43), login: 'synthetic-user', userId: 7 }
  f.message(oldPopup, { ...success, channel: newPopup.channel })
  f.message(newPopup, { ...success, channel: oldPopup.channel })
  oldPopup.close()
  f.tick(500)
  await flush()
  assert.equal(settled, false)
  assert.equal(newPopup.closed, false)
  f.message(newPopup, success)
  assert.equal((await second).session, success.session)
  assert.equal(f.listeners.size, 0)
  assert.equal(f.timers.size, 0)
})

test('a blocked popup does not start an OAuth request or timers', async () => {
  const f = fixture()
  let calls = 0
  f.window.open = () => null
  f.window.fetch = async () => { calls++; throw new Error('should not fetch') }
  await assert.rejects(f.api.connectWithGithubOAuth(), /Popup blocked/)
  assert.equal(calls, 0)
  assert.equal(f.timers.size, 0)
})
