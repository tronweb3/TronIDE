/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test'); const assert = require('node:assert/strict'); const fs = require('node:fs'); const path = require('node:path'); const Module = require('node:module')
const native = path.join(__dirname, 'frontend-incremental-fixes-test.js'); const source = fs.readFileSync(native, 'utf8'); const harness = new Module(native, module)
harness.filename = native; harness.paths = Module._nodeModulePaths(path.dirname(native)); harness._compile(source.slice(0, source.indexOf('\ntest(')) + '\nmodule.exports={loadSource,FileProvider};', native)
const { loadSource, FileProvider } = harness.exports
const calls = []; const notices = { error: value => calls.push(value), destroy: key => calls.push({ closed: key }) }
const installedNotification = require('antd/lib/notification').default
for (const name of Object.keys(notices)) assert.equal(typeof installedNotification[name], typeof notices[name], 'test double must not invent notification APIs: ' + name)
const feedback = loadSource('app/files/local-save-feedback.js', { 'antd/lib/notification': { default: notices }, '../../../../../libs/remix-ui/i18n/react': { I18nText: () => null } })
const i18n = require('../../../libs/remix-ui/i18n/runtime'); const { uiErrorMessage } = require('../../../libs/remix-ui/i18n/messages')
for (const locale of ['en', 'zh-CN', 'zh-TW']) {
  test(`QA250 #260 owned save refusal is private and localized in ${locale}`, () => {
    const cause = Object.assign(new Error('EACCES /Users/private/super-secret/.env'), { path: '/Users/private/super-secret/.env', code: 'EACCES' })
    const error = feedback.localSaveError(cause)
    // Use explicit runtime locale, never a source-text equality check of foreign errors.
    i18n.setLocale(locale); const rendered = i18n.t(uiErrorMessage(error))
    assert.equal(error.cause, cause); assert.equal(JSON.stringify(error).includes('/Users/'), false); assert.equal(rendered.includes('/Users/'), false)
    assert.match(rendered, locale === 'en' ? /not saved/ : locale === 'zh-CN' ? /本地文件未保存/ : /本機檔案未儲存/)
  })
}
test('QA250 #260 repeated failures use one key and stale/successful saves do not show late failures', () => {
  calls.length = 0
  const provider = { _formatEpoch: 1, filesContent: { 'localhost/a': 'original' } }
  const host = { editor: { current: () => 'localhost/a', get: () => 'dirty draft' }, fileProviderOf: () => provider }
  const error = feedback.localSaveError(new Error('permission denied /private/path'), provider, 1)
  for (let index = 0; index < 5; index++) feedback.showLocalSaveFailure(host, 'localhost/a', provider, error)
  assert.equal(calls.length, 5); assert.equal(new Set(calls.map(call => call.key)).size, 1); assert.equal(calls[0].duration, 0); assert.equal(calls[0].message.props.message.values.file, 'a')
  provider._formatEpoch = 2; feedback.showLocalSaveFailure(host, 'localhost/a', provider, error); assert.equal(calls.length, 5)
  provider._formatEpoch = 1; provider.filesContent['localhost/a'] = 'dirty draft'; feedback.showLocalSaveFailure(host, 'localhost/a', provider, error); assert.equal(calls.length, 5)
  feedback.clearLocalSaveFailure('localhost/a'); assert.equal(calls[5].closed, calls[0].key)
})

