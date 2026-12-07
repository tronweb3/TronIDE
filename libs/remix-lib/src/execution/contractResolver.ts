/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import * as util from '../util'
import { visitContracts } from './txHelper'

// Only compiler-declared, in-bounds byte ranges may be ignored. Validate the
// whole table first: a partially valid table must not manufacture an exact hit.
function maskImmutables (input: string, bytes: string, references) {
  if (!references || typeof references !== 'object' || Array.isArray(references)) return null
  const spans = []
  for (const entries of Object.values(references)) {
    if (!Array.isArray(entries)) return null
    for (const span of entries) {
      if (!span || !Number.isSafeInteger(span.start) || !Number.isSafeInteger(span.length) ||
        span.start < 0 || span.length <= 0 ||
        span.start + span.length > input.length / 2 || span.start + span.length > bytes.length / 2) return null
      spans.push(span)
    }
  }
  if (!spans.length) return null
  for (const { start, length } of spans) {
    const zeroes = '0'.repeat(length * 2)
    input = input.slice(0, start * 2) + zeroes + input.slice((start + length) * 2)
    bytes = bytes.slice(0, start * 2) + zeroes + bytes.slice((start + length) * 2)
  }
  return { input, bytes }
}

/** Resolve the same source artifact for transaction labels and debugger maps. */
export function resolveContract (code, contracts, isCreation: boolean) {
  const input = String(code || '').replace(/^0x/i, '').toLowerCase()
  if (!input) return null
  let exact = null
  let approximate = null
  visitContracts(contracts, (contract) => {
    const artifact = isCreation ? contract.object?.evm?.bytecode : contract.object?.evm?.deployedBytecode
    if (typeof artifact?.object !== 'string' || !artifact.object) return
    const bytes = artifact.object.replace(/^0x/i, '').toLowerCase()
    if (!bytes) return
    let matches = (isCreation && input.startsWith(bytes)) || util.compareByteCode('0x' + input, '0x' + bytes, true)
    if (!matches && !isCreation) {
      const masked = maskImmutables(input, bytes, artifact.immutableReferences)
      matches = masked && util.compareByteCode('0x' + masked.input, '0x' + masked.bytes, true)
    }
    if (matches) {
      exact = contract
      return true
    }
    // Keep legacy similarity only as a fallback after every exact candidate.
    if (!approximate && util.compareByteCode('0x' + input, '0x' + bytes)) approximate = contract
  })
  return exact || approximate
}
