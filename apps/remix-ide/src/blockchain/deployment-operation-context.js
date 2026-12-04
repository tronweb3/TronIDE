/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const { uiError } = require('../../../../libs/remix-ui/i18n/messages')
const { inheritExternalPluginTransaction } = require('./transaction-network-security')
const consents = new WeakMap()
const fingerprint = value => JSON.stringify(value, (_key, item) => typeof item === 'bigint' ? item.toString() : item)

function captureDeploymentRequest (chain, selected, args, contracts, txMeta) {
  const read = chain.transactionContextAPI.getDeploymentCompatibilityContext
  if (typeof read !== 'function') throw new Error('Deployment context capture is unavailable.')
  const context = read()
  const provider = chain.web3()
  const meta = { ...txMeta, cancelState: chain._bindReviewCancellation(txMeta?.cancelState) }
  inheritExternalPluginTransaction(txMeta, meta)
  const metadata = fingerprint(meta)
  // Address objects are used by the existing linker through toString('hex').
  // Preserve those exact bytes when taking the immutable planning snapshot.
  const snapshot = JSON.stringify({ name: selected.name, object: selected.object, abi: selected.abi || selected.object?.abi, metadata: selected.metadata, constructor: selected.getConstructorInterface(), args, contracts }, function (key, value) {
    return key === 'address' && this[key] != null ? this[key].toString('hex') : value
  })
  return {
    snapshot,
    meta,
    assertCurrent: () => {
      if (provider !== chain.web3() || context !== read() || metadata !== fingerprint(meta) || meta.cancelState?.isCancelled?.()) {
        throw uiError('Deployment context changed or the request was cancelled. Nothing was sent.')
      }
    }
  }
}

function registerDeploymentConsent (data, consent) {
  consents.set(data, consent)
}
function takeDeploymentConsent (data) {
  const consent = consents.get(data)
  consents.delete(data)
  return consent
}
module.exports = { captureDeploymentRequest, registerDeploymentConsent, takeDeploymentConsent }
