'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const net = require('node:net')
const { spawnSync } = require('node:child_process')
const { test } = require('node:test')

const root = path.resolve(__dirname, '../../..')
const guard = path.join(root, 'scripts/nginx/test-sourcemap-deny.conf')
const nginx = process.env.QA206_NGINX || (fs.existsSync('/opt/homebrew/bin/nginx') ? '/opt/homebrew/bin/nginx' : 'nginx')

async function freePort () {
  const server = net.createServer()
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  await new Promise(resolve => server.close(resolve))
  return port
}

test('R4: real nginx denies map variants before exact/^~ locations without breaking other URLs or vhosts', async t => {
  const version = spawnSync(nginx, ['-v'], { encoding: 'utf8' })
  assert.equal(version.status, 0, 'Install nginx or set QA206_NGINX; missing runtime is not a pass')
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'qa206-nginx-')))
  const prefix = directory + '/'
  const config = path.join(directory, 'nginx.conf')
  const port = await freePort()
  let running = false
  t.after(() => {
    if (running) spawnSync(nginx, ['-p', prefix, '-c', config, '-s', 'quit'], { encoding: 'utf8' })
    // The prefix and PID belong only to this synthetic fixture, never system nginx.
    fs.rmSync(directory, { force: true, recursive: true })
  })
  const contents = `pid ${directory}/nginx.pid;
error_log ${directory}/error.log;
events {}
http {
 access_log off;
 server {
  listen 127.0.0.1:${port}; server_name protected.invalid;
  include ${guard};
  location = /exact.map { return 200 'synthetic'; }
  location ^~ /nested/ { return 200 'synthetic'; }
  location / { return 200 'synthetic'; }
 }
 server {
  listen 127.0.0.1:${port}; server_name unaffected.invalid;
  location / { return 200 'synthetic'; }
 }
}`
  fs.writeFileSync(config, contents)
  const checked = spawnSync(nginx, ['-p', prefix, '-c', config, '-t'], { encoding: 'utf8' })
  assert.equal(checked.status, 0, checked.stderr)
  const start = spawnSync(nginx, ['-p', prefix, '-c', config], { encoding: 'utf8' })
  assert.equal(start.status, 0, start.stderr)
  running = true
  const head = (url, host = 'protected.invalid') => {
    const response = spawnSync('curl', ['-q', '--silent', '--show-error', '--noproxy', '*', '--path-as-is', '--head', '--max-time', '5', '--output', '/dev/null', '--write-out', '%{http_code}', '-H', `Host: ${host}`, `http://127.0.0.1:${port}${url}`], { encoding: 'utf8' })
    assert.equal(response.status, 0, response.stderr)
    return response.stdout
  }
  for (const url of ['/main.js.map', '/277.js.map', '/exact.map', '/nested/child.js.map', '/nested/child.js.MAP', '/nested/child.js%2emap', '/nested/child.js.%6dap', '/nested/a.map.gz', '/nested/a.MAP.BR', '/nested/a.map/child', '/a.map?cache=1']) {
    assert.equal(head(url), '404', url)
    assert.equal(head(url, 'unaffected.invalid'), '200', 'Must be genuinely denied by the guard, not a missing file')
  }
  for (const url of ['/', '/index.html', '/main.js', '/main.js.br', '/nested/mapping.js', '/nested/a.map.txt', '/nested/a.mapx', '/nested/a.js?debug=a.map']) {
    assert.equal(head(url), '200', url)
  }
})
