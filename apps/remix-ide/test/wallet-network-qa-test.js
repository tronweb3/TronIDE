/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const { utils: tronUtils, Trx } = require('tronweb')
const { accountResourceSummary, accountPermissionSummary } = require('../src/app/lib/wallet-account-summary')

function load (file, stubs) {
  const module = { exports: {} }
  const sourceRequire = require('node:module').createRequire(require.resolve(file))
  const source = fs.readFileSync(require.resolve(file), 'utf8').replace("import { BN } from 'ethereumjs-util'", "const { BN } = require('ethereumjs-util')")
  vm.runInNewContext(source, { module, exports: module.exports, Buffer, console, setTimeout, clearTimeout, require: name => Object.hasOwn(stubs, name) ? stubs[name] : sourceRequire(name) }, { filename: file })
  return module.exports
}
const helper = load('../src/lib/helper.js', { '@tvmjs/util': {}, '@remix-project/remix-lib': { util: { addressToBase58: x => x } } })
require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'CommonJS', target: 'ES2020' } })
const txIntegerUtils = require('../../../libs/remix-lib/src/execution/txIntegerUtils.ts')
const Settings = load('../src/app/tabs/runTab/settings.js', {
  jquery: () => {},
  '../../../../../../libs/remix-ui/i18n/dom': {},
  '@remix-project/remix-lib': { execution: { walletProviderAdapter: { withWalletTimeout: operation => operation, WALLET_ERROR_CODES: {}, WALLET_NODE_TIMEOUT_MS: 100 }, txIntegerUtils } },
  '../styles/run-tab-styles': {}, '../../ui/copy-to-clipboard': {}, '../../ui/modal-dialog-custom': {}, '../../ui/modaldialog': {}, '../../ui/tooltip': {},
  '../../../lib/helper.js': helper, '../../../lib/helper': helper, '../../../global/registry': {},
  '../../lib/wallet-account-summary': { accountResourceSummary, accountPermissionSummary }
})
const fixture = () => {
  const fields = Object.fromEntries(['value', 'gasLimit', 'tokenId', 'tokenValue', 'userFeePer', 'originEnergy'].map(id => [id, { value: '0', validity: { badInput: false } }]))
  const ui = Object.create(Settings.prototype)
  const errors = {}
  ui.el = { querySelector: id => fields[id.slice(1)] }
  ui.setFieldValidationError = (id, message) => { errors[id] = message }
  return { ui, fields, errors }
}

test('V2 preview hash matches TronWeb and recovers the signer for every UTF-8 length', async () => {
  const key = '1'.repeat(64) // synthetic test key; never funded
  for (const message of ['', 'a'.repeat(32), 'a'.repeat(66), '中文消息', '签名🙂']) {
    const hash = '0x' + helper.hashPersonalMessage(Buffer.from(message)).toString('hex')
    assert.equal(hash, tronUtils.message.hashMessage(message))
    const signature = await Trx.signMessageV2(message, key)
    assert.equal(await Trx.verifyMessageV2(message, signature), tronUtils.crypto.pkToAddress(key))
  }
})

test('invalid integers stay visible and fail validation instead of silently becoming zero', () => {
  const { ui, fields, errors } = fixture()
  for (const id of Object.keys(fields)) {
    for (const invalid of ['-1', '1.5', '1e3', 'abc', ' 2 ', '+2']) {
      fields[id].value = invalid
      assert.match(id === 'value' ? ui.validateValue() : ui.validateValueExtend(id), /non-negative integer/)
      assert.equal(fields[id].value, invalid)
      assert.match(errors[id], /non-negative integer/)
    }
    fields[id].value = ''
    fields[id].validity.badInput = true
    assert.match(ui.validateValueExtend(id), /non-negative integer/)
    fields[id].validity.badInput = false
    assert.equal(ui.validateValueExtend(id), '')
    assert.equal(String(fields[id].value), '0')
  }
  fields.gasLimit.value = '9007199254740992'
  assert.match(ui.validateValueExtend('gasLimit'), /range/)
  fields.value.value = '9007199254740992'
  assert.equal(ui.validateValue(), '', 'large transaction value stays a precise string')
  assert.equal(fields.value.value, '9007199254740992')
})

