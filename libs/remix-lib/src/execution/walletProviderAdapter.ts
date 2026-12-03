export const WALLET_STATUS = {
  unavailable: 'unavailable',
  locked: 'locked',
  unauthorized: 'unauthorized',
  connecting: 'connecting',
  connected: 'connected',
  disconnected: 'disconnected',
  wrongNetwork: 'wrongNetwork',
  error: 'error'
} as const

export const WALLET_ERROR_CODES = {
  WALLET_DISCONNECTED: 'WALLET_DISCONNECTED',
  WALLET_CONNECTION_REJECTED: 'WALLET_CONNECTION_REJECTED',
  USER_REJECTED: 'USER_REJECTED',
  WALLET_LOCKED: 'WALLET_LOCKED',
  WALLET_UNAUTHORIZED: 'WALLET_UNAUTHORIZED',
  WALLET_REQUEST_TIMEOUT: 'WALLET_REQUEST_TIMEOUT',
  WALLET_UNAVAILABLE: 'WALLET_UNAVAILABLE',
  WALLET_ACCOUNT_CHANGED: 'WALLET_ACCOUNT_CHANGED',
  WALLET_NETWORK_CHANGED: 'WALLET_NETWORK_CHANGED',
  WALLET_WRONG_NETWORK: 'WALLET_WRONG_NETWORK',
  WALLET_CAPABILITY_MISSING: 'WALLET_CAPABILITY_MISSING',
  WALLET_ADDRESS_INVALID: 'WALLET_ADDRESS_INVALID',
  WALLET_SIGN_REJECTED: 'WALLET_SIGN_REJECTED',
  WALLET_SIGN_TIMEOUT: 'WALLET_SIGN_TIMEOUT',
  WALLET_BROADCAST_FAILED: 'WALLET_BROADCAST_FAILED',
  WALLET_UNKNOWN_ERROR: 'WALLET_UNKNOWN_ERROR'
} as const

export const WALLET_ERROR_MESSAGES = {
  [WALLET_ERROR_CODES.WALLET_DISCONNECTED]: 'TronLink disconnected. Reconnect to continue.',
  [WALLET_ERROR_CODES.WALLET_CONNECTION_REJECTED]: 'Connection request was rejected.',
  [WALLET_ERROR_CODES.USER_REJECTED]: 'Confirmation declined by user.',
  [WALLET_ERROR_CODES.WALLET_LOCKED]: 'Unlock TronLink and try again.',
  // A locked wallet and an unauthorized site are indistinguishable from the
  // page (TronLink reports ready=false with no address in both cases), so
  // this message covers both states (TC-WAL-002/003).
  [WALLET_ERROR_CODES.WALLET_UNAUTHORIZED]: 'Unlock TronLink and approve this site.',
  [WALLET_ERROR_CODES.WALLET_REQUEST_TIMEOUT]: 'TronLink timed out. Try again.',
  [WALLET_ERROR_CODES.WALLET_UNAVAILABLE]: 'TronLink is not available in this browser.',
  [WALLET_ERROR_CODES.WALLET_ACCOUNT_CHANGED]: 'TronLink account changed. Reconnect to continue.',
  [WALLET_ERROR_CODES.WALLET_NETWORK_CHANGED]: 'TronLink network changed. Review the selected network.',
  [WALLET_ERROR_CODES.WALLET_WRONG_NETWORK]: 'Wallet network does not match the selected TronIDE environment.',
  [WALLET_ERROR_CODES.WALLET_CAPABILITY_MISSING]: 'This wallet action is unsupported. Update TronLink or use another provider.',
  [WALLET_ERROR_CODES.WALLET_ADDRESS_INVALID]: 'The wallet address is invalid. Reconnect TronLink.',
  [WALLET_ERROR_CODES.WALLET_SIGN_REJECTED]: 'Transaction signature was rejected by the wallet.',
  [WALLET_ERROR_CODES.WALLET_SIGN_TIMEOUT]: 'Transaction signature timed out. Try again.',
  [WALLET_ERROR_CODES.WALLET_BROADCAST_FAILED]: 'Transaction broadcast failed. Check the wallet network and try again.',
  [WALLET_ERROR_CODES.WALLET_UNKNOWN_ERROR]: 'Wallet request failed. Try again.'
} as const

