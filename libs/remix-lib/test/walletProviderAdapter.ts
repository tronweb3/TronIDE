'use strict'
import tape from 'tape'
import {
  clearInjectedWalletConnectionGuard,
  getInjectedWalletProvider,
  getInjectedWalletRequestMethod,
  getInjectedWalletStatus,
  isExplicitWalletDenialResponse,
  isLikelyWalletApprovalResponse,
  normalizeWalletError,
  requestInjectedWalletAccounts,
  waitForInjectedWalletAccount,
  WALLET_ERROR_CODES,
  WALLET_ERROR_MESSAGES,
  WALLET_STATUS
} from '../src/execution/walletProviderAdapter'

tape('walletProviderAdapter classifies injected TronLink status', function (t) {
  t.plan(7)

  t.equal(getInjectedWalletStatus({}), WALLET_STATUS.unavailable)
  t.equal(getInjectedWalletStatus({ tronLink: { ready: false }, tronWeb: { defaultAddress: {} } }), WALLET_STATUS.unauthorized)
  t.equal(getInjectedWalletStatus({ tronLink: { ready: true }, tronWeb: { defaultAddress: {} } }), WALLET_STATUS.locked)
  t.equal(getInjectedWalletStatus({ tronLink: { ready: true }, tronWeb: { defaultAddress: { base58: 'TAccount' } } }), WALLET_STATUS.connected)
  t.equal(getInjectedWalletStatus({ tron: { isTronLink: true, request: async () => [], tronWeb: false } }), WALLET_STATUS.unauthorized)
  t.equal(getInjectedWalletStatus({ tron: { isTronLink: true, request: async () => [], tronWeb: { defaultAddress: { base58: 'TModern' } } } }), WALLET_STATUS.connected)
  t.equal(getInjectedWalletRequestMethod({ tron: {} }, null), 'tron_requestAccounts')
})

tape('walletProviderAdapter resolves modern window.tron and requests accounts through the current API', async function (t) {
  t.plan(5)
  clearInjectedWalletConnectionGuard()
  const requestedMethods: string[] = []
  const provider: any = {
    isTronLink: true,
    tronWeb: false,
    request: async ({ method }: { method: string }) => {
      requestedMethods.push(method)
      provider.tronWeb = { defaultAddress: { base58: 'TModern' } }
      return ['TModern']
    }
  }
  const scope = { tron: provider }
  const injected = getInjectedWalletProvider(scope)
  t.equal(injected.tronLink, provider)
  t.equal(injected.tronWeb, null)
  t.equal(injected.requestAccountsMethod, 'eth_requestAccounts')
  t.deepEqual(await requestInjectedWalletAccounts(scope), ['TModern'])
  t.deepEqual(requestedMethods, ['eth_requestAccounts'])
  clearInjectedWalletConnectionGuard()
})

tape('walletProviderAdapter discovers TronLink through TIP-6963', function (t) {
  t.plan(4)
  const listeners: Record<string, Array<(event: any) => void>> = {}
  const provider = { isTronLink: true, request: async () => [], tronWeb: false }
  const scope: any = {
    // Simulate another wallet winning the legacy global. TIP-6963 must still
    // keep TronLink on the modern request method.
    tron: { request: async () => [], isOtherWallet: true },
    Event: class { type: string; constructor (type: string) { this.type = type } },
    addEventListener: (name: string, listener: (event: any) => void) => {
      listeners[name] = listeners[name] || []
      listeners[name].push(listener)
    },
    dispatchEvent: (event: any) => {
      if (event.type === 'TIP6963:requestProvider') {
        ;(listeners['TIP6963:announceProvider'] || []).forEach((listener) => listener({
          detail: { info: { name: 'TronLink', rdns: 'org.tronlink' }, provider }
        }))
      }
    }
  }
  const injected = getInjectedWalletProvider(scope)
  t.equal(injected.tronLink, provider)
  t.equal(injected.requestAccountsMethod, 'eth_requestAccounts')
  t.equal(getInjectedWalletRequestMethod(scope, provider), 'eth_requestAccounts')
  t.equal(getInjectedWalletStatus(scope), WALLET_STATUS.unauthorized)
})

