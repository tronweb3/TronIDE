/*
 * Copyright 2026 [TronIDE]
 * Licensed under the Apache License, Version 2.0.
 */

'use strict'

/**
 * java-tron validates the SmartContract name as UTF-8 bytes, not JavaScript
 * characters. Keep this check in the shared execution library so manual
 * Deploy & Run and any caller of TxRunnerWeb3 fail in the same way.
 */
export const TRON_CONTRACT_NAME_MAX_BYTES = 32

export function utf8ByteLength (value: unknown): number {
  const text = String(value == null ? '' : value)
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text).length
  try {
    // encodeURIComponent emits one percent escape per UTF-8 byte.
    return encodeURIComponent(text).replace(/%[0-9a-f]{2}|./gi, 'x').length
  } catch (error) {
    // A malformed surrogate is still rejected by the node's byte validation;
    // returning the UTF-16 length keeps this fallback conservative.
    return text.length
  }
}

export function validateTronDeploymentMetadata (
  name: unknown,
  builderOptions: Record<string, unknown> = {}
) {
  const normalizedName = String(name == null ? '' : name)
  const nameByteLength = utf8ByteLength(normalizedName)
  const errors: string[] = []

  if (nameByteLength > TRON_CONTRACT_NAME_MAX_BYTES) {
    errors.push(`Contract name exceeds TRON's ${TRON_CONTRACT_NAME_MAX_BYTES}-byte deployment limit (${nameByteLength} bytes).`)
  }

  // 4.8.2.2 rejects these fields once the deployment validation is active.
  // The IDE builder does not set them, but keeping the check here prevents a
  // future extension or plugin from silently reintroducing the old payload.
  for (const field of ['code_hash', 'trx_hash', 'codeHash', 'trxHash']) {
    const value = builderOptions[field]
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      errors.push(`Deployment field ${field} must be empty on TRON.`)
    }
  }

  return {
    valid: errors.length === 0,
    name: normalizedName,
    nameByteLength,
    errors
  }
}

/**
 * Build an allow-listed createSmartContract payload. Unknown fields are not
 * forwarded to TronWeb, which makes the 4.8.2.2 hash-field rule explicit at
 * the transaction boundary rather than relying on a caller's object shape.
 */
export function buildTronDeploymentOptions (input: Record<string, any>) {
  const validation = validateTronDeploymentMetadata(input.name, input)
  if (!validation.valid) throw new Error(validation.errors.join(' '))
  return {
    abi: input.abi,
    bytecode: input.bytecode,
    rawParameter: '0x',
    name: validation.name,
    callValue: input.callValue,
    tokenId: input.tokenId,
    tokenValue: input.tokenValue,
    feeLimit: input.feeLimit,
    userFeePercentage: input.userFeePercentage,
    originEnergyLimit: input.originEnergyLimit
  }
}