for (const chunkFails of [false, true]) {
  test(`QA250 #260 actual provider/autosave preserve dirty draft and show immediate failure, chunkFails=${chunkFails}`, async () => {
    calls.length = 0; const alerts = []
    const chunk = stubs => {
      for (const name of ['./local-save-feedback', './local-save-error.js']) Object.defineProperty(stubs, name, { get: () => { if (chunkFails) throw new Error('Loading chunk failed'); return name === './local-save-error.js' ? require('../src/app/files/local-save-error') : feedback } })
      return stubs
    }
    const Provider = loadSource('app/files/remixDProvider.js', chunk({ './fileProvider': FileProvider }))
    const Manager = loadSource('app/files/fileManager.js', chunk({ 'antd/lib/notification': {}, '../ui/modal-dialog-custom': { alert: (...args) => alerts.push(args) }, '../../../../../libs/remix-ui/i18n/react': {}, '@remixproject/engine': { Plugin: class {} }, '../../global/registry': {}, '../../lib/helper.js': {} }))
    let fails = true
    const active = new Provider({ call: async () => { if (fails) throw new Error('EPERM /private/user/path'); return true } }); active._isReady = true; active.filesContent['localhost/a'] = 'original'
    const host = Object.create(Manager.prototype); const saved = []
    host._deps = { config: { get: () => 'localhost/a' } }; host.fileProviderOf = () => active
    host.editor = { current: () => 'localhost/a', get: () => 'dirty draft', unsavedSessions: new Set(['localhost/a']) }; host.emit = (...args) => saved.push(args)
    const settle = () => new Promise(resolve => setImmediate(resolve))
    host.saveCurrentFile(); await settle(); await settle()
    assert.equal(chunkFails ? alerts.length : calls.length, 1); assert.equal(saved.length, 0); assert.ok(host.editor.unsavedSessions.has('localhost/a')); assert.equal(active.filesContent['localhost/a'], 'original')
    host.saveCurrentFile(); await settle(); await settle()
    if (chunkFails) assert.equal(alerts.length, 1, 'failed feedback chunk must not open a modal on every autosave')
    fails = false; host.saveCurrentFile(); await settle(); await settle()
    assert.equal(saved.length, 1); assert.equal(host.editor.unsavedSessions.size, 0)
    if (!chunkFails) assert.equal(calls.at(-1).closed, calls[0].key)
  })
}

for (const outcome of ['false', 'late-root-change']) {
  test(`QA250 #260 provider must not acknowledge an unsaved or stale local snapshot: ${outcome}`, async () => {
    const Provider = loadSource('app/files/remixDProvider.js', { './fileProvider': FileProvider, './local-save-error.js': feedback })
    let release; const pending = new Promise(resolve => { release = resolve })
    const active = new Provider({ call: () => pending }); active._isReady = true; active.filesContent['localhost/a'] = 'original'
    let error; const writing = active.set('localhost/a', 'draft', failure => { error = failure })
    if (outcome === 'late-root-change') active._formatEpoch++
    release(outcome !== 'false'); await writing
    assert.ok(error, 'an unsaved or stale snapshot must reject'); assert.equal(error.code, 'LOCAL_SAVE_FAILED'); assert.equal(active.filesContent['localhost/a'], 'original')
    assert.equal(error.message.includes('/private/'), false)
  })
}

test('QA250 #260 a successful native provider write outside autosave clears only its acknowledged current draft', async () => {
  calls.length = 0
  const errors = require('../src/app/files/local-save-error')
  const Provider = loadSource('app/files/remixDProvider.js', { './fileProvider': FileProvider, './local-save-error.js': errors })
  const active = new Provider({ call: async () => true }); active._isReady = true; active.filesContent['localhost/a'] = 'original'
  let editor = 'draft'; const host = { editor: { get: () => editor }, fileProviderOf: () => active }
  feedback.showLocalSaveFailure(host, 'localhost/a', active, errors.localSaveError(new Error('native refusal'), active, active._formatEpoch))
  assert.equal(calls.length, 1)
  // An older acknowledged version cannot dismiss a newer editor failure.
  editor = 'newer draft'
  await active.set('localhost/a', 'draft', () => {}); await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls.length, 1)
  await active.set('localhost/a', editor, () => {}); await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls.at(-1).closed, calls[0].key)
})

test('QA250 #260 old notice close handlers and root acknowledgements cannot dismiss a replacement notice', () => {
  calls.length = 0
  const errors = require('../src/app/files/local-save-error'); const provider = { _formatEpoch: 1, filesContent: { 'localhost/a': 'original' } }
  const host = { editor: { get: () => 'draft' }, fileProviderOf: () => provider }
  const show = () => feedback.showLocalSaveFailure(host, 'localhost/a', provider, errors.localSaveError(new Error('native refusal'), provider, provider._formatEpoch))
  show(); show(); const first = calls[0]; const replacement = calls[1]
  first.onClose()
  provider._formatEpoch = 2; provider.filesContent['localhost/a'] = 'draft'
  errors.localSaveAcknowledged(provider, 'localhost/a', 'draft', 2)
  assert.equal(calls.length, 2, 'a new root ACK cannot clear the previous root warning')
  provider._formatEpoch = 1
  errors.localSaveAcknowledged(provider, 'localhost/a', 'wrong cached bytes', 1); assert.equal(calls.length, 2)
  errors.localSaveAcknowledged(provider, 'localhost/a', 'draft', 1)
  assert.equal(calls.at(-1).closed, replacement.key, 'the old onClose must not remove the replacement subscription')
  replacement.onClose(); const length = calls.length
  errors.localSaveAcknowledged(provider, 'localhost/a', 'draft', 1); assert.equal(calls.length, length, 'a closed notice releases its observer')
})

