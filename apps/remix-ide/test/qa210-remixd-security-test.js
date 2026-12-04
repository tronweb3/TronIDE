/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const Module = require('node:module')
const { once, EventEmitter } = require('node:events')
const os = require('node:os')
const ts = require('typescript')
const root = path.resolve(__dirname, '../../..')
const daemonRequire = Module.createRequire(path.join(root, 'libs/remixd/package.json'))

function load (relative, stubs = {}, globals = {}, exposeStartup = false) {
  const filename = path.join(root, relative)
  let source = fs.readFileSync(filename, 'utf8')
  if (exposeStartup) {
    assert.equal(source.split('(async () => {').length, 2)
    source = source.replace('(async () => {', 'module.exports.startup = (async () => {')
  }
  const actualRequire = Module.createRequire(filename)
  const requireLocal = name => {
    if (Object.hasOwn(stubs, name)) return stubs[name]
    const target = path.resolve(path.dirname(filename), name + '.ts')
    if (name.startsWith('.') && fs.existsSync(target)) return load(path.relative(root, target), stubs, globals)
    return actualRequire(name)
  }
  const output = { exports: {} }
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, esModuleInterop: false } }).outputText, {
    module: output,
    exports: output.exports,
    require: requireLocal,
    __dirname: path.dirname(filename),
    URL,
    Buffer,
    console,
    process,
    setTimeout,
    clearTimeout,
    ...globals
  }, { filename })
  return output.exports
}

test('QA210 daemon requires an explicit HTTP(S) origin before constructing transport state', () => {
  const Server = load('libs/remixd/src/websocket.ts').default
  for (const remixIdeUrl of [undefined, '', 'not-a-url', 'file:///tmp/qa', 'ws://localhost:8080', 'https://user:pass@qa.invalid', 'https://qa.invalid\n', 'null']) {
    assert.throws(() => new Server(0, { remixIdeUrl }, () => null), /explicit|HTTP|origin|URL/i, String(remixIdeUrl))
  }
  assert.throws(() => new Server(0, undefined, () => null), /explicit|origin/i)
})

test('QA210 token and WebSocket share a fixed explicit origin, preserving ports and rejecting public gateway defaults', async t => {
  const Server = load('libs/remixd/src/websocket.ts').default
  const origin = 'http://localhost:18080'
  const opt = { remixIdeUrl: origin + '/editor/?mode=qa' }
  const Client = daemonRequire('@remixproject/plugin').PluginClient
  const server = new Server(0, opt, () => { const client = new Client(); client.methods = []; return client })
  server.start()
  await once(server.server, 'listening')
  t.after(async () => {
    for (const socket of server.wsServer.clients) socket.terminate()
    await new Promise(resolve => server.wsServer.close(resolve))
    server.server.closeAllConnections()
    await new Promise(resolve => server.server.close(resolve))
  })
  const endpoint = 'http://127.0.0.1:' + server.server.address().port
  const tokenResponse = await fetch(endpoint + '/remixd-token', { headers: { Origin: origin } })
  assert.equal(tokenResponse.status, 200)
  assert.equal(tokenResponse.headers.get('access-control-allow-origin'), origin)
  assert.equal(tokenResponse.headers.get('cache-control'), 'no-store')
  const { token } = await tokenResponse.json()
  assert.match(token, /^[0-9a-f]{32}$/)
  opt.remixIdeUrl = 'https://foreign.invalid'
  for (const rejected of ['', 'https://foreign.invalid', 'https://ipfs.remixproject.org', 'https://ipfsgw.komputing.org', 'http://localhost:18081']) {
    const response = await fetch(endpoint + '/remixd-token', { headers: { Origin: rejected } })
    assert.equal(response.status, 403)
    assert.equal(response.headers.get('access-control-allow-origin'), null)
    assert.equal(await response.text(), '')
  }
  const WebSocket = daemonRequire('ws')
  const connect = (allowedOrigin, value) => new WebSocket(endpoint.replace('http:', 'ws:') + '/?remixdToken=' + value, { origin: allowedOrigin })
  const socket = connect(origin, token)
  await once(socket, 'open'); socket.close(); await once(socket, 'close')
  for (const [requestOrigin, value] of [[origin, '0'.repeat(32)], ['https://foreign.invalid', token]]) {
    const denied = connect(requestOrigin, value)
    const error = await new Promise(resolve => denied.once('error', resolve))
    assert.match(error.message, /Unexpected server response: 401/)
    denied.terminate()
  }
})

