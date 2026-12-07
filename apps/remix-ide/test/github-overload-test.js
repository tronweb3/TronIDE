/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')
const { createRequire } = require('node:module')
const filename = path.resolve(__dirname, '../src/lib/github-bff.js')
const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
const localRequire = createRequire(filename)
const overloaded = (seconds = '1', code = 'github_control_overloaded', status = 503) => new Response(JSON.stringify({ error: code }), { status, headers: { 'Content-Type': 'application/json', 'Retry-After': seconds } })

function fixture (respond, onWait) {
  const calls = []; const delays = []; const listeners = new Set()
  let session = 'synthetic-A'; let login = 'fixture'; let cleared = 0
  const auth = {
    getSession: () => session,
    getLogin: () => login,
    clearSession: () => { session = ''; cleared++; for (const fn of listeners) fn() },
    setSession: value => { session = value; for (const fn of listeners) fn() },
    setLogin: value => { login = value },
    onChange: fn => listeners.add(fn),
    offChange: fn => listeners.delete(fn)
  }
  const window = {
    fetch: async (url, init) => { calls.push({ url, init }); return respond(calls.length, auth, init) },
    setTimeout: (fn, ms) => { delays.push(ms); const timer = setTimeout(fn, 0); if (onWait) queueMicrotask(() => onWait(auth)); return timer },
    clearTimeout
  }
  const module = { exports: {} }
  // Execute the production module; only external I/O and the clock are isolated.
  // eslint-disable-next-line no-new-func
  new Function('require', 'module', 'exports', 'window', 'process', source)(id => id === './github-auth.js' ? auth : localRequire(id), module, module.exports, window, { env: { TRONIDE_GITHUB_BFF_ORIGIN: 'https://bff.invalid/prefix' } })
  return { api: module.exports, auth, calls, delays, listeners, get cleared () { return cleared }, get login () { return login } }
}

for (const endpoint of ['/session', '/installations', '/repository-access?owner=a&repo=b', '/api/user']) {
  test('safe GET retries once and preserves final body: ' + endpoint, async () => {
    const f = fixture(n => n === 1 ? overloaded() : new Response('{"ok":true}'))
    assert.deepEqual(await (await f.api.request(endpoint)).json(), { ok: true })
    assert.equal(f.calls.length, 2)
    assert.ok(f.delays[0] >= 1000 && f.delays[0] <= 1250)
    assert.ok(f.calls.every(x => x.init.redirect === 'error' && x.init.headers.get('X-TronIDE-Session') === 'synthetic-A'))
    assert.equal(f.listeners.size, 0)
  })
}
test('continuous overload is capped at three requests with readable final JSON', async () => {
  const f = fixture(() => overloaded())
  const response = await f.api.request('/api/user')
  assert.equal(f.calls.length, 3); assert.equal(f.delays.length, 2)
  assert.equal((await response.json()).error, 'github_control_overloaded')
  assert.equal(f.auth.getSession(), 'synthetic-A')
})
for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
  test(method + ' never retries even the exact overload response', async () => {
    const f = fixture(() => overloaded())
    assert.equal((await f.api.request('/api/repos/a/b/contents/a', { method, body: '{}' })).status, 503)
    assert.equal(f.calls.length, 1); assert.equal(f.delays.length, 0)
  })
}
for (const endpoint of ['/oauth/start', '/oauth/callback', '/git/a/b/info/refs', '/capabilities', '/session/extra', '/apiary/user']) {
  test('GET outside the explicit allowlist never retries: ' + endpoint, async () => {
    const f = fixture(() => overloaded())
    await f.api.request(endpoint); assert.equal(f.calls.length, 1)
  })
}
for (const [status, code] of [[503, 'github_git_overloaded'], [503, 'service_unavailable'], [429, 'github_control_overloaded'], [401, 'invalid_session'], [403, 'forbidden']]) {
  test(status + '/' + code + ' does not enter the control retry policy', async () => {
    const f = fixture(() => overloaded('1', code, status))
    assert.equal((await f.api.request('/api/user')).status, status)
    assert.equal(f.calls.length, 1); assert.equal(f.cleared, status === 401 ? 1 : 0)
  })
}
test('non-JSON 503 and network errors are not replayed', async () => {
  const f = fixture(() => new Response('<html>unavailable</html>', { status: 503 }))
  assert.equal(await (await f.api.request('/api/user')).text(), '<html>unavailable</html>')
  assert.equal(f.calls.length, 1)
  const g = fixture(() => { throw new TypeError('synthetic offline') })
  await assert.rejects(g.api.request('/api/user'), /synthetic offline/); assert.equal(g.calls.length, 1)
})
for (const seconds of ['', '-1', 'not-a-date']) {
  test('invalid Retry-After uses one second: ' + JSON.stringify(seconds), async () => {
    const f = fixture(n => n === 1 ? overloaded(seconds) : new Response('{}'))
    await f.api.request('/api/user'); assert.equal(f.calls.length, 2)
    assert.ok(f.delays[0] >= 1000 && f.delays[0] <= 1250)
  })
}
test('long Retry-After ends auto retry without sending early', async () => {
  const f = fixture(() => overloaded('6'))
  await f.api.request('/api/user'); assert.equal(f.calls.length, 1); assert.deepEqual(f.delays, [])
})
test('abort during backoff stops immediately and releases listeners', async () => {
  const controller = new AbortController()
  const f = fixture(() => overloaded(), () => controller.abort())
  await assert.rejects(f.api.request('/api/user', { signal: controller.signal }), e => e.name === 'AbortError')
  assert.equal(f.calls.length, 1); assert.equal(f.listeners.size, 0)
})
for (const replacement of ['', 'synthetic-B']) {
  test('session change during backoff cancels old retry: ' + replacement, async () => {
    const f = fixture(() => overloaded(), auth => auth.setSession(replacement))
    await assert.rejects(f.api.request('/api/user'), /connection changed/i)
    assert.equal(f.calls.length, 1); assert.equal(f.listeners.size, 0)
    assert.equal(f.auth.getSession(), replacement)
  })
}
test('an old 401 cannot clear a replacement session', async () => {
  const f = fixture((_n, auth) => { auth.setSession('synthetic-B'); return overloaded('1', 'invalid_session', 401) })
  await f.api.request('/api/user'); assert.equal(f.auth.getSession(), 'synthetic-B'); assert.equal(f.cleared, 0)
})
test('installation exhaustion exposes typed busy error without disconnecting', async () => {
  const f = fixture(() => overloaded())
  await assert.rejects(f.api.getGithubInstallations(), e => e.code === 'github_control_overloaded' && e.status === 503 && /temporarily busy/.test(e.message))
  assert.equal(f.calls.length, 3); assert.equal(f.auth.getSession(), 'synthetic-A')
})
test('404 contents diagnosis cannot mask root probe overload as missing file', async () => {
  const f = fixture(n => n === 1 ? new Response('{}', { status: 404 }) : overloaded())
  const response = await f.api.githubRepositoryRequest('/repos/a/b/contents/file')
  assert.equal(response.status, 503)
  assert.equal((await response.json()).error, 'github_control_overloaded')
  assert.equal(f.calls.length, 4)
})