export type WalletStatus = typeof WALLET_STATUS[keyof typeof WALLET_STATUS]
export type WalletErrorCode = typeof WALLET_ERROR_CODES[keyof typeof WALLET_ERROR_CODES]

export interface NormalizedWalletError {
  code: WalletErrorCode
  message: string
  originalError?: unknown
}

// TronLink's tron_requestAccounts never settles when the bridge is dead — the
// extension was disabled or removed but window.tronLink / window.tronWeb still
// linger on the page until a reload. Without a bound the request hangs forever,
// so the module-level pendingConnectionRequest guard below never clears and
// every later caller (askPermission → connectInjectedTronWeb sign/deploy) is
// handed the same stuck promise. Cap the wait so the guard always releases and
// the connection can be retried (mirrors top-header's requestTronAccountsWithTimeout).
const WALLET_CONNECT_TIMEOUT_MS = 60000
const WALLET_HYDRATION_TIMEOUT_MS = 2500
const WALLET_HYDRATION_POLL_MS = 50
export const INJECTED_WALLET_CONNECTED_EVENT = 'tronideInjectedWalletConnected'

let pendingConnectionRequest: Promise<string[]> | null = null

const TIP6963_ANNOUNCE_EVENT = 'TIP6963:announceProvider'
const TIP6963_REQUEST_EVENT = 'TIP6963:requestProvider'
const TIP6963_PROVIDER_KEY = '__tronideTip6963Provider'
const TIP6963_DISCOVERY_KEY = '__tronideTip6963DiscoveryInstalled'
const TIP6963_LAST_REQUEST_KEY = '__tronideTip6963LastRequestAt'

function looksLikeTronLinkProvider (provider: any, info?: any): boolean {
  if (!provider || typeof provider.request !== 'function') return false
  if (provider.isTronLink === true) return true
  const identity = [info?.name, info?.rdns, info?.uuid].filter(Boolean).join(' ')
  return /tronlink/i.test(identity)
}

// Modern TronLink exposes window.tron and announces itself through TIP-6963.
// Install the listener lazily so Node consumers remain side-effect free, then
// request an announcement. The dispatch is throttled because status polling can
// call getInjectedWalletProvider every few seconds.
export function installTip6963ProviderDiscovery (scope: any = typeof window !== 'undefined' ? window : undefined): any {
  if (!scope || typeof scope.addEventListener !== 'function' || typeof scope.dispatchEvent !== 'function') return null
  if (!scope[TIP6963_DISCOVERY_KEY]) {
    const onProvider = (event: any) => {
      const detail = event && event.detail
      const provider = detail && detail.provider
      if (looksLikeTronLinkProvider(provider, detail && detail.info)) scope[TIP6963_PROVIDER_KEY] = provider
    }
    scope.addEventListener(TIP6963_ANNOUNCE_EVENT, onProvider)
    scope[TIP6963_DISCOVERY_KEY] = true
  }
  const now = Date.now()
  if (!scope[TIP6963_PROVIDER_KEY] && now - Number(scope[TIP6963_LAST_REQUEST_KEY] || 0) >= 1000) {
    scope[TIP6963_LAST_REQUEST_KEY] = now
    try {
      const EventConstructor = scope.Event || (typeof Event !== 'undefined' ? Event : null)
      if (EventConstructor) scope.dispatchEvent(new EventConstructor(TIP6963_REQUEST_EVENT))
    } catch (error) { /* discovery remains best effort */ }
  }
  return scope[TIP6963_PROVIDER_KEY] || null
}

export function getInjectedWalletRequestMethod (scope: any = typeof window !== 'undefined' ? window : undefined, provider?: any): string {
  if (!scope) return 'tron_requestAccounts'
  const activeProvider = provider !== undefined ? provider : getInjectedWalletProvider(scope).tronLink
  const announcedProvider = scope[TIP6963_PROVIDER_KEY]
  const windowProvider = looksLikeTronLinkProvider(scope.tron) ? scope.tron : null
  // TIP-6963 is specifically designed for multi-wallet pages where another
  // extension can own window.tron. Treat the announced TronLink provider as
  // modern even when it is not the same object as window.tron.
  return activeProvider && (activeProvider === announcedProvider || activeProvider === windowProvider)
    ? 'eth_requestAccounts'
    : 'tron_requestAccounts'
}

