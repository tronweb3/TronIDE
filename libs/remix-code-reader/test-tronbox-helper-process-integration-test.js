import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import { copyFile, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import WebSocket from 'ws'
import { TronBoxHelperChannel } from './src/services/tronbox-helper-channel.js'

const require = createRequire(import.meta.url)
require('ts-node/register/transpile-only')
const { TronBoxHelperServer } = require('../remixd/src/services/tronboxHelperServer')
const { createTronBoxProcessExecutor } = require('../remixd/src/services/tronboxProcessExecutor')

const findTronBox = () => {
  const candidate = process.env.TRONBOX_BIN || spawnSync('which', ['tronbox'], { encoding: 'utf8' }).stdout?.trim()
  return candidate && candidate.startsWith('/') ? candidate : null
}

class OriginWebSocket extends WebSocket {
  constructor (url) {
    super(url, { origin: 'http://127.0.0.1:18081' })
  }
}

test('loopback helper runs a fixed TronBox compile through the authenticated channel', async (t) => {
  const binary = findTronBox()
  if (!binary) {
    t.skip('TronBox is not installed in this workspace.')
    return
  }

  const projectRoot = await mkdtemp(join(tmpdir(), 'tronide-helper-integration-'))
  const server = new TronBoxHelperServer({
    port: 36000 + (process.pid % 1000),
    origin: 'http://127.0.0.1:18081',
    execute: createTronBoxProcessExecutor({ projectRoot, tronboxBinary: binary }),
    token: '0123456789abcdef0123456789abcdef'
  })
  let channel
  try {
    await mkdir(join(projectRoot, 'contracts'), { recursive: true })
    await mkdir(join(projectRoot, '.tronbox', 'solc'), { recursive: true })
    await copyFile(join(dirname(fileURLToPath(import.meta.url)), '../../apps/remix-ide/src/assets/js/soljson.js'), join(projectRoot, '.tronbox', 'solc', 'soljson_v0.8.20.js'))
    await writeFile(join(projectRoot, 'contracts', 'Storage.sol'), `// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\ncontract Storage { uint256 private value; function store(uint256 nextValue) external { value = nextValue; } function retrieve() external view returns (uint256) { return value; } }\n`)
    await writeFile(join(projectRoot, 'tronbox-config.js'), `module.exports = { networks: { development: { privateKey: '0000000000000000000000000000000000000000000000000000000000000001', fullHost: 'http://127.0.0.1:9090', network_id: '9' } }, compilers: { solc: { version: '0.8.20' } } };\n`)

    const started = await server.start()
    channel = new TronBoxHelperChannel({
      url: started.url,
      token: started.token,
      generation: 9,
      WebSocketImpl: OriginWebSocket
    })
    const progress = []
    await channel.connect()
    const result = await channel.execute({
      schemaVersion: 1,
      type: 'compile',
      projectPath: '.',
      network: null,
      args: ['--compile-all'],
      approved: false
    }, { signal: new AbortController().signal, report: (event) => progress.push(event) })

    assert.equal(result.ok, true, result.errors || result.output)
    assert.equal(progress.some((event) => event.phase === 'spawn'), true)
    const artifact = JSON.parse(await readFile(join(projectRoot, 'build', 'contracts', 'Storage.json'), 'utf8'))
    assert.equal(Array.isArray(artifact.abi), true)
    assert.equal(typeof artifact.bytecode, 'string')
  } finally {
    try { channel?.close() } catch (_) {}
    await server.close()
    await rm(projectRoot, { recursive: true, force: true })
  }
})