test('network changes clear balances immediately and discard out-of-order callbacks', () => {
  const ui = Object.create(Settings.prototype)
  const callbacks = []
  const option = { value: 'TTestAccount', textContent: 'old balance', isConnected: true }
  const web3 = { fullNode: { host: 'nile' } }
  ui.blockchain = { getProvider: () => 'injected', web3: () => web3, getBalanceInEther: (_, cb) => callbacks.push(cb) }
  ui.el = { querySelectorAll: () => [option] }
  ui.netUI = { textContent: 'Nile' }
  ui._balanceEpoch = 0; ui._balanceRequest = 0; ui._lastBalanceRateLimitAt = 0
  ui.renderAccountSummary = () => {}; ui.updateAccountSummary = () => {}
  ui.updateAccountBalances()
  callbacks.shift()(null, '100')
  assert.match(option.textContent, /100 trx/)
  ui.updateAccountBalances()
  const oldReply = callbacks.shift()
  ui.netUI.textContent = 'Shasta'
  ui.updateAccountBalances()
  assert.match(option.textContent, /— TRX/)
  callbacks.shift()(null, '25')
  oldReply(null, '999')
  assert.match(option.textContent, /25 trx/)
  ui.updateAccountBalances()
  callbacks.shift()(new Error('offline'))
  assert.match(option.textContent, /— TRX/)
  ui.netUI.textContent = 'Nile'
  ui.updateAccountBalances()
  ui._destroyed = true
  callbacks.shift()(null, '888')
  assert.doesNotMatch(option.textContent, /888/)
})

test('resource and permission summaries preserve unknowns, clamp exhaustion and support bigint', () => {
  assert.deepEqual(accountResourceSummary(null), { energy: '—', bandwidth: '—' })
  assert.deepEqual(accountResourceSummary({ EnergyLimit: 100, EnergyUsed: 120, freeNetLimit: 600, freeNetUsed: 100, NetLimit: 200 }), { energy: '0', bandwidth: '700' })
  assert.equal(accountResourceSummary({ EnergyLimit: '9007199254740993', EnergyUsed: 1 }).energy, '9007199254740992')
  assert.equal(accountPermissionSummary({}), null)
  assert.deepEqual(accountPermissionSummary({ address: 'TTest', owner_permission: { threshold: 2 }, active_permission: [{ id: 2 }, { id: 3 }] }), { ownerThreshold: 2, activeCount: 2 })
})

test('only explicit pre-broadcast cancellation is recorded as cancelled, not timeout or broadcast failure', () => {
  const history = require('../src/app/lib/tron-transaction-history')
  const values = new Map()
  global.window = { localStorage: { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) } }
  const context = { provider: 'injected', networkId: 'nile' }
  try {
    for (const [error, hash, expected] of [['Transaction cancelled: declined in wallet. Nothing was broadcast.', null, 'cancelled'], ['timed out', null, 'unknown'], ['Transaction cancelled: declined in wallet.', 'ab'.repeat(32), 'unknown']]) {
      const attempt = history.createTronTransactionAttempt(context)
      history.upsertTronTransactionHistory(attempt)
      if (hash) history.bindTronTransactionAttempt(attempt.id, hash)
      history.completeTronTransactionAttempt(attempt.id, {}, {}, context, error)
      const row = history.listTronTransactionHistory().find(row => row.id === attempt.id || row.attemptId === attempt.id)
      assert.equal(row.status, expected)
    }
  } finally { delete global.window }
})


test('resource and permission reads discard old-network and old-account responses', async () => {
  const ui = Object.create(Settings.prototype)
  const pending = []
  const rendered = []
  let selected = 'accountA'
  const web3 = { fullNode: { host: 'nile' }, trx: {
    getAccountResources: () => new Promise(resolve => pending.push(resolve)),
    getAccount: async address => ({ address, owner_permission: { threshold: 2 } })
  } }
  ui.blockchain = { getProvider: () => 'injected', web3: () => web3 }
  ui.el = { querySelector: () => ({ value: selected }) }
  ui._balanceEpoch = 0
  ui.renderAccountSummary = (...args) => rendered.push(args)
  const old = ui.updateAccountSummary()
  web3.fullNode.host = 'shasta'
  const current = ui.updateAccountSummary()
  pending[1]({ EnergyLimit: 30 })
  await current
  pending[0]({ EnergyLimit: 999 })
  await old
  assert.equal(rendered.length, 1)
  assert.equal(rendered[0][0].EnergyLimit, 30)
  assert.equal(rendered[0][1].address, 'accountA')
  const changed = ui.updateAccountSummary()
  selected = 'accountB'
  pending[2]({ EnergyLimit: 888 })
  await changed
  assert.equal(rendered.length, 1)
})


