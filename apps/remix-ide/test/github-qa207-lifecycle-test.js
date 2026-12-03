/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const ts = require('typescript')
const { uiError, uiErrorMessage } = require('../../../libs/remix-ui/i18n/messages')
const { uiMessage } = require('../../../libs/remix-ui/i18n/runtime')
const { withGithubPublicRead } = require('../src/lib/github-public-read')
function callbacks (names, bindings, preamble = '', self = {}) {
  const source = fs.readFileSync(require.resolve('../src/app/ui/landing-page/landing-page.js'), 'utf8')
  const ast = ts.createSourceFile('home.js', source, ts.ScriptTarget.Latest, true)
  const found = new Map()
  function visit (node) {
    if (ts.isVariableDeclaration(node) && names.includes(node.name.getText(ast))) found.set(node.name.getText(ast), node.getText(ast))
    ts.forEachChild(node, visit)
  }
  visit(ast)
  assert.equal(found.size, names.length)
  // eslint-disable-next-line no-new-func -- Run actual Home closures, replacing external I/O only.
  return new Function(...Object.keys(bindings), preamble + ';' + [...found.values()].map(code => 'const ' + code).join(';') + '; return {' + names.join(',') + '}').call(self, ...Object.values(bindings))
}
function homeFixture (lookup) {
  let session = 'old'; let login = 'old-user'
  const state = { installation: { required: true, installed: false }, get connected () { return !!session }, get user () { return { login } }, set user (value) { login = value.login } }
  const errors = []; const notifications = []; const revoked = []; const opened = []; const refreshes = []
  const auth = { getSession: () => session, getLogin: () => login, setSession: (value, user) => { session = value; login = user }, setLogin: value => { login = value }, clearSession: () => { session = '' } }
  const home = { _landingActive: true }
  const api = callbacks(['connectGithubOAuth', 'configureGithubRepositories', 'refreshGithubInstallation'], {
    githubAuth: auth,
    githubSessionState: state,
    getGithubInstallations: lookup,
    connectWithGithubOAuth: async () => ({ session: 'new', login: 'new-user', repositoryInstallationRequired: true }),
    revokeGithubSession: value => revoked.push(value),
    tooltip: () => {},
    showGithubRequestError: error => errors.push(error),
    addNotification: (...args) => notifications.push(args),
    refreshHomeSection: () => refreshes.push(state.installation),
    renderGithubTokenPanel: () => {},
    openGithubAppInstallation: url => opened.push(url),
    uiError,
    uiMessage,
    uiErrorMessage
  }, "let githubInstallationRefresh = null; let githubOAuthConnecting = false; let githubInstallationSession = 'old'; let githubAccessReturnPending = false", home)
  return { ...api, state, auth, errors, notifications, revoked, opened, refreshes, home }
}
for (const status of [429, 502, 503]) {
  test('QA207 successful OAuth survives installation HTTP ' + status, async () => {
    const f = homeFixture(async () => { throw Object.assign(uiError('GitHub App installation status is temporarily unavailable.'), { status }) })
    await f.connectGithubOAuth()
    assert.equal(f.auth.getSession(), 'new'); assert.equal(f.state.installation, null)
    assert.deepEqual(f.revoked, ['old']); assert.ok(f.notifications.some(n => n[0] === 'GitHub connected'))
  })
}
test('QA207 revoked replacement is not kept as an authenticated connection', async () => {
  const f = homeFixture(async () => { throw Object.assign(new Error('revoked'), { status: 401, code: 'invalid_session' }) })
  await f.connectGithubOAuth(); assert.equal(f.auth.getSession(), 'old'); assert.deepEqual(f.revoked, ['new'])
})