function requestAccountsWithTimeout (tronLink: any, scope: any, timeoutMs = WALLET_CONNECT_TIMEOUT_MS, method = 'tron_requestAccounts'): Promise<unknown> {
  const setTimer = (scope && scope.setTimeout) || (typeof setTimeout !== 'undefined' ? setTimeout : undefined)
  const clearTimer = (scope && scope.clearTimeout) || (typeof clearTimeout !== 'undefined' ? clearTimeout : undefined)
  return new Promise((resolve, reject) => {
    let settled = false
    const timer = setTimer
      ? setTimer(() => {
        if (settled) return
        settled = true
        reject(createWalletError(WALLET_ERROR_CODES.WALLET_REQUEST_TIMEOUT))
      }, timeoutMs)
      : undefined
    Promise.resolve()
      .then(() => tronLink.request({ method }))
      .then((value: unknown) => { if (settled) return; settled = true; if (clearTimer && timer !== undefined) clearTimer(timer); resolve(value) })
      .catch((error: unknown) => { if (settled) return; settled = true; if (clearTimer && timer !== undefined) clearTimer(timer); reject(error) })
  })
}

export function getInjectedWalletProvider (scope: any = typeof window !== 'undefined' ? window : undefined) {
  if (!scope) return { tronLink: null, tronWeb: null, requestAccountsMethod: 'tron_requestAccounts' }
  const announcedProvider = installTip6963ProviderDiscovery(scope)
  const windowProvider = looksLikeTronLinkProvider(scope.tron) ? scope.tron : null
  const modernProvider = announcedProvider || windowProvider
  const legacyProvider = scope.tronLink || null
  const tronLink = modernProvider || legacyProvider
  const tronWeb = modernProvider
    ? (modernProvider.tronWeb || null)
    : (scope.tronWeb || legacyProvider?.tronWeb || null)
  return {
    tronLink,
    tronWeb,
    requestAccountsMethod: getInjectedWalletRequestMethod(scope, tronLink)
  }
}

export function getInjectedWalletStatus (scope: any = typeof window !== 'undefined' ? window : undefined): WalletStatus {
  const { tronLink, tronWeb } = getInjectedWalletProvider(scope)
  if (!tronLink) return WALLET_STATUS.unavailable
  if (!tronWeb) return WALLET_STATUS.unauthorized

  const account = tronWeb.defaultAddress && tronWeb.defaultAddress.base58
  if (tronLink.ready !== false && account) return WALLET_STATUS.connected
  if (tronLink.ready === false && account) return WALLET_STATUS.disconnected
  if (tronLink.ready === false) return WALLET_STATUS.unauthorized
  if (!account) return WALLET_STATUS.locked
  return WALLET_STATUS.error
}

export function clearInjectedWalletConnectionGuard () {
  pendingConnectionRequest = null
}

export function isExplicitWalletDenialResponse (response: any): boolean {
  if (response === '') return true
  if (Array.isArray(response)) return response.length === 0
  if (response && typeof response === 'object') {
    const code = response.code != null ? response.code : (response.data && response.data.code)
    if (code != null && String(code) !== '200') return true
    if (code == null && response.message === '') return true
  }
  return false
}

export function isLikelyWalletApprovalResponse (response: any): boolean {
  if (Array.isArray(response)) return response.some((entry) => typeof entry === 'string' && entry.trim().length > 0)
  if (response && typeof response === 'object') {
    const code = response.code != null ? response.code : (response.data && response.data.code)
    if (String(code) === '200') return true
  }
  return false
}

