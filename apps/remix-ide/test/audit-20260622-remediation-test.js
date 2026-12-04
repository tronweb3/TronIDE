/*
 * Static regression tests for the 2026-06-22 security-header remediation.
 *
 * GitHub Pages cannot emit custom response headers. The application therefore
 * owns its portable source restrictions in csp-policy.js and injects them into
 * the two HTML entry documents at build time. Servers may add only the
 * response-header-only frame-ancestors directive as defense in depth.
 */

'use strict'

var fs = require('fs')
var path = require('path')
var test = require('tape')

var root = path.join(__dirname, '..', '..', '..')
var policy = require(path.join(root, 'apps/remix-ide/csp-policy'))

function readRoot (relativePath) {
  return fs.readFileSync(path.join(root, relativePath), 'utf8')
}

function readIdeSource (relativePath) {
  return fs.readFileSync(path.join(__dirname, '..', 'src', relativePath), 'utf8')
}

function metaCspContent (html) {
  var match = String(html).match(/http-equiv="Content-Security-Policy"\s+content="([^"]*)"/)
  return match ? match[1] : null
}

test('canonical CSP policies are injected into the two maintained entry documents', function (t) {
  var indexTemplate = readIdeSource('index.html')
  var releaseTemplate = readIdeSource('release-notes.html')
  var indexPolicy = metaCspContent(policy.injectMetaPolicies(indexTemplate))
  var releasePolicy = metaCspContent(policy.injectMetaPolicies(releaseTemplate))

  t.equal(indexPolicy, policy.WORKBENCH_META_POLICY, 'workbench receives the canonical compatibility policy')
  t.equal(releasePolicy, policy.RELEASE_NOTES_META_POLICY, 'Release Notes receives its reduced policy')
  t.ok(indexTemplate.includes(policy.WORKBENCH_META_PLACEHOLDER), 'workbench template uses the canonical placeholder')
  t.ok(releaseTemplate.includes(policy.RELEASE_NOTES_META_PLACEHOLDER), 'Release Notes template uses the canonical placeholder')
  t.notOk(fs.existsSync(path.join(root, 'apps/remix-ide/src/webpack.index.html')), 'the unused duplicate HTML entrypoint is absent')

  ;['https://kit.fontawesome.com', 'https://www.googletagmanager.com', 'https://www.google-analytics.com'].forEach(function (host) {
    t.ok(indexPolicy.indexOf(host) !== -1, 'workbench script-src allows ' + host)
    t.equal(releasePolicy.indexOf(host), -1, 'Release Notes does not inherit ' + host)
  })

  t.end()
})

test('frame-ancestors stays response-header-only', function (t) {
  var nginxConfig = readRoot('apps/remix-ide/nginx.conf')
  var webpackConfig = readRoot('apps/remix-ide/webpack.config.js')
  var buildSh = readRoot('build.sh')

  t.equal(policy.HEADER_ONLY_POLICY, "frame-ancestors 'self'", 'the optional server policy contains only ancestor control')
  t.equal(policy.WORKBENCH_META_POLICY.indexOf('frame-ancestors'), -1, 'workbench meta policy omits the unsupported directive')
  t.equal(policy.RELEASE_NOTES_META_POLICY.indexOf('frame-ancestors'), -1, 'Release Notes meta policy omits the unsupported directive')
  t.ok(nginxConfig.indexOf('add_header Content-Security-Policy "' + policy.HEADER_ONLY_POLICY + '" always;') !== -1, 'Docker nginx adds the header-only policy')
  t.ok(webpackConfig.indexOf("'Content-Security-Policy': HEADER_ONLY_POLICY") !== -1, 'the development server adds the header-only policy')
  t.notOk(/_headers|Content-Security-Policy/.test(buildSh), 'the GitHub Pages build does not emit an ignored header manifest')
  t.end()
})

test('server-specific clickjacking, sniffing and transport headers match their protocols', function (t) {
  var nginxConfig = readRoot('apps/remix-ide/nginx.conf')
  var webpackConfig = readRoot('apps/remix-ide/webpack.config.js')

  t.ok(/add_header X-Frame-Options "SAMEORIGIN" always/.test(nginxConfig), 'nginx sends X-Frame-Options: SAMEORIGIN')
  t.ok(/add_header X-Content-Type-Options "nosniff" always/.test(nginxConfig), 'nginx sends X-Content-Type-Options: nosniff')
  t.ok(/add_header Strict-Transport-Security "max-age=31536000" always/.test(nginxConfig), 'the production nginx image sends HSTS')
  t.ok(/'X-Frame-Options':\s*'SAMEORIGIN'/.test(webpackConfig), 'development server sends X-Frame-Options: SAMEORIGIN')
  t.ok(/'X-Content-Type-Options':\s*'nosniff'/.test(webpackConfig), 'development server sends X-Content-Type-Options: nosniff')
  t.notOk(/Strict-Transport-Security/.test(webpackConfig), 'plain HTTP development does not advertise HSTS')
  t.end()
})

test('both Dockerfiles install the hardened nginx.conf', function (t) {
  var appDockerfile = readRoot('apps/remix-ide/Dockerfile')
  t.ok(/COPY\s+\.\/nginx\.conf\s+\/etc\/nginx\/nginx\.conf/.test(appDockerfile), 'apps/remix-ide/Dockerfile copies ./nginx.conf into the image')

  var rootDockerfile = readRoot('Dockerfile')
  t.ok(/COPY\s+\.\/apps\/remix-ide\/nginx\.conf\s+\/etc\/nginx\/nginx\.conf/.test(rootDockerfile), 'root Dockerfile copies ./apps/remix-ide/nginx.conf into the image')
  t.end()
})
