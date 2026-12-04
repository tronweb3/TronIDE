'use strict'

var fs = require('fs')
var path = require('path')
var os = require('os')
var crypto = require('crypto')
var spawnSync = require('child_process').spawnSync

var versions = ['2.3.0', '2.3.1', '2.3.2', '2.3.3', '2.4.0']
var assets = 'apps/remix-ide/src/assets/img/release-notes'
var privateDir = 'internal/release-notes-provenance'
var png = Buffer.from('synthetic PNG fixture')
var webp = Buffer.from('synthetic WebP fixture')
var hash = function (value) { return crypto.createHash('sha256').update(value).digest('hex') }
var json = function (value) { return JSON.stringify(value, null, 2) + '\n' }

function publicRecord (version) {
  return {
    schemaVersion: 1,
    release: version,
    dataPolicy: 'Deterministic demo fixtures; no real transactions.',
    images: [{ id: 'image', png: 'image.png', webp: 'image.webp', pngSha256: hash(png), webpSha256: hash(webp) }]
  }
}

function put (directory, file, value) {
  var target = path.join(directory, file)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, value)
}

function fullRecord (version) {
  return Object.assign(publicRecord(version), {
    sourceCommit: 'a'.repeat(40), source: 'one local production build',
    buildArtifactSha256: 'b'.repeat(64),
    captureSpec: 'apps/remix-ide-pw/tests/release-notes-v' + version.replace(/\./g, '') + '-capture.spec.ts',
    captureSpecSha256: hash('synthetic capture recipe\n'),
    sourceWorkingTreeDiffSha256: hash('synthetic diff'), generatedAt: '2026-11-13T00:00:00.000Z'
  })
}

function fixture () {
  var directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tronide-release-manifest-')))
  versions.forEach(function (version) {
    var base = assets + '/v' + version
    put(directory, base + '/manifest.json', json(publicRecord(version)))
    put(directory, base + '/image.png', png)
    put(directory, base + '/image.webp', webp)
  })
  ;['2.3.3', '2.4.0'].forEach(function (version) {
    var full = fullRecord(version)
    full.publicManifestSha256 = hash(json(publicRecord(version)))
    put(directory, privateDir + '/v' + version + '.json', json(full))
    put(directory, full.captureSpec, 'synthetic capture recipe\n')
  })
  return directory
}

function isolated (callback) {
  var directory = fixture()
  try { callback(directory) } finally { fs.rmSync(directory, { recursive: true, force: true }) }
}

function git (directory, args) {
  var result = spawnSync('git', args, { cwd: directory, encoding: 'utf8', env: Object.assign({}, process.env, { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: 'file', GIT_TERMINAL_PROMPT: '0' }) })
  if (result.status !== 0) throw new Error('Fixture git failed: ' + result.stderr)
  return result.stdout.trim()
}

module.exports = { versions, assets, privateDir, png, webp, hash, json, publicRecord, put, fullRecord, isolated, git }
