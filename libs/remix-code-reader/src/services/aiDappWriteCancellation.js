/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'

// Native-only operation scopes. Only an opaque ID crosses the plugin bridge;
// neither the AbortSignal nor this capability is part of the model tool input.
const scopes = new Map()

export function dappWriteCancelled () {
  const error = new Error('DApp generation was stopped; no further file changes were started.')
  error.name = 'AbortError'
  error.code = 'DAPP_WRITE_CANCELLED'
  return error
}

export function createDappWriteScope (signal) {
  const id = globalThis.crypto.randomUUID()
  let disposed = false
  const assertActive = () => {
    if (disposed || signal?.aborted) throw dappWriteCancelled()
  }
  scopes.set(id, assertActive)
  return { id, dispose: () => { disposed = true; scopes.delete(id) } }
}

export function getDappWriteGuard (id) {
  const guard = scopes.get(id)
  if (!guard) throw dappWriteCancelled()
  guard()
  return guard
}
