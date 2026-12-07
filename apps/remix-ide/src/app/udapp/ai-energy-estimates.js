/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const Web3 = require('web3')
const { execution } = require('@remix-project/remix-lib')
const { walletProviderAdapter } = execution
const { extractBytecodeObject } = require('../lib/prague-osaka-compatibility')
const { createTronResourceEstimate, normalizeTronResourceSnapshot } = require('../lib/tron-resource-accounting')
const loadAITransactionIntelligence = () => import(/* webpackChunkName: "ai-transaction-intelligence" */ './ai-transaction-intelligence.js')

const addEnergyCost = (estimate, snapshot, contextFingerprint = null) => {
  if (!estimate || estimate.status !== 'available') return estimate
  const unitSun = snapshot?.apis?.energyPrices?.value?.unitSun
  if (!Number.isSafeInteger(unitSun) || !/^\d+$/.test(String(estimate.energyRequired))) return estimate
  const resourceEstimate = createTronResourceEstimate({
    energyRequired: String(estimate.energyRequired),
    bandwidthBytes: estimate.bandwidthBytes,
    energyPriceSun: String(unitSun),
    bandwidthPriceSun: snapshot?.apis?.bandwidthPrices?.value?.unitSun,
    resourceSnapshot: normalizeTronResourceSnapshot({
      energyPriceSun: String(unitSun),
      bandwidthPriceSun: snapshot?.apis?.bandwidthPrices?.value?.unitSun,
      source: 'node'
    }, { source: 'node' }),
    source: 'estimateenergy',
    contextFingerprint
  })
  return { ...estimate, ...resourceEstimate }
}
const applyAccountResourceCoverage = (estimate, accountResources) => {
  if (!estimate || !accountResources || estimate.status !== 'available') return estimate
  const covered = createTronResourceEstimate({
    energyRequired: estimate.energyRequired,
    bandwidthBytes: estimate.bandwidthBytes,
    energyPriceSun: estimate.energyPriceSun,
    bandwidthPriceSun: estimate.bandwidthPriceSun,
    resourceSnapshot: accountResources,
    source: estimate.source || 'estimateenergy',
    contextFingerprint: estimate.contextFingerprint
  })
  return { ...estimate, ...covered, accountResources }
}

