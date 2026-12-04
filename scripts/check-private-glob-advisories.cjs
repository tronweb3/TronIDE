#!/usr/bin/env node
'use strict'
// Linked code is not covered by pnpm audit. Keep its original package identities
// visible and fail on unreviewed advisories instead of relying on a zero count.
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const assert = require('node:assert/strict')
const semver = require('semver')
const folders = ['minimatch3-reviewed', 'minimatch5-reviewed', 'minimatch-patched', 'glob10-patched', 'glob13-patched']
const root = path.resolve(__dirname, '..')

function verifySources () {
  return folders.map(folder => {
    const directory = path.join(root, 'libs', folder)
    const record = JSON.parse(fs.readFileSync(path.join(directory, 'UPSTREAM.json'), 'utf8'))
    const pkg = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'))
    assert.equal(pkg.private, true, folder + ' must not be published')
    assert.equal(record.folder, folder)
    const actual = []
    function visit (relative = '') {
      for (const entry of fs.readdirSync(path.join(directory, relative), { withFileTypes: true })) {
        if (entry.name === 'node_modules') continue
        const file = path.join(relative, entry.name)
        if (entry.isDirectory()) visit(file)
        else if (!['UPSTREAM.json', 'PATCHES.md'].includes(file)) actual.push(file)
      }
    }
    visit(); actual.sort()
    assert.deepEqual(actual, Object.keys(record.files).sort(), folder + ' tracked file inventory')
    for (const [file, expected] of Object.entries(record.files)) {
      assert.equal(crypto.createHash('sha256').update(fs.readFileSync(path.join(directory, file))).digest('hex'), expected, folder + '/' + file)
    }
    const original = record.upstream.name === 'glob' ? 'GHSA-3g3m-2fjr-6pw4' : 'GHSA-g3hv-75wg-m249'
    assert.ok(record.advisoryReviews.some(review => review.url === 'https://github.com/advisories/' + original))
    assert.equal(record.disposition, folder.endsWith('reviewed') ? 'not_affected' : 'backported')
    return record
  })
}

function classify (response, records) {
  assert.ok(response && typeof response === 'object' && !Array.isArray(response), 'Invalid advisory response')
  const names = new Set(records.map(record => record.upstream.name))
  assert.ok(Object.keys(response).every(name => names.has(name)), 'Unexpected package in advisory response')
  return records.map(record => {
    const advisories = response[record.upstream.name] || []
    assert.ok(Array.isArray(advisories), 'Invalid advisory list')
    // The bulk endpoint groups advisories by package name across all requested versions.
    const known = records.filter(other => other.upstream.name === record.upstream.name).flatMap(other => other.advisoryReviews)
    const ids = []
    for (const item of advisories) {
      assert.equal(typeof item?.url, 'string', 'Missing advisory URL')
      const own = record.advisoryReviews.find(review => review.url === item.url)
      const reviewed = own || known.find(review => review.url === item.url)
      assert.ok(reviewed, 'New upstream advisory requires review: ' + record.upstream.name + '@' + record.upstream.version)
      const actual = Object.fromEntries(Object.keys(reviewed).map(key => [key, item[key]]))
      assert.deepEqual(actual, reviewed, 'Upstream advisory metadata changed; review required')
      if (semver.satisfies(record.upstream.version, reviewed.vulnerable_versions)) {
        assert.ok(own, 'Missing review for affected version: ' + record.folder)
        ids.push(reviewed.url.split('/').pop())
      }
    }
    return { package: record.upstream.name, version: record.upstream.version, disposition: record.disposition, advisories: [...new Set(ids)] }
  })
}

async function main () {
  const records = verifySources()
  const packages = {}
  for (const record of records) (packages[record.upstream.name] ||= []).push(record.upstream.version)
  const response = await fetch('https://registry.npmjs.org/-/npm/v1/security/advisories/bulk', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(packages), signal: AbortSignal.timeout(30000)
  })
  assert.equal(response.ok, true, 'Private dependency advisory check unavailable: HTTP ' + response.status)
  const result = classify(await response.json(), records)
  console.log(JSON.stringify({ scope: 'Original identities of five private glob dependencies; not a whole-repository audit', result }, null, 2))
  console.log('Private dependency provenance and upstream-advisory check passed; behavioral regressions remain mandatory.')
}
module.exports = { verifySources, classify }
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1 })