test('QA250 #260 an unacknowledged cache cannot clear a matching editor warning', () => {
  calls.length = 0
  const errors = require('../src/app/files/local-save-error'); const provider = { _formatEpoch: 1, filesContent: { 'localhost/a': 'original' } }
  const host = { editor: { get: () => 'draft' }, fileProviderOf: () => provider }
  feedback.showLocalSaveFailure(host, 'localhost/a', provider, errors.localSaveError(new Error('native refusal'), provider, 1))
  errors.localSaveAcknowledged(provider, 'localhost/a', 'draft', 1)
  assert.equal(calls.length, 1)
  feedback.clearLocalSaveFailure('localhost/a')
})
for (const accepted of [false, true]) {
  test('QA250 #260 formatting CAS clears the notice only after its current write succeeds: ' + accepted, async () => {
    calls.length = 0
    const errors = require('../src/app/files/local-save-error')
    const Provider = loadSource('app/files/remixDProvider.js', { './fileProvider': FileProvider, './local-save-error.js': errors })
    const active = new Provider({ call: async (plugin, method) => { assert.equal(method, 'setIfUnchanged'); return accepted } }); active._isReady = true
    active.filesContent['localhost/a'] = 'original'; let editor = 'draft'
    const host = { editor: { get: () => editor }, fileProviderOf: () => active }
    feedback.showLocalSaveFailure(host, 'localhost/a', active, errors.localSaveError(new Error('native refusal'), active, active._formatEpoch))
    let failure
    await active.setFormattedIfUnchanged('localhost/a', 'formatted draft', { exists: true, content: 'original' }, error => { failure = error; if (!error) editor = 'formatted draft' }, { epoch: active._formatEpoch, token: 'owned-fixture-token' })
    await new Promise(resolve => setImmediate(resolve))
    if (accepted) { assert.equal(failure, null); assert.equal(calls.at(-1).closed, calls[0].key) } else { assert.ok(failure); assert.equal(calls.length, 1); feedback.clearLocalSaveFailure('localhost/a') }
  })
}

test('QA250 #260 an old provider ACK cannot dismiss the newly selected provider warning', () => {
  calls.length = 0
  const errors = require('../src/app/files/local-save-error'); const provider = { _formatEpoch: 1, filesContent: { 'localhost/a': 'original' } }
  let selected = provider
  const host = { editor: { get: () => 'draft' }, fileProviderOf: () => selected }
  feedback.showLocalSaveFailure(host, 'localhost/a', provider, errors.localSaveError(new Error('native refusal'), provider, 1))
  provider.filesContent['localhost/a'] = 'draft'; selected = { _formatEpoch: 1, filesContent: {} }
  errors.localSaveAcknowledged(provider, 'localhost/a', 'draft', 1); assert.equal(calls.length, 1)
  feedback.clearLocalSaveFailure('localhost/a')
})

test('QA250 #260 notice cleanup obeys the actual installed Ant Design notification contract', () => {
  const installed = require('antd/lib/notification').default
  const destroyed = []; const adapter = Object.create(installed)
  adapter.error = () => {}; adapter.destroy = key => destroyed.push(key)
  const actualContract = loadSource('app/files/local-save-feedback.js', { 'antd/lib/notification': { default: adapter }, '../../../../../libs/remix-ui/i18n/react': { I18nText: () => null } })
  assert.equal(typeof installed.destroy, 'function')
  assert.doesNotThrow(() => actualContract.clearLocalSaveFailure('localhost/sdk-contract'))
  assert.deepEqual(destroyed, ['local-save-failed:localhost/sdk-contract'])
})

test('QA250 #260 successful saves with no warning must not load the feedback chunk', async () => {
  let imports = 0
  const stubs = { './fileProvider': FileProvider }
  Object.defineProperty(stubs, './local-save-error.js', { get: () => { imports++; return require('../src/app/files/local-save-error') } })
  const Provider = loadSource('app/files/remixDProvider.js', stubs)
  const active = new Provider({ call: async () => true }); active._isReady = true
  await active.set('localhost/a', 'normal saved bytes', () => {}); await new Promise(resolve => setImmediate(resolve))
  assert.equal(active.filesContent['localhost/a'], 'normal saved bytes'); assert.equal(imports, 0)
})
