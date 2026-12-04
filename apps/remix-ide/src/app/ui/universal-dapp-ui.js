/*
 * Original work Copyright © 2018-2021 Remix Team
 * Licensed under the MIT License.
 *
 * Modifications Copyright © 2022 TronIDE
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/* global */
'use strict'

var $ = require('jquery')
const { html: yo, i18nText, bindAttribute } = require('../../../../../libs/remix-ui/i18n/dom')
const { uiMessage } = require('../../../../../libs/remix-ui/i18n/runtime')
var ethJSUtil = require('@tvmjs/util')
var BN = require('ethereumjs-util').BN
var helper = require('../../lib/helper')
var copyToClipboard = require('./copy-to-clipboard')
var css = require('../../universal-dapp-styles')
var MultiParamManager = require('./multiParamManager')
var remixLib = require('@remix-project/remix-lib')
var txFormat = remixLib.execution.txFormat
const txHelper = remixLib.execution.txHelper
var TreeView = require('./TreeView')
var txCallBacks = require('./sendTxCallbacks')
const _paq = window._paq = window._paq || []

const tronAddressLinks = {
  main: 'https://tronscan.org/#/address/',
  shasta: 'https://shasta.tronscan.org/#/address/',
  nile: 'https://nile.tronscan.org/#/address/'
}

function tronAddressLink (networkId, address) {
  return tronAddressLinks[networkId] ? tronAddressLinks[networkId] + address : null
}

function deployedContractAddressLink (blockchain, networkId, address) {
  if (!address || !blockchain || blockchain.getProvider() === 'vm') return null
  return tronAddressLink(networkId, address)
}

function UniversalDAppUI (blockchain, logCallback) {
  this.blockchain = blockchain
  this.logCallback = logCallback
  this.compilerData = { contractsDetails: {} }
}

function decodeResponseToTreeView (response, fnabi) {
  var treeView = new TreeView({
    extractData: (item, parent, key) => {
      var ret = {}
      if (BN.isBN(item)) {
        ret.self = item.toString(10)
        ret.children = []
      } else {
        ret = treeView.extractDataDefault(item, parent, key)
      }
      return ret
    }
  })
  return treeView.render(txFormat.decodeResponse(response, fnabi))
}

UniversalDAppUI.prototype.renderInstance = function (contract, address, contractName) {
  var noInstances = document.querySelector('[data-id="deployAndRunNoInstanceText"]')
  if (noInstances) {
    noInstances.parentNode.removeChild(noInstances)
  }
  const abi = txHelper.sortAbiFunction(contract.abi)
  return this.renderInstanceFromABI(abi, address, contractName, contract)
}