async function startup (args) {
  const state = { listeners: [], network: 0, files: 0, output: [] }
  const processState = { argv: ['node', 'remixd', '-s', '/synthetic', ...args], exitCode: 0, on: () => {} }
  const program = new (daemonRequire('commander').Command)()
  const services = Object.fromEntries(['GitClient', 'HardhatClient', 'SlitherClient', 'Sharedfolder'].map(name => [name, class {}]))
  const result = load('libs/remixd/src/bin/remixd.ts', {
    '../websocket': { default: class { constructor (port, opt) { this.port = port; this.opt = opt } start () { state.listeners.push({ port: this.port, origin: this.opt.remixIdeUrl }) } close () {} } },
    '../serviceList': services,
    // Startup ordering only; shared-folder traversal has separate real tests.
    '../utils': { ...load('libs/remixd/src/utils.ts'), absolutePath: () => '/synthetic' },
    commander: program,
    axios: { default: { get: async () => { state.network++; throw new Error('synthetic offline network') } } },
    'fs-extra': { existsSync: () => { state.files++; return false } }
  }, { process: processState, console: { log: (...args) => state.output.push(args.join(' ')), error: (...args) => state.output.push(args.join(' ')) } }, true)
  await result.startup
  return { ...state, exitCode: processState.exitCode }
}

test('QA210 missing or malformed CLI -u fails before listener, network and shared-folder probes', async () => {
  for (const args of [[], ['-u', 'file:///tmp/qa'], ['-u', 'https://user@qa.invalid']]) {
    const result = await startup(args)
    assert.equal(result.exitCode, 1)
    assert.equal(result.listeners.length, 0)
    assert.equal(result.network, 0)
    assert.equal(result.files, 0)
    assert.match(result.output.join('\n'), /-u|--remix-ide/)
  }
})

test('QA210 explicitly authorized CLI starts offline without advisory registry or origin lookups', async () => {
  const result = await startup(['-u', 'https://qa.invalid/editor/'])
  assert.equal(result.exitCode, 0)
  assert.equal(result.network, 0)
  assert.deepEqual(result.listeners, [{ port: 65520, origin: 'https://qa.invalid' }, { port: 65523, origin: 'https://qa.invalid' }])
  assert.equal(result.files, 1, 'the optional Hardhat configuration probe remains local')
})

// Slither's default exit code is nonzero when it successfully finds issues.
// The IDE displays those issues; it is not a CI failure-threshold consumer.
test('QA210 Slither requests report mode and still rejects real process/report failures', async () => {
  const { SlitherClient } = load('libs/remixd/src/services/slitherClient.ts')
  const shared = fs.mkdtempSync(path.join(os.tmpdir(), 'qa210-slither-report-'))
  fs.writeFileSync(path.join(shared, 'Finding.sol'), 'pragma solidity 0.8.20; contract Finding {}')
  for (const mode of ['findings', 'exit-error', 'report-error', 'bad-json']) {
    const commands = {
      execFileSync: () => { throw new Error('no compiler selection requested by this fixture') },
      spawn: (command, args) => {
        assert.equal(command, 'slither')
        assert.ok(args.includes('--fail-none'), 'successful findings must not be treated as a process failure')
        const report = args[args.indexOf('--json') + 1]
        fs.writeFileSync(report, mode === 'bad-json' ? '{' : JSON.stringify({ success: mode !== 'report-error', results: { detectors: [{ check: 'tx-origin', impact: 'Medium', confidence: 'High', description: 'Synthetic finding', elements: [] }] } }))
        const child = new EventEmitter()
        child.kill = () => {}
        process.nextTick(() => child.emit('close', mode === 'exit-error' ? 2 : 0))
        return child
      }
    }
    const client = new SlitherClient(false, commands)
    client.sharedFolder(shared)
    if (mode === 'findings') {
      const result = await client.analyse('Finding.sol', {})
      assert.equal(result.status, true)
      assert.equal(result.count, 1)
      assert.equal(result.data[0].title, 'tx-origin')
      assert.equal(result.data[0].severity, 'Medium')
    } else await assert.rejects(client.analyse('Finding.sol', {}), mode === 'exit-error' ? /exited with code 2/ : mode === 'report-error' ? /Error in running/ : /JSON|property name|Unexpected/)
  }
})
