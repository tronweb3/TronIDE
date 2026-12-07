/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const [folder, origin, port] = process.argv.slice(2)
if (fs.readFileSync(path.join(folder, 'OWNED-QA210.txt'), 'utf8') !== 'Isolated QA210 reconnect fixture\n') throw new Error('Not an owned fixture')
const packaged = process.env.TRONIDE_QA210_HELPER_PACKAGE
let Server; let cliEntry; let sha = null
if (packaged) {
  const manifest = require(path.join(packaged, 'package.json'))
  if (manifest.name !== '@tronide/remixd' || manifest.tronideBuild !== process.env.TRONIDE_QA210_HELPER_SHA) throw new Error('Helper package identity mismatch')
  Server = require(path.join(packaged, 'src/websocket.js')).default
  cliEntry = path.join(packaged, 'src/bin/remixd.js')
  sha = manifest.tronideBuild
} else {
  require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'CommonJS', esModuleInterop: false } })
  Server = require('../libs/remixd/src/websocket.ts').default
  cliEntry = path.resolve(__dirname, '../libs/remixd/src/bin/remixd.ts')
}
// Run the REAL CLI, including its queue drain and signal handlers. Only remap
// listeners to owned loopback ports: the folder reuses its test port; optional
// services receive OS-assigned ephemeral ports. No file or shutdown replacement.
class OwnedPorts extends Server {
  constructor (standardPort, options, factory) {
    super(standardPort === 65520 ? Number(port) : 0, options, factory)
    this.folderService = standardPort === 65520
  }

  start (callback) {
    super.start((ws, client, error) => {
      if (error && this.folderService) process.send?.({ error: error.code })
      callback?.(ws, client, error)
    })
    if (this.folderService) this.server.once('listening', () => process.send?.({ port: this.server.address().port, realCli: true, cliEntry, sha }))
  }
}
const load = Module._load
Module._load = function (name, parent, ...rest) {
  if (name === '../websocket' && parent?.filename === cliEntry) return { __esModule: true, default: OwnedPorts }
  return load.call(this, name, parent, ...rest)
}
process.argv = [process.execPath, cliEntry, '-s', folder, '-u', origin]
try { require(cliEntry) } finally { Module._load = load }
// Parent loss is a request to the same real graceful-stop path, never a fake
// process.exit(0) which could abandon an accepted queued save.
process.on('disconnect', () => process.kill(process.pid, 'SIGTERM'))
