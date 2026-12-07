/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const ts = require('typescript')
const filename = require.resolve('../../../libs/remix-ui/top-header/src/lib/top-header.js')
const source = fs.readFileSync(filename, 'utf8')
const ast = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JSX)
const callbacks = []
function visit (node) {
  if (ts.isVariableDeclaration(node) && node.name.getText(ast) === 'onConnectionVerified') callbacks.push(node.initializer.getText(ast))
  ts.forEachChild(node, visit)
}
visit(ast)
assert.equal(callbacks.length, 1)

for (const scenario of ['current', 'provider changed', 'account changed', 'not ready', 'manual disconnect', 'missing detail']) {
  test('QA251 header consumes only current verified wallet notifications: ' + scenario, () => {
    const provider = { ready: true }; const events = []
    const bindings = {
      walletManuallyDisconnectedRef: { current: scenario === 'manual disconnect' },
      getInjectedWallet: () => ({ tronLink: provider }),
      getInjectedWalletAccount: () => 'current-account',
      noteWalletProviderAlive: value => events.push(['alive', value]),
      setWalletConnectPrompt: value => events.push(['prompt', value]),
      scheduleWalletStateRefresh: value => events.push(['refresh', value])
    }
    const detail = { provider, account: 'current-account' }
    if (scenario === 'provider changed') detail.provider = { ready: true }
    if (scenario === 'account changed') detail.account = 'previous-account'
    if (scenario === 'not ready') provider.ready = false
    // Actual UI consumer; only wallet discovery and effect destinations are
    // isolated. Adapter producer tests cannot establish this caller's checks.
    // eslint-disable-next-line no-new-func
    const consume = new Function(...Object.keys(bindings), 'return (' + callbacks[0] + ')')(...Object.values(bindings))
    consume(scenario === 'missing detail' ? {} : { detail })
    assert.deepEqual(events, scenario === 'current' ? [['alive', provider], ['prompt', null], ['refresh', 'connect']] : [])
  })
}

for (const changed of [false, true]) {
  test('QA251 probe completion rebinds the observed account: changed=' + changed, async () => {
    const filename = require.resolve('../../../libs/remix-lib/src/execution/txRunnerWeb3.ts')
    const source = fs.readFileSync(filename, 'utf8')
    const start = source.indexOf('function getTronNetworkLabel (')
    const end = source.indexOf('\nexport class TxRunnerWeb3', start)
    assert.ok(start >= 0 && end > start)
    const code = ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText
    // Execute the production snapshot function. Only the transport timeout is
    // isolated; the held network callback controls the exact async boundary.
    // eslint-disable-next-line no-new-func
    const snapshot = new Function('withWalletTimeout', 'WALLET_ERROR_CODES', code + '; return getCurrentInjectedSnapshot')((promise) => promise, { WALLET_REQUEST_TIMEOUT: 'timeout' })
    const provider = { defaultAddress: { base58: 'account-before' }, fullNode: { host: 'https://synthetic.invalid' } }
    let complete
    const pending = snapshot(provider, { detectNetwork: callback => { complete = callback } })
    assert.equal(typeof complete, 'function')
    if (changed) provider.defaultAddress = { base58: 'account-after' }
    complete(null, { name: 'TRON', id: 'nile' })
    const result = await pending
    assert.equal(result.account, changed ? 'account-after' : 'account-before')
    assert.equal(result.accountAtProbeStart, 'account-before')
    assert.equal(result.accountChangedDuringProbe, changed)
    assert.equal(result.network, 'TRON/nile')
  })
}
