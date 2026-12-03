/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { createRequire } = require('node:module')
const ts = require('typescript')
const { uiError, uiErrorMessage, englishMessage } = require('../../../libs/remix-ui/i18n/messages')
const { uiMessage } = require('../../../libs/remix-ui/i18n/runtime')
const tick = () => new Promise(resolve => setImmediate(resolve))
const expired = 'GitHub session has expired or was revoked. Connect GitHub again from the Home tab, then try again.'
const network = 'GitHub connection service is unavailable. Check your connection and try again.'
function fixture (prior = '') {
  const values = new Map(); const modules = new Map(); const revoked = []; const notifications = []; const messages = []; const opened = []
  const transport = { reply: async () => Response.json({ required: true, installed: true, installUrl: 'https://github.com/apps/qa80/installations/new' }) }
  const window = {
    sessionStorage: { getItem: k => values.get(k), setItem: (k, v) => values.set(k, v), removeItem: k => values.delete(k) },
    localStorage: { removeItem () {} },
    dispatchEvent () {},
    setTimeout,
    clearTimeout,
    fetch: async (url, init) => {
      if (init.method === 'DELETE') { revoked.push(init.headers.get('X-TronIDE-Session')); return new Response(null, { status: 204 }) }
      return transport.reply(url, init)
    }
  }
  function load (filename) {
    if (modules.has(filename)) return modules.get(filename).exports
    const module = { exports: {} }; modules.set(filename, module)
    const local = createRequire(filename)
    const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText
    // eslint-disable-next-line no-new-func -- Execute real modules; replace only browser primitives and HTTP.
    new Function('require', 'module', 'exports', 'window', 'process', 'CustomEvent', code)(id => /github-auth(?:\.js)?$/.test(id) ? load(local.resolve(id)) : local(id), module, module.exports, window, { env: { TRONIDE_GITHUB_BFF_ORIGIN: 'https://bff.fixture.test' } }, class {})
    return module.exports
  }
  const auth = load(path.resolve(__dirname, '../src/lib/github-auth.js'))
  const bff = load(path.resolve(__dirname, '../src/lib/github-bff.js'))
  if (prior) auth.setSession(prior, 'prior-user')
  const state = { installation: null, get connected () { return auth.isConnected() }, user: null }
  const names = ['connectGithubOAuth', 'configureGithubRepositories', 'showGithubRequestError', 'refreshGithubInstallation']
  const source = fs.readFileSync(require.resolve('../src/app/ui/landing-page/landing-page.js'), 'utf8')
  const ast = ts.createSourceFile('home.js', source, ts.ScriptTarget.Latest, true); const declarations = new Map()
  function visit (node) {
    if (ts.isVariableDeclaration(node) && names.includes(node.name.getText(ast))) declarations.set(node.name.getText(ast), node.getText(ast))
    ts.forEachChild(node, visit)
  }
  visit(ast); assert.equal(declarations.size, names.length)
  const bindings = {
    githubAuth: auth,
    githubSessionState: state,
    getGithubInstallations: bff.getGithubInstallations,
    connectWithGithubOAuth: async () => ({ session: 'new-session', login: 'new-user', repositoryInstallationRequired: true }),
    revokeGithubSession: bff.revokeSession,
    tooltip: msg => messages.push(englishMessage(msg)),
    addNotification: (title, message, type) => notifications.push({ title, message: englishMessage(message), type }),
    refreshHomeSection () {},
    renderGithubTokenPanel () {},
    openGithubAppInstallation: url => opened.push(url),
    uiError,
    uiMessage,
    uiErrorMessage
  }
  // eslint-disable-next-line no-new-func -- Evaluate actual Home callbacks, not a copy of their implementation.
  const api = new Function(...Object.keys(bindings), "let githubOAuthConnecting=false, githubInstallationSession='', githubInstallationRefresh=null, githubAccessReturnPending=false;" + [...declarations.values()].map(x => 'const ' + x).join(';') + ';return {' + names.join(',') + '}').call({ _landingActive: true }, ...Object.values(bindings))
  return { ...api, auth, state, transport, revoked, notifications, messages, opened }
}
for (const code of ['authorization_revoked', 'invalid_session']) {
  for (const prior of ['', 'prior-session']) {
    test(`QA250 #80 actual ${code} invalidation reports failure with ${prior ? 'prior' : 'no prior'} session`, async () => {
      const f = fixture(prior); f.transport.reply = async () => Response.json({ error: code }, { status: 401 })
      await f.connectGithubOAuth(); await tick()
      assert.equal(f.auth.getSession(), '')
      assert.equal(f.messages.at(-1), expired)
      assert.deepEqual(f.notifications.at(-1), { title: 'GitHub connection failed', message: expired, type: 'error' })
      assert.ok(f.revoked.includes('new-session'))
      assert.equal(f.notifications.some(n => n.title === 'GitHub connected'), false)
      f.transport.reply = async () => Response.json({ required: false, installed: true })
      await f.connectGithubOAuth(); assert.equal(f.auth.getSession(), 'new-session')
      assert.equal(f.notifications.at(-1).title, 'GitHub connected')
    })
  }
}
for (const next of ['', 'replacement-user-session']) {
  test(`QA250 #80 late401 preserves ${next ? 'replacement account' : 'intentional disconnect'} without stale failure`, async () => {
    const f = fixture('prior-session'); let reply
    f.transport.reply = () => new Promise(resolve => { reply = resolve })
    const pending = f.connectGithubOAuth(); await tick()
    f.auth.setSession(next, next ? 'other-user' : '')
    reply(Response.json({ error: 'invalid_session' }, { status: 401 })); await pending; await tick()
    assert.equal(f.auth.getSession(), next)
    assert.deepEqual(f.notifications, [])
    assert.equal(f.messages.includes(expired), false)
  })
}
test('QA250 #80 a transient network lookup still keeps the newly approved session', async () => {
  const f = fixture(); f.transport.reply = async () => { throw new TypeError('Failed to fetch') }
  await f.connectGithubOAuth(); assert.equal(f.auth.getSession(), 'new-session')
  assert.equal(f.messages.at(-1), network); assert.deepEqual(f.revoked, [])
})
for (const installation of [null, { required: true, installed: true }]) {
  test(`QA250 #81 ${installation ? 'Manage' : 'Check'} network failure is actionable and retry remains available`, async () => {
    const f = fixture('prior-session'); f.state.installation = installation
    f.transport.reply = async () => { throw new TypeError('Failed to fetch') }
    await f.configureGithubRepositories()
    assert.equal(f.messages.at(-1), network); assert.equal(f.auth.getSession(), 'prior-session'); assert.deepEqual(f.opened, [])
    f.transport.reply = async () => Response.json({ required: true, installed: true, installUrl: 'https://github.com/apps/qa80/installations/new' })
    await f.configureGithubRepositories(); assert.deepEqual(f.opened, ['https://github.com/apps/qa80/installations/new'])
  })
}
test('QA250 #81 an authored HTTP denial keeps its specific message', async () => {
  const f = fixture('prior-session'); f.transport.reply = async () => Response.json({ error: 'rate_limited' }, { status: 429, headers: { 'Retry-After': '7' } })
  await f.configureGithubRepositories(); assert.match(f.messages.at(-1), /Wait at least 7 seconds/)
  assert.equal(f.auth.getSession(), 'prior-session'); assert.deepEqual(f.opened, [])
})

