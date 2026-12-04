/*
 * Copyright 2026 [TronIDE]
 * Licensed under the Apache License, Version 2.0.
 */

'use strict'

var fs = require('fs')
var path = require('path')
var crypto = require('crypto')
var vm = require('vm')
var test = require('tape')
var root = path.join(__dirname, '..', '..', '..')
var sourcePath = path.join(root, 'apps/remix-ide/src/app/ui/release-notes/release-notes.js')
var headerPath = path.join(root, 'libs/remix-ui/top-header/src/lib/top-header.js')
var landingPath = path.join(root, 'apps/remix-ide/src/app/ui/landing-page/landing-page.js')
var standalonePath = path.join(root, 'apps/remix-ide/src/release-notes.html')
var linkPath = path.join(root, 'apps/remix-ide/src/lib/release-notes-link.js')
var projectPath = path.join(root, 'apps/remix-ide/project.json')
var webpackPath = path.join(root, 'apps/remix-ide/webpack.config.js')
var mainPath = path.join(root, 'apps/remix-ide/src/main.js')
var standaloneEntryPath = path.join(root, 'apps/remix-ide/src/release-notes-entry.js')
var appPath = path.join(root, 'apps/remix-ide/src/app.js')
var assetRoot = path.join(root, 'apps/remix-ide/src/assets/img/release-notes')
var assetDir = path.join(assetRoot, 'v2.4.0')
var names = ['home-ai-task-cards', 'bank-of-ai-provider', 'task-timeline-history', 'tron-skill-result', 'approval-write-lock', 'deploy-next-steps']
var releaseMediaIds = {
  '2.3.0': ['HomeWorkbench', 'TronLinkEnvironment', 'ContractVerification', 'AiProviderPicker', 'TvmDebugger', 'TronStaticAnalysis'],
  '2.3.1': ['WorkspaceTemplate', 'CompilerQuickPicks', 'VerificationFlatten', 'PrettierFormat', 'DeployRecorder', 'TronBoxExport'],
  '2.3.2': ['LocalGit', 'GitHubAccount', 'AiToolExecution', 'EditorContextMenu', 'StaticAnalysisSummary', 'DebuggerEnvironmentBoundary'],
  '2.4.0': ['HomeAiTasks', 'BankOfAIProvider', 'TaskTimeline', 'TronSkillResult', 'ApprovalWriteLock', 'DeploymentNextSteps']
}
var historicalReleases = {
  '2.3.0': {
    names: ['home-workbench', 'tronlink-environment', 'contract-verification', 'ai-provider-picker', 'tvm-debugger', 'tron-static-analysis']
  },
  '2.3.1': {
    names: ['workspace-template', 'compiler-quick-picks', 'verification-flatten', 'prettier-format', 'deploy-recorder', 'tronbox-export']
  },
  '2.3.2': {
    names: ['local-git', 'github-account', 'ai-tool-execution', 'editor-context-menu', 'static-analysis-summary', 'debugger-environment-boundary']
  }
}

function sha256 (filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex')
}

test('v2.4.0 merges the unreleased v2.3.3 without a separate published entry', function (t) {
  var source = fs.readFileSync(sourcePath, 'utf8')
  var releases = vm.runInNewContext(source.slice(source.indexOf('const RELEASES = ') + 17, source.indexOf('\n\n// This renderer')))
  var current = releases[0]
  t.equal(current.version, '2.4.0', 'the newest entry is v2.4.0')
  t.equal(current.version, require(path.join(root, 'package.json')).version, 'the notes match the running package version')
  t.equal(current.date, '2026-12-04', 'the confirmed publication date is shown')
  for (const locale of ['zh-CN', 'zh-TW']) {
    const dateCopy = JSON.parse(fs.readFileSync(path.join(path.dirname(sourcePath), 'locales', locale + '.json'), 'utf8'))
    t.equal(dateCopy[current.date], '2026 年 12 月 4 日', locale + ' shows the confirmed publication date')
  }
  t.equal(current.tag, 'Current', 'the merged entry opens by default')
  t.equal(releases.filter(release => release.tag === 'Current').length, 1, 'there is only one current entry')
  t.equal(Array.from(releases, release => release.version).join(','), '2.4.0,2.3.2,2.3.1,2.3.0', 'unreleased v2.3.3 is not presented as a historical release')
  t.match(current.summary, /Includes all changes from v2\.3\.3\./, 'the combined scope is explicit')
  var copy = current.areas.flatMap(area => area.items).join('\n')
  for (var capability of ['four AI shortcuts', 'Bank of AI', 'Prague and Osaka', 'IndexedDB', 'UUPS', 'Ollama', 'MCP', 'VM snapshots', 'FullNode', 'TronBox']) {
    t.ok((copy + current.areas.map(area => area.title).join('\n')).includes(capability), capability + ' is covered in the combined release')
  }
  t.match(copy, /not a live cloud-sync service/, 'local encrypted backups are not advertised as live cloud sync')
  t.match(copy, /After upgrading, close or refresh every older TRON IDE tab/, 'QA221 upgrade guidance explicitly covers still-open older tabs')
  t.match(copy, /recover them into separate workspaces without replacing current files/, 'QA221 old-tab recovery is documented as an explicit non-overwriting copy')
  t.match(copy, /full on-chain ZK workflow is not enabled/, 'ZK teaching is distinguished from unavailable on-chain execution')
  t.match(copy, /does not publish source to TronScan/, 'local bytecode matching is not explorer publication')
  t.match(copy, /previews are UI-only/, 'preview does not promise wallet interaction')
  t.end()
})