tape('walletProviderAdapter normalizes provider errors for user-facing text', function (t) {
  t.plan(12)

  t.deepEqual(
    normalizeWalletError({ code: 4001, message: 'User rejected the request.' }),
    {
      code: WALLET_ERROR_CODES.WALLET_CONNECTION_REJECTED,
      message: WALLET_ERROR_MESSAGES.WALLET_CONNECTION_REJECTED,
      originalError: { code: 4001, message: 'User rejected the request.' }
    }
  )
  t.equal(normalizeWalletError(new Error('Wallet is locked')).message, WALLET_ERROR_MESSAGES.WALLET_LOCKED)
  t.equal(normalizeWalletError(new Error('Request timed out')).code, WALLET_ERROR_CODES.WALLET_REQUEST_TIMEOUT)
  t.equal(normalizeWalletError(new Error('accounts changed during request')).code, WALLET_ERROR_CODES.WALLET_ACCOUNT_CHANGED)
  t.equal(normalizeWalletError(new Error('wrong network selected')).code, WALLET_ERROR_CODES.WALLET_WRONG_NETWORK)
  t.equal(normalizeWalletError(new Error('chainChanged event received')).code, WALLET_ERROR_CODES.WALLET_NETWORK_CHANGED)
  t.equal(normalizeWalletError({ code: 4200, message: 'method is unsupported' }).code, WALLET_ERROR_CODES.WALLET_CAPABILITY_MISSING)
  t.equal(normalizeWalletError(new Error('invalid address format')).message, WALLET_ERROR_MESSAGES.WALLET_ADDRESS_INVALID)
  t.equal(normalizeWalletError(new Error('sign transaction rejected by user')).code, WALLET_ERROR_CODES.WALLET_SIGN_REJECTED)
  t.equal(normalizeWalletError(new Error('sign transaction timed out')).code, WALLET_ERROR_CODES.WALLET_SIGN_TIMEOUT)
  t.equal(normalizeWalletError(new Error('sendRawTransaction broadcast failed')).code, WALLET_ERROR_CODES.WALLET_BROADCAST_FAILED)
  t.equal(normalizeWalletError({ foo: 'bar' }).message, '{"foo":"bar"}')
})

tape('walletProviderAdapter guards duplicate connect requests', async function (t) {
  t.plan(3)

  let requestCount = 0
  const scope = {
    tronWeb: { defaultAddress: { base58: '' } },
    tronLink: {
      ready: false,
      request: async () => {
        requestCount++
        await new Promise((resolve) => setTimeout(resolve, 10))
        scope.tronLink.ready = true
        scope.tronWeb.defaultAddress.base58 = 'TConnected'
      }
    }
  }

  const [first, second] = await Promise.all([
    requestInjectedWalletAccounts(scope),
    requestInjectedWalletAccounts(scope)
  ])

  t.equal(requestCount, 1)
  t.deepEqual(first, ['TConnected'])
  t.deepEqual(second, ['TConnected'])
})

tape('walletProviderAdapter times out a wedged tron_requestAccounts so the guard cannot wedge', async function (t) {
  t.plan(1)
  // Regression for 1001b5d53: a dead/zombie bridge whose tron_requestAccounts
  // never settles must reject with a timeout (releasing the connection guard for
  // a retry) instead of hanging forever. Inject scope.setTimeout so the timeout
  // fires immediately rather than waiting the real 60s.
  clearInjectedWalletConnectionGuard()
  const scope: any = {
    setTimeout: (fn: () => void) => { fn(); return 1 },
    clearTimeout: () => {},
    tronWeb: { defaultAddress: { base58: '' } },
    tronLink: { ready: false, request: () => new Promise(() => {}) } // never settles
  }
  try {
    await requestInjectedWalletAccounts(scope)
    t.fail('a never-settling request should reject, not hang')
  } catch (error: any) {
    t.equal(error.code, WALLET_ERROR_CODES.WALLET_REQUEST_TIMEOUT, 'wedged request rejects with a timeout')
  }
  clearInjectedWalletConnectionGuard()
})

tape('walletProviderAdapter waits for delayed tronWeb hydration after first-time approval and fails fast on explicit denials', async function (t) {
  t.plan(7)
  clearInjectedWalletConnectionGuard()

  t.equal(isExplicitWalletDenialResponse([]), true)
  t.equal(isExplicitWalletDenialResponse({ code: 4001 }), true)
  t.equal(isExplicitWalletDenialResponse({ code: 200 }), false)
  t.equal(isLikelyWalletApprovalResponse(['TDelayed']), true)
  t.equal(isLikelyWalletApprovalResponse({ code: 200 }), true)

  const listeners: Record<string, Array<() => void>> = {}
  const provider: any = {
    isTronLink: true,
    tronWeb: false,
    on: (name: string, fn: () => void) => {
      listeners[name] = listeners[name] || []
      listeners[name].push(fn)
    },
    off: (name: string, fn: () => void) => {
      listeners[name] = (listeners[name] || []).filter((entry) => entry !== fn)
    },
    request: async () => {
      setTimeout(() => {
        provider.tronWeb = { defaultAddress: { base58: 'TDelayedHydration' } }
        ;(listeners.accountsChanged || []).forEach((fn) => fn())
      }, 40)
      return ['TDelayedHydration']
    }
  }
  const scope: any = { tron: provider }
  t.deepEqual(await requestInjectedWalletAccounts(scope), ['TDelayedHydration'])

  // Explicit denial resolves immediately without waiting for hydration.
  clearInjectedWalletConnectionGuard()
  const deniedScope: any = {
    tron: {
      isTronLink: true,
      tronWeb: false,
      request: async () => []
    }
  }
  const start = Date.now()
  try {
    await requestInjectedWalletAccounts(deniedScope)
    t.fail('empty denial must still reject')
  } catch (error: any) {
    t.ok(error.code === WALLET_ERROR_CODES.WALLET_UNAUTHORIZED && Date.now() - start < 250, 'explicit denial rejects immediately without waiting')
  }
  await waitForInjectedWalletAccount({}, 10)
  clearInjectedWalletConnectionGuard()
})
