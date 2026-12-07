/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */

function compilerSettings (settings) {
  if (!settings || typeof settings !== 'object') return null
  // Compiler metadata also contains compilationTarget, libraries and other
  // source-specific fields that must not be copied into a new project config.
  return Object.fromEntries(['optimizer', 'evmVersion', 'viaIR'].filter(key => settings[key] !== undefined).map(key => [key, JSON.parse(JSON.stringify(settings[key]))]))
}

function compilerSnapshot (metadata) {
  try {
    const parsed = typeof metadata === 'string' ? JSON.parse(metadata) : metadata
    const version = parsed?.compiler?.version?.match(/\d+\.\d+\.\d+/)?.[0]
    return version ? { version, settings: compilerSettings(parsed.settings) } : null
  } catch (_) { return null }
}

module.exports = { compilerSettings, compilerSnapshot }
