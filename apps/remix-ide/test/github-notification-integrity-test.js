/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const source = fs.readFileSync(require.resolve('../src/app/ui/landing-page/landing-page.js'), 'utf8')
const uiError = message => new Error(message)
function segment (name, next, bindings) {
  const start = source.indexOf('    const ' + name + ' =')
  const end = source.indexOf('    const ' + next + ' =', start)
  assert.ok(start > 0 && end > start)
  // Execute the actual trusted callback, not a second implementation of it.
  // eslint-disable-next-line no-new-func -- Execute the trusted repository callback with isolated dependencies.
  return new Function(...Object.keys(bindings), source.slice(start, end) + '; return ' + name)(...Object.values(bindings))
}
function request (response) {
  return segment('githubRequest', 'clearGithubSession', {
    githubSessionState: { connected: true },
    githubRepositoryRequest: async () => response,
    sanitizeGithubError: res => 'HTTP ' + res.status,
    githubResponseError: require('../src/lib/github-overload').githubResponseError,
    uiError
  })
}
for (const body of ['<h1>Gateway login page</h1>', '{bad json']) {
  test('Successful HTTP with invalid JSON is not a successful repository response: ' + body, async () => {
    await assert.rejects(request(new Response(body, { status: 200 }))('/repos/fixture/repo/contents/x'), /invalid response.*Check the repository/)
  })
}
test('HTTP failure keeps its status, while valid JSON data remains usable', async () => {
  await assert.rejects(request(new Response('Upstream unavailable', { status: 503 }))('/repos/fixture/repo/contents/x'), error => error.status === 503)
  assert.deepEqual(await request(Response.json({ sha: 'a' }))('/repos/fixture/repo/contents/x'), { sha: 'a' })
})
function commitFixture (response) {
  let submit; let cancel; let openedResolve
  const opened = new Promise(resolve => { openedResolve = resolve })
  const state = { requests: [], notifications: [], errors: [] }
  const commit = segment('commitCurrentFileToGithub', 'readWorkspaceDirectory', {
    githubAuth: { getSession: () => 'synthetic-session' },
    githubSessionState: { connected: true },
    tooltip: () => {},
    uiError,
    fileManager: { getOpenedFiles: async () => ({ 'A.sol': {} }), currentFile: () => 'A.sol', captureWorkspaceMutationContext: async () => ({ workspace: 'A', generation: 1 }), readFile: async () => 'contract A {}' },
    modalDialogCustom: { prompt: (title, label, value, callback, cancelled) => { submit = callback; cancel = cancelled; openedResolve() } },
    loadGithubFileTools: async () => require('../src/lib/github-file-url'),
    githubRequest: async (path, options = {}) => { state.requests.push({ path, options }); return options.method === 'PUT' ? response : { sha: 'before' } },
    encodeBase64Utf8: text => Buffer.from(text).toString('base64'),
    addNotification: (...args) => state.notifications.push(args),
    showGithubRequestError: error => state.errors.push(error)
  })
  return { state, opened, open: commit, submit: () => submit('https://github.com/fixture/repo/blob/main/A.sol'), cancel: () => cancel?.(), async run () { const pending = commit(); await opened; await submit('https://github.com/fixture/repo/blob/main/A.sol'); await pending } }
}
for (const response of [{}, null, { commit: {} }, { commit: { sha: 42 } }, { commit: { sha: ' ' } }]) {
  test('Commit confirmation requires a nonempty string SHA: ' + JSON.stringify(response), async () => {
    const f = commitFixture(response); await f.run()
    assert.equal(f.state.notifications.length, 0)
    assert.match(f.state.errors[0].message, /invalid response/)
    assert.equal(f.state.requests.filter(x => x.options.method === 'PUT').length, 1, 'uncertain response never retries a write automatically')
  })
}
test('A valid confirmed commit retains the ordinary success notification', async () => {
  const f = commitFixture({ commit: { sha: 'a'.repeat(40) } }); await f.run()
  assert.deepEqual(f.state.errors, [])
  assert.equal(f.state.notifications[0][0], 'GitHub commit created')
})
function notificationFixture (latest, failRead = false) {
  const stale = { title: 'Old', message: 'cleared item', type: 'info', read: false }
  const notificationState = { items: [stale] }
  let saved
  const add = segment('addNotification', 'sanitizeGithubError', {
    notificationState,
    notificationFields: (title, message) => ({ title, message }),
    notificationIdentity: x => x.title + x.message,
    dedupeNotifications: items => items,
    readJsonStorage: (key, fallback) => failRead ? fallback : latest,
    saveNotifications: () => { saved = structuredClone(notificationState.items) }
  })
  return { add, get saved () { return saved } }
}
test('New notification respects cleared persisted history and existing read state', () => {
  const cleared = notificationFixture([]); cleared.add('New', 'new item')
  assert.deepEqual(cleared.saved.map(x => x.title), ['New'])
  const read = notificationFixture([{ title: 'Read', message: 'kept item', read: true }]); read.add('New', 'new item')
  assert.equal(read.saved[1].read, true)
  assert.deepEqual(read.saved.map(x => x.title), ['New', 'Read'])
})
test('Unavailable storage retains in-session notifications instead of dropping them', () => {
  const f = notificationFixture(null, true); f.add('New', 'new item')
  assert.deepEqual(f.saved.map(x => x.title), ['New', 'Old'])
})

