/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const { takeDeploymentConsent } = require('../../blockchain/deployment-operation-context')
const { takeReplayFailureContext } = require('../lib/replay-outcome')
const { evaluateDeploymentCompatibility, formatDeploymentCompatibilityMessage, extractBytecodeObject, scanCompilationArtifacts } = require('../lib/prague-osaka-compatibility')
const { uiError, uiErrorMessage, joinUiMessages } = require('../../../../../libs/remix-ui/i18n/messages')
const { uiMessage } = require('../../../../../libs/remix-ui/i18n/runtime')
const toaster = require('../ui/tooltip')
let confirmationPromise
const loadProtocolConfirmation = () => {
  confirmationPromise ||= import(/* webpackChunkName: "protocol-analysis-confirmation" */ './protocol-analysis-confirmation.js')
    .catch(error => { confirmationPromise = null; throw error })
  return confirmationPromise
}
function scanDeploymentBytecode (data) {
  const originalCreation = extractBytecodeObject(data?.contractBytecode)
  let creationBytecode = originalCreation
  // Linked deployment data preserves the byte length of Solidity's library
  // placeholders. Scan that executable prefix instead of rejecting the
  // unresolved artifact or interpreting constructor arguments as opcodes.
  if (creationBytecode.includes('_') && typeof data?.dataHex === 'string') {
    const executableData = data.dataHex.replace(/^0x/i, '')
    creationBytecode = executableData.slice(0, creationBytecode.replace(/^0x/i, '').length)
  }
  return scanCompilationArtifacts({
    creationBytecode: { object: creationBytecode, sourceMap: data?.creationSourceMap || data?.contractBytecode?.sourceMap },
    runtimeBytecode: typeof data?.deployedBytecode === 'string' ? { object: data.deployedBytecode, sourceMap: data?.runtimeSourceMap } : data?.deployedBytecode
  })
}

function deploymentCompatibilityUiMessage (items) {
  return joinUiMessages(items.map(item => item.feature === 'analysis-limit' ? uiMessage(item.message) : uiMessage('{feature} requires {upgrade}, but the current environment reports {status}.', {
    feature: uiMessage(item.label), upgrade: item.upgrade.toUpperCase(), status: uiMessage(this._protocolCapabilityStatusLabel(item.status))
  })))
}

function validateDeploymentCompatibility (data, callback, cancelState, expiresAt) {
  let completed = false
  const done = (error, approval) => {
    if (completed) return
    completed = true
    callback(error, approval)
  }
  const consent = takeDeploymentConsent(data)
  const replayFailure = takeReplayFailureContext(data)
    ;(async () => {
    const context = this._deploymentCompatibilityContext(data)
    const provider = this.blockchain.web3()
    const assertCurrent = () => {
      if (cancelState?.isCancelled?.() || provider !== this.blockchain.web3() || context !== this._deploymentCompatibilityContext(data)) {
        throw uiError('Deployment context changed or the request was cancelled. Nothing was sent.')
      }
      if (Number.isFinite(expiresAt) && Date.now() > expiresAt) throw uiError('Transaction approval or resource estimate expired. Run preflight again. Nothing was sent.')
      if (consent) consent.assertCurrent()
    }
    assertCurrent()
    const scan = (this._deploymentBytecodeScan || scanDeploymentBytecode).call(this, data)
    if (!scan.dependencies.length && !scan.workLimitReached) {
      this._setProtocolCompatibilityMessage('')
      return done(null, { assertCurrent, acknowledged: false })
    }

    const checkedAt = this._protocolCapabilities?.checkedAt || 0
    const force = !checkedAt || Date.now() - checkedAt > 60000
    const snapshot = await this._requestProtocolCapabilities(force)
    assertCurrent()
    const evaluation = evaluateDeploymentCompatibility(scan, snapshot)
    if (evaluation.blockers.length) {
      const message = formatDeploymentCompatibilityMessage(evaluation)
      const displayMessage = uiMessage('Deployment blocked: {reason}', { reason: (this._deploymentCompatibilityUiMessage || deploymentCompatibilityUiMessage).call(this, evaluation.blockers) })
      let failure = consent ? consent.formatFailure(new Error(message), displayMessage) : new Error(message)
      const beforeReplay = failure
      if (replayFailure) failure = replayFailure(failure, displayMessage)
      const display = consent || failure !== beforeReplay ? uiErrorMessage(failure) : displayMessage
      this._setProtocolCompatibilityMessage(display, 'danger')
      toaster(display)
      return done(failure)
    }
    if (evaluation.requiresConfirmation) {
      if (consent) {
        if (!consent.acknowledged) throw uiError('Compatibility changed during deployment. Start a fresh attempt.')
      } else {
        const { confirmIncompleteDeployment } = await loadProtocolConfirmation()
        await confirmIncompleteDeployment(data?.contractName, assertCurrent)
      }
    }
    if (evaluation.warnings.length) {
      const warning = (this._deploymentCompatibilityUiMessage || deploymentCompatibilityUiMessage).call(this, evaluation.warnings)
      this._setProtocolCompatibilityMessage(warning)
      toaster(warning)
    } else {
      this._setProtocolCompatibilityMessage('')
    }
    done(null, { assertCurrent, acknowledged: evaluation.requiresConfirmation })
  })().catch((error) => {
    if (consent) error = consent.formatFailure(error)
    if (replayFailure) error = replayFailure(error)
    const displayMessage = uiMessage('Deployment blocked: compatibility check failed ({error}).', { error: uiErrorMessage(error) })
    this._setProtocolCompatibilityMessage(displayMessage, 'danger')
    toaster(displayMessage)
    done(uiError('Deployment blocked: compatibility check failed ({error}).', { error: uiErrorMessage(error) }))
  })
}

async function confirmAutomaticLibraryDeployment (plan, assertCurrent) {
  assertCurrent()
  const confirmation = await loadProtocolConfirmation()
  assertCurrent()
  return confirmation.confirmAutomaticLibraryDeployment(plan, assertCurrent)
}

module.exports = { validateDeploymentCompatibility, scanDeploymentBytecode, confirmAutomaticLibraryDeployment }
