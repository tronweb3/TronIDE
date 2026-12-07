/* Copyright © 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import React, { forwardRef, useSyncExternalStore } from 'react'
import { getLocale, setLocale, subscribe, t, locales, uiMessage } from './runtime'

export const useLocale = () => useSyncExternalStore(subscribe, getLocale, () => 'en')

// These components preserve the existing DOM shape and component state. No
// reload, root remount, DOM text replacement, or workspace operation is needed.
export function I18nText ({ message, values = {} }: { message: string | ReturnType<typeof uiMessage>, values?: Record<string, unknown> }) {
  useLocale()
  return t(message, values)
}

const attributes = new Set(['title', 'placeholder', 'aria-label', 'alt', 'label', 'data-title'])
export const I18nElement = forwardRef<HTMLElement, { as: React.ElementType, i18nAttrs: string[], i18nValues?: Record<string, unknown>, [key: string]: any }>(function I18nElement (props, ref) {
  useLocale()
  const { as, i18nAttrs, i18nValues = {}, ...rest } = props
  for (const name of i18nAttrs) {
    if (attributes.has(name) && typeof rest[name] === 'string') rest[name] = t(rest[name], i18nValues)
  }
  if (ref) rest.ref = ref
  return React.createElement(as, rest)
})

export function LanguageSelect ({ id = 'interface-language', compact = false }) {
  const locale = useLocale()
  return (
    <select
      id={id}
      data-id={id}
      className={compact ? 'custom-select custom-select-sm w-auto' : 'custom-select'}
      value={locale}
      aria-label={t('Interface language')}
      title={t('Interface language')}
      onChange={event => setLocale(event.target.value)}
    >
      {locales.map(item => <option key={item.code} value={item.code} lang={item.code}>{item.label}</option>)}
    </select>
  )
}
