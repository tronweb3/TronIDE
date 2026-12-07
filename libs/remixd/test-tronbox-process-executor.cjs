'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { EventEmitter } = require('node:events')
require('ts-node/register/transpile-only')
const { createTronBoxProcessExecutor } = require('./src/services/tronboxProcessExecutor')

async function main () {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tronide-tronbox-root-'))
  const binary = path.join(os.tmpdir(), `tronide-tronbox-bin-${process.pid}`)
  fs.mkdirSync(path.join(root, 'contracts'))
  fs.writeFileSync(path.join(binary), '#!/bin/sh\nprintf "type=%s args=%s secret=%s\\n" "$1" "$*" "${SECRET_KEY:-}"\n')
  fs.chmodSync(binary, 0o755)
  try {
    const execute = createTronBoxProcessExecutor({ projectRoot: root, tronboxBinary: binary })
    const progress = []
    const result = await execute({ type: 'compile', projectPath: '.', network: null, args: [], approved: false }, { signal: new AbortController().signal, report: event => progress.push(event) })
    assert.equal(result.ok, true)
    assert.match(result.output, /type=compile/)
    assert.doesNotMatch(result.output, /secret=canary/)
    assert.equal(progress.some(event => event.phase === 'spawn'), true)
    await assert.rejects(() => execute({ type: 'compile', projectPath: '.', network: 'mainnet', args: [] }, { signal: new AbortController().signal }), /must not carry a network/i)
    await assert.rejects(() => execute({ type: 'compile', projectPath: '../outside', network: null, args: [], approved: false }, { signal: new AbortController().signal }), /unsafe|within|root/i)
    await assert.rejects(() => execute({ type: 'compile', projectPath: '.', network: null, args: ['--config'], approved: false }, { signal: new AbortController().signal }), /arguments/i)

    const signals = []
    const stubbornChild = {
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
      exitCode: null,
      once (event, listener) {
        if (event === 'close') this.onClose = listener
        else if (event === 'error') this.onError = listener
        return this
      },
      kill (signal) {
        signals.push(signal)
        if (signal === 'SIGKILL') {
          this.exitCode = 137
          setImmediate(() => this.onClose?.())
        }
        return true
      }
    }
    const stubbornExecute = createTronBoxProcessExecutor({
      projectRoot: root,
      tronboxBinary: binary,
      timeoutMs: 1000,
      spawnImpl: () => stubbornChild
    })
    await assert.rejects(() => stubbornExecute({ type: 'compile', projectPath: '.', network: null, args: [] }, { signal: new AbortController().signal }), /timed out/i)
    await new Promise(resolve => setTimeout(resolve, 2200))
    assert.deepEqual(signals, ['SIGTERM', 'SIGKILL'])
  } finally {
    try { fs.unlinkSync(binary) } catch (error) {}
    fs.rmSync(root, { recursive: true, force: true })
  }
}

main().then(() => console.log('TronBox process executor: pass')).catch(error => { console.error(error); process.exitCode = 1 })