test('v2.4.0 release notes show six accessible current AI screenshots', function (t) {
  var source = fs.readFileSync(sourcePath, 'utf8')
  t.ok(source.indexOf('releaseNotesGalleryV' + '$' + '{versionId}') !== -1, 'release gallery has a stable test hook')
  t.ok(source.indexOf('alt=' + '$' + '{media.alt}') !== -1, 'every screenshot uses its declared alt text')
  t.ok(source.indexOf('loading="lazy"') !== -1, 'screenshots load lazily')
  t.ok(source.indexOf('source srcset=' + '$' + '{media.webp} type="image/webp"') !== -1, 'page prefers WebP and retains PNG fallback')
  t.ok(source.indexOf('<h1 class=' + '$' + '{css.pageTitle}>' + '$' + "{i18nText('Release Notes')}</h1>") !== -1, 'the page has a semantic heading')
  t.ok(source.indexOf('<h2 class=' + '$' + '{css.releaseVersion}') !== -1, 'each release has a semantic heading')
  t.ok(source.indexOf('<h3 class=' + '$' + '{css.areaTitle}>') !== -1, 'release areas have semantic headings')
  t.ok(source.indexOf('Bank of AI is the default BYOK provider') !== -1, 'the default Bank of AI provider is documented for users')
  t.ok(source.indexOf('Optional visit and AI usage analytics require consent and exclude prompts, source code, and keys') !== -1, 'optional analytics have an explicit consent and privacy boundary')
  t.ok(source.indexOf('optional workbench tools load on demand') !== -1, 'on-demand loading is documented without stale bundle-size claims')
  t.ok(source.indexOf('Deploy & Run reads Prague and Osaka activation parameters') !== -1, 'the protocol capability check is documented for users')
  t.ok(source.indexOf('before signing or broadcast') !== -1, 'the pre-broadcast protection boundary is explicit')
  t.ok(source.indexOf('do not add CLZ support to an incompatible compiler') !== -1, 'the compiler boundary is not presented as delivered')
  t.ok(source.indexOf('or cover dynamic call targets') !== -1, 'the static scanner limitation is disclosed')
  for (var name of names) {
    t.ok(source.indexOf(name + '.webp') !== -1, name + ' WebP is referenced')
    t.ok(source.indexOf(name + '.png') !== -1, name + ' PNG source is referenced')
  }
  t.end()
})

test('release notes pair screenshots with feature modules and collapse historical versions', function (t) {
  var source = fs.readFileSync(sourcePath, 'utf8')
  t.ok(source.indexOf('renderReleaseContent (release, versionId)') !== -1, 'feature modules render their own content')
  t.ok(source.indexOf('(area.mediaIds || [])') !== -1, 'each module resolves only its assigned screenshots')
  t.ok(source.indexOf('releaseNotesAreaGalleryV' + '$' + '{versionId}') !== -1, 'module screenshot groups have stable test hooks')
  t.ok(source.indexOf('releaseNotesDetailsV' + '$' + '{versionId}') !== -1, 'each version has an accessible disclosure')
  t.ok(source.indexOf("if (release.tag === 'Current')") !== -1, 'the current release controls the default-open state')
  t.ok(source.indexOf('data-id="releaseNotesDetailsV' + '$' + '{versionId}" open') !== -1, 'the current release is expanded by default')
  t.ok(source.indexOf('Version highlights and screenshots') !== -1, 'the disclosure clearly describes its contents')

  for (var release of Object.keys(releaseMediaIds)) {
    for (var mediaId of releaseMediaIds[release]) {
      var references = source.split("'" + mediaId + "'").length - 1
      t.equal(references, 2, mediaId + ' is declared once and assigned to exactly one feature module')
    }
  }
  t.end()
})