module.exports = {
  async _aiResourceSnapshot (address) {
    if (!address) return null
    let tronWeb
    try { tronWeb = this.blockchain.web3() } catch (e) { tronWeb = null }
    const reader = tronWeb?.trx?.getAccountResources
    const accountReader = tronWeb?.trx?.getAccount
    if (typeof reader !== 'function' && typeof accountReader !== 'function') return null
    try {
      const [resources, account] = await walletProviderAdapter.withWalletTimeout(Promise.all([
        typeof reader === 'function' ? Promise.resolve(reader.call(tronWeb.trx, address)) : Promise.resolve(null),
        typeof accountReader === 'function' ? Promise.resolve(accountReader.call(tronWeb.trx, address)) : Promise.resolve(null)
      ]), walletProviderAdapter.WALLET_NODE_TIMEOUT_MS, walletProviderAdapter.WALLET_ERROR_CODES.WALLET_REQUEST_TIMEOUT)
      return normalizeTronResourceSnapshot({
        ...(resources || {}),
        balance: account?.balance,
        source: 'node'
      }, { source: 'node' })
    } catch (error) {
      return null
    }
  },
  async _aiEstimateWriteEnergy ({ environment, address, funABI, args, from, valueSun, tokenId, tokenValue, feeLimitSun }) {
    if (environment.provider === 'vm') return { status: 'unavailable', reason: 'The JavaScript VM does not expose the TRON estimateenergy RPC.' }
    if (!environment.network.known) return { status: 'unavailable', reason: 'The current TRON network is unknown.' }
    let tronWeb
    try { tronWeb = this.blockchain.web3() } catch (e) { tronWeb = null }
    if (!tronWeb || !tronWeb.transactionBuilder || typeof tronWeb.transactionBuilder.estimateEnergy !== 'function') {
      return { status: 'unavailable', reason: 'The current provider does not expose estimateEnergy.' }
    }
    try {
      const functionSelector = Web3.utils._jsonInterfaceMethodToString ? Web3.utils._jsonInterfaceMethodToString(funABI) : ''
      if (!functionSelector) return { status: 'unavailable', reason: 'The method selector could not be encoded.' }
      // Use the execution encoder, retaining tuple components and TRON addresses.
      const parameters = []
      const safeNumber = (value, label) => {
        if (value == null) return undefined
        if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error(`${label} exceeds the safe integer range.`)
        return Number(value)
      }
      const options = { rawParameter: execution.txHelper.encodeParams(funABI, args.slice()) }
      const callValue = safeNumber(valueSun, 'value')
      const feeLimit = safeNumber(feeLimitSun, 'fee_limit')
      const normalizedTokenId = safeNumber(tokenId, 'token_id')
      const normalizedTokenValue = safeNumber(tokenValue, 'token_value')
      if (callValue) options.callValue = callValue
      if (feeLimit != null) options.feeLimit = feeLimit
      if (normalizedTokenId) options.tokenId = normalizedTokenId
      if (normalizedTokenValue) options.tokenValue = normalizedTokenValue
      const estimate = await walletProviderAdapter.withWalletTimeout(
        tronWeb.transactionBuilder.estimateEnergy(address, functionSelector, options, parameters, from),
        walletProviderAdapter.WALLET_NODE_TIMEOUT_MS,
        walletProviderAdapter.WALLET_ERROR_CODES.WALLET_REQUEST_TIMEOUT
      )
      if (!estimate || estimate.energy_required == null || estimate.result?.result === false) {
        return { status: 'unavailable', reason: 'The provider returned no usable energy estimate.' }
      }
      const aiTransactionIntelligence = await loadAITransactionIntelligence()
      const result = addEnergyCost({ status: 'available', energyRequired: String(estimate.energy_required) }, this._protocolCapabilities, aiTransactionIntelligence.createAITransactionEnvironmentFingerprint(environment))
      const accountResources = await this._aiResourceSnapshot(from)
      return applyAccountResourceCoverage(result, accountResources)
    } catch (error) {
      const aiTransactionIntelligence = await loadAITransactionIntelligence()
      return { status: 'unavailable', reason: aiTransactionIntelligence.sanitizeAIErrorMessage(error) || 'Energy estimation failed.' }
    }
  },
  async _aiEstimateDeploymentEnergy ({ environment, selectedContract, args, from, valueSun, tokenId, tokenValue }) {
    if (environment.provider === 'vm') return { status: 'unavailable', reason: 'The JavaScript VM does not expose the TRON deployment estimateenergy RPC.' }
    if (!environment.network.known) return { status: 'unavailable', reason: 'The current TRON network is unknown.' }
    let tronWeb
    try { tronWeb = this.blockchain.web3() } catch (e) { tronWeb = null }
    if (!tronWeb?.transactionBuilder || typeof tronWeb.transactionBuilder.deployConstantContract !== 'function') {
      return { status: 'unavailable', reason: 'The current provider does not expose deployment energy estimation.' }
    }

    const safeNumber = (value, label) => {
      if (value == null) return undefined
      if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error(`${label} exceeds the safe integer range.`)
      return Number(value)
    }
    try {
      const bytecode = extractBytecodeObject(selectedContract?.bytecodeObject || selectedContract?.evm?.bytecode).replace(/^0x/i, '')
      if (!bytecode || /_/.test(bytecode)) return { status: 'unavailable', reason: 'Deployment bytecode still contains unresolved library links.' }
      const constructorABI = (selectedContract.abi || []).find((entry) => entry.type === 'constructor') || { inputs: [] }
      const encodedArgs = execution.txHelper.encodeParams(constructorABI, Array.isArray(args) ? args.slice() : [])
      const input = `0x${bytecode}${String(encodedArgs || '').replace(/^0x/i, '')}`
      const options = {
        input,
        ownerAddress: from,
        callValue: safeNumber(valueSun, 'value') || 0
      }
      const tokenIdNumber = safeNumber(tokenId, 'token_id')
      const tokenValueNumber = safeNumber(tokenValue, 'token_value')
      if (tokenIdNumber != null) options.tokenId = tokenIdNumber
      if (tokenValueNumber != null) options.tokenValue = tokenValueNumber
      const estimate = await walletProviderAdapter.withWalletTimeout(
        tronWeb.transactionBuilder.deployConstantContract(options),
        walletProviderAdapter.WALLET_NODE_TIMEOUT_MS,
        walletProviderAdapter.WALLET_ERROR_CODES.WALLET_REQUEST_TIMEOUT
      )
      if (!estimate || estimate.result?.result === false || estimate.result === false) {
        return { status: 'unavailable', reason: 'The provider rejected deployment energy estimation.' }
      }
      const energy = estimate.energy_required
      if (energy === undefined || energy === null || !/^\d+$/.test(String(energy))) {
        return { status: 'unavailable', reason: 'The provider returned no usable deployment energy estimate.' }
      }
      const aiTransactionIntelligence = await loadAITransactionIntelligence()
      const result = addEnergyCost({ status: 'available', energyRequired: String(energy), mode: 'deployment' }, this._protocolCapabilities, aiTransactionIntelligence.createAITransactionEnvironmentFingerprint(environment))
      const accountResources = await this._aiResourceSnapshot(from)
      return applyAccountResourceCoverage(result, accountResources)
    } catch (error) {
      const aiTransactionIntelligence = await loadAITransactionIntelligence()
      return { status: 'unavailable', reason: aiTransactionIntelligence.sanitizeAIErrorMessage(error) || 'Deployment energy estimation failed.' }
    }
  }
}