// On a first-time site authorization, real TronLink can resolve
// eth_requestAccounts / tron_requestAccounts before its content script finishes
// hydrating provider.tronWeb.defaultAddress.base58. Listen for wallet update
// events and poll briefly so an approved first connect is not misreported as
// rejected while still failing fast on explicit denials.
export function waitForInjectedWalletAccount (
  scope: any = typeof window !== 'undefined' ? window : undefined,
  timeoutMs = WALLET_HYDRATION_TIMEOUT_MS,
  pollIntervalMs = WALLET_HYDRATION_POLL_MS
): Promise<string> {
  const readAccount = () => {
    const { tronWeb } = getInjectedWalletProvider(scope)
    return (tronWeb && tronWeb.defaultAddress && tronWeb.defaultAddress.base58) || ''
  }
  const immediate = readAccount()
  if (immediate || !scope || timeoutMs <= 0) return Promise.resolve(immediate)

  const setTimer = typeof scope.setTimeout === 'function' ? scope.setTimeout.bind(scope) : (typeof setTimeout === 'function' ? setTimeout : null)
  const clearTimer = typeof scope.clearTimeout === 'function' ? scope.clearTimeout.bind(scope) : (typeof clearTimeout === 'function' ? clearTimeout : null)
  const setInt = typeof scope.setInterval === 'function' ? scope.setInterval.bind(scope) : (typeof setInterval === 'function' ? setInterval : null)
  const clearInt = typeof scope.clearInterval === 'function' ? scope.clearInterval.bind(scope) : (typeof clearInterval === 'function' ? clearInterval : null)
  if (!setTimer) return Promise.resolve('')

  return new Promise((resolve) => {
    let settled = false
    let timeoutId: any
    let intervalId: any
    const removers: Array<() => void> = []

    const finish = (account: string) => {
      if (settled) return
      settled = true
      if (clearTimer && timeoutId !== undefined) clearTimer(timeoutId)
      if (clearInt && intervalId !== undefined) clearInt(intervalId)
      removers.forEach((remove) => { try { remove() } catch (e) { /* cleanup remains best effort */ } })
      resolve(account)
    }

    const check = () => {
      const account = readAccount()
      if (account) finish(account)
    }

    if (typeof scope.addEventListener === 'function' && typeof scope.removeEventListener === 'function') {
      const onWindowEvent = () => check()
      scope.addEventListener('message', onWindowEvent)
      scope.addEventListener('tronLink#initialized', onWindowEvent)
      removers.push(() => {
        scope.removeEventListener('message', onWindowEvent)
        scope.removeEventListener('tronLink#initialized', onWindowEvent)
      })
    }

    const { tronLink } = getInjectedWalletProvider(scope)
    if (tronLink && typeof tronLink.on === 'function') {
      const onProviderEvent = () => check()
      ;['accountsChanged', 'connect'].forEach((eventName) => {
        try {
          tronLink.on(eventName, onProviderEvent)
          if (typeof tronLink.off === 'function') {
            removers.push(() => tronLink.off(eventName, onProviderEvent))
          } else if (typeof tronLink.removeListener === 'function') {
            removers.push(() => tronLink.removeListener(eventName, onProviderEvent))
          }
        } catch (e) { /* listener registration remains best effort */ }
      })
    }

    check()
    if (settled) return

    if (setInt) intervalId = setInt(check, pollIntervalMs)
    timeoutId = setTimer(() => finish(readAccount()), timeoutMs)
  })
}

