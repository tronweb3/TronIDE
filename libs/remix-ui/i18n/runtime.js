/* Copyright © 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'

const STORAGE_KEY = 'tronide.locale'
const locales = Object.freeze([
  { code: 'en', label: 'English' },
  { code: 'zh-CN', label: '简体中文' },
  { code: 'zh-TW', label: '繁體中文' }
])
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key)
const uiMessages = new WeakSet()

// Keep dynamic UI messages untranslated until render. Only objects created
// here are descriptors: an upstream object with a message/values field is not.
function uiMessage (message, values = {}) {
  const descriptor = { message, values }
  uiMessages.add(descriptor)
  return descriptor
}
const isUiMessage = value => value && typeof value === 'object' && uiMessages.has(value)

// English source messages are the fallback. Only explicit UI call sites are
// translated: never run a dictionary replacement over user/editor/chain data.
function createI18n (environment = {}, catalogs = {}) {
  let locale = 'en'
  const listeners = new Set()
  const extraCatalogs = {}
  // Standalone/lazy pages supply their own authored messages when loaded,
  // instead of adding historical page content to the workbench startup bundle.
  const registerMessages = additions => {
    for (const { code } of locales) {
      if (code === 'en' || !additions[code]) continue
      const extra = extraCatalogs[code] || (extraCatalogs[code] = {})
      for (const [key, value] of Object.entries(additions[code])) {
        const existing = own(extra, key) ? extra[key] : catalogs[code]?.[key]
        if (existing !== undefined && existing !== value) {
          console.warn('[i18n] Conflicting catalog entry ignored:', code, key)
          continue
        }
        extra[key] = value
      }
    }
    listeners.forEach(listener => listener())
  }
  const valid = value => locales.some(item => item.code === value)
  const applyLanguage = () => {
    if (environment.document && environment.document.documentElement) environment.document.documentElement.lang = locale
  }
  try {
    const saved = environment.read && environment.read(STORAGE_KEY)
    if (valid(saved)) locale = saved
  } catch (error) { /* Storage can be denied in private or embedded contexts. */ }
  applyLanguage()

  const getLocale = () => locale
  const setLocale = (next, persist = true) => {
    if (!valid(next)) return false
    if (persist) {
      try { if (environment.write) environment.write(STORAGE_KEY, next) } catch (error) { /* Session-only fallback. */ }
    }
    if (next === locale) return true
    locale = next
    applyLanguage()
    listeners.forEach(listener => listener())
    return true
  }
  const subscribe = listener => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
  const t = (message, values = {}) => {
    if (isUiMessage(message)) {
      values = message.values
      message = message.message
    }
    if (typeof message !== 'string') return message
    const catalog = catalogs[locale]
    const extra = extraCatalogs[locale]
    const translated = extra && own(extra, message) ? extra[message] : (catalog && own(catalog, message) ? catalog[message] : message)
    return translated.replace(/\{([\w]+)\}/g, (match, key) => own(values, key) ? String(isUiMessage(values[key]) ? t(values[key]) : values[key]) : match)
  }
  return { getLocale, setLocale, subscribe, t, registerMessages }
}

const environment = typeof window === 'undefined' ? {} : {
  document: window.document,
  read: key => window.localStorage.getItem(key),
  write: (key, value) => window.localStorage.setItem(key, value)
}
const i18n = createI18n(environment)
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('storage', event => {
    if (event.key === STORAGE_KEY || event.key === null) i18n.setLocale(event.newValue || 'en', false)
  })
}
module.exports = { ...i18n, createI18n, locales, STORAGE_KEY, uiMessage, isUiMessage }