test('Release Notes entry points are standalone links instead of IDE-tab actions', function (t) {
  var header = fs.readFileSync(headerPath, 'utf8')
  var landing = fs.readFileSync(landingPath, 'utf8')
  var links = fs.readFileSync(linkPath, 'utf8')
  t.ok(links.indexOf("RELEASE_NOTES_URL = 'release-notes.html'") !== -1, 'one same-origin standalone URL is shared by every entry point')
  t.ok(header.indexOf('href={RELEASE_NOTES_URL}') !== -1, 'header entries use the standalone URL')
  t.ok(landing.indexOf('href=$' + '{RELEASE_NOTES_URL}') !== -1, 'Home uses the standalone URL')
  t.ok(header.indexOf("target='_blank'") !== -1 && landing.indexOf('target="_blank"') !== -1, 'Release Notes opens separately from the active IDE tab')
  t.notOk(header.indexOf("plugin.appManager.activatePlugin('releaseNotes')") !== -1, 'the header no longer activates an IDE Release Notes tab')
  t.notOk(landing.indexOf("this.appManager.activatePlugin('releaseNotes')") !== -1, 'Home no longer activates an IDE Release Notes tab')
  t.end()
})

test('standalone Release Notes is a shipped, themed and secured document', function (t) {
  var standalone = fs.readFileSync(standalonePath, 'utf8')
  var project = JSON.parse(fs.readFileSync(projectPath, 'utf8'))
  var assets = project.targets.build.options.assets
  var webpack = fs.readFileSync(webpackPath, 'utf8')
  var main = fs.readFileSync(mainPath, 'utf8')
  var standaloneEntry = fs.readFileSync(standaloneEntryPath, 'utf8')
  var app = fs.readFileSync(appPath, 'utf8')
  t.ok(assets.includes('apps/remix-ide/src/release-notes.html'), 'the standalone document is copied into every build')
  t.ok(webpack.indexOf("'release-notes.html'") !== -1, 'its entry bundles receive content-derived cache tokens')
  t.ok(webpack.indexOf("fs.existsSync(path.join(outputPath, asset)) ? match : ''") !== -1, 'development-only entry scripts are removed when production does not emit them')
  t.deepEqual(project.targets.build.options.additionalEntryPoints.filter(entry => entry.entryName === 'release-notes'), [{
    entryName: 'release-notes',
    entryPath: 'apps/remix-ide/src/release-notes-entry.js'
  }], 'Release Notes has a dedicated webpack entry')
  t.ok(standalone.indexOf('id="release-notes-root"') !== -1, 'the standalone renderer has a dedicated root')
  t.ok(standalone.indexOf('http-equiv="Content-Security-Policy"') !== -1, 'the standalone page carries the primary CSP meta policy')
  t.ok(standalone.indexOf('html { display: none !important; }') !== -1, 'the standalone page starts hidden until its frame state is known')
  t.ok(standalone.indexOf('window.self === window.top') !== -1 && standalone.indexOf('window.stop()') !== -1, 'the static-host clickjacking guard fails closed')
  t.ok(standalone.indexOf("storedConfig['settings/theme']") !== -1, 'the standalone page follows the saved IDE theme')
  t.ok(standalone.indexOf('<script src="release-notes.js" type="module"></script>') !== -1, 'the standalone document loads only its dedicated entry')
  t.notOk(standalone.indexOf('<script src="main.js"') !== -1, 'the standalone document does not download the workbench')
  t.notOk(standalone.indexOf('<script src="vendor.js"') !== -1, 'the standalone document does not download the workbench vendor cache')
  t.ok(standaloneEntry.indexOf('new ReleaseNotes({ standalone: true }).render()') !== -1, 'the dedicated entry reuses the release renderer')
  t.ok(standaloneEntry.indexOf('if (isTopLevelWindow(window))') !== -1, 'the dedicated entry cannot initialize inside a frame')
  t.notOk(main.indexOf('isReleaseNotesPage(window.location.pathname)') !== -1, 'the workbench entry no longer contains standalone routing')
  t.notOk(app.indexOf('new ReleaseNotes()') !== -1, 'Release Notes is no longer registered as an IDE workbench tab')
  t.end()
})

test('standalone Release Notes provides an explicit route back to the IDE', function (t) {
  var source = fs.readFileSync(sourcePath, 'utf8')
  t.ok(source.indexOf('this.standalone = options.standalone === true') !== -1, 'standalone rendering is explicit')
  t.ok(source.indexOf('data-id="releaseNotesBackToIde"') !== -1, 'the page includes a stable Back to TRON IDE link')
  t.end()
})