export async function requestInjectedWalletAccounts (scope: any = typeof window !== 'undefined' ? window : undefined): Promise<string[]> {
  const { tronLink, tronWeb, requestAccountsMethod } = getInjectedWalletProvider(scope)
  if (!tronLink) throw createWalletError(WALLET_ERROR_CODES.WALLET_UNAVAILABLE)

  const account = tronWeb && tronWeb.defaultAddress && tronWeb.defaultAddress.base58
  if (tronLink.ready !== false && account) return [account]
  if (pendingConnectionRequest) return pendingConnectionRequest

  pendingConnectionRequest = Promise.resolve()
    .then(async () => {
      if (!tronLink.request) throw createWalletError(WALLET_ERROR_CODES.WALLET_UNAVAILABLE)
      const response: any = await requestAccountsWithTimeout(tronLink, scope, WALLET_CONNECT_TIMEOUT_MS, requestAccountsMethod)
      // Modern providers replace `provider.tronWeb` from false to a live
      // instance after authorization, and real TronLink can hydrate it
      // asynchronously right after the request promise resolves.
      let connectedProvider = getInjectedWalletProvider(scope)
      let connectedTronWeb = connectedProvider.tronWeb
      let connectedAccount = connectedTronWeb && connectedTronWeb.defaultAddress && connectedTronWeb.defaultAddress.base58
      if (!connectedAccount && !isExplicitWalletDenialResponse(response)) {
        const waitMs = isLikelyWalletApprovalResponse(response) ? WALLET_HYDRATION_TIMEOUT_MS : 500
        connectedAccount = await waitForInjectedWalletAccount(scope, waitMs)
        connectedProvider = getInjectedWalletProvider(scope)
        connectedTronWeb = connectedProvider.tronWeb
      }
      if (!connectedAccount) throw createWalletError(WALLET_ERROR_CODES.WALLET_UNAUTHORIZED)
      const responseCode = response && (response.code ?? response.data?.code)
      const approved = Array.isArray(response)
        ? response.includes(connectedAccount)
        : String(responseCode) === '200' || (response == null && tronLink.ready === true)
      // The environment selector can prove a previously timed-out bridge live
      // without a provider-emitted connect event. Notify the header only after
      // a fresh successful round-trip, never from a cached account or old provider.
      if (approved && connectedProvider.tronLink === tronLink && tronLink.ready !== false && typeof scope?.CustomEvent === 'function' && typeof scope?.dispatchEvent === 'function') {
        scope.dispatchEvent(new scope.CustomEvent(INJECTED_WALLET_CONNECTED_EVENT, { detail: { provider: tronLink, account: connectedAccount } }))
      }
      return [connectedAccount]
    })
    .catch((error) => {
      throw createWalletError(normalizeWalletError(error).code, error)
    })
    .finally(() => {
      pendingConnectionRequest = null
    })

  return pendingConnectionRequest
}

export function createWalletError (code: WalletErrorCode, originalError?: unknown): Error & NormalizedWalletError {
  const normalized = normalizeWalletError(originalError || code)
  const finalCode = code || normalized.code
  const error = new Error(WALLET_ERROR_MESSAGES[finalCode] || normalized.message) as Error & NormalizedWalletError
  error.code = finalCode
  error.originalError = originalError
  return error
}

// Bound an injected-provider call that can hang forever against a zombie bridge
// (the extension was disabled/removed but window.tronWeb lingers, so the signing
// popup never answers and the await never settles). A hang rejects with a wallet
// timeout error — which the caller surfaces, clearing any stuck "pending…" /
// "Signing…" / blank-balance state so the user can retry — while a normal, fast
// call passes straight through. Timeouts are generous so a real slow op (an
// interactive signature, a congested node) is never cut short; only a genuinely
// dead bridge trips them. Shared by the injected provider and txRunner.
export const WALLET_SIGN_TIMEOUT_MS = 120000 // interactive: the user approves in the popup
export const WALLET_NODE_TIMEOUT_MS = 90000 // non-interactive node calls (balance, build, broadcast)

export function withWalletTimeout (operation: Promise<any>, timeoutMs: number, timeoutCode: WalletErrorCode): Promise<any> {
  let timer: ReturnType<typeof setTimeout>
  const timeout = new Promise<any>((resolve, reject) => {
    timer = setTimeout(() => reject(createWalletError(timeoutCode)), timeoutMs)
  })
  return Promise.race([operation, timeout]).finally(() => clearTimeout(timer))
}

