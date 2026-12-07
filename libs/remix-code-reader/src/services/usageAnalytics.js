/* Copyright 2026 [TronIDE]. Licensed under the Apache License, Version 2.0. */

// Deliberately separate from window.gtag: legacy click events accept arbitrary
// strings and must not be revived merely by enabling the new measurements.
export const GA_MEASUREMENT_ID = 'G-45XZELW00F'
export const USAGE_CONSENT_KEY = 'tronide.analytics.consent.v1'
export const USAGE_DATA_LAYER = 'tronideUsageDataLayer'
export const TEST_GA_MEASUREMENT_ID = 'G-NF8T08EX0R'
export const TEST_USAGE_CONSENT_KEY = 'tronide.analytics.test.consent.v1'
const production = Object.freeze({ environment: 'production', measurementId: GA_MEASUREMENT_ID, consentKey: USAGE_CONSENT_KEY, cookiePrefix: 'tronide_usage', pageLocation: 'https://tronide.io/' })
const testing = Object.freeze({ environment: 'test', measurementId: TEST_GA_MEASUREMENT_ID, consentKey: TEST_USAGE_CONSENT_KEY, cookiePrefix: 'tronide_usage_test', pageLocation: 'https://test.tronide.allsandlab.com/' })
const HOSTS = Object.freeze({ 'tronide.io': production, 'www.tronide.io': production, 'test.tronide.allsandlab.com': testing })

// Fail closed: never infer a destination from URL parameters, local settings,
// hostname suffixes or a default production fallback.
export function resolveUsageAnalyticsConfig (win) {
  try {
    if (!win || win.top !== win.self || win.location.protocol !== 'https:') return null
    return Object.prototype.hasOwnProperty.call(HOSTS, win.location.hostname) ? HOSTS[win.location.hostname] : null
  } catch (_) { return null }
}

