'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')

function fixture (version, failAt, remember, sourceText) {
  const data = new Map(version ? [['permissionVersion', '1']] : [])
  const dialogs = []; const notices = []
  let failure = false
  global.localStorage = {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => {
      if (failure && key === failAt) throw new DOMException('Synthetic full storage', 'QuotaExceededError')
      data.set(key, String(value))
    }
  }
  const filename = path.resolve(__dirname, '../src/app/ui/persmission-handler.js')
  const source = ts.transpileModule(sourceText ?? fs.readFileSync(filename, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText
  const loaded = new Module(filename, module)
  loaded.filename = filename; loaded.paths = Module._nodeModulePaths(path.dirname(filename))
  const stubs = {
    '../../../../../libs/remix-ui/i18n/dom': {},
    '../../../../../libs/remix-ui/i18n/runtime': { uiMessage: message => message },
    'csjs-inject': () => ({}),
    './tooltip': message => notices.push(message),
    './modaldialog': (...args) => dialogs.push({ accept: args[2].fn, decline: args[3].fn }),
    '../../global/registry': {}
  }
  const normal = loaded.require.bind(loaded)
  loaded.require = name => Object.hasOwn(stubs, name) ? stubs[name] : normal(name)
  loaded._compile(source, filename)
  const handler = new loaded.exports.PermissionHandler()
  handler.form = () => ({ querySelector: () => ({ checked: remember }) })
  // Model an origin whose version initialization also could not persist.
  if (!version) data.delete('permissionVersion')
  failure = true
  return { handler, data, dialogs, notices, recover: () => { failure = false } }
}

for (const version of [false, true]) {
  for (const remember of [false, true]) {
    for (const decision of ['accept', 'decline']) {
      test(`QA264 full permission storage settles ${decision}, version=${version}, remember=${remember}`, async () => {
        const f = fixture(version, 'plugins/permissions', remember)
        const from = { name: 'restore', hash: 'current-hash' }; const to = { name: 'fileManager' }
        const pending = f.handler.askPermission(from, to, 'writeFile').then(value => ({ value }), error => ({ error }))
        await new Promise(resolve => setImmediate(resolve))
        assert.equal(f.dialogs.length, 1)
        assert.doesNotThrow(() => f.dialogs[0][decision](), 'quota cannot escape the modal callback and strand its promise')
        const outcome = await pending
        if (decision === 'accept') assert.equal(outcome.value, true)
        else assert.match(String(outcome.error), /not allowed/)
        assert.equal(f.notices.length, 1)
        assert.match(f.notices[0], /could not be saved/i)
        // The failed save must not become an implicit remembered grant. The next
        // queued request still asks, and a recovered store can persist its answer.
        f.recover()
        const next = f.handler.askPermission(from, to, 'writeFile')
        await new Promise(resolve => setImmediate(resolve))
        assert.equal(f.dialogs.length, 2)
        f.dialogs[1].accept(); assert.equal(await next, true)
        assert.equal(f.notices.length, 1)
      })
    }
  }
}

test('QA264 version-write failure after the permission write is not reported as durable authorization', async () => {
  const f = fixture(false, 'permissionVersion', true)
  const pending = f.handler.askPermission({ name: 'restore', hash: 'h' }, { name: 'fileManager' }, 'writeFile')
  await new Promise(resolve => setImmediate(resolve))
  assert.doesNotThrow(() => f.dialogs[0].accept())
  assert.equal(await pending, true)
  assert.equal(f.data.has('permissionVersion'), false)
  assert.equal(f.notices.length, 1)
  assert.match(f.notices[0], /could not be saved/i)
})

test('QA264 non-quota validation errors reject the explicit decision instead of granting or hanging', async () => {
  const f = fixture(true, '', true)
  const pending = f.handler.openPermission({ name: '__proto__', hash: 'h' }, { name: 'fileManager' }, 'writeFile').then(value => ({ value }), error => ({ error }))
  assert.doesNotThrow(() => f.dialogs[0].accept())
  const outcome = await pending
  assert.match(outcome.error.message, /Invalid permission key/)
  assert.equal(outcome.value, undefined)
  assert.equal(f.notices.length, 0)
})