test('v2.4.0 public screenshots retain disclosure and integrity without private provenance', function (t) {
  var manifestPath = path.join(assetDir, 'manifest.json')
  t.ok(fs.existsSync(manifestPath), 'capture manifest exists')
  if (!fs.existsSync(manifestPath)) return t.end()
  var manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  t.equal(manifest.release, '2.4.0', 'screenshots were captured for the merged v2.4.0 release')
  // Exact capture/build/recipe evidence is required separately by GitLab's
  // internal verifier. Public mirror tests must not depend on private records.
  t.doesNotThrow(function () {
    require('../../../scripts/release-notes-manifest.cjs').validatePublicManifest(manifest, '2.4.0')
  }, 'the public manifest contains only approved fields')
  t.match(manifest.dataPolicy, /deterministic demo fixtures/, 'demo results are not presented as live transactions or model evaluations')
  t.equal(manifest.images.length, 6, 'manifest records six scenes')
  for (var name of names) {
    var png = path.join(assetDir, name + '.png')
    var webp = path.join(assetDir, name + '.webp')
    t.ok(fs.existsSync(png) && fs.statSync(png).size > 1000, name + ' has a high-resolution PNG')
    t.ok(fs.existsSync(webp) && fs.statSync(webp).size > 1000, name + ' has a WebP page asset')
    var entry = manifest.images.find(image => image.id === name)
    t.ok(entry, name + ' has a manifest entry')
    if (entry && fs.existsSync(png)) t.equal(sha256(png), entry.pngSha256, name + ' PNG matches its capture manifest')
    if (entry && fs.existsSync(webp)) t.equal(sha256(webp), entry.webpSha256, name + ' WebP matches its capture manifest')
  }
  t.end()
})

test('v2.3.0 through v2.3.2 release notes contain accessible, integrity-checked screenshots', function (t) {
  var source = fs.readFileSync(sourcePath, 'utf8')
  t.ok(source.indexOf('const original = media.original || media.png') !== -1, 'the gallery supports source PNG and JPEG screenshots')
  t.ok(source.indexOf('Open high-resolution image') !== -1, 'the source-image link uses a format-neutral label')

  for (var release of Object.keys(historicalReleases)) {
    var expected = historicalReleases[release]
    var releaseDir = path.join(assetRoot, 'v' + release)
    var manifestPath = path.join(releaseDir, 'manifest.json')
    t.ok(source.indexOf("version: '" + release + "'") !== -1, 'v' + release + ' has a release entry')
    t.ok(fs.existsSync(manifestPath), 'v' + release + ' source manifest exists')
    if (!fs.existsSync(manifestPath)) continue

    var manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    t.equal(manifest.release, release, 'v' + release + ' manifest is pinned to the release')
    t.notOk(Object.prototype.hasOwnProperty.call(manifest, 'sourceDocument'), 'v' + release + ' does not expose an internal document reference')
    t.equal(manifest.images.length, 6, 'v' + release + ' records six representative screenshots')

    for (var name of expected.names) {
      var image = manifest.images.find(function (entry) { return entry.id === name })
      t.ok(image, 'v' + release + ' records ' + name)
      if (!image) continue
      var original = path.join(releaseDir, image.original)
      var webp = path.join(releaseDir, image.webp)
      t.ok(source.indexOf('v' + release + '/' + image.original) !== -1, name + ' original is referenced')
      t.ok(source.indexOf('v' + release + '/' + image.webp) !== -1, name + ' WebP is referenced')
      t.ok(fs.existsSync(original) && fs.statSync(original).size > 1000, name + ' has an original source image')
      t.ok(fs.existsSync(webp) && fs.statSync(webp).size > 1000, name + ' has a WebP page asset')
      if (fs.existsSync(original)) t.equal(sha256(original), image.originalSha256, name + ' original matches its source manifest')
      if (fs.existsSync(webp)) t.equal(sha256(webp), image.webpSha256, name + ' WebP matches its source manifest')
    }
  }
  t.end()
})

test('public release manifests omit internal document links and object identifiers', function (t) {
  for (var entry of fs.readdirSync(assetRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    var manifestPath = path.join(assetRoot, entry.name, 'manifest.json')
    if (!fs.existsSync(manifestPath)) continue
    var source = fs.readFileSync(manifestPath, 'utf8')
    var manifest = JSON.parse(source)
    t.notOk(Object.prototype.hasOwnProperty.call(manifest, 'sourceDocument'), entry.name + ' has no internal document metadata')
    t.notOk(/docs\.google\.com/i.test(source), entry.name + ' has no internal Google document link')
    t.notOk(/"inlineObjectId"\s*:/.test(source), entry.name + ' has no internal document object identifier')
  }
  t.end()
})

require('./release-manifest-privacy-test')