// TODO this function was named before "appendChild".
// this will render an instance: contract name, contract address, and all the public functions
// basically this has to be called for the "atAddress" (line 393) and when a contract creation succeed
// this returns a DOM element
UniversalDAppUI.prototype.renderInstanceFromABI = function (contractABI, address, contractName, contract) {
  const self = this
  address = (address.slice(0, 2) === '0x' ? '' : '0x') + address.toString('hex')
  address = ethJSUtil.toChecksumAddress(address)
  var instance = yo`<div class="instance run-instance border-dark ${css.instance} ${css.hidesub}" id="instance${address}" data-shared="universalDappUiInstance"></div>`
  const context = this.blockchain.context()
  const networkStatus = this.blockchain.getCurrentNetworkStatus && this.blockchain.getCurrentNetworkStatus()
  const networkId = networkStatus && networkStatus.network && networkStatus.network.id

  const base58Address = remixLib.util.addressToBase58(address)
  const addressLink = deployedContractAddressLink(this.blockchain, networkId, base58Address)
  var shortAddress = helper.shortenAddress(address)
  var title = yo`
    <div class="${css.title} alert alert-secondary">
      <button type="button" data-id="universalDappUiTitleExpander" class="btn ${css.titleExpander}" aria-expanded="false" onclick="${(e) => { toggleClass(e) }}">
        <i class="fas fa-angle-right" aria-hidden="true"></i>
      </button>
      <div class="input-group ${css.nameNbuts}">
        <div class="${css.titleText} input-group-prepend">
          <span class="input-group-text ${css.spanTitleText}">
            ${contractName} at ${addressLink ? yo`<a href="${addressLink}" target="_blank" rel="noopener noreferrer" onclick=${(e) => e.stopPropagation()}>${shortAddress}</a>` : shortAddress} (${context})
          </span>
        </div>
        <div class="btn-group">
          ${copyToClipboard(() => base58Address, 'Copy contract address')}
        </div>
      </div>
    </div>
  `
  bindAttribute(title.querySelector('[data-id="universalDappUiTitleExpander"]'), 'aria-label', uiMessage('Expand {name} contract instance', { name: contractName }))

  var close = yo`
    <button
      type="button"
      class="${css.udappClose} mr-1 p-1 btn btn-secondary align-items-center tooltip-above ta-right ta-clear"
      data-id="universalDappUiUdappClose"
      onclick=${remove}
      data-i18n-data-title="Permanently remove from the list" data-title="Permanently remove from the list"
      data-i18n-title="Remove contract instance" title="Remove contract instance"
    >
      <i class="${css.closeIcon} fas fa-times" aria-hidden="true"></i>
    </button>`
  bindAttribute(close, 'aria-label', uiMessage('Remove {name} contract instance', { name: contractName }))
  title.querySelector('.btn-group').appendChild(close)

  var contractActionsWrapper = yo`
    <div class="${css.cActionsWrapper}" data-id="universalDappUiContractActionWrapper">
    </div>
  `

  function remove () {
    instance.remove()
    // @TODO perhaps add a callack here to warn the caller that the instance has been removed
  }

  function toggleClass (e) {
    $(instance).toggleClass(`${css.hidesub} bg-light`)
    // e.currentTarget.querySelector('i')
    e.currentTarget.querySelector('i').classList.toggle('fa-angle-right')
    e.currentTarget.querySelector('i').classList.toggle('fa-angle-down')
    const expanded = !instance.classList.contains(css.hidesub)
    e.currentTarget.setAttribute('aria-expanded', expanded ? 'true' : 'false')
    bindAttribute(e.currentTarget, 'aria-label', uiMessage(expanded ? 'Collapse {name} contract instance' : 'Expand {name} contract instance', { name: contractName }))
  }

  instance.appendChild(title)
  instance.appendChild(contractActionsWrapper)

  $.each(contractABI, (i, funABI) => {
    if (funABI.type !== 'function') {
      return
    }
    // @todo getData cannot be used with overloaded functions
    contractActionsWrapper.appendChild(this.getCallButton({
      funABI: funABI,
      address: address,
      contractABI: contractABI,
      contractName: contractName,
      contract
    }))
  })

  const calldataInput = yo`
    <input id="deployAndRunLLTxCalldata" class="${css.calldataInput} form-control" data-i18n-title="The Calldata to send to fallback function of the contract." title="The Calldata to send to fallback function of the contract.">
  `
  const llIError = yo`
    <label id="deployAndRunLLTxError" class="text-danger my-2"></label>
  `
  // constract LLInteractions elements
  const lowLevelInteracions = yo`
    <div class="d-flex flex-column">
      <div class="d-flex flex-row justify-content-between mt-2">
        <div class="py-2 border-top d-flex justify-content-start flex-grow-1"> ${i18nText('Low level interactions')} </div>
        <a
          href="https://solidity.readthedocs.io/en/v0.6.2/contracts.html#receive-ether-function"
          data-i18n-title="check out docs for using 'receive'/'fallback'" title="check out docs for using 'receive'/'fallback'"
          target="_blank"
          rel="noopener noreferrer"
        >
          <i aria-hidden="true" class="fas fa-info my-2 mr-1"></i>
        </a>
      </div>
      <div class="d-flex flex-column align-items-start">
        <label class="">${i18nText('CALLDATA')}</label>
        <div class="d-flex justify-content-end w-100 align-items-center">
          ${calldataInput}
          <button id="deployAndRunLLTxSendTransaction" data-id="pluginManagerSettingsDeployAndRunLLTxSendTransaction" class="${css.instanceButton} p-0 w-50 btn border-warning text-warning" data-i18n-title="Send data to contract." title="Send data to contract." onclick=${() => sendData()}>${i18nText('Transact')}</button>
        </div>
      </div>
      <div>
        ${llIError}
      </div>
    </div>
  `

  function sendData () {
    function setLLIError (text) {
      llIError.innerText = text
    }

    function isPayable (funABI) {
      return funABI && (funABI.stateMutability === 'payable' || funABI.payable)
    }

    setLLIError('')
    const fallback = txHelper.getFallbackInterface(contractABI)
    const receive = txHelper.getReceiveInterface(contractABI)
    const args = {
      funABI: fallback || receive,
      address: address,
      contractName: contractName,
      contractABI: contractABI,
      instance
    }
    const amount = document.querySelector('#value').value
    const tokenAmount = document.querySelector('#tokenValue').value
    let hasValueOrToken
    try {
      const parseValue = remixLib.execution.txIntegerUtils.parseTransactionValueToSun
      const valueSun = parseValue(amount, document.querySelector('#unit').value)
      const tokenValue = parseValue(tokenAmount, 'sun')
      hasValueOrToken = valueSun !== '0' || tokenValue !== '0'
    } catch (error) {
      return setLLIError(error.message)
    }
    let calldata = calldataInput.value
    if (calldata) {
      if (calldata.length < 4 && helper.is0XPrefixed(calldata)) {
        return setLLIError('The calldata should be a valid hexadecimal value with size of at least one byte.')
      } else {
        if (helper.is0XPrefixed(calldata)) {
          calldata = calldata.substr(2, calldata.length)
        }
        if (!helper.isHexadecimal(calldata)) {
          return setLLIError('The calldata should be a valid hexadecimal value.')
        }
      }
    }

    // we have to put the right function ABI:
    // if receive is defined and that there is no calldata => receive function is called
    // if fallback is defined => fallback function is called
    if (receive && !calldata) args.funABI = receive
    else if (fallback) args.funABI = fallback

    // tronweb trick
    const funcHash = `0x${calldata.slice(0, 8)}`
    for (let i = 0; i < contractABI.length; i++) {
      const abi = contractABI[i]
      if (abi.type === 'function') {
        const hash = txHelper.encodeFunctionId(abi)
        if (hash === funcHash) {
          args.funABI = abi
          if (hasValueOrToken && !isPayable(args.funABI)) {
            return setLLIError('The called function should be payable if you send value')
          }
          return self.runTransaction(false, args, null, `raw:0x${calldata.slice(8)}`, null)
        }
      }
    }

    // A known selector calls its ABI method, not fallback. Only require
    // receive/fallback after ruling out that ordinary method dispatch.
    if (calldata && !fallback) return setLLIError("'Fallback' function is not defined")
    if (!receive && !fallback) return setLLIError('Both \'receive\' and \'fallback\' functions are not defined')
    if (!args.funABI) return setLLIError('Please define a \'Fallback\' function to send calldata and a either \'Receive\' or payable \'Fallback\' to send ethers')
    if (hasValueOrToken && !isPayable(args.funABI)) {
      return setLLIError('The called function should be payable if you send value')
    }
    self.runTransaction(false, args, null, calldataInput.value, null)
  }

  contractActionsWrapper.appendChild(lowLevelInteracions)
  return instance
}