test('inactive Deploy & Run notifications cannot poison a successful network probe', () => {
  const source = fs.readFileSync(require.resolve('../src/app/udapp/run-tab.js'), 'utf8')
  const code = source.slice(source.indexOf('    this._publishEnvironmentChanged ='), source.indexOf('    this._onBlockchainContextChanged ='))
  const host = { blockchain: { getProvider: () => 'injected' }, emit: () => { throw new Error('plugin inactive') } }
  // Execute the real event boundary without booting the unrelated IDE panels.
  vm.runInNewContext('(function () {' + code + '}).call(host)', { host, console: { debug () {} } })
  assert.doesNotThrow(() => host._publishEnvironmentChanged({ network: { id: 'nile', name: 'TRON' } }))
  const emitted = []
  host.emit = (name, payload) => emitted.push([name, payload])
  host._publishEnvironmentChanged({ network: { id: 'shasta', name: 'TRON' } })
  assert.equal(emitted[0][0], 'environmentChanged')
  assert.equal(emitted[0][1].network.id, 'shasta')
})

const walletAdapter = require('../../../libs/remix-lib/src/execution/walletProviderAdapter.ts')
function connectionEventFixture (response) {
  const events = []
  const scope = {
    tronWeb: { defaultAddress: { base58: 'TAccount' } },
    tronLink: { ready: false, request: async () => { scope.tronLink.ready = true; return response } },
    CustomEvent: class {
      constructor (type, options) { this.type = type; this.detail = options.detail }
    },
    dispatchEvent: event => { events.push(event) }
  }
  walletAdapter.clearInjectedWalletConnectionGuard()
  return { scope, events }
}

test('fresh successful wallet requests notify other views, but cached accounts do not', async () => {
  for (const response of [['TAccount'], { code: 200 }, undefined]) {
    const { scope, events } = connectionEventFixture(response)
    assert.deepEqual(await walletAdapter.requestInjectedWalletAccounts(scope), ['TAccount'])
    assert.equal(events.length, 1)
    assert.equal(events[0].type, walletAdapter.INJECTED_WALLET_CONNECTED_EVENT)
    assert.equal(events[0].detail.provider, scope.tronLink)
    assert.equal(events[0].detail.account, 'TAccount')
    await walletAdapter.requestInjectedWalletAccounts(scope)
    assert.equal(events.length, 1, 'cached shortcut is not fresh liveness evidence')
  }
})

test('denied, empty and mismatched responses cannot announce a live wallet', async () => {
  for (const response of [{ code: 4001 }, { data: { code: 4100 } }, [], ['TOther'], '']) {
    const { scope, events } = connectionEventFixture(response)
    await walletAdapter.requestInjectedWalletAccounts(scope)
    assert.equal(events.length, 0)
  }
})

test('an old provider response cannot announce the replacement provider as live', async () => {
  const { scope, events } = connectionEventFixture(['TAccount'])
  scope.tronLink.request = async () => {
    scope.tronLink = { ready: true, request: async () => ['TAccount'] }
    return ['TAccount']
  }
  await walletAdapter.requestInjectedWalletAccounts(scope)
  assert.equal(events.length, 0)
})

test('failed or still-unready wallet requests do not emit successful connection events', async () => {
  const { scope, events } = connectionEventFixture(['TAccount'])
  scope.tronLink.request = async () => ['TAccount']
  await walletAdapter.requestInjectedWalletAccounts(scope)
  assert.equal(events.length, 0)
  scope.tronLink.request = async () => { throw new Error('User rejected the request.') }
  await assert.rejects(walletAdapter.requestInjectedWalletAccounts(scope), { code: 'WALLET_CONNECTION_REJECTED' })
  assert.equal(events.length, 0)
})