for (const next of ['', 'replacement-user-session']) {
  test(`QA250 #81 late401 preserves ${next ? 'replacement account' : 'intentional disconnect'} without stale failure`, async () => {
    const f = fixture('prior-session'); let reply
    f.transport.reply = () => new Promise(resolve => { reply = resolve })
    const pending = f.configureGithubRepositories(); await tick()
    f.auth.setSession(next, next ? 'other-user' : '')
    reply(Response.json({ error: 'invalid_session' }, { status: 401 })); await pending
    assert.equal(f.auth.getSession(), next); assert.deepEqual(f.messages, []); assert.deepEqual(f.notifications, [])
  })
}
test('QA251 #31 repository selection refusal forces a fresh installation lookup', async () => {
  const f = fixture('prior-session')
  let reads = 0
  f.transport.reply = async () => { reads++; return Response.json({ required: true, installed: reads > 1 }) }
  await f.refreshGithubInstallation()
  assert.equal(reads, 1)
  assert.equal(f.state.installation.installed, false)
  f.showGithubRequestError(Object.assign(new Error('Select this repository'), { code: 'repository_not_selected' }))
  await tick()
  assert.equal(reads, 2, 'an access refusal must not reuse the cached installation state')
  assert.equal(f.state.installation.installed, true)
  assert.equal(f.auth.getSession(), 'prior-session')
})

test('QA250 #81 current401 still reports the actionable session error', async () => {
  const f = fixture('prior-session'); f.transport.reply = async () => Response.json({ error: 'invalid_session' }, { status: 401 })
  await f.configureGithubRepositories()
  assert.equal(f.auth.getSession(), ''); assert.equal(f.messages.at(-1), expired)
  assert.deepEqual(f.notifications.at(-1), { title: 'GitHub connection failed', message: expired, type: 'error' })
})
for (const method of ['connectGithubOAuth', 'configureGithubRepositories']) {
  test(`QA250 ${method} ignores a401 body that arrives after a newer connection`, async () => {
    const f = fixture('prior-session'); let body
    f.transport.reply = async () => ({ status: 401, ok: false, headers: new Headers(), json: () => new Promise(resolve => { body = resolve }) })
    const pending = f[method](); await tick(); assert.equal(f.auth.getSession(), '')
    f.auth.setSession('newer-session', 'other-user'); body({ error: 'invalid_session' }); await pending
    assert.equal(f.auth.getSession(), 'newer-session'); assert.deepEqual(f.notifications, [])
    assert.equal(f.messages.includes(expired), false)
  })
}
test('QA250 #81 unrelated parser errors retain their original meaning', async () => {
  const f = fixture('prior-session'); f.transport.reply = async () => { throw new SyntaxError('Synthetic malformed JSON') }
  await f.configureGithubRepositories(); assert.equal(f.messages.at(-1), 'Synthetic malformed JSON')
  assert.equal(f.auth.getSession(), 'prior-session')
})
