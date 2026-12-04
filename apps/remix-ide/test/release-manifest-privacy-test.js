'use strict'

var fs = require('fs')
var path = require('path')
var test = require('tape')
var policy = require('../../../scripts/release-notes-manifest.cjs')
var root = path.resolve(__dirname, '../../..')
var { assets, privateDir, hash, json, publicRecord, put, fullRecord, isolated, git } = require('./fixtures/release-manifest')

test('R1/R2 public projection preserves image integrity and demo disclosure without mutating evidence', function (t) {
  var full = fullRecord('2.4.0')
  full.futurePrivateMetadata = { sourceDocument: 'synthetic-internal-reference' }
  full.images[0].captureFrame = { internalPath: 'synthetic-internal-path' }
  var before = json(full)
  t.deepEqual(policy.projectPublicManifest(full), publicRecord('2.4.0'), 'the complete expected public record is explicit, not derived from the implementation')
  t.equal(json(full), before, 'private input and nested image evidence remain unchanged')
  var legacy = publicRecord('2.3.0')
  legacy.sourceNote = 'Representative screenshots from the v2.3.0 feature guide.'
  var entry = legacy.images[0]
  entry.original = 'image.jpg'; entry.originalSha256 = entry.pngSha256
  delete entry.png; delete entry.pngSha256
  entry.width = 1; entry.height = 2; entry.sourceImageIndex = 1
  t.doesNotThrow(function () { policy.validatePublicManifest(legacy, '2.3.0') }, 'approved historical JPEG, dimension and caption metadata stays compatible')
  t.end()
})

test('R1/R4 public schema rejects private, nested and unknown fields', function (t) {
  ;['sourceCommit', 'sourceWorkingTreeDiffSha256', 'buildArtifactSha256', 'captureSpec', 'captureSpecSha256', 'sourceDocument', 'inlineObjectId', 'generatedAt', 'futurePrivateMetadata', '__proto__'].forEach(function (key) {
    var record = publicRecord('2.4.0')
    Object.defineProperty(record, key, { value: 'synthetic-private-value', enumerable: true })
    t.throws(function () { policy.validatePublicManifest(record, '2.4.0') }, /public manifest/i, key + ' is rejected, not silently accepted')
  })
  var nested = publicRecord('2.4.0'); nested.images[0].sourceCommit = 'synthetic-private-value'
  t.throws(function () { policy.validatePublicManifest(nested, '2.4.0') }, /public manifest/i, 'nested image provenance is rejected')
  var undisclosed = publicRecord('2.4.0'); delete undisclosed.dataPolicy
  t.throws(function () { policy.validatePublicManifest(undisclosed, '2.4.0') }, /disclosure/i, 'minimization cannot remove the demo-data disclosure')
  ;[null, [], 'text', 1].forEach(function (value) { t.throws(function () { policy.validatePublicManifest(value, '2.4.0') }, /public manifest/i, 'wrong root type fails closed') })
  var empty = publicRecord('2.4.0'); empty.images = []
  t.throws(function () { policy.validatePublicManifest(empty, '2.4.0') }, /public manifest/i, 'zero images is invalid')
  t.doesNotThrow(function () { policy.validatePublicManifest(publicRecord('2.4.0'), '2.4.0') }, 'one image is valid')
  var two = publicRecord('2.4.0'); two.images.push(Object.assign({}, two.images[0], { id: 'second', png: 'second.png', webp: 'second.webp' }))
  t.doesNotThrow(function () { policy.validatePublicManifest(two, '2.4.0') }, 'two distinct images is valid')
  two.images[1].id = 'image'
  t.throws(function () { policy.validatePublicManifest(two, '2.4.0') }, /public manifest/i, 'duplicate image identity is invalid')
  t.end()
})

test('R4 digest, numeric and path partitions preserve exact boundaries', function (t) {
  ;[63, 64, 65].forEach(function (length) {
    var record = publicRecord('2.4.0'); record.images[0].pngSha256 = 'a'.repeat(length)
    var check = function () { policy.validatePublicManifest(record, '2.4.0') }
    if (length === 64) t.doesNotThrow(check, '64 hexadecimal characters accepted')
    else t.throws(check, /public manifest/i, length + ' characters rejected')
  })
  ;['z'.repeat(64), 64, null].forEach(function (digest) {
    var record = publicRecord('2.4.0'); record.images[0].pngSha256 = digest
    t.throws(function () { policy.validatePublicManifest(record, '2.4.0') }, /public manifest/i, 'nonhex or nonstring digest rejected')
  })
  ;['width', 'height', 'sourceImageIndex'].forEach(function (key) {
    ;[0, 1, 2, Number.MAX_SAFE_INTEGER - 1, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER + 1, -1, 1.5, '1'].forEach(function (number) {
      var record = publicRecord('2.4.0'); record.images[0][key] = number
      var check = function () { policy.validatePublicManifest(record, '2.4.0') }
      if (Number.isSafeInteger(number) && number > 0) t.doesNotThrow(check, key + '=' + number + ' accepted')
      else t.throws(check, /public manifest/i, key + '=' + number + ' rejected')
    })
  })
  ;['', '/image.png', '../image.png', 'folder/image.png', 'folder\\image.png', 'image.png?q=x', 'image.png#x', 'https://example.invalid/image.png'].forEach(function (name) {
    var record = publicRecord('2.4.0'); record.images[0].png = name
    t.throws(function () { policy.validatePublicManifest(record, '2.4.0') }, /public manifest/i, 'unsafe basename rejected: ' + name)
  })
  var minimum = publicRecord('2.4.0'); minimum.images[0].png = 'a.png'
  t.doesNotThrow(function () { policy.validatePublicManifest(minimum, '2.4.0') }, 'one-character basename accepted')
  t.throws(function () { policy.validatePublicManifest(publicRecord('2.4.0'), '2.3.3') }, /public manifest/i, 'directory and manifest versions must match')
  t.end()
})