module.exports.fixture = fixture

test('twelve independent safe reads remain bounded and preserve their responses', async () => {
  const fixtures = Array.from({ length: 12 }, (_, i) => fixture(n => n < 3 ? overloaded() : Response.json({ id: i })))
  const results = await Promise.all(fixtures.map(async f => (await f.api.request('/api/user')).json()))
  assert.deepEqual(results.map(r => r.id), Array.from({ length: 12 }, (_, i) => i))
  assert.ok(fixtures.every(f => f.calls.length === 3 && f.delays.length === 2 && f.listeners.size === 0))
})
test('write denial never probes or rewrites repository installation state', async () => {
  const f = fixture(() => Response.json({ message: 'Resource not accessible by integration' }, { status: 403 }))
  await assert.rejects(f.api.githubRepositoryRequest('/repos/octocat/Hello-World/contents/README', { method: 'PUT' }), error => {
    assert.equal(error.code, 'repository_write_denied'); assert.match(error.message, /write permission/)
    assert.equal(error.installUrl, undefined); return true
  })
  assert.equal(f.calls.length, 1)
  assert.equal(f.auth.getSession(), 'synthetic-A')
})

for (const method of ['GET', 'PUT']) {
  test('QA251 repository operation denial retains its typed cause for ' + method, async () => {
    const f = fixture(() => Response.json({ error: 'github_api_operation_not_allowed' }, { status: 403 }))
    await assert.rejects(f.api.githubRepositoryRequest('/repos/fixture/repo/contents/file', { method }), error => {
      assert.equal(error.status, 403)
      assert.equal(error.code, 'github_api_operation_not_allowed')
      assert.match(error.message, /not supported.*Git panel/)
      return true
    })
    assert.equal(f.calls.length, 1, 'a typed operation denial is not an installation diagnosis')
    assert.equal(f.auth.getSession(), 'synthetic-A')
  })
}
test('capabilities network failure does not invent an ongoing upgrade', async () => {
  const f = fixture(() => { throw new TypeError('Failed to fetch') })
  await assert.rejects(f.api.assertBffReady(), /service is unavailable/)
  assert.equal(f.calls.length, 1)
})

test('QA199 third-party read denial explains permission uncertainty without claiming an install is possible', async () => {
  const f = fixture(n => n < 3 ? Response.json({}, { status: 404 }) : Response.json({ required: true, installed: false, accessible: false, installUrl: 'https://github.com/apps/qa/installations/new' }))
  await assert.rejects(f.api.githubRepositoryRequest('/repos/third-party/private/contents/file'), error => {
    assert.match(error.message, /account permission.*repository owner/)
    assert.doesNotMatch(error.message, /^Grant TronIDE|is not selected/)
    return true
  })
  assert.equal(f.auth.getSession(), 'synthetic-A')
})

