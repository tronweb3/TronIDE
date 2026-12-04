/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test'); const assert = require('node:assert/strict'); const fs = require('node:fs'); const path = require('node:path'); const os = require('node:os'); const { fork } = require('node:child_process')
for (const signal of ['SIGTERM', 'SIGHUP']) {
  test(`QA251 #67 owned browser fixture executes real CLI lifecycle and authentication: ${signal}`, { skip: process.platform === 'win32', timeout: 15000 }, async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'qa251-owned-cli-')))
    fs.writeFileSync(path.join(root, 'OWNED-QA210.txt'), 'Isolated QA210 reconnect fixture\n'); fs.writeFileSync(path.join(root, 'README.md'), 'original source')
    const env = { ...process.env }; delete env.TRONIDE_QA210_HELPER_PACKAGE; delete env.TRONIDE_QA210_HELPER_SHA
    const child = fork(path.resolve(__dirname, '../../../scripts/qa-remixd-owned-fixture.cjs'), [root, 'https://qa251.invalid', '0'], { env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] })
    let stdout = ''; let stderr = ''; let closed = false; const reported = new Set()
    child.stdout.on('data', bytes => { stdout += bytes })
    child.stderr.on('data', bytes => {
      stderr += bytes
      for (const match of stderr.matchAll(/^\[QA_MUTATION_APPLIED\] [^\r\n]+(?=\r?\n)/gm)) if (!reported.has(match[0])) { reported.add(match[0]); process.stderr.write(match[0] + '\n') }
    })
    const done = new Promise(resolve => child.once('close', (code, signal) => { closed = true; resolve({ code, signal }) }))
    let timer
    try {
      const ready = await new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Owned real CLI startup did not finish')), 10000)
        child.once('message', message => { clearTimeout(timer); message.port ? resolve(message) : reject(new Error('Owned CLI refused startup')) })
        child.once('error', reject)
      })
      assert.equal(ready.realCli, true); assert.ok(ready.port > 0); assert.equal(ready.cliEntry, path.resolve(__dirname, '../../../libs/remixd/src/bin/remixd.ts'))
      const response = await fetch(`http://127.0.0.1:${ready.port}/remixd-token`, { headers: { Origin: 'https://qa251.invalid' } })
      assert.equal(response.status, 200); assert.equal(response.headers.get('cache-control'), 'no-store'); assert.match((await response.json()).token, /^[a-f0-9]{32}$/)
      child.kill(signal); const result = await done
      assert.deepEqual(result, { code: 0, signal: null }, stderr)
      assert.match(stdout, /Stopping: draining accepted file saves/, 'the real CLI handler, not a duplicated process.exit handler, must run')
      assert.equal(fs.readFileSync(path.join(root, 'README.md'), 'utf8'), 'original source')
    } finally {
      clearTimeout(timer)
      if (!closed) { child.kill('SIGKILL'); await done }
    }
  })
}