test('R2 actual capture writer separates evidence, supports regeneration and refuses symlink destinations', function (t) {
  isolated(function (directory) {
    var full = fullRecord('2.4.0')
    policy.writeReleaseManifests(directory, full)
    var publicFile = path.join(directory, assets, 'v2.4.0/manifest.json')
    var privateFile = path.join(directory, privateDir, 'v2.4.0.json')
    t.deepEqual(JSON.parse(fs.readFileSync(publicFile)), publicRecord('2.4.0'), 'only public projection is written into copied assets')
    var saved = JSON.parse(fs.readFileSync(privateFile))
    t.equal(saved.sourceCommit, full.sourceCommit, 'complete source identity retained internally')
    t.equal(saved.publicManifestSha256, hash(fs.readFileSync(publicFile)), 'private evidence binds the exact public bytes')
    full.sourceCommit = 'c'.repeat(40)
    policy.writeReleaseManifests(directory, full)
    t.equal(JSON.parse(fs.readFileSync(privateFile)).sourceCommit, full.sourceCommit, 'regeneration updates the internal evidence, not the public schema')
    var before = fs.readFileSync(publicFile)
    fs.unlinkSync(privateFile); fs.symlinkSync(publicFile, privateFile)
    t.throws(function () { policy.writeReleaseManifests(directory, full) }, /symlink|regular|symbolic/i, 'private-file symlink cannot redirect provenance into public assets')
    t.deepEqual(fs.readFileSync(publicFile), before, 'unsafe private destination leaves public bytes unchanged')
  })
  isolated(function (directory) {
    var privatePath = path.join(directory, privateDir)
    fs.renameSync(privatePath, privatePath + '-original')
    fs.symlinkSync(path.join(directory, assets), privatePath)
    t.throws(function () { policy.writeReleaseManifests(directory, fullRecord('2.4.0')) }, /symlink|directory|symbolic/i, 'private parent symlink is rejected')
  })
  t.end()
})

test('R3 internal evidence is mandatory, bound to public images and the capture recipe', function (t) {
  isolated(function (directory) {
    t.doesNotThrow(function () { policy.verifyInternalProvenance(directory) }, 'both complete internal records pass')
    var file = path.join(directory, privateDir, 'v2.4.0.json')
    var original = fs.readFileSync(file)
    var mutations = [
      function (record) { record.release = '2.3.3' },
      function (record) { record.publicManifestSha256 = '0'.repeat(64) },
      function (record) { record.captureSpecSha256 = '0'.repeat(64) },
      function (record) { record.captureSpec = '../outside.spec.ts' },
      function (record) { record.sourceWorkingTreeDiffSha256 = 'a'.repeat(63) },
      function (record) { record.images[0].pngSha256 = '0'.repeat(64) }
    ]
    mutations.forEach(function (mutate, index) {
      var record = JSON.parse(original); mutate(record); fs.writeFileSync(file, json(record))
      t.throws(function () { policy.verifyInternalProvenance(directory) }, 'mismatched internal evidence partition ' + index + ' is rejected')
    })
    fs.writeFileSync(file, '{')
    t.throws(function () { policy.verifyInternalProvenance(directory) }, 'malformed record rejected')
    fs.unlinkSync(file)
    t.throws(function () { policy.verifyInternalProvenance(directory) }, 'missing record is never an optional skip')
  })
  t.end()
})

