'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { fixture, nearLimit } = require('./fixtures/qa250-export-total.cjs')
const modal = require('../src/app/ui/modaldialog')

test('QA250 saved export reasons translate in a cold process before loading export code', () => {
  const root = path.resolve(__dirname, '../../..')
  const code = `
    const assert = require('node:assert/strict');
    const i18n = require('./libs/remix-ui/i18n');
    const { workspaceExportUiMessage } = require('./apps/remix-ide/src/lib/workspace-export-notes');
    const { notificationFields, notificationMessage } = require('./apps/remix-ide/src/lib/home-notification');
    const message = notificationMessage(JSON.parse(JSON.stringify(notificationFields('Export', workspaceExportUiMessage({ warnings: [{ path: 'big.txt', reason: 'File exceeds the 400000-character limit.' }] }, 'Exported')))));
    for (const [locale, expected] of [['zh-CN', '文件超过 400000 字符上限。'], ['zh-TW', '檔案超過 400000 字元上限。'], ['en', 'File exceeds the 400000-character limit.']]) {
      i18n.setLocale(locale); const value = i18n.t(message); assert.ok(value.includes(expected), value); assert.ok(value.includes('big.txt'));
    }
    assert.ok(!Object.keys(require.cache).some(p => /workspace-source-export/.test(p)));
  `
  const preload = process.env.TRONIDE_QA_MUTATION ? ['--require', path.resolve(root, 'scripts/check-qa-regression-mutations.cjs')] : []
  const result = spawnSync(process.execPath, [...preload, '-e', code], { cwd: root, encoding: 'utf8', timeout: 10000 })
  assert.equal(result.error, undefined); assert.equal(result.status, 0, result.stderr)
})

for (const type of ['input', 'textarea', 'contenteditable']) {
  test(`QA250 modal ${type} keeps cursor arrows after body focus and Tab`, () => {
    const input = document.createElement(type === 'contenteditable' ? 'div' : type)
    if (type === 'contenteditable') input.setAttribute('contenteditable', 'true')
    let accepted = 0; let cancelled = 0
    const request = modal('Input', input, { fn: () => accepted++ }, { fn: () => cancelled++ })
    try {
      request.container.focus(); request.container.querySelector('#modal-body-id').click()
      input.focus()
      for (const code of [39, 37]) {
        const key = new window.KeyboardEvent('keydown', { keyCode: code, bubbles: true, cancelable: true })
        input.dispatchEvent(key)
        assert.equal(key.defaultPrevented, false, 'editable arrows retain their native behavior')
        assert.equal(request.container.querySelector('#modal-footer-ok').classList.contains('btn-dark'), true)
      }
      assert.equal(accepted + cancelled, 0)
    } finally { request.hide() }
  })
}

let clockStart = 0
for (const elapsed of [499, 500, 501]) {
  for (const action of ['ok', 'cancel', 'close', 'backdrop']) {
    test(`QA250 next dialog ignores pointer handoff ${action} at ${elapsed}ms`, () => {
      const now = Date.now; const start = (clockStart += 100000); let time = start
      Date.now = () => time
      let second; let accepted = 0; let cancelled = 0
      const first = modal('First', document.createElement('div'), {
        fn: () => {
          second = modal('Confirm', document.createElement('div'), { fn: () => accepted++ }, { fn: () => cancelled++ })
        }
      })
      const click = target => target.dispatchEvent(new window.MouseEvent('click', { detail: 1, bubbles: true, cancelable: true }))
      try {
        click(first.container.querySelector('#modal-footer-ok'))
        time += elapsed
        click(action === 'backdrop' ? second.container : second.container.querySelector(action === 'close' ? '#modal-close' : '#modal-footer-' + action))
        assert.equal(accepted + cancelled, elapsed < 500 ? 0 : 1)
        if (elapsed < 500) {
          assert.equal(second.container.isConnected, true)
          time = start + 500
          click(second.container.querySelector('#modal-footer-ok'))
          assert.equal(accepted, 1)
        }
      } finally { first.hide(); second?.hide(); Date.now = now }
    })
  }
}
test('QA250 queued pointer guard does not block keyboard confirmation', () => {
  let second; let accepted = 0
  const first = modal('First', document.createElement('div'), { fn: () => { second = modal('Confirm', null, { fn: () => accepted++ }) } })
  try {
    first.container.querySelector('#modal-footer-ok').dispatchEvent(new window.MouseEvent('click', { detail: 1, bubbles: true }))
    second.container.dispatchEvent(new window.KeyboardEvent('keydown', { keyCode: 13, bubbles: true }))
    assert.equal(accepted, 1)
  } finally { first.hide(); second?.hide() }
})

test('QA250 total export quota uses editor bytes and keeps later fitting files', async () => {
  const files = { ...nearLimit(), 'tail.txt': 'x', 'later.txt': 'z'.repeat(30) }
  let bundle
  await assert.doesNotReject(async () => { bundle = await fixture(files, 'y'.repeat(31)).exportWorkspaceBundle() })
  assert.equal(bundle.files['tail.txt'], undefined)
  assert.equal(bundle.files['later.txt'], files['later.txt'])
  assert.deepEqual(bundle.warnings.map(x => x.path), ['tail.txt'])
  assert.equal(files['tail.txt'], 'x', 'the original source is never overwritten')
})