export function createUsageAnalytics (win) {
  const config = resolveUsageAnalyticsConfig(win)
  const page = { page_location: config?.pageLocation, page_title: 'TronIDE', page_referrer: '' }
  let consent = null
  let generation = 0
  let initialized = false
  let loaded = false
  let started = false
  let pageViewed = false
  const subscribers = new Set()
  const supported = () => config !== null
  const readConsent = () => {
    try { return config ? win.localStorage.getItem(config.consentKey) : null } catch (_) { return null }
  }
  const enabled = () => supported() && consent === 'granted'
  const command = function () { win[USAGE_DATA_LAYER].push(arguments) }
  const clearCookies = () => {
    try {
      for (const cookie of win.document.cookie.split(';')) {
        const name = cookie.trim().split('=')[0]
        if (name.startsWith(config.cookiePrefix + '_')) win.document.cookie = `${name}=; Max-Age=0; Path=/; SameSite=Lax; Secure`
      }
    } catch (_) { /* denied storage must not affect the IDE */ }
  }
  const activate = () => {
    if (!enabled()) return
    win['ga-disable-' + config.measurementId] = false
    const firstLoad = !initialized
    if (firstLoad) win[USAGE_DATA_LAYER] = []
    command('consent', firstLoad ? 'default' : 'update', { analytics_storage: 'granted', ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied' })
    if (firstLoad) command('js', new Date())
    command('config', config.measurementId, {
      ...page,
      send_page_view: false,
      allow_google_signals: false,
      allow_ad_personalization_signals: false,
      cookie_prefix: config.cookiePrefix,
      cookie_domain: 'none',
      cookie_expires: 60 * 60 * 24 * 365,
      cookie_flags: 'SameSite=Lax;Secure'
    })
    // Only a sanitized page_view, never the IDE URL/hash, document title,
    // referrer, workspace filename, or legacy feature event payload.
    if (!pageViewed) {
      command('event', 'page_view', { ...page, send_to: config.measurementId })
      pageViewed = true
    }
    if (!firstLoad) return
    initialized = true
    const script = win.document.createElement('script')
    script.async = true
    script.onload = () => { loaded = true }
    script.referrerPolicy = 'no-referrer'
    script.src = `https://www.googletagmanager.com/gtag/js?id=${config.measurementId}&l=${USAGE_DATA_LAYER}`
    win.document.head.appendChild(script)
  }
  const apply = (value) => {
    consent = value === 'granted' ? 'granted' : value === 'denied' ? 'denied' : null
    generation++
    if (win && config) {
      win['ga-disable-' + config.measurementId] = !enabled()
      if (!enabled()) {
        // No denied-consent pings. Drop unsent events and disable even already
        // loaded gtag timers; removing a script alone would not stop them.
        if (win[USAGE_DATA_LAYER]) win[USAGE_DATA_LAYER].length = 0
        if (!loaded) pageViewed = false
        clearCookies()
      } else activate()
    }
    for (const callback of subscribers) { try { callback(enabled()) } catch (_) {} }
  }
  const start = () => {
    if (started) return
    started = true
    apply(readConsent())
    win?.addEventListener('storage', (event) => {
      if (event.key === config?.consentKey || event.key === null) apply(readConsent())
    })
  }
  const setEnabled = (value) => {
    start()
    const next = value === true ? 'granted' : 'denied'
    try { if (config) win.localStorage.setItem(config.consentKey, next) } catch (_) { /* session-only choice */ }
    apply(next)
    return enabled()
  }
  const capture = () => { start(); return enabled() ? generation : null }
  const track = (name, params, token) => {
    if (token === null || token !== generation || !enabled() || !['ai_prompt', 'ai_request'].includes(name)) return
    // The observer below is the only producer. Do not add generic forwarding.
    if (!loaded && win[USAGE_DATA_LAYER].length > 200) return // bounded if a blocker prevents loading
    command('event', name, { ...params, ...page, send_to: config.measurementId })
  }
  const subscribe = (callback) => { subscribers.add(callback); return () => subscribers.delete(callback) }
  return { environment: config?.environment || null, start, enabled, supported, setEnabled, capture, track, subscribe, hasChoice: () => consent !== null }
}

export const usageAnalytics = createUsageAnalytics(typeof window === 'undefined' ? null : window)

export function startUsageAnalytics ({ t = (text) => text, subscribe: subscribeLocale = () => () => {} } = {}) {
  try {
    usageAnalytics.start()
    if (!usageAnalytics.supported() || usageAnalytics.hasChoice()) return
    const banner = document.createElement('section')
    banner.setAttribute('data-id', 'usageAnalyticsConsent')
    banner.style.cssText = 'position:fixed;bottom:12px;left:12px;max-width:440px;z-index:10000;padding:14px;border:1px solid #8993a4;border-radius:8px;background:#fff;color:#182230;font:13px/1.5 sans-serif;box-shadow:0 2px 12px #0003'
    const copy = document.createElement('p')
    banner.appendChild(copy)
    const buttons = []
    let unsubscribeLocale = () => {}
    let unsubscribeConsent = () => {}
    const dismiss = () => { banner.remove(); unsubscribeLocale(); unsubscribeConsent() }
    for (const [label, allow] of [['Allow analytics', true], ['No thanks', false]]) {
      const button = document.createElement('button')
      button.type = 'button'
      buttons.push([button, label])
      button.style.cssText = 'margin:4px;padding:6px 10px;cursor:pointer'
      button.onclick = () => { usageAnalytics.setEnabled(allow); dismiss() }
      banner.appendChild(button)
    }
    const render = () => {
      banner.setAttribute('aria-label', t('Optional usage analytics'))
      copy.textContent = t('Allow optional Google Analytics cookies for visits and AI usage? We send provider, approved model ID, result and duration — never API keys, prompts, source code or wallet data. Browser counts are not account counts. Change this in AI settings at any time.')
      if (usageAnalytics.environment === 'test') copy.textContent += ' ' + t('Test environment: usage is sent only to the separate test analytics property.')
      for (const [button, label] of buttons) button.textContent = t(label)
    }
    render()
    unsubscribeLocale = subscribeLocale(render)
    unsubscribeConsent = usageAnalytics.subscribe(dismiss)
    document.body.appendChild(banner)
  } catch (_) { /* Analytics must never prevent startup. */ }
}