test('Commit action remains pending through its destination prompt and cancellation settles it', async () => {
  const f = commitFixture({ commit: { sha: 'confirmed' } }); let settled = false
  const operation = f.open().then(() => { settled = true })
  await f.opened; await new Promise(resolve => setImmediate(resolve))
  try { assert.equal(settled, false, 'Home action gate must own the full modal lifecycle') } finally { f.cancel() }
  await operation
  assert.equal(f.state.requests.length, 0)
})
test('Commit action does not settle while its write result is unknown', async () => {
  let release
  const response = new Promise(resolve => { release = resolve })
  const f = commitFixture(response); let settled = false
  const operation = f.open().then(() => { settled = true })
  await f.opened
  const submitted = f.submit()
  while (!f.state.requests.some(item => item.options.method === 'PUT')) await new Promise(resolve => setImmediate(resolve))
  try { assert.equal(settled, false, 'Home action gate must remain busy while PUT is pending') } finally { release({ commit: { sha: 'confirmed' } }) }
  await submitted; await operation
  assert.equal(settled, true)
  assert.equal(f.state.notifications.length, 1)
})

for (const [status, code, expected] of [[401, 'invalid_session', /expired or was revoked/], [429, 'rate_limited', /Wait at least 7 seconds/], [503, 'github_control_overloaded', /temporarily busy/], [403, 'github_api_operation_not_allowed', /Git panel/]]) {
  test('real Home request preserves authored feedback for ' + code, async () => {
    const response = Response.json({ error: code }, { status, headers: { 'Retry-After': '7' } })
    await assert.rejects(request(response)('/repos/fixture/repo/contents/x'), error => error.status === status && expected.test(error.message))
  })
}

for (const canManageRepositoryAccess of [false, true]) test('QA250 foreign-owner denial has no misleading manage-own-installation button: ' + canManageRepositoryAccess, () => {
  const notifications = []; const shown = []
  const show = segment('showGithubRequestError', 'refreshGithubInstallation', {
    uiErrorMessage: error => error.message,
    uiMessage: text => text,
    addNotification: (...args) => notifications.push(args),
    tooltip: (...args) => shown.push(args),
    yo: () => 'Manage repository access',
    i18nText: text => text,
    configureGithubRepositories: async () => {},
    refreshGithubInstallation: () => {}
  })
  show({ code: 'installation_required', message: 'Ask the repository owner for access.', canManageRepositoryAccess })
  assert.equal(notifications.length, 1)
  assert.equal(typeof shown[0][1], canManageRepositoryAccess ? 'function' : 'undefined')
  assert.match(shown[0][0], /repository owner/)
})

test('QA255 raw Contents preserves exact bytes and does not treat them as JSON', async () => {
  const bytes = Buffer.from([0xef, 0xbb, 0xbf, 0x61, 0xff])
  const result = await request(new Response(bytes))('/repos/fixture/repo/contents/x', { raw: true })
  assert.deepEqual(Buffer.from(result), bytes, 'strict UTF-8 validation remains the importer responsibility')
  await assert.rejects(request(Response.json({ error: 'invalid_session' }, { status: 401 }))('/repos/fixture/repo/contents/x', { raw: true }), /session has expired/)
})