test('QA251 OAuth installation lookup excludes a competing forced refresh, then releases it', async () => {
  let release; let lookups = 0
  const installed = { required: true, installed: true, installations: [{ id: 1 }] }
  const f = homeFixture(() => ++lookups === 1 ? new Promise(resolve => { release = resolve }) : Promise.resolve(installed))
  const connecting = f.connectGithubOAuth()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(lookups, 1, 'the successful popup is awaiting its own installation lookup')
  const competing = f.refreshGithubInstallation(true)
  try {
    assert.equal(lookups, 1, 'even force refresh must not race the pending OAuth lookup')
    assert.equal(competing, undefined)
  } finally { release(installed); await connecting; await competing }
  assert.equal(f.auth.getSession(), 'new')
  await f.refreshGithubInstallation(true)
  assert.equal(lookups, 2, 'ordinary explicit refresh works after OAuth settles')
  assert.deepEqual(f.state.installation, installed)
})
for (const status of [429, 502, 503]) {
  test('QA207 configure repositories surfaces HTTP ' + status + ' without navigation', async () => {
    const failure = Object.assign(uiError('GitHub App installation status is temporarily unavailable.'), { status })
    const f = homeFixture(async () => { throw failure })
    await f.configureGithubRepositories(); assert.deepEqual(f.errors, [failure]); assert.deepEqual(f.opened, [])
  })
}
test('QA207 returning from installation replaces previously nonempty stale state', async () => {
  const installed = { required: true, installed: true }
  let calls = 0
  const f = homeFixture(async () => { calls++; return installed })
  await f.refreshGithubInstallation(); assert.equal(calls, 0)
  await f.refreshGithubInstallation(true); assert.equal(calls, 1); assert.equal(f.state.installation, installed)
})
test('QA207 old installation lookup cannot overwrite a replacement account or its in-flight lookup', async () => {
  const pending = []
  const f = homeFixture(() => new Promise(resolve => pending.push(resolve)))
  const old = f.refreshGithubInstallation(true)
  assert.equal(f.refreshGithubInstallation(true), old)
  f.auth.setSession('replacement', 'replacement-user')
  const next = f.refreshGithubInstallation(true)
  pending[0]({ installed: false, old: true }); await old
  assert.equal(f.refreshGithubInstallation(true), next)
  assert.equal(f.refreshes.length, 0)
  pending[1]({ installed: true, replacement: true }); await next
  assert.equal(f.state.installation.replacement, true)
})
test('QA207 configure ignores a late account lookup after disconnect', async () => {
  let release
  const f = homeFixture(() => new Promise(resolve => { release = resolve }))
  const pending = f.configureGithubRepositories(); f.auth.clearSession()
  release({ required: true, installUrl: 'https://github.com/apps/fixture/installations/new' }); await pending
  assert.deepEqual(f.opened, []); assert.deepEqual(f.refreshes, [])
})
function transport (respond, validate) {
  const calls = []; let session = 'expired'; let checks = 0
  const auth = { getSession: () => session, clearSession: () => { session = '' }, setSession: value => { session = value } }
  const api = withGithubPublicRead({ request: async options => { calls.push(options); return respond(calls.length, options, auth) } }, auth, async () => { checks++; return validate(auth) })
  return { api, auth, calls, get checks () { return checks } }
}
const discovery = { method: 'GET', url: 'https://bff.test/git/github.com/org/repo.git/info/refs?service=git-upload-pack', headers: { 'X-TronIDE-Session': 'expired', Accept: 'application/x-git-upload-pack-advertisement' } }
for (const origin of ['https://bff.test', '']) {
  test('QA207 confirmed expired read retries and preserves the transport URL: ' + (origin || 'same-origin relative BFF'), async () => {
    const read = { ...discovery, url: discovery.url.replace('https://bff.test', origin) }
    const f = transport(n => ({ statusCode: n === 1 ? 401 : 200 }), auth => auth.clearSession())
    assert.equal((await f.api.request(read)).statusCode, 200)
    await f.api.request({ ...discovery, method: 'POST', url: origin + '/git/github.com/org/repo.git/git-upload-pack', body: ['pack request'] })
    assert.equal(f.checks, 1); assert.equal(f.calls.length, 3)
    assert.equal(f.calls[0].url, read.url)
    assert.equal(f.calls[1].url, read.url, 'classification must not rewrite the actual request destination')
    assert.equal(f.calls[0].headers['X-TronIDE-Session'], 'expired')
    assert.ok(f.calls.slice(1).every(call => !('X-TronIDE-Session' in call.headers)))
    assert.equal(discovery.headers['X-TronIDE-Session'], 'expired', 'caller header is immutable')
  })
}
for (const options of [{ ...discovery, method: 'POST' }, { ...discovery, url: discovery.url.replace('git-upload-pack', 'git-receive-pack') }]) {
  test('QA207 write/non-discovery 401 is never replayed: ' + options.method + options.url, async () => {
    const f = transport(() => ({ statusCode: 401 }), auth => auth.clearSession())
    assert.equal((await f.api.request(options)).statusCode, 401)
    assert.equal(f.calls.length, 1); assert.equal(f.checks, 0)
  })
}
for (const mode of ['valid-private', 'replacement']) {
  test('QA207 anonymous fallback requires confirmed expiry: ' + mode, async () => {
    const f = transport(() => ({ statusCode: 401 }), auth => { if (mode === 'replacement') auth.setSession('replacement') })
    if (mode === 'replacement') await assert.rejects(f.api.request(discovery), /connection changed/)
    else assert.equal((await f.api.request(discovery)).statusCode, 401)
    assert.equal(f.calls.length, 1)
  })
}
test('QA207 anonymous 401 remains a readable reconnect error, without a retry loop', async () => {
  const f = transport(() => ({ statusCode: 401 }), auth => auth.clearSession())
  await assert.rejects(f.api.request(discovery), /session has expired/)
  assert.equal(f.calls.length, 2); assert.equal(f.checks, 1)
})
