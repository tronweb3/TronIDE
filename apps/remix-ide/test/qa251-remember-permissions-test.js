'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
// Reuse the real-class harness, not its quota-specific assertions. A mutation
// is supplied as source text so the production file is never overwritten.
const filename = path.join(__dirname, 'qa264-permission-quota-test.js')
const source = fs.readFileSync(filename, 'utf8')
const harness = new Module(filename, module)
harness.filename = filename; harness.paths = Module._nodeModulePaths(path.dirname(filename))
harness._compile(source.slice(0, source.indexOf('\nfor (const version')) + '\nmodule.exports = { fixture };', filename)
const { fixture } = harness.exports
const override = process.env.TRONIDE_QA_PERMISSION_SOURCE ? fs.readFileSync(process.env.TRONIDE_QA_PERMISSION_SOURCE, 'utf8') : undefined
const settle = pending => pending.then(value => ({ value }), error => ({ error }))
const tick = () => new Promise(resolve => setImmediate(resolve))

for (const version of [false, true]) {
  for (const remember of [false, true]) {
    for (const decision of ['accept', 'decline']) {
      test(`QA251 #50 durable permission ${decision}, version=${version}, remember=${remember}`, { timeout: 2000 }, async () => {
        const f = fixture(version, '', remember, override)
        const from = { name: 'restore', hash: 'qa251-current-hash' }; const to = { name: 'fileManager' }
        const first = settle(f.handler.askPermission(from, to, 'writeFile'))
        await tick(); assert.equal(f.dialogs.length, 1)
        f.dialogs[0][decision]()
        const outcome = await first
        if (decision === 'accept') assert.equal(outcome.value, true)
        else assert.match(String(outcome.error), /not allowed/)
        assert.equal(f.data.get('permissionVersion'), '1')
        const stored = JSON.parse(f.data.get('plugins/permissions') || '{}')
        assert.deepEqual(stored.fileManager?.writeFile?.restore, remember ? { allow: decision === 'accept', hash: from.hash } : undefined)
        const fresh = new f.handler.constructor(); fresh.form = f.handler.form
        const second = settle(fresh.askPermission(from, to, 'writeFile'))
        await tick()
        assert.equal(f.dialogs.length, remember ? 1 : 2, 'a fresh handler must honor only an explicitly remembered decision')
        if (!remember) f.dialogs[1].accept()
        const replay = await second
        assert.equal(replay.error, undefined)
        assert.equal(replay.value, remember ? decision === 'accept' : true)
      })
    }
  }
}
