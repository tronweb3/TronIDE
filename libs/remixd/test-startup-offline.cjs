/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
// Run after `nx build remixd`. Uses only owned temp files and loopback faults;
// no wallet, npm auth or user directory is shared with the service.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const http = require('node:http')
const net = require('node:net')
const { spawn } = require('node:child_process')
const root = path.resolve(__dirname, '../..')
const entry = process.env.REMIXD_STARTUP_ENTRY || path.join(root, 'build/libs/remixd/src/bin/remixd.js')
const runtimeEnvironment = process.env.REMIXD_STARTUP_ENTRY ? {} : { NODE_PATH: path.join(root, 'libs/remixd/node_modules') }
const listening = () => new Promise(resolve => {
  const socket = net.connect(65520, '127.0.0.1')
  socket.on('connect', () => { socket.destroy(); resolve(true) })
  socket.on('error', () => resolve(false))
})
for (const mode of ['missing registry package', 'unresponsive registry']) {
  test('local remixd starts with ' + mode, { timeout: 12000 }, async () => {
    assert.equal(await listening(), false, 'refuse to interfere with an existing service')
    const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'tronide-remixd-startup-'))
    const server = http.createServer((request, response) => {
      if (mode === 'missing registry package') { response.writeHead(404); response.end('{}') }
    })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    const registry = 'http://127.0.0.1:' + server.address().port
    const config = path.join(fixture, '.npmrc')
    fs.writeFileSync(config, 'registry=' + registry + '\n@remix-project:registry=' + registry + '\n')
    // Deny every outbound connection in this child, not just npm's configured
    // registry. HTTP token issuance and incoming WebSockets remain real.
    const preload = path.join(fixture, 'offline.cjs')
    fs.writeFileSync(preload, 'require(\'node:net\').Socket.prototype.connect = function () { throw new Error(\'QA210 unexpected outbound connection\') }; global.fetch = async function () { throw new Error(\'QA210 unexpected outbound fetch\') }')
    const child = spawn(process.execPath, ['--require', preload, entry, '-s', fixture, '-u', 'https://qa.invalid/editor/'], {
      cwd: fixture, env: { PATH: process.env.PATH, HOME: fixture, ...runtimeEnvironment, npm_config_userconfig: config, NPM_CONFIG_USERCONFIG: config, npm_config_registry: registry }
    })
    let output = ''
    child.stdout.on('data', bytes => { output += bytes })
    child.stderr.on('data', bytes => { output += bytes })
    const closed = new Promise(resolve => child.on('exit', resolve))
    try {
      const deadline = Date.now() + 4000
      while (child.exitCode === null && Date.now() < deadline && !await listening()) await new Promise(resolve => setTimeout(resolve, 80))
      assert.equal(await listening(), true, 'optional version lookup must not block local startup: ' + output.slice(0, 700))
      const token = await fetch('http://127.0.0.1:65520/remixd-token', { headers: { Origin: 'https://qa.invalid' } })
      assert.equal(token.status, 200, 'explicit origin receives a real offline daemon session')
      assert.match((await token.json()).token, /^[a-f0-9]{32}$/)
      assert.equal(output.includes('unexpected outbound'), false)
    } finally {
      child.kill('SIGTERM'); await closed
      server.closeAllConnections(); await new Promise(resolve => server.close(resolve))
    }
  })
}

for (const args of [[], ['-u', 'file:///tmp/qa'], ['-u', 'https://user:pass@qa.invalid']]) {
  test('QA210 CLI rejects missing or invalid origin: ' + (args[1] || 'missing'), { timeout: 6000 }, async () => {
    assert.equal(await listening(), false, 'refuse to interfere with an existing service')
    const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'tronide-remixd-origin-'))
    const child = spawn(process.execPath, [entry, '-s', fixture, ...args], { cwd: fixture, env: { PATH: process.env.PATH, HOME: fixture, ...runtimeEnvironment } })
    let output = ''
    child.stdout.on('data', bytes => { output += bytes })
    child.stderr.on('data', bytes => { output += bytes })
    const closed = new Promise(resolve => child.on('exit', resolve))
    try {
      assert.equal(await closed, 1)
      assert.match(output, /-u <allowed/)
      assert.equal(output.includes('is listening on'), false)
      assert.equal(await listening(), false)
    } finally {
      if (child.exitCode === null) { child.kill('SIGTERM'); await closed }
    }
  })
}
