/*
 * Copyright © 2026 TronIDE
 * Licensed under the Apache License, Version 2.0.
 */

'use strict'

var fs = require('fs')
var path = require('path')
var test = require('tape')

var root = path.resolve(__dirname, '../../..')
var policy = require(path.join(root, 'apps/remix-ide/csp-policy'))

function read (relativePath) {
  return fs.readFileSync(path.join(root, relativePath), 'utf8')
}

function metaCspContent (html) {
  var match = String(html).match(/http-equiv="Content-Security-Policy"\s+content="([^"]*)"/)
  return match ? match[1] : null
}

test('one application policy source generates both CSP meta variants', function (t) {
  var indexTemplate = read('apps/remix-ide/src/index.html')
  var releaseTemplate = read('apps/remix-ide/src/release-notes.html')
  var indexHtml = policy.injectMetaPolicies(indexTemplate)
  var releaseHtml = policy.injectMetaPolicies(releaseTemplate)

  t.ok(indexTemplate.includes(policy.WORKBENCH_META_PLACEHOLDER), 'workbench HTML declares the canonical placeholder')
  t.ok(releaseTemplate.includes(policy.RELEASE_NOTES_META_PLACEHOLDER), 'Release Notes HTML declares the canonical placeholder')
  t.equal(metaCspContent(indexHtml), policy.WORKBENCH_META_POLICY, 'workbench meta CSP is generated from the canonical policy')
  t.equal(metaCspContent(releaseHtml), policy.RELEASE_NOTES_META_POLICY, 'Release Notes meta CSP is generated from its canonical policy')
  t.notOk(/__TRONIDE_[A-Z_]+_CSP__/.test(indexHtml + releaseHtml), 'policy injection leaves no unresolved placeholder')
  t.end()
})

test('standalone Release Notes receives only the capabilities it uses', function (t) {
  var release = policy.RELEASE_NOTES_META_POLICY

  t.ok(release.includes("default-src 'self'"), 'Release Notes defaults to same-origin resources')
  t.ok(release.includes("script-src 'self' 'unsafe-inline'"), 'its bundled and early inline boot scripts remain available')
  t.ok(release.includes("connect-src 'self'"), 'network connections stay same-origin')
  t.ok(release.includes("frame-src 'none'"), 'the static page cannot host frames')
  t.ok(release.includes("worker-src 'none'"), 'the static page cannot start workers')
  t.notOk(release.includes("'unsafe-eval'"), 'Release Notes does not inherit workbench eval capability')
  t.notOk(/https:|wss:|localhost|127\.0\.0\.1/.test(release), 'Release Notes has no compiler, RPC, plugin or localhost allowlist')
  t.end()
})

test('header-only defenses stay separate from portable GitHub Pages policies', function (t) {
  var nginx = read('apps/remix-ide/nginx.conf')
  var webpack = read('apps/remix-ide/webpack.config.js')
  var build = read('build.sh')

  t.equal(policy.HEADER_ONLY_POLICY, "frame-ancestors 'self'", 'the server enhancement contains only the unsupported meta directive')
  t.notOk(policy.WORKBENCH_META_POLICY.includes('frame-ancestors'), 'workbench meta omits frame-ancestors')
  t.notOk(policy.RELEASE_NOTES_META_POLICY.includes('frame-ancestors'), 'Release Notes meta omits frame-ancestors')
  t.ok(nginx.includes('add_header Content-Security-Policy "' + policy.HEADER_ONLY_POLICY + '" always;'), 'optional Docker nginx adds the header-only directive')
  t.ok(webpack.includes("'Content-Security-Policy': HEADER_ONLY_POLICY"), 'development server adds the same header-only directive')
  t.notOk(/Strict-Transport-Security/.test(webpack), 'HTTP development server no longer advertises an ineffective HSTS policy')
  t.notOk(/_headers|Content-Security-Policy/.test(build), 'GitHub Pages build no longer emits an ignored response-header manifest')
  t.end()
})

module.exports = { metaCspContent }
