/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'

// Read the settings that produced the artifacts, not mutable compiler controls
// or fields which CompilerAbstract never exposes. Missing/conflicting metadata
// makes the bundle explicitly incomplete through the existing null contract.
function projectCompilerContext (compilation) {
  try {
    let context
    for (const contracts of Object.values(compilation?.data?.contracts || {})) {
      for (const contract of Object.values(contracts)) {
        const metadata = JSON.parse(contract.metadata)
        const version = metadata.compiler?.version
        const { compilationTarget, ...settings } = metadata.settings
        if (!version || typeof settings.optimizer?.enabled !== 'boolean' || !Number.isSafeInteger(settings.optimizer?.runs) || !settings.evmVersion) return null
        const next = { language: 'Solidity', version, optimize: settings.optimizer.enabled, runs: settings.optimizer.runs, evmVersion: settings.evmVersion, settings }
        if (context && JSON.stringify(context) !== JSON.stringify(next)) return null
        context = next
      }
    }
    return context || null
  } catch (_) { return null }
}

module.exports = { projectCompilerContext }
