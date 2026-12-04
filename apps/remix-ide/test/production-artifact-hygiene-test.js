/*
 * Copyright © 2026 TronIDE
 * Licensed under the Apache License, Version 2.0.
 */

'use strict'

var fs = require('fs')
var os = require('os')
var path = require('path')
var spawnSync = require('child_process').spawnSync
var test = require('tape')
var zlib = require('zlib')
var crypto = require('crypto')

var root = path.resolve(__dirname, '../../..')
var checker = path.join(root, 'scripts/check-production-artifact-hygiene.cjs')
var version = require(path.join(root, 'package.json')).version
var cspPolicy = require(path.join(root, 'apps/remix-ide/csp-policy'))

function cspMeta (content) {
  return '<meta http-equiv="Content-Security-Policy" content="' + content + '">'
}

function artifact (files) {
  var directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tronide-artifact-hygiene-'))
  fs.mkdirSync(path.join(directory, 'assets'), { recursive: true })
  fs.writeFileSync(path.join(directory, 'assets/version.json'), JSON.stringify({ version: version, mode: 'production' }))
  // Minimal independent public release fixtures: the artifact gate must reject
  // missing manifests too, not succeed merely because there was nothing to scan.
  var image = Buffer.from('synthetic release image')
  var digest = crypto.createHash('sha256').update(image).digest('hex')
  ;['2.3.0', '2.3.1', '2.3.2', '2.3.3', '2.4.0'].forEach(function (release) {
    var releaseDir = path.join(directory, 'assets/img/release-notes/v' + release)
    fs.mkdirSync(releaseDir, { recursive: true })
    fs.writeFileSync(path.join(releaseDir, 'image.png'), image)
    fs.writeFileSync(path.join(releaseDir, 'image.webp'), image)
    fs.writeFileSync(path.join(releaseDir, 'manifest.json'), JSON.stringify({
      schemaVersion: 1, release: release, dataPolicy: 'Deterministic demo fixtures; no real transactions.',
      images: [{ id: 'image', png: 'image.png', webp: 'image.webp', pngSha256: digest, webpSha256: digest }]
    }))
  })
  Object.keys(files).forEach(function (name) {
    var target = path.join(directory, name)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, files[name])
  })
  return directory
}

function runChecker (directory, extraEnv) {
  return spawnSync(process.execPath, [checker, directory], {
    cwd: root,
    env: Object.assign({}, process.env, extraEnv),
    encoding: 'utf8'
  })
}

