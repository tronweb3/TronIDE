/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const git = require('isomorphic-git')
const { withGithubGitOverload } = require('../src/lib/github-overload')
const { uiErrorMessage } = require('../../../libs/remix-ui/i18n/messages')
const { createI18n } = require('../../../libs/remix-ui/i18n/runtime')
const encoder = new TextEncoder()
const response = (body, statusCode = 503, type = 'application/json') => ({ statusCode, statusMessage: 'Service Unavailable', headers: { 'content-type': type, 'retry-after': '1' }, body: [encoder.encode(body)] })
const busy = () => response('{"error":"github_git_overloaded"}')
const collect = async body => { const chunks = []; for await (const chunk of body) chunks.push(Buffer.from(chunk)); return Buffer.concat(chunks).toString() }

test('only exact Git overload is typed and contains no request secrets', async () => {
  let calls = 0
  const adapter = withGithubGitOverload({ request: async () => { calls++; return busy() } })
  await assert.rejects(adapter.request({ url: 'https://bff.invalid/private/repo', headers: { 'X-TronIDE-Session': 'synthetic-secret' }, method: 'POST' }), error => {
    assert.equal(error.code, 'github_git_overloaded'); assert.equal(error.status, 503); assert.equal(error.retryAfterSeconds, 1)
    assert.doesNotMatch(JSON.stringify(error) + error.message, /synthetic-secret|private\/repo|X-TronIDE/)
    const i18n = createI18n({}, { 'zh-CN': require('../../../libs/remix-ui/i18n/locales/zh-CN.json') })
    i18n.setLocale('zh-CN', false)
    assert.match(i18n.t(uiErrorMessage(error)), /暂时繁忙/)
    return true
  })
  assert.equal(calls, 1)
})
for (const [status, code] of [[503, 'github_control_overloaded'], [503, 'service_unavailable'], [502, 'github_git_request_failed'], [401, 'invalid_session'], [403, 'forbidden'], [404, 'not_found']]) {
  test('other status/code is preserved: ' + status + '/' + code, async () => {
    const original = response(JSON.stringify({ error: code }), status)
    const result = await withGithubGitOverload({ request: async () => original }).request({})
    assert.equal(result, original); assert.equal(await collect(result.body), JSON.stringify({ error: code }))
  })
}
test('success and non-JSON streams are passed through without reading', async () => {
  for (const [status, type] of [[200, 'application/x-git-upload-pack-result'], [503, 'text/html']]) {
    let reads = 0
    const body = { async * [Symbol.asyncIterator] () { reads++; yield encoder.encode('pack bytes') } }
    const original = { statusCode: status, headers: { 'content-type': type }, body }
    const result = await withGithubGitOverload({ request: async () => original }).request({})
    assert.equal(result.body, body); assert.equal(reads, 0)
  }
})
test('oversized and malformed JSON retains all bytes, including unread stream suffix', async () => {
  for (const text of ['{"oops":', 'x'.repeat(16384)]) {
    const original = response(text)
    original.body = (async function * () { for (let i = 0; i < text.length; i += 2048) yield encoder.encode(text.slice(i, i + 2048)) })()
    const result = await withGithubGitOverload({ request: async () => original }).request({})
    assert.equal(await collect(result.body), text)
  }
})
const packet = value => (Buffer.byteLength(value) + 4).toString(16).padStart(4, '0') + value
const oid = '1'.repeat(40)
const refs = packet('# service=git-upload-pack\n') + '0000' + packet(oid + ' HEAD\0multi_ack_detailed side-band-64k thin-pack ofs-delta symref=HEAD:refs/heads/main\n') + packet(oid + ' refs/heads/main\n') + '0000'
for (const phase of ['GET', 'POST']) {
  test('installed isomorphic-git clone preserves typed overload at ' + phase, async () => {
    const calls = []
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tronide-overload-test-'))
    const http = withGithubGitOverload({
      request: async options => {
        calls.push(options.method || 'GET')
        if ((options.method || 'GET') === phase) return busy()
        return response(refs, 200, 'application/x-git-upload-pack-advertisement')
      }
    })
    await assert.rejects(git.clone({ fs, http, dir, url: 'https://github.com/fixture/repo.git', singleBranch: true, ref: 'main', noCheckout: true }), error => {
      assert.equal(error.code, 'github_git_overloaded'); assert.equal(error.status, 503)
      assert.match(error.message, /temporarily busy/); return true
    })
    assert.deepEqual(calls, phase === 'GET' ? ['GET'] : ['GET', 'POST'])
  })
}

test('Git 429 retains Retry-After without replaying the operation', async () => {
  let calls = 0
  const adapter = withGithubGitOverload({ request: async () => { calls++; return response('{"error":"rate_limited"}', 429) } })
  await assert.rejects(adapter.request({ method: 'POST' }), error => error.status === 429 && error.code === 'rate_limited' && /Wait at least 1 second before/.test(error.message))
  assert.equal(calls, 1)
})

test('QA250 Git 413 explains the Git limit without applying the API limit or retrying', async () => {
  let calls = 0
  const adapter = withGithubGitOverload({ request: async () => { calls++; return response('{"error":"request_body_too_large"}', 413) } })
  await assert.rejects(adapter.request({ method: 'POST' }), error => {
    assert.equal(error.status, 413)
    assert.equal(error.code, 'github_git_request_too_large')
    assert.match(error.message, /Git.*size limit/)
    assert.doesNotMatch(error.message, /5 MiB|temporarily busy/)
    return true
  })
  assert.equal(calls, 1)
  const original = response('{"error":"unrelated"}', 413)
  const result = await withGithubGitOverload({ request: async () => original }).request({})
  assert.equal(await collect(result.body), '{"error":"unrelated"}')
})

test('QA250 installed Git push surfaces POST 413 once and keeps the committed object', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tronide-push-size-test-'))
  await git.init({ fs, dir, defaultBranch: 'main' })
  fs.writeFileSync(path.join(dir, 'README.md'), 'small synthetic push\n')
  await git.add({ fs, dir, filepath: 'README.md' })
  const commit = await git.commit({ fs, dir, message: 'test: keep local commit', author: { name: 'QA', email: 'qa@example.com' } })
  const calls = []
  const empty = packet('# service=git-receive-pack\n') + '0000' + packet('0'.repeat(40) + ' capabilities^{}\0report-status delete-refs ofs-delta\n') + '0000'
  const http = withGithubGitOverload({
    request: async options => {
      calls.push(options.method || 'GET')
      return options.method === 'POST' ? response('{"error":"request_body_too_large"}', 413) : response(empty, 200, 'application/x-git-receive-pack-advertisement')
    }
  })
  await assert.rejects(git.push({ fs, dir, http, url: 'https://github.com/fixture/repo.git', ref: 'main' }), error => error.code === 'github_git_request_too_large')
  assert.deepEqual(calls, ['GET', 'POST'])
  assert.equal(await git.resolveRef({ fs, dir, ref: 'HEAD' }), commit)
})