export function normalizeWalletError (errorLike: any): NormalizedWalletError {
  if (errorLike && errorLike.code && WALLET_ERROR_MESSAGES[errorLike.code]) {
    return { code: errorLike.code, message: WALLET_ERROR_MESSAGES[errorLike.code], originalError: errorLike }
  }

  const rawMessage = extractWalletMessage(errorLike)
  const knownMessageCode = (Object.keys(WALLET_ERROR_MESSAGES) as WalletErrorCode[]).find((code) => WALLET_ERROR_MESSAGES[code] === rawMessage)
  if (knownMessageCode) {
    return { code: knownMessageCode, message: WALLET_ERROR_MESSAGES[knownMessageCode], originalError: errorLike }
  }
  const message = rawMessage.toLowerCase()
  const providerCode = typeof errorLike?.code === 'number' || typeof errorLike?.code === 'string' ? String(errorLike.code) : ''

  if (
    message.includes('sign') &&
    (providerCode === '4001' || message.includes('user rejected') || message.includes('rejected') || message.includes('declined') || message.includes('cancel'))
  ) {
    return toNormalizedError(WALLET_ERROR_CODES.WALLET_SIGN_REJECTED, errorLike)
  }

  if (message.includes('sign') && (message.includes('timeout') || message.includes('timed out'))) {
    return toNormalizedError(WALLET_ERROR_CODES.WALLET_SIGN_TIMEOUT, errorLike)
  }

  if (
    message.includes('broadcast') ||
    message.includes('sendrawtransaction') ||
    message.includes('send raw transaction') ||
    message.includes('transaction broadcast')
  ) {
    return toNormalizedError(WALLET_ERROR_CODES.WALLET_BROADCAST_FAILED, errorLike)
  }

  if (providerCode === '4001' || message.includes('user rejected') || message.includes('connection request was rejected') || message.includes('cancel')) {
    return toNormalizedError(WALLET_ERROR_CODES.WALLET_CONNECTION_REJECTED, errorLike)
  }

  if (message.includes('confirmation declined') || message.includes('declined by user') || message.includes('signature declined')) {
    return toNormalizedError(WALLET_ERROR_CODES.USER_REJECTED, errorLike)
  }

  if (message.includes('unlock') || message.includes('locked')) {
    return toNormalizedError(WALLET_ERROR_CODES.WALLET_LOCKED, errorLike)
  }

  if (message.includes('unauthorized') || message.includes('not authorized') || message.includes('connect tronlink')) {
    return toNormalizedError(WALLET_ERROR_CODES.WALLET_UNAUTHORIZED, errorLike)
  }

  if (message.includes('timeout') || message.includes('timed out')) {
    return toNormalizedError(WALLET_ERROR_CODES.WALLET_REQUEST_TIMEOUT, errorLike)
  }

  if (message.includes('disconnected') || message.includes('wallet_disconnected') || message === 'wallet disconnected') {
    return toNormalizedError(WALLET_ERROR_CODES.WALLET_DISCONNECTED, errorLike)
  }

  if (message.includes('account changed') || message.includes('accounts changed') || message.includes('selected account') || message.includes('active account')) {
    return toNormalizedError(WALLET_ERROR_CODES.WALLET_ACCOUNT_CHANGED, errorLike)
  }

  if (message.includes('wrong network') || message.includes('network mismatch') || message.includes('mismatched network') || message.includes('invalid network')) {
    return toNormalizedError(WALLET_ERROR_CODES.WALLET_WRONG_NETWORK, errorLike)
  }

  if (message.includes('network changed') || message.includes('chain changed') || message.includes('chainchanged') || message.includes('chainid changed') || message.includes('chain id changed')) {
    return toNormalizedError(WALLET_ERROR_CODES.WALLET_NETWORK_CHANGED, errorLike)
  }

  if (message.includes('unsupported') || message.includes('not supported') || message.includes('method not found') || providerCode === '4200') {
    return toNormalizedError(WALLET_ERROR_CODES.WALLET_CAPABILITY_MISSING, errorLike)
  }

  if (message.includes('invalid address') || message.includes('address format') || message.includes('base58')) {
    return toNormalizedError(WALLET_ERROR_CODES.WALLET_ADDRESS_INVALID, errorLike)
  }

  if (message.includes('no injected provider') || message.includes('tronlink is not available') || message.includes('provider not found')) {
    return toNormalizedError(WALLET_ERROR_CODES.WALLET_UNAVAILABLE, errorLike)
  }

  return {
    code: WALLET_ERROR_CODES.WALLET_UNKNOWN_ERROR,
    message: rawMessage && rawMessage !== '[object Object]' ? rawMessage : WALLET_ERROR_MESSAGES.WALLET_UNKNOWN_ERROR,
    originalError: errorLike
  }
}

function toNormalizedError (code: WalletErrorCode, originalError?: unknown): NormalizedWalletError {
  return { code, message: WALLET_ERROR_MESSAGES[code], originalError }
}

function extractWalletMessage (errorLike: any): string {
  if (errorLike === undefined || errorLike === null) return ''
  if (typeof errorLike === 'string') return errorLike
  if (errorLike.message) return String(errorLike.message)
  if (errorLike.error && errorLike.error.message) return String(errorLike.error.message)
  if (errorLike.result && errorLike.result.message) return String(errorLike.result.message)
  try {
    return JSON.stringify(errorLike)
  } catch (e) {
    return String(errorLike)
  }
}
