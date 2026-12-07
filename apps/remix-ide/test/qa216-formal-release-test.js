/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { validatePublication, readReleaseNotes } = require('../../../scripts/check-formal-publication.cjs')
const root = path.resolve(__dirname, '../../..')
const base = () => ({
  domain: 'tronide.io',
  bff: 'https://github-auth.example.org/bff',
  version: '2.4.0',
  releases: [{ version: '2.4.0', tag: 'Current', date: '2026-11-03', summary: 'Reviewed release.' }],
  locales: { 'zh-CN': { 'Reviewed release.': '正式发布。' }, 'zh-TW': { 'Reviewed release.': '正式發布。' } }
})
function reject (change, pattern) { const input = base(); change(input); const result = validatePublication(input); assert.equal(result.ok, false); assert.match(result.errors.join('\n'), pattern) }
test('QA216 dated formal publication accepts approved EN/CN/TW copy without modifying it', () => {
  const input = base(); const before = JSON.stringify(input)
  assert.deepEqual(validatePublication(input), { ok: true, mode: 'formal', errors: [] })
  assert.equal(JSON.stringify(input), before)
})
test('QA216 empty-domain manual preview permits the current Unreleased notes and has no production claim', () => {
  const input = base(); input.domain = ''; input.releases[0].date = 'Unreleased'; input.bff = ''
  assert.deepEqual(validatePublication(input), { ok: true, mode: 'preview', errors: [] })
})
for (const date of ['Unreleased', '', null, '2026-02-29', '2026-04-31', '2026-11-3', '2026-11-03T00:00:00Z']) {
  test('QA216 formal publication rejects non-calendar or placeholder date ' + date, () => reject(x => { x.releases[0].date = date }, /date/))
}
for (const date of ['2024-02-28', '2024-02-29', '2024-03-01']) {
  test('QA216 calendar boundary accepts ' + date, () => { const x = base(); x.releases[0].date = date; assert.equal(validatePublication(x).ok, true) })
}
test('QA216 package version must match the newest uniquely Current entry', () => {
  reject(x => { x.releases[0].version = '2.3.2' }, /version/)
  reject(x => { x.releases[0].tag = 'Past' }, /Current/)
  reject(x => { x.releases.push({ ...x.releases[0] }) }, /Current/)
  reject(x => { x.releases = [] }, /Current/)
})
for (const locale of ['en', 'zh-CN', 'zh-TW']) {
  test('QA216 each language must remove unreleased publication copy: ' + locale, () => {
    reject(x => { if (locale === 'en') x.releases[0].summary = 'Includes the unreleased v2.3.3.'; else x.locales[locale]['Reviewed release.'] = locale === 'zh-CN' ? '包含未发布版本。' : '包含未發布版本。' }, /summary/)
    if (locale !== 'en') reject(x => { delete x.locales[locale]['Reviewed release.'] }, /summary/)
  })
}
for (const bff of ['', 'http://github-auth.example.org', 'https://u:p@github-auth.example.org', 'https://github-auth.example.org/?token=x', 'https://github-auth.example.org/#fragment', 'https://testapi.tronide.allsandlab.com/tronide-github-bff', 'https://tronide-gh-oauth.redchar1992.deno.net', 'https://testapi.tronide.allsandlab.com./tronide-github-bff', 'https://TESTAPI.TRONIDE.ALLSANDLAB.COM/tronide-github-bff', 'https://localhost/bff', 'https://127.0.0.1/bff', 'https://[::1]/bff', 'https://child.localhost/bff', 'https://127.0.0.0/bff', 'https://127.255.255.255/bff', 'https://[::ffff:127.0.0.2]/bff']) {
  test('QA216 formal publication refuses unsafe or known non-production BFF ' + bff.replace(/u:p/, 'userinfo'), () => reject(x => { x.bff = bff }, /BFF/))
}
for (const domain of ['tronide.io', 'www.tronide.io', 'review.example.org']) {
  test('QA216 every explicit custom domain is formal: ' + domain, () => reject(x => { x.domain = domain; x.releases[0].date = 'Unreleased' }, /date/))
}
test('QA216 release candidate passes the formal gate with its shipped translations', () => {
  const releases = readReleaseNotes(fs.readFileSync(path.join(root, 'apps/remix-ide/src/app/ui/release-notes/release-notes.js'), 'utf8'))
  const x = base()
  x.releases = releases
  x.version = require(path.join(root, 'package.json')).version
  const localeDir = path.join(root, 'apps/remix-ide/src/app/ui/release-notes/locales')
  x.locales = Object.fromEntries(['zh-CN', 'zh-TW'].map(locale => [locale, require(path.join(localeDir, locale + '.json'))]))
  assert.deepEqual(validatePublication(x), { ok: true, mode: 'formal', errors: [] })
  assert.equal(validatePublication({ ...x, domain: '' }).ok, true)
  assert.throws(() => readReleaseNotes('const RELEASES = getNotes()'), /literal/)
  assert.throws(() => readReleaseNotes('const RELEASES = [{ summary: dangerous() }]'), /literal/)
})
test('QA216 Pages invokes the guard for the actual target before building or uploading', () => {
  const flow = fs.readFileSync(path.join(root, '.github/workflows/deploy.yml'), 'utf8')
  const guard = flow.indexOf('run: node scripts/check-formal-publication.cjs')
  assert.ok(guard > flow.indexOf('actions/checkout@'))
  assert.ok(guard < flow.indexOf('run: bash build.sh'))
  assert.ok(guard < flow.indexOf('name: Upload Pages artifact'))
  const block = flow.slice(flow.lastIndexOf('      - name:', guard), guard)
  assert.match(block, /CUSTOM_DOMAIN: \$\{\{ github.event_name == 'push' && 'tronide.io' \|\| inputs.custom_domain \}\}/)
  assert.match(block, /TRONIDE_GITHUB_BFF_ORIGIN: \$\{\{ vars.TRONIDE_GITHUB_BFF_ORIGIN \}\}/)
  assert.doesNotMatch(block, /continue-on-error/)
  assert.ok(require(path.join(root, 'package.json')).scripts['test:frontend-integrity'].includes('qa216-formal-release-test.js'))
})

test('QA216 loopback range boundary does not invent ownership claims for adjacent non-loopback hosts', () => {
  for (const host of ['126.255.255.255', '128.0.0.0']) {
    const input = base(); input.bff = 'https://' + host + '/bff'
    assert.equal(validatePublication(input).ok, true)
  }
})
