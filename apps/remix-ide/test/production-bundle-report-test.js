/*
 * Copyright © 2026 TronIDE
 * Licensed under the Apache License, Version 2.0.
 */

'use strict'

var fs = require('fs')
var os = require('os')
var path = require('path')
var test = require('tape')
var zlib = require('zlib')
var reporter = require('../../../scripts/report-production-bundles.cjs')

test('production bundle report measures page payloads and ranks real module groups', function (t) {
  var artifactRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tronide-bundle-report-'))
  var main = Buffer.from('console.log("main entry")')
  var runtime = Buffer.from('console.log("runtime")')
  fs.writeFileSync(path.join(artifactRoot, 'index.html'), '<script src="runtime.js?v=1"></script><script src="main.js?v=2"></script>')
  fs.writeFileSync(path.join(artifactRoot, 'release-notes.html'), '<script src="runtime.js?v=1"></script>')
  fs.writeFileSync(path.join(artifactRoot, 'main.js'), main)
  fs.writeFileSync(path.join(artifactRoot, 'main.js.br'), zlib.brotliCompressSync(main))
  fs.writeFileSync(path.join(artifactRoot, 'runtime.js'), runtime)
  fs.writeFileSync(path.join(artifactRoot, 'runtime.js.br'), zlib.brotliCompressSync(runtime))

  try {
    var report = reporter.createReport(artifactRoot, {
      hash: 'fixture',
      entrypoints: { main: { chunks: [1], assets: ['runtime.js', 'main.js'] } },
      chunks: [{
        id: 1,
        modules: [
          { name: './node_modules/.pnpm/web3@1/node_modules/web3/index.js', size: 200, chunks: [1] },
          { name: './libs/remix-code-reader/src/index.js', size: 100, chunks: [1] }
        ]
      }]
    })
    t.deepEqual(report.pages['index.html'].assets.map(function (asset) { return asset.name }), ['runtime.js', 'main.js'], 'query tokens are stripped when page assets are measured')
    t.equal(report.pages['index.html'].total.rawBytes, runtime.length + main.length, 'the complete initial page payload is summed')
    t.equal(report.entrypoints.main.topModuleGroups[0].group, 'web3', 'pnpm package paths collapse to the real package name')
    t.equal(report.entrypoints.main.topModuleGroups[1].group, 'libs/remix-code-reader', 'workspace libraries remain independently visible')
  } finally {
    fs.rmSync(artifactRoot, { recursive: true, force: true })
  }
  t.end()
})