test('production artifact hygiene blocks private release metadata without weakening image integrity', function (t) {
  var directory = artifact({})
  var manifestPath = path.join(directory, 'assets/img/release-notes/v2.4.0/manifest.json')
  var original = fs.readFileSync(manifestPath)
  try {
    t.equal(runChecker(directory).status, 0, 'complete sanitized artifact is accepted')
    ;['sourceCommit', 'captureSpec', 'buildArtifactSha256'].forEach(function (field) {
      var manifest = JSON.parse(original); manifest[field] = 'synthetic-private-value'
      fs.writeFileSync(manifestPath, JSON.stringify(manifest))
      var result = runChecker(directory)
      t.notEqual(result.status, 0, field + ' prevents publication')
      t.ok(/public manifest/.test(result.stderr), 'failure identifies the manifest boundary')
      t.notOk(result.stderr.includes('synthetic-private-value'), 'the rejected value is not echoed into build logs')
    })
    fs.unlinkSync(manifestPath)
    t.notEqual(runChecker(directory).status, 0, 'missing manifest cannot turn the guard into a no-op')
    fs.writeFileSync(manifestPath, original)
    fs.writeFileSync(path.join(directory, 'assets/img/release-notes/v2.4.0/image.png'), 'tampered')
    t.notEqual(runChecker(directory).status, 0, 'image digest mismatch is still rejected')
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
  t.end()
})

test('production artifact hygiene ignores upstream fixture paths but rejects this build workspace', function (t) {
  var safeArtifact = artifact({
    'assets/plugins/scriptRunner/script-runner.js': [
      '/home/yann/Remix/remix-script-runner',
      '/Users/jquense/open-source/package',
      '/applewebkit/browser/source',
      'src/app/components/example.js',
      './app/components/example.js'
    ].join('\n')
  })
  var leakedArtifact = artifact({
    'main.js': 'sourceURL=/app/apps/remix-ide/src/main.js'
  })

  try {
    // GitLab invokes the checker in a container mounted at /app. The boundary
    // is important: /applewebkit must not be mistaken for the /app/ workspace.
    var safe = runChecker(safeArtifact, { BUILD_WORKSPACE_DIRECTORY: '/app' })
    t.equal(safe.status, 0, 'historical third-party author paths do not fail the release gate')

    var leaked = runChecker(leakedArtifact, { BUILD_WORKSPACE_DIRECTORY: '/app' })
    t.notEqual(leaked.status, 0, 'a path under the active /app/ build workspace is rejected')
    t.ok(/current build-machine path found/.test(leaked.stderr), 'the failure identifies build-machine path leakage')
  } finally {
    fs.rmSync(safeArtifact, { recursive: true, force: true })
    fs.rmSync(leakedArtifact, { recursive: true, force: true })
  }
  t.end()
})

test('production artifact hygiene enforces the compressed main.js cold-start budget', function (t) {
  var oversizedArtifact = artifact({
    // Reuse real source text so gzip still has enough entropy to exceed the
    // intentionally tiny test budget without allocating a multi-megabyte file.
    'main.js': fs.readFileSync(checker)
  })

  try {
    var result = runChecker(oversizedArtifact, { TRONIDE_MAIN_GZIP_BUDGET_BYTES: '100' })
    t.notEqual(result.status, 0, 'an oversized compressed entry bundle blocks the release gate')
    t.ok(/main\.js gzip size .* exceeds/.test(result.stderr), 'the failure reports the compressed bundle and budget')
  } finally {
    fs.rmSync(oversizedArtifact, { recursive: true, force: true })
  }
  t.end()
})

test('production artifact hygiene keeps the split main entry below the calibrated 756 KB gzip budget', function (t) {
  var smallArtifact = artifact({ 'main.js': 'console.log("small entry")' })

  try {
    var result = runChecker(smallArtifact)
    t.equal(result.status, 0, 'a small production entry passes the default budget')
    t.ok(/budget 756500/.test(result.stdout), 'the default budget preserves headroom above the layered recovery entry')
  } finally {
    fs.rmSync(smallArtifact, { recursive: true, force: true })
  }
  t.end()
})

test('production artifact hygiene requires exact Brotli siblings and cache tokens', function (t) {
  var runtime = Buffer.from('console.log("runtime")')
  var main = Buffer.from('console.log("main")')
  var browserFS = Buffer.from('console.log("browserfs")')
  var aiPanel = Buffer.from('console.log("ai panel")')
  var vendor = Buffer.from('console.log("vendor")')
  var releaseNotes = Buffer.from('console.log("release notes")')
  var validArtifact = artifact({
    'index.html': [
      cspMeta(cspPolicy.WORKBENCH_META_POLICY),
      '<script src="assets/js/browserfs.min.js?v=111111111111"></script>',
      '<script src="runtime.js?v=222222222222"></script>',
      '<script src="vendor.js?v=444444444444"></script>',
      '<script src="main.js?v=333333333333"></script>'
    ].join('\n'),
    'release-notes.html': cspMeta(cspPolicy.RELEASE_NOTES_META_POLICY) + '<script src="runtime.js?v=222222222222"></script><script src="release-notes.js?v=555555555555"></script>',
    'assets/js/browserfs.min.js': browserFS,
    'assets/js/browserfs.min.js.br': zlib.brotliCompressSync(browserFS),
    'runtime.js': runtime,
    'runtime.js.br': zlib.brotliCompressSync(runtime),
    'vendor.js': vendor,
    'vendor.js.br': zlib.brotliCompressSync(vendor),
    'main.js': main,
    'main.js.br': zlib.brotliCompressSync(main),
    'release-notes.js': releaseNotes,
    'release-notes.js.br': zlib.brotliCompressSync(releaseNotes),
    'ai-panel.123456789abc.js': aiPanel,
    'ai-panel.123456789abc.js.br': zlib.brotliCompressSync(aiPanel),
    'ai-approval.123456789abc.js': aiPanel,
    'ai-approval.123456789abc.js.br': zlib.brotliCompressSync(aiPanel)
  })

  try {
    var valid = runChecker(validArtifact)
    t.equal(valid.status, 0, 'a complete pre-compressed artifact passes')

    fs.unlinkSync(path.join(validArtifact, 'main.js.br'))
    var missing = runChecker(validArtifact)
    t.notEqual(missing.status, 0, 'a missing Brotli sibling blocks the release gate')
    t.ok(/Brotli sibling is missing: main\.js\.br/.test(missing.stderr), 'the missing sibling is identified')

    fs.writeFileSync(path.join(validArtifact, 'main.js.br'), zlib.brotliCompressSync(Buffer.from('different bytes')))
    var mismatched = runChecker(validArtifact)
    t.notEqual(mismatched.status, 0, 'a stale Brotli sibling blocks the release gate')
    t.ok(/does not restore the source asset/.test(mismatched.stderr), 'the stale sibling is identified')

    fs.writeFileSync(path.join(validArtifact, 'main.js.br'), zlib.brotliCompressSync(main))
    var releaseDocumentPath = path.join(validArtifact, 'release-notes.html')
    var standalone = fs.readFileSync(releaseDocumentPath, 'utf8')
    fs.writeFileSync(releaseDocumentPath, standalone + '<script src="main.js?v=333333333333"></script>')
    var coupled = runChecker(validArtifact)
    t.notEqual(coupled.status, 0, 'Release Notes downloading the workbench blocks the release gate')
    t.ok(/must not load main\.js or vendor\.js/.test(coupled.stderr), 'the coupled standalone page is identified')
    fs.writeFileSync(releaseDocumentPath, standalone)

    fs.writeFileSync(releaseDocumentPath, standalone.replace(cspPolicy.RELEASE_NOTES_META_POLICY, cspPolicy.WORKBENCH_META_POLICY))
    var broadReleasePolicy = runChecker(validArtifact)
    t.notEqual(broadReleasePolicy.status, 0, 'Release Notes inheriting the broad workbench CSP blocks the release gate')
    t.ok(/release-notes\.html CSP does not match/.test(broadReleasePolicy.stderr), 'the incorrect standalone policy is identified')
    fs.writeFileSync(releaseDocumentPath, standalone)

    var indexPath = path.join(validArtifact, 'index.html')
    fs.writeFileSync(indexPath, fs.readFileSync(indexPath, 'utf8').replace('main.js?v=333333333333', 'main.js'))
    var unversioned = runChecker(validArtifact)
    t.notEqual(unversioned.status, 0, 'a fixed-name script without a content token blocks the release gate')
    t.ok(/missing its content-derived cache token: main\.js/.test(unversioned.stderr), 'the unversioned script is identified')
  } finally {
    fs.rmSync(validArtifact, { recursive: true, force: true })
  }
  t.end()
})

test('optional Docker hosting negotiates Brotli without leaking ignored GitHub Pages headers', function (t) {
  var webpack = fs.readFileSync(path.join(root, 'apps/remix-ide/webpack.config.js'), 'utf8')
  var nginx = fs.readFileSync(path.join(root, 'apps/remix-ide/nginx.conf'), 'utf8')
  var build = fs.readFileSync(path.join(root, 'build.sh'), 'utf8')

  t.ok(webpack.indexOf('class PrecompressAssetsPlugin') !== -1, 'webpack emits Brotli siblings in every production build')
  t.ok(webpack.indexOf('BROTLI_PARAM_QUALITY]: configuredQuality') !== -1, 'Brotli quality is explicit and reproducible')
  t.ok(webpack.indexOf('assets\\/js\\/browserfs\\.min\\.js') !== -1, 'the fixed BrowserFS preload receives a content cache token')
  t.ok(nginx.indexOf('rewrite ^ $' + '{uri}.br last') !== -1, 'nginx negotiates pre-compressed assets without a nonstandard module')
  t.ok(nginx.indexOf('~*\\.(?:js|css)\\.br$ "br"') !== -1, 'encoding is derived from the selected compressed URI rather than request preference alone')
  t.ok(nginx.indexOf('add_header Content-Encoding $brotli_content_encoding') !== -1, 'nginx identifies Brotli responses')
  t.ok(nginx.indexOf('public, max-age=31536000, immutable') !== -1, 'nginx retains content-addressed assets for one year')
  t.ok(nginx.indexOf('~*\\.html$ "no-cache"') !== -1, 'nginx always revalidates HTML entry documents')
  t.notOk(/_headers|Cache-Control:|Content-Security-Policy:/.test(build), 'GitHub Pages build does not emit an unsupported response-header manifest')
  t.end()
})
