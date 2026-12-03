/*
 * Static regression checks for the non-root, health-checked v2.4.0 images.
 */

'use strict'

var fs = require('fs')
var path = require('path')
var test = require('tape')

var root = path.join(__dirname, '..', '..', '..')

function readRoot (relativePath) {
  return fs.readFileSync(path.join(root, relativePath), 'utf8')
}

test('all maintained Docker images run as nginx and expose a healthcheck', function (t) {
  ;['Dockerfile', 'Dockerfile.dev', 'apps/remix-ide/Dockerfile', 'apps/remix-ide/Dockerfile.dev'].forEach(function (relativePath) {
    var source = readRoot(relativePath)
    t.ok(/\bUSER\s+nginx\b/.test(source), relativePath + ' declares the non-root nginx runtime user')
    t.ok(/\bEXPOSE\s+8080\b/.test(source), relativePath + ' exposes the unprivileged HTTP port')
    t.ok(/HEALTHCHECK[\s\S]*127\.0\.0\.1:8080\//.test(source), relativePath + ' has an HTTP healthcheck')
  })
  t.end()
})

test('the shared nginx config is safe for an unprivileged worker', function (t) {
  var nginxConfig = readRoot('apps/remix-ide/nginx.conf')
  t.ok(/pid\s+\/tmp\/nginx\.pid/.test(nginxConfig), 'nginx pid file is writable by the runtime user')
  t.ok(/error_log\s+\/dev\/stderr/.test(nginxConfig), 'error logs remain visible through the container runtime')
  t.ok(/access_log\s+\/dev\/stdout/.test(nginxConfig), 'access logs remain visible through the container runtime')
  t.ok(/listen\s+8080\s+default_server/.test(nginxConfig), 'HTTP listens on the unprivileged port')
  t.notOk(/listen\s+80\s+default_server/.test(nginxConfig), 'HTTP no longer requires a privileged port')
  t.end()
})

test('compose keeps the host port stable and monitors the container', function (t) {
  ;['docker-compose.yaml', 'apps/remix-ide/docker-compose.yaml'].forEach(function (relativePath) {
    var source = readRoot(relativePath)
    t.ok(/8080:8080/.test(source), relativePath + ' maps the existing host port to nginx 8080')
    t.ok(/healthcheck:[\s\S]*127\.0\.0\.1:8080\//.test(source), relativePath + ' declares a service healthcheck')
  })
  t.end()
})
