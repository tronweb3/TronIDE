/* Copyright © 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
// The vendor's JSON round-trip throws for undefined, BigInt and circular objects.
// Its execute boundary also uses this factory to bind a console lexically to the
// originating workspace, without changing the global console between executions.
;(function (root) {
  'use strict'
  function consoleValue (value) {
    const ancestors = []
    try {
      const json = JSON.stringify(value, function (key, item) {
        if (item === undefined) return 'undefined'
        if (typeof item === 'bigint') return String(item) + 'n'
        if (typeof item === 'function' || typeof item === 'symbol') return String(item)
        if (item instanceof Error) return item.message
        if (item && typeof item === 'object') {
          // JSON's replacer receiver is the current parent. Shared siblings
          // are not cycles: retain only the ancestors of this visit.
          while (ancestors.length && ancestors[ancestors.length - 1] !== this) ancestors.pop()
          if (ancestors.includes(item)) return '[Circular]'
          ancestors.push(item)
        }
        return item
      })
      return json === undefined ? 'undefined' : JSON.parse(json)
    } catch (error) {
      return '[Value could not be serialized]'
    }
  }
  function install (console, client, workspace) {
    for (const level of ['log', 'info', 'warn', 'error']) {
      console[level] = function (...args) {
        client.emit(level, { data: args.map(consoleValue), ...(typeof workspace === 'string' || typeof workspace?.name === 'string' ? { workspace } : {}) })
      }
    }
  }
  function createScopedConsole (console, client, workspace) {
    const scoped = Object.create(console)
    install(scoped, client, workspace)
    return scoped
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = { consoleValue, install, createScopedConsole }
  else {
    install(root.console, root.remix)
    root.__tronideCreateScopedConsole = workspace => createScopedConsole(root.console, root.remix, workspace)
  }
})(typeof window === 'undefined' ? globalThis : window)
