/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { createRequire } = require('node:module')
const ts = require('typescript')
const { resolveGithubUrl } = require('../src/lib/github-file-url')
const filename = path.resolve(__dirname, '../src/lib/github-bff.js')
const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
const localRequire = createRequire(filename)
const missing = () => Response.json({ message: 'Not Found' }, { status: 404 })
function fixture (respond) {
  const calls = []; const module = { exports: {} }
  const auth = { getSession: () => 'synthetic', getLogin: () => 'owner', clearSession: () => {} }
  const window = { fetch: async (url, init) => { const call = { url: new URL(url), method: init.method || 'GET' }; calls.push(call); return respond(call) } }
  // Production BFF and resolver; only external auth/HTTP are synthetic.
  // eslint-disable-next-line no-new-func
  new Function('require', 'module', 'exports', 'window', 'process', source)(id => id === './github-auth.js' ? auth : localRequire(id), module, module.exports, window, { env: { TRONIDE_GITHUB_BFF_ORIGIN: 'https://bff.invalid' } })
  const request = async (path, options) => {
    const response = await module.exports.githubRepositoryRequest(path, options)
    if (!response.ok) throw Object.assign(new Error('upstream HTTP ' + response.status), { status: response.status })
    return response.json()
  }
  return { calls, request }
}
const input = file => 'https://github.com/owner/repo/blob/main/' + file
for (const depth of [1, 2, 4, 5, 6]) {
  const file = [...Array(depth - 1).fill('dir'), 'new.sol'].join('/')
  test('QA250 #95 missing file reuses404 without speculative refs at depth ' + depth, async () => {
    const f = fixture(({ url }) => url.pathname.endsWith('/contents') && (!url.search || url.searchParams.get('ref') === 'refs/heads/main') ? Response.json([]) : missing())
    const target = await resolveGithubUrl(input(file), f.request)
    assert.equal(target.branch, 'main'); assert.equal(target.path, file)
    assert.equal(target.contentsError?.status, 404)
    assert.equal(target.contentsError?.code, 'file_not_found')
    assert.equal(f.calls.length, 3, 'one file GET, one access diagnostic root, one exact branch root; independent of depth')
    assert.equal(f.calls.filter(c => c.url.pathname.endsWith('/contents/' + file)).length, 1)
    assert.ok(f.calls.every(c => !c.url.searchParams.get('ref')?.startsWith('main/')))
  })
  test('QA250 #95 private repository denial stops before candidate refs at depth ' + depth, async () => {
    const f = fixture(({ url }) => url.pathname === '/repository-access' ? Response.json({ required: true, installed: true, accessible: false }) : missing())
    await assert.rejects(resolveGithubUrl(input(file), f.request), e => e.code === 'repository_not_selected')
    assert.equal(f.calls.length, 3)
    assert.equal(f.calls.filter(c => c.url.pathname.includes('/contents/')).length, 1)
  })
}
test('QA250 #95 a fresh action sees a file created after the preceding404', async () => {
  let exists = false
  const file = { type: 'file', encoding: 'base64', content: 'ZnJlc2g=', sha: 'fresh-sha' }
  const f = fixture(({ url }) => url.pathname.endsWith('/contents') ? Response.json([]) : exists ? Response.json(file) : missing())
  assert.equal((await resolveGithubUrl(input('new.sol'), f.request)).contentsError?.status, 404)
  exists = true; const before = f.calls.length
  const result = await resolveGithubUrl(input('new.sol'), f.request)
  assert.deepEqual(result.contents, file); assert.equal(result.contentsError, undefined)
  assert.equal(f.calls.length - before, 1)
})
test('QA250 #95 missing branch head does not mistake an existing short tag for the slash branch', async () => {
  const f = fixture(({ url }) => url.pathname.endsWith('/contents') && (!url.search || url.searchParams.get('ref') === 'refs/heads/release/v1') ? Response.json([]) : missing())
  const result = await resolveGithubUrl('https://github.com/owner/repo/blob/release/v1/new.sol', f.request)
  assert.equal(result.branch, 'release/v1'); assert.equal(result.path, 'new.sol')
})
for (const status of [401, 403, 429, 500]) {
  test('QA250 #95 status' + status + ' is never treated as a new file', async () => {
    const f = fixture(({ url }) => url.pathname === '/repository-access' ? Response.json({ required: true, installed: true, accessible: false }) : Response.json({}, { status }))
    await assert.rejects(resolveGithubUrl(input('new.sol'), f.request), e => e.status === status)
    assert.ok(f.calls.every(c => c.method === 'GET'))
    assert.ok(f.calls.every(c => !c.url.searchParams.get('ref')?.startsWith('main/')))
  })
}
test('QA250 #95 path with no filename fails before HTTP', async () => {
  const f = fixture(() => { throw new Error('unexpected fetch') })
  await assert.rejects(resolveGithubUrl(input(''), f.request), /GitHub file path/)
  assert.equal(f.calls.length, 0)
})