test('R4 public source and artifact checks enforce actual image bytes and all release versions', function (t) {
  t.equal(policy.verifyPublicTree(root), 5, 'all five actual checked-in public manifests and image digests pass')
  isolated(function (directory) {
    t.doesNotThrow(function () { policy.verifyPublicTree(directory) }, 'all five public versions pass without inspecting private fields')
    var artifact = path.join(directory, 'artifact')
    fs.mkdirSync(path.join(artifact, 'assets/img'), { recursive: true })
    fs.cpSync(path.join(directory, assets), path.join(artifact, 'assets/img/release-notes'), { recursive: true })
    t.doesNotThrow(function () { policy.verifyArtifactTree(artifact) }, 'actual copied public assets pass')
    put(artifact, privateDir + '/v2.4.0.json', '{}')
    t.throws(function () { policy.verifyArtifactTree(artifact) }, /internal|private/i, 'internal evidence directory cannot be accidentally bundled')
    fs.rmSync(path.join(artifact, 'internal'), { recursive: true, force: true })
    var publicFile = path.join(artifact, 'assets/img/release-notes/v2.4.0/manifest.json')
    var record = JSON.parse(fs.readFileSync(publicFile)); record.captureSpec = 'synthetic-private-path'
    fs.writeFileSync(publicFile, json(record))
    t.throws(function () { policy.verifyArtifactTree(artifact) }, /public manifest/i, 'artifact inspection rejects a field reintroduced after source validation')
    fs.writeFileSync(publicFile, json(publicRecord('2.4.0')))
    fs.writeFileSync(path.join(artifact, 'assets/img/release-notes/v2.4.0/image.webp'), 'changed bytes')
    t.throws(function () { policy.verifyArtifactTree(artifact) }, /integrity|digest|hash/i, 'modified deployed image rejected')
    fs.unlinkSync(path.join(directory, assets, 'v2.3.0/manifest.json'))
    t.throws(function () { policy.verifyPublicTree(directory) }, 'missing historical manifest is rejected')
  })
  t.end()
})

test('R4 public-only snapshots reject dangling private paths and validate future manifests', function (t) {
  isolated(function (directory) {
    fs.rmSync(path.join(directory, privateDir), { recursive: true })
    t.doesNotThrow(function () { policy.verifyPublicTree(directory, true) }, 'public tests need no real private evidence')
    fs.symlinkSync(path.join(directory, 'absent-private-target'), path.join(directory, privateDir))
    t.throws(function () { policy.verifyPublicTree(directory, true) }, /internal|private/i, 'a dangling private symlink is not treated as absent')
    fs.unlinkSync(path.join(directory, privateDir))
    var next = assets + '/v2.4.1'
    fs.cpSync(path.join(directory, assets, 'v2.4.0'), path.join(directory, next), { recursive: true })
    put(directory, next + '/manifest.json', json(publicRecord('2.4.1')))
    t.equal(policy.verifyPublicTree(directory, true), 6, 'additional public releases are checked instead of rejected or ignored')
    var bad = publicRecord('2.4.1'); bad.sourceCommit = 'synthetic-private-value'
    put(directory, next + '/manifest.json', json(bad))
    t.throws(function () { policy.verifyPublicTree(directory, true) }, /public manifest/i, 'a future release cannot bypass the private-field guard')
    put(directory, next + '/manifest.json', json(publicRecord('2.4.1')))
    put(directory, next + '/provenance.json', '{}')
    t.throws(function () { policy.verifyPublicTree(directory, true) }, /internal|private/i, 'renamed evidence JSON inside public assets is rejected')
  })
  t.end()
})

test('R5 mirror verification reads staged bytes, not a sanitized working copy', function (t) {
  isolated(function (directory) {
    git(directory, ['init', '--initial-branch=main'])
    git(directory, ['add', assets])
    t.doesNotThrow(function () { policy.verifyStagedPublicTree(directory) }, 'public-only staged snapshot passes even though internal evidence stays outside the index')
    var file = path.join(directory, assets, 'v2.4.0/manifest.json')
    var bad = publicRecord('2.4.0'); bad.sourceCommit = 'a'.repeat(40)
    fs.writeFileSync(file, json(bad)); git(directory, ['add', assets]); fs.writeFileSync(file, json(publicRecord('2.4.0')))
    t.throws(function () { policy.verifyStagedPublicTree(directory) }, /public manifest/i, 'staged leak cannot hide behind a clean working file')
    git(directory, ['add', assets, privateDir])
    t.throws(function () { policy.verifyStagedPublicTree(directory) }, /internal|private/i, 'indexed internal record is rejected')
  })
  t.end()
})

test('R6 Pages and capture check public release assets', function (t) {
  var pages = fs.readFileSync(path.join(root, '.github/workflows/deploy.yml'), 'utf8')
  var check = pages.indexOf('run: pnpm check:prod-artifact')
  t.ok(check > pages.indexOf('run: bash build.sh') && check < pages.indexOf('uses: actions/upload-pages-artifact'), 'Pages checks the final built artifact before upload')
  var capture = fs.readFileSync(path.join(root, 'scripts/capture-v240-release-notes.cjs'), 'utf8')
  t.ok(capture.includes('writeReleaseManifests(root, {'), 'the real capture entrypoint uses the tested private/public writer')
  t.ok(capture.includes("fs.copyFileSync(path.join(assetsDir, file), path.join(builtAssetsDir, file))"), 'capture build copy reads only the sanitized public asset directory')
  t.end()
})
