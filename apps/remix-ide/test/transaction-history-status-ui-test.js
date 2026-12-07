/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const { JSDOM } = require(require.resolve('jsdom', { paths: [path.dirname(require.resolve('nightwatch/package.json'))] }))
const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://qa.invalid' })
for (const key of ['window', 'document', 'Element', 'Node', 'HTMLElement', 'MutationObserver']) global[key] = dom.window[key]
function load (relative, stubs = {}) {
  const filename = path.resolve(__dirname, '../src', relative)
  const loaded = new Module(filename, module)
  loaded.filename = filename; loaded.paths = Module._nodeModulePaths(path.dirname(filename))
  const normal = loaded.require.bind(loaded)
  loaded.require = name => Object.hasOwn(stubs, name) ? stubs[name] : normal(name)
  loaded._compile(fs.readFileSync(filename, 'utf8'), filename)
  return loaded.exports
}
const view = load('app/udapp/transaction-history-view.js', {
  '@remix-project/remix-lib': { util: { addressToBase58: value => value } }, '../ui/copy-to-clipboard': () => ''
})
const { renderTransactionHistory } = load('app/udapp/execution-tools-ui.js', {
  '../tabs/styles/run-tab-styles': {}, '../ui/tooltip': () => {}, './transaction-history-view': view
})
const history = require('../src/app/lib/tron-transaction-history')
const HASH = 'ab'.repeat(32)
const context = { provider: 'injected', networkId: 'nile', workspace: 'original', from: 'original-sender' }
const selector = '[data-id="transactionHistoryCheckStatus"]'
const tick = () => new Promise(resolve => setImmediate(resolve))
function mount (query) {
  const queries = []
  const instance = {
    context: { ...context },
    _transactionHistoryContext () { return this.context },
    _createCollapsibleModule: ({ content }) => content,
    aiListTransactionHistory (filters) { return { entries: history.listTronTransactionHistory({ ...filters, provider: this.context.provider, networkId: this.context.networkId }) } },
    async aiGetTransactionStatus (params) { queries.push(params); return query(params) }
  }
  renderTransactionHistory.call(instance)
  document.body.replaceChildren(instance.transactionHistoryCard)
  return { instance, queries, root: instance.transactionHistoryCard, button: () => instance.transactionHistoryCard.querySelector(selector) }
}
function seed (lifecycleStatus = 'unknown', hash = HASH, provider = 'injected') {
  window.localStorage.clear()
  const entry = history.createTronTransactionHistoryEntry({ hash, contractName: 'Storage' }, {}, { ...context, provider, lifecycleStatus })
  assert.equal(history.upsertTronTransactionHistory(entry), true)
  return entry
}
test('QA251 #18 actual RunTab attempt wiring refreshes mounted history after a read-only status check', async () => {
  seed()
  const fixture = mount(async () => {
    const entry = history.createTronTransactionHistoryEntry({ hash: HASH }, { result: 'SUCCESS' }, { ...context, lifecycleStatus: 'success' })
    history.upsertTronTransactionHistory(entry, { statusOnly: true })
    return { ok: true, status: 'success', txHash: HASH }
  })
  await tick(); assert.ok(fixture.button())
  const ts = require('typescript')
  const source = fs.readFileSync(require.resolve('../src/app/udapp/run-tab.js'), 'utf8')
  const ast = ts.createSourceFile('run-tab.js', source, ts.ScriptTarget.Latest, true)
  const expressions = []
  function visit (node) {
    if (ts.isNewExpression(node) && node.expression.getText(ast) === 'TransactionAttemptLogger') expressions.push(node.getText(ast))
    ts.forEachChild(node, visit)
  }
  visit(ast); assert.equal(expressions.length, 1)
  const environment = { provider: 'injected', network: { id: 'nile' }, endpoint: 'https://owned-fixture.invalid' }
  fixture.instance._protocolCapabilityEnvironment = () => environment
  const terminal = { logHtml: element => document.body.appendChild(element), updateJournal () {} }
  // Execute the constructor's original wiring, not a hand-written statusLookup.
  // eslint-disable-next-line no-new-func -- Only the unique AST-selected checked-in constructor executes.
  const logger = new Function('TransactionAttemptLogger', 'mainView', 'require', 'return ' + expressions[0]).call(fixture.instance, require('../src/app/udapp/transaction-attempt-logger').TransactionAttemptLogger, { getTerminal: () => terminal }, Module.createRequire(require.resolve('../src/app/udapp/run-tab.js')))
  const captured = logger.statusLookup.capture()
  assert.ok(captured)
  for (const replacement of [{ ...environment, provider: 'vm' }, { ...environment, network: {} }, { ...environment, endpoint: '' }]) {
    fixture.instance._protocolCapabilityEnvironment = () => replacement
    assert.equal(logger.statusLookup.capture(), null)
  }
  fixture.instance._protocolCapabilityEnvironment = () => environment
  const attempt = logger.log('creation of WiredProbe pending...')
  logger.log('creation of WiredProbe errored: unconfirmed', { txResult: { receiptPending: true, transactionHash: HASH } })
  const check = attempt.root.querySelector('[data-id="transactionAttemptCheckStatus"]')
  assert.ok(check)
  await check.onclick()
  assert.equal(attempt.root.dataset.status, 'success')
  assert.deepEqual(fixture.queries, [{ txHash: HASH, transactionExpiration: undefined }])
  assert.equal(fixture.button(), null, 'the actual history DOM is refreshed, not merely localStorage')
  assert.equal(history.listTronTransactionHistory()[0].lifecycleStatus, 'success')
})
test('QA250 #51 persisted unknown history exposes a read-only lookup on a freshly mounted view', async () => {
  seed()
  const first = mount(async () => ({ status: 'not_found', txHash: HASH })); await tick()
  first.root.remove()
  const fresh = mount(async () => ({ status: 'not_found', txHash: HASH })); await tick()
  assert.ok(fresh.button(), 'reload must not depend on an ephemeral terminal attempt')
  await fresh.button().onclick()
  assert.deepEqual(fresh.queries, [{ txHash: HASH }])
  assert.match(fresh.root.textContent, /Transaction not found on this node/)
  assert.equal(history.listTronTransactionHistory()[0].lifecycleStatus, 'unknown')
})
test('QA250 #51 lookup eligibility keeps finalized, VM, unsigned and malformed rows out', () => {
  for (const state of ['unknown', 'pending', 'broadcast', 'packed', 'success', 'solidified', 'failed', 'cancelled', 'created', 'awaiting_signature', 'call']) {
    const entry = seed(state)
    const row = view.renderHistoryRow(entry, context, () => {}, async () => {})
    assert.equal(!!row.querySelector(selector), ['unknown', 'pending', 'broadcast', 'packed'].includes(state), state)
  }
  for (const hash of ['', 'a'.repeat(63), 'a'.repeat(64), 'a'.repeat(65), 'g'.repeat(64), '0x' + 'AB'.repeat(32)]) {
    const row = view.renderHistoryRow({ id: 'shape', provider: 'injected', hash, lifecycleStatus: 'unknown' }, context, () => {}, async () => {})
    assert.equal(!!row.querySelector(selector), hash === 'a'.repeat(64) || hash.startsWith('0x'), 'hash ' + hash.length)
  }
  const row = view.renderHistoryRow({ ...seed(), provider: 'vm', sessionId: 'same' }, { ...context, provider: 'vm', sessionId: 'same' }, () => {}, async () => {})
  assert.equal(row.querySelector(selector), null)
  assert.ok(row.querySelector('[data-id="transactionHistoryDebug"]'))
})
for (const status of ['success', 'reverted']) {
  test(`QA250 #51 ${status} refreshes the persisted row without replacing its ownership`, async () => {
    seed()
    const fixture = mount(async ({ txHash }) => {
      const entry = history.createTronTransactionHistoryEntry({ hash: txHash }, { result: status === 'success' ? 'SUCCESS' : 'FAILED' }, { ...context, workspace: 'other', from: 'other' })
      history.upsertTronTransactionHistory(entry, { statusOnly: true })
      return { status, txHash }
    })
    await tick()
    await fixture.button().onclick()
    assert.deepEqual(fixture.queries, [{ txHash: HASH }])
    assert.equal(fixture.button(), null)
    assert.match(fixture.root.textContent, status === 'success' ? /Success/ : /Failed/)
    const saved = history.listTronTransactionHistory()[0]
    assert.equal(saved.workspace, 'original'); assert.equal(saved.from, 'original-sender')
  })
}
test('QA250 #51 unresolved and failed reads give retryable feedback, not a write retry', async () => {
  for (const state of ['pending', 'unknown', 'not_found', 'throw', 'mismatch', 'STATE_CHANGED']) {
    seed()
    const fixture = mount(async () => {
      if (state === 'throw') throw new Error('synthetic secret-bearing transport diagnostic')
      return { status: state === 'mismatch' ? 'success' : state, code: state, txHash: state === 'mismatch' ? 'cd'.repeat(32) : HASH }
    })
    await tick(); await fixture.button().onclick()
    assert.equal(fixture.button().disabled, false, state)
    assert.match(fixture.root.textContent, state === 'not_found' ? /Transaction not found/ : state === 'STATE_CHANGED' ? /original transaction network/ : state === 'throw' || state === 'mismatch' ? /lookup failed/ : /No final receipt/)
    assert.doesNotMatch(fixture.root.textContent, /synthetic secret|Confirmed on-chain success/)
    assert.equal(history.listTronTransactionHistory()[0].lifecycleStatus, 'unknown')
  }
})
test('QA250 #51 a second click cannot overlap the same in-flight lookup', { timeout: 2000 }, async () => {
  seed(); let finish
  let started; const querying = new Promise(resolve => { started = resolve })
  const fixture = mount(() => new Promise(resolve => { finish = resolve; started() })); await tick()
  const button = fixture.button(); const pending = button.onclick()
  try {
    assert.equal(button.disabled, true); assert.match(button.textContent, /Checking/)
    await button.onclick(); await querying; assert.equal(fixture.queries.length, 1)
  } finally { finish({ status: 'unknown', txHash: HASH }); await pending }
  assert.equal(button.disabled, false)
})
for (const timing of ['before', 'loading', 'during']) {
  test(`QA250 #51 context changes ${timing} lookup never refresh or query the wrong history`, { timeout: 2000 }, async () => {
    for (const [key, value] of [['provider', 'vm'], ['networkId', 'shasta'], ['workspace', 'other']]) {
      seed(); let finish
      let started; const querying = new Promise(resolve => { started = resolve })
      const fixture = mount(() => new Promise(resolve => { finish = resolve; started() })); await tick()
      const button = fixture.button()
      if (timing === 'before') fixture.instance.context[key] = value
      const pending = button.onclick()
      if (timing === 'loading') fixture.instance.context[key] = value
      if (timing === 'during') {
        await querying
        fixture.instance.context[key] = value
        finish({ status: 'success', txHash: HASH })
      }
      await pending
      assert.equal(fixture.queries.length, timing === 'during' ? 1 : 0, key)
      assert.match(fixture.root.textContent, /original transaction network/, key)
      assert.equal(history.listTronTransactionHistory()[0].lifecycleStatus, 'unknown')
    }
  })
}
test('QA250 #51 refreshed or filtered-away rows cannot start an old lookup', async () => {
  for (const mode of ['refresh', 'search']) {
    seed()
    const fixture = mount(async () => ({ status: 'success', txHash: HASH })); await tick()
    const oldButton = fixture.button()
    if (mode === 'refresh') await fixture.instance._renderTransactionHistory()
    else fixture.root.querySelector('[data-id="transactionHistorySearch"]').value = 'another contract'
    await oldButton.onclick()
    assert.equal(fixture.queries.length, 0, mode)
  }
})
test('QA250 #51 status controls and feedback use the existing Chinese translations', async () => {
  const i18n = require('../../../libs/remix-ui/i18n')
  try {
    for (const [locale, label, message] of [['zh-CN', '查询状态', '查询交易状态失败'], ['zh-TW', '查詢狀態', '查詢交易狀態失敗']]) {
      i18n.setLocale(locale); seed()
      const fixture = mount(async () => { throw new Error('synthetic offline') }); await tick()
      assert.equal(fixture.button().textContent, label)
      await fixture.button().onclick()
      assert.ok(fixture.root.textContent.includes(message))
      assert.doesNotMatch(fixture.root.textContent, /Check status|status lookup failed|synthetic offline/)
    }
  } finally { i18n.setLocale('en') }
})

for (const [locale, messages] of [
  ['zh-CN', ['此节点未找到该交易。请核对原交易哈希和网络，勿盲目重新发送。', '尚未确认最终回执。请勿重新发送，稍后再次查询这笔交易。']],
  ['zh-TW', ['此節點未找到該交易。請核對原交易雜湊和網路，勿盲目重新傳送。', '尚未確認最終回執。請勿重新傳送，稍後再次查詢這筆交易。']]
]) {
  for (const [index, status] of ['not_found', 'unknown'].entries()) {
    test(`QA214 cold history ${status} safety message is exactly ${locale}`, async () => {
      const i18n = require('../../../libs/remix-ui/i18n')
      try {
        i18n.setLocale(locale); seed()
        const fixture = mount(async () => ({ status, txHash: HASH })); await tick()
        await fixture.button().onclick()
        assert.equal(fixture.root.querySelector('[data-id="transactionHistoryLookupStatus"]').textContent, messages[index])
        assert.deepEqual(fixture.queries, [{ txHash: HASH }])
        assert.equal(history.listTronTransactionHistory()[0].lifecycleStatus, 'unknown')
      } finally { i18n.setLocale('en') }
    })
  }
}