test('QA250 retry feedback uses the singular form for one second', () => {
  const { githubOverloadError, githubResponseError } = require('../src/lib/github-overload')
  for (const error of [githubOverloadError(503, { error: 'github_control_overloaded' }, {}), githubOverloadError(503, { error: 'github_git_overloaded' }, {}, 'git'), githubResponseError(429, {}, {})]) {
    assert.match(error.message, /1 second[, ]/)
    assert.doesNotMatch(error.message, /1 seconds/)
  }
  assert.match(githubResponseError(429, {}, { 'retry-after': '2' }).message, /2 seconds/)
})

for (const [status, code] of [[503, 'github_control_overloaded'], [429, 'rate_limited']]) {
  test('QA251 capabilities preserves typed ' + status + ' feedback without invalidating the session', async () => {
    const f = fixture(() => Response.json({ error: code }, { status, headers: { 'Retry-After': '7' } }))
    await assert.rejects(f.api.assertBffReady(), error => {
      assert.equal(error.status, status)
      assert.equal(error.code, code)
      assert.match(error.message, /busy|Wait at least/)
      return true
    })
    assert.equal(f.calls.length, 1)
    assert.equal(f.auth.getSession(), 'synthetic-A')
  })
}

for (const owner of ['fixture', 'FIXTURE', 'other-owner']) {
  test('QA250 repository access action is scoped to the authenticated owner: ' + owner, async () => {
    const f = fixture(n => n < 3 ? Response.json({}, { status: 404 }) : Response.json({ required: true, installed: false, accessible: false, installUrl: 'https://github.com/apps/qa/installations/new' }))
    await assert.rejects(f.api.githubRepositoryRequest(`/repos/${owner}/private/contents/file`), error => {
      assert.equal(error.canManageRepositoryAccess, owner.toLowerCase() === 'fixture')
      assert.equal(Boolean(error.installUrl), owner.toLowerCase() === 'fixture')
      assert.match(error.message, /repository owner/)
      return true
    })
  })
}

for (const method of ['POST', 'PUT', 'PATCH']) {
  test('QA250 oversize ' + method + ' is refused before fetch', async () => {
    const f = fixture(() => Response.json({}))
    await assert.rejects(f.api.request('/api/gists', { method, body: JSON.stringify({ content: '界'.repeat(2 * 1024 * 1024) }) }), /5 MiB.*Git panel/)
    assert.equal(f.calls.length, 0)
  })
}
test('QA250 exact API boundary is accepted and the larger Git transport is unaffected', async () => {
  const f = fixture(() => Response.json({}))
  await f.api.request('/api/gists', { method: 'POST', body: 'a'.repeat(5 * 1024 * 1024) })
  await f.api.request('/git/a/b/git-receive-pack', { method: 'POST', body: 'a'.repeat(6 * 1024 * 1024) })
  assert.equal(f.calls.length, 2)
})

// Count through the real BFF wrapper, not a direct 404 fixture.
for (const depth of [1, 2, 5, 7]) test('QA207 ordinary main ref costs one file GET at depth ' + depth, async () => {
  const { resolveGithubUrl } = require('../src/lib/github-file-url')
  const file = { type: 'file', encoding: 'base64', content: 'eA==' }
  const f = fixture(n => n === 1 ? Response.json(file) : Response.json({ message: 'must not probe' }, { status: 503 }))
  const request = async (path, options) => {
    const response = await f.api.githubRepositoryRequest(path, options)
    if (!response.ok) throw Object.assign(new Error('missing ref'), { status: response.status })
    return response.json()
  }
  const path = [...Array(depth - 1).fill('dir'), 'file.sol'].join('/')
  const result = await resolveGithubUrl('https://github.com/org/repo/blob/main/' + path, request)
  assert.equal(result.branch, 'main'); assert.equal(result.path, path)
  assert.deepEqual(result.contents, file)
  assert.equal(f.calls.length, 1)
  assert.ok(f.calls[0].url.includes('/contents/' + path + '?ref=refs%2Fheads%2Fmain'))
})
test('QA207 a slash branch resolves after the single-segment file returns404', async () => {
  const { resolveGithubUrl } = require('../src/lib/github-file-url')
  const f = fixture(n => [1, 3].includes(n) ? Response.json({}, { status: 404 }) : Response.json([]))
  const result = await resolveGithubUrl('https://github.com/org/repo/blob/release/v1/file.sol', async (path, options) => {
    const response = await f.api.githubRepositoryRequest(path, options)
    if (!response.ok) throw Object.assign(new Error('missing ref'), { status: response.status })
    return response.json()
  })
  assert.equal(result.branch, 'release/v1'); assert.equal(result.path, 'file.sol')
  assert.equal(f.calls.length, 4)
})