test('first-time TronLink approval waits for asynchronous tronWeb hydration before declaring failure', async () => {
  const events = []
  const listeners = {}
  const provider = {
    isTronLink: true,
    tronWeb: false,
    on: (name, fn) => { listeners[name] = (listeners[name] || []).concat(fn) },
    off: (name, fn) => { listeners[name] = (listeners[name] || []).filter(item => item !== fn) },
    request: async () => {
      setTimeout(() => {
        provider.tronWeb = { defaultAddress: { base58: 'THydratedAccount' } }
        ;(listeners.accountsChanged || []).forEach(fn => fn())
      }, 35)
      return ['THydratedAccount']
    }
  }
  const scope = {
    tron: provider,
    CustomEvent: class {
      constructor (type, options) { this.type = type; this.detail = options.detail }
    },
    dispatchEvent: event => { events.push(event) }
  }
  walletAdapter.clearInjectedWalletConnectionGuard()
  assert.deepEqual(await walletAdapter.requestInjectedWalletAccounts(scope), ['THydratedAccount'])
  assert.equal(events.length, 1)
  assert.equal(events[0].detail.account, 'THydratedAccount')

  // Verify the real top-header connectWallet handler waits for delayed hydration
  // rather than throwing WALLET_CONNECTION_REJECTED before udapp activates.
  const topHeaderPath = require.resolve('../../../libs/remix-ui/top-header/src/lib/top-header.js')
  const topHeaderSource = fs.readFileSync(topHeaderPath, 'utf8')
  const start = topHeaderSource.indexOf('  const connectWallet = async () => {')
  const end = topHeaderSource.indexOf('\n  const reconnectWallet = async () => {', start)
  assert.ok(start >= 0 && end > start)
  const connectBody = topHeaderSource.slice(start, end)
    .replace(/<I18nText\b[^>]*\/>/g, "'i18n'")

  const headerListeners = {}
  const headerProvider = {
    isTronLink: true,
    tronWeb: false,
    on: (name, fn) => { headerListeners[name] = (headerListeners[name] || []).concat(fn) },
    off: (name, fn) => { headerListeners[name] = (headerListeners[name] || []).filter(item => item !== fn) },
    request: async () => {
      setTimeout(() => {
        headerProvider.tronWeb = { defaultAddress: { base58: 'THeaderHydrated' } }
        ;(headerListeners.accountsChanged || []).forEach(fn => fn())
      }, 35)
      return ['THeaderHydrated']
    }
  }
  const fakeWindow = { tron: headerProvider, setTimeout, clearTimeout, setInterval, clearInterval }
  const states = []
  const errors = []
  const pluginCalls = []
  let boundListenersCount = 0
  // eslint-disable-next-line no-new-func
  const runConnect = new Function(
    'window', 'walletProviderAdapter', 'WALLET_ERROR_MESSAGES', 'WALLET_LIVENESS_TIMEOUT_MS', 'WALLET_CONNECT_TIMEOUT_MS',
    'walletConnectInFlightRef', 'setWalletConnectInFlight', 'walletManuallyDisconnectedRef', 'invalidateWalletBridgeProbe',
    'setWalletManuallyDisconnected', 'setWalletMenuOpen', 'bindWalletProviderListeners', 'ensureWalletProviderListeners',
    'getInjectedWallet', 'getInjectedWalletAccount', 'getInjectedWalletNetwork', 'requestTronAccountsWithTimeout',
    'walletBridgeDeadRef', 'walletProbedProviderRef', 'walletWasConnectedRef', 'noteWalletProviderAlive',
    'setWalletState', 'setWalletConnectPrompt', 'normalizeTronLinkErrorMessage', 'message', 'plugin',
    connectBody + '\nreturn connectWallet()'
  )
  await runConnect(
    fakeWindow,
    walletAdapter,
    { WALLET_CONNECTION_REJECTED: 'TronLink did not connect.', WALLET_UNAUTHORIZED: 'Unlock TronLink', WALLET_UNKNOWN_ERROR: 'Unknown', WALLET_CAPABILITY_MISSING: 'Missing', WALLET_NO_ACCOUNT: 'No account' },
    8000,
    60000,
    { current: false },
    () => {},
    { current: false },
    () => {},
    () => {},
    () => {},
    () => {},
    () => { boundListenersCount += 1 },
    () => walletAdapter.getInjectedWalletProvider(fakeWindow),
    () => {
      const injected = walletAdapter.getInjectedWalletProvider(fakeWindow)
      return injected.tronWeb && injected.tronWeb.defaultAddress && injected.tronWeb.defaultAddress.base58
    },
    async () => 'Mainnet',
    (tronLink, method) => tronLink.request({ method }),
    { current: false },
    { current: null },
    { current: false },
    () => {},
    state => states.push(state),
    () => {},
    err => err.message,
    { error: msg => errors.push(msg) },
    {
      appManager: { isActive: async () => true, activatePlugin: async () => {} },
      call: async (name, method) => {
        pluginCalls.push([name, method])
        if (name === 'udapp' && method === 'connectInjectedTronWeb') return { connected: true, account: 'THeaderHydrated' }
        return null
      }
    }
  )
  assert.deepEqual(errors, [], 'delayed hydration after approval must not surface a false error toast')
  assert.ok(pluginCalls.some(([name, method]) => name === 'udapp' && method === 'connectInjectedTronWeb'), 'connectWallet must proceed to switch Deploy & Run to Injected TronWeb')
  assert.equal(boundListenersCount, 1, 'listeners rebind once hydrated tronWeb arrives')
  assert.equal(states[states.length - 1].status, 'connected')
  assert.equal(states[states.length - 1].account, 'THeaderHydrated')
})