// TODO this is used by renderInstance when a new instance is displayed.
// this returns a DOM element.
UniversalDAppUI.prototype.getCallButton = function (args) {
  const self = this
  const isConstant = args.funABI.constant !== undefined ? args.funABI.constant : false
  const lookupOnly = args.funABI.stateMutability === 'view' || args.funABI.stateMutability === 'pure' || isConstant
  var outputOverride = yo`<div class=${css.value} data-id="contractCallResult" data-contract-call-result=${lookupOnly ? 'read' : 'write'}></div>` // show return value
  const multiParamManager = new MultiParamManager(
    lookupOnly,
    args.funABI,
    (valArray, inputsValues) => self.runTransaction(lookupOnly, args, valArray, inputsValues, outputOverride),
    self.blockchain.getInputs(args.funABI)
  )

  multiParamManager.onInputChanged = () => {
    outputOverride.callVersion = (outputOverride.callVersion || 0) + 1
    outputOverride.replaceChildren()
  }
  const contractActionsContainer = yo`<div class="${css.contractActionsContainer}" >${multiParamManager.render()}</div>`
  contractActionsContainer.appendChild(outputOverride)

  return contractActionsContainer
}

UniversalDAppUI.prototype.runTransaction = function (lookupOnly, args, valArr, inputsValues, outputOverride, retryContext = {}) {
  const self = this
  const functionName = args.funABI.type === 'function' ? args.funABI.name : `(${args.funABI.type})`
  const logMsg = `${lookupOnly ? 'call' : 'transact'} to ${args.contractName}.${functionName}`

  const callbacksInContext = txCallBacks.getCallBacksWithContext(this, this.blockchain)

  // A state-changing call can invalidate every read result shown on this
  // contract instance. Never leave the old value looking current.
  if (!lookupOnly) {
    const instance = args.instance || (outputOverride && outputOverride.closest('[data-shared="universalDappUiInstance"]'))
    if (instance) {
      // At Address may attach the same contract more than once (including a
      // different ABI). All visible aliases share the same on-chain state.
      const aliases = Array.from(instance.parentElement?.children || [instance]).filter(card => card === instance || card.id === instance.id)
      aliases.forEach(card => card.querySelectorAll('[data-contract-call-result="read"]').forEach((result) => {
        result.callVersion = (result.callVersion || 0) + 1
        if (!String(result.textContent || '').trim()) return
        result.innerHTML = ''
        result.appendChild(yo`<small class="text-warning" data-id="contractCallResultStale">${i18nText('Result may be outdated — call again.')}</small>`)
      }))
    }
  }

  const callVersion = outputOverride ? (outputOverride.callVersion = (outputOverride.callVersion || 0) + 1) : 0
  if (lookupOnly && outputOverride) outputOverride.replaceChildren()
  const outputCb = (returnValue) => {
    if (outputOverride && outputOverride.callVersion !== callVersion) return
    if (outputOverride) {
      const decoded = decodeResponseToTreeView(returnValue, args.funABI)
      outputOverride.innerHTML = ''
      outputOverride.appendChild(decoded)
    }
  }
  let callinfo = ''
  if (lookupOnly) callinfo = 'call'
  else if (args.funABI.type === 'fallback' || args.funABI.type === 'receive') callinfo = 'lowLevelInteracions'
  else callinfo = 'transact'

  _paq.push(['trackEvent', 'udapp', callinfo, this.blockchain.getCurrentNetworkStatus().network.name])
  const params = args.funABI.type !== 'fallback' ? inputsValues : ''
  const attemptContext = lookupOnly
    ? {}
    : {
      operation: logMsg,
      walletRequest: this.blockchain.getProvider() === 'injected',
      retryOf: retryContext.retryOf,
      retry: context => self.runTransaction(lookupOnly, args, valArr, inputsValues, outputOverride, context)
    }
  const logAttempt = (message, context) => this.logCallback(message, Object.assign({}, attemptContext, context))
  this.blockchain.runOrCallContractMethod(
    args.contractName,
    args.contractABI,
    args.funABI,
    args.contract,
    inputsValues,
    args.address,
    params,
    lookupOnly,
    logMsg,
    logAttempt,
    outputCb,
    callbacksInContext.confirmationCb.bind(callbacksInContext),
    callbacksInContext.continueCb.bind(callbacksInContext),
    callbacksInContext.promptCb.bind(callbacksInContext))
}

module.exports = UniversalDAppUI
