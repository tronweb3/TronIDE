/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
// Source-level CLI lifecycle test: only network listeners are stubbed. Actual
// CLI signal handlers, queue, filesystem, metadata preservation and CAS run.
const fs = require('node:fs'); const path = require('node:path'); const Module = require('node:module')
const [root, mode] = process.argv.slice(2)
if (fs.readFileSync(path.join(root, 'OWNED-QA274'), 'utf8') !== 'QA274 isolated drain fixture') throw new Error('Not an owned fixture')
require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'CommonJS', esModuleInterop: false } })
let folderClient
const load = Module._load
Module._load = function (name, parent, ...rest) {
  if (name === '../websocket' && parent.filename.endsWith('/libs/remixd/src/bin/remixd.ts')) {
    return {
      default: class {
        constructor (port, _options, factory) { this.port = port; this.factory = factory }
        start (callback) {
          if (this.port !== 65520) return
          folderClient = this.factory(); folderClient.emit = () => {}; const mkdir = folderClient.createDir.bind(folderClient)
          folderClient.createDir = async args => {
            fs.writeFileSync(path.join(root, 'checkpoint.json'), JSON.stringify({ pid: process.pid }))
            await new Promise((resolve, reject) => {
              const start = Date.now()
              const tick = () => {
                if (fs.existsSync(path.join(root, 'release'))) return resolve()
                if (Date.now() - start > 10000) return reject(new Error('Owned queue hold timed out'))
                setTimeout(tick, 10)
              }
              tick()
            })
            return mkdir(args)
          }
          callback(null, folderClient)
        }

        close () {}
      }
    }
  }
  return load.call(this, name, parent, ...rest)
}
process.argv = [process.execPath, path.resolve('libs/remixd/src/bin/remixd.ts'), '-s', root, '-u', 'https://qa274.invalid']
require('../libs/remixd/src/bin/remixd.ts')
setImmediate(() => {
  const first = folderClient.set({ path: 'new/README.md', content: 'first complete' })
  const final = mode === 'cas' ? folderClient.setIfUnchanged({ path: 'new/README.md', expectedContent: 'first complete', content: 'CAS complete', mutationToken: folderClient.getMutationContext() }) : first
  Promise.all([first, final]).catch(error => { console.error(error.message); process.exitCode = 1 })
})
