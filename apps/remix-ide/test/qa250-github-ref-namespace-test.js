/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { resolveGithubUrl } = require('../src/lib/github-file-url')
const notFound = () => Object.assign(new Error('Not Found'), { status: 404 })
function fixture (refs, override) {
  const calls = []
  const request = async (path, options) => {
    const url = new URL('https://bff.invalid' + path)
    const ref = url.searchParams.get('ref'); const file = decodeURIComponent(url.pathname.split('/contents')[1].replace(/^\//, ''))
    calls.push({ ref, file, options })
    if (override) await override({ ref, file })
    // Qualified refs are exact; GitHub unqualified refs can resolve tags.
    const files = refs[ref] || refs['refs/tags/' + ref] || refs['refs/heads/' + ref]
    if (!files) throw notFound()
    if (!file) return []
    if (!Object.prototype.hasOwnProperty.call(files, file)) throw notFound()
    return { type: 'file', encoding: 'base64', content: Buffer.from(files[file]).toString('base64'), sha: ref + ':' + file }
  }
  return { request, calls }
}
const input = tail => 'https://github.com/owner/repo/blob/' + tail
for (const depth of [1, 2, 3]) {
  test('QA250 #96 branch namespace remains distinct from a matching short tag at refdepth' + depth, async () => {
    const branch = ['release', ...Array(depth - 1).fill('v1')].join('/')
    const tagPath = [...Array(depth - 1).fill('v1'), 'file.sol'].join('/')
    const f = fixture({ ['refs/heads/' + branch]: { 'file.sol': 'BRANCH' }, 'refs/tags/release': { [tagPath]: 'TAG' } })
    const target = await resolveGithubUrl(input(branch + '/file.sol'), f.request)
    assert.equal(target.branch, branch); assert.equal(target.path, 'file.sol')
    assert.equal(target.readRef, 'refs/heads/' + branch)
    const file = target.contents || await f.request(`/repos/owner/repo/contents/${target.path}?ref=${encodeURIComponent(target.readRef)}`)
    assert.equal(Buffer.from(file.content, 'base64').toString(), 'BRANCH')
    if (depth === 1) assert.equal(f.calls.length, 1, 'ordinary existing branch keeps one GET')
    assert.ok(f.calls.every(c => c.ref.startsWith('refs/heads/')))
  })
  test('QA250 #96 tag-only URL preserves qualified tag reads at refdepth' + depth, async () => {
    const tag = ['v2', ...Array(depth - 1).fill('release')].join('/')
    const f = fixture({ ['refs/tags/' + tag]: { 'nested/中文.sol': 'TAG ONLY' } })
    const target = await resolveGithubUrl(input(tag + '/nested/%E4%B8%AD%E6%96%87.sol?plain=1#L2'), f.request)
    assert.equal(target.branch, tag); assert.equal(target.path, 'nested/中文.sol')
    assert.equal(target.readRef, 'refs/tags/' + tag)
    const file = target.contents || await f.request(`/repos/owner/repo/contents/nested/%E4%B8%AD%E6%96%87.sol?ref=${encodeURIComponent(target.readRef)}`)
    assert.equal(Buffer.from(file.content, 'base64').toString(), 'TAG ONLY')
  })
}
test('QA250 #96 missing file on identified slash branch never falls back to existing tag file', async () => {
  const f = fixture({ 'refs/heads/release/v1': {}, 'refs/tags/release': { 'v1/file.sol': 'WRONG TAG' } })
  const target = await resolveGithubUrl(input('release/v1/file.sol'), f.request)
  assert.equal(target.branch, 'release/v1'); assert.equal(target.path, 'file.sol')
  await assert.rejects(f.request(`/repos/owner/repo/contents/file.sol?ref=${encodeURIComponent(target.readRef)}`), e => e.status === 404)
  assert.ok(f.calls.every(c => c.ref.startsWith('refs/heads/')))
})
for (const status of [401, 403, 429, 500, 503, null]) {
  test('QA250 #96 head probe failure' + status + ' cannot select an available tag', async () => {
    const error = status ? Object.assign(new Error('stop'), { status }) : new TypeError('network unavailable')
    const f = fixture({ 'refs/tags/release': { 'v1/file.sol': 'TAG' } }, ({ ref, file }) => {
      if (!file && ref === 'refs/heads/release/v1') throw error
    })
    await assert.rejects(resolveGithubUrl(input('release/v1/file.sol'), f.request), e => e === error)
    assert.ok(f.calls.every(c => c.ref.startsWith('refs/heads/')))
  })
}
for (const length of [39, 40, 41]) {
  test('QA250 #96 full commit bypass boundary length' + length, async () => {
    const ref = 'a'.repeat(length)
    const f = fixture({ ['refs/heads/' + ref]: { 'file.sol': 'branch' } })
    const target = await resolveGithubUrl(input(ref + '/file.sol'), f.request)
    assert.equal(target.branch, ref); assert.equal(target.path, 'file.sol')
    assert.equal(f.calls.length, length === 40 ? 0 : 1)
    assert.equal(target.readRef, length === 40 ? undefined : 'refs/heads/' + ref)
  })
}
