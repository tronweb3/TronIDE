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

const { html: yo, i18nText } = require('../../../../../libs/remix-ui/i18n/dom')
var csjs = require('csjs-inject')
const copyToClipboard = require('./copy-to-clipboard')
const Web3 = require('web3')

var css = csjs`
  .txInfoBox {
  }
  .wrapword {
    white-space: pre-wrap;       /* Since CSS 2.1 */
    white-space: -moz-pre-wrap;  /* Mozilla, since 1999 */
    white-space: -pre-wrap;      /* Opera 4-6 */
    white-space: -o-pre-wrap;    /* Opera 7 */
    word-wrap: break-word;       /* Internet Explorer 5.5+ */
  }
`

function confirmDialog (tx, network, amount, gasEstimation, newGasPriceCb, initialParamsCb) {
  const setConfirmHidden = function (hidden) {
    el.modalOkHidden = hidden
    const modal = el.closest('#modal-dialog')
    const confirmBtn = modal && modal.querySelector('#modal-footer-ok')
    if (confirmBtn) confirmBtn.hidden = hidden
  }

  const onGasPriceChange = function () {
    var gasPrice = el.querySelector('#gasprice').value
    newGasPriceCb(gasPrice, (txFeeText, priceStatus) => {
      el.querySelector('#txfee').textContent = txFeeText
      el.gasPriceStatus = priceStatus
      el.txFee = { gasPrice }
    })
  }

  const onMaxFeeChange = function () {
    var maxFee = el.querySelector('#maxfee').value
    var maxPriorityFee = el.querySelector('#maxpriorityfee').value
    if (parseInt(network.lastBlock.baseFeePerGas, 16) > Web3.utils.toWei(maxFee, 'Gwei')) {
      el.querySelector('#txfee').textContent = 'Transaction is invalid. Max fee should not be less than Base fee'
      el.gasPriceStatus = false
      setConfirmHidden(true)
      return
    } else {
      el.gasPriceStatus = true
      setConfirmHidden(false)
    }

    newGasPriceCb(maxFee, (txFeeText, priceStatus) => {
      el.querySelector('#txfee').textContent = txFeeText
      setConfirmHidden(!priceStatus)
      el.gasPriceStatus = priceStatus
      el.txFee = { maxFee, maxPriorityFee, baseFeePerGas: network.lastBlock.baseFeePerGas }
    })
  }

  const el = yo`
    <div>
      <div class="text-dark">${i18nText('You are about to create a transaction on {network} Network. Confirm the details to send the info to your provider.', { network: network.name })}
        <br>${i18nText('Your provider will ask you to sign the transaction before it is sent to {network} Network.', { network: network.name })}
      </div>
      <div class="mt-3 ${css.txInfoBox}">
        <div>
          <span class="text-dark mr-2">${i18nText('From:')}</span>
          <span>${tx.from}</span>
        </div>
        <div>
          <span class="text-dark mr-2">${i18nText('To:')}</span>
          <span>${tx.to ? tx.to : i18nText('(Contract Creation)')}</span>
        </div>
        <div class="d-flex align-items-center">
          <span class="text-dark mr-2">${i18nText('Data:')}</span>
          <pre class="${css.wrapword} mb-0">${tx.data && tx.data.length > 50 ? tx.data.substring(0, 49) + '...' : tx.data} ${copyToClipboard(() => { return tx.data })}</pre>
        </div>
        <div class="mb-3">
          <span class="text-dark mr-2">${i18nText('Amount:')}</span>
          <span>${amount} Ether</span>
        </div>
        <div>
          <span class="text-dark mr-2">${i18nText('Gas estimation:')}</span>
          <span>${gasEstimation}</span>
        </div>
        <div>
          <span class="text-dark mr-2">${i18nText('Gas limit:')}</span>
          <span>${tx.gas}</span>
        </div>
        ${tx.runtimeSummary ? yo`
        <div class="mt-3 p-2 border" data-id="transactionRuntimeSummary">
          <div class="font-weight-bold text-dark mb-1">${i18nText('TRON transaction summary')}</div>
          <div><span class="text-dark mr-2">${i18nText('Network:')}</span><span data-id="transactionSummaryNetwork">${tx.runtimeSummary.network || network.name}</span></div>
          <div><span class="text-dark mr-2">feeLimit:</span><span data-id="transactionSummaryFeeLimit">${tx.runtimeSummary.feeLimit != null ? tx.runtimeSummary.feeLimit : i18nText('(default)')}</span></div>
          <div><span class="text-dark mr-2">callValue:</span><span data-id="transactionSummaryCallValue">${tx.runtimeSummary.callValue != null ? tx.runtimeSummary.callValue : 0}</span></div>
          <div><span class="text-dark mr-2">tokenId:</span><span data-id="transactionSummaryTokenId">${tx.runtimeSummary.tokenId != null ? tx.runtimeSummary.tokenId : 0}</span></div>
          <div><span class="text-dark mr-2">tokenValue:</span><span data-id="transactionSummaryTokenValue">${tx.runtimeSummary.tokenValue != null ? tx.runtimeSummary.tokenValue : 0}</span></div>
        </div>` : null}
        ${
          network.lastBlock.baseFeePerGas ? yo`
          <div class="align-items-center my-1" data-i18n-title="Represents the part of the tx fee that goes to the miner." title="Represents the part of the tx fee that goes to the miner.">
            <div class='d-flex'>
              <span class="text-dark mr-2 text-nowrap">${i18nText('Max Priority fee:')}</span>
              <input class="form-control mr-1 text-right" style='height: 1.2rem; width: 6rem;' value="0" id='maxpriorityfee' />
              <span data-i18n-title="visit https://etherscan.io/gastracker for current gas price info." title="visit https://etherscan.io/gastracker for current gas price info.">Gwei</span>
            </div>            
          </div>
          <div class="align-items-center my-1" data-i18n-title="Represents the maximum amount of fee that you will pay for this transaction. The minimun needs to be set to base fee." title="Represents the maximum amount of fee that you will pay for this transaction. The minimun needs to be set to base fee.">
            <div class='d-flex'>
              <span class="text-dark mr-2 text-nowrap">Max fee (Not less than base fee ${Web3.utils.fromWei(Web3.utils.toBN(parseInt(network.lastBlock.baseFeePerGas, 16)), 'Gwei')} Gwei):</span>
              <input class="form-control mr-1 text-right" style='height: 1.2rem; width: 6rem;' id='maxfee' oninput=${onMaxFeeChange} />
              <span>Gwei</span>
              <span class="text-dark ml-2"></span>
            </div>
          </div>`
            : yo`<div class="d-flex align-items-center my-1">
            <span class="text-dark mr-2 text-nowrap">${i18nText('Gas price:')}</span>
            <input class="form-control mr-1 text-right" style='width: 40px; height: 28px;' id='gasprice' oninput=${onGasPriceChange} />
            <span>${i18nText('Gwei (visit')} <a target='_blank' rel='noopener noreferrer' href='https://etherscan.io/gastracker'>${i18nText('Etherscan Gas Tracker')}</a> ${i18nText('for current gas price info.)')}</span>
          </div>`
        }
        <div class="mb-3">
          <span class="text-dark mr-2">${i18nText('Max transaction fee:')}</span>
          <span class="text-warning" id='txfee'></span>
        </div>
      </div>
      <div class="d-flex py-1 align-items-center custom-control custom-checkbox ${css.checkbox}">
        <input class="form-check-input custom-control-input" id='confirmsetting' type="checkbox">
        <label class="m-0 form-check-label custom-control-label">${i18nText('Do not show this warning again.')}</label>
      </div>
    </div>
  `

  initialParamsCb((txFeeText, gasPriceValue, gasPriceStatus) => {
    if (txFeeText) {
      el.querySelector('#txfee').textContent = txFeeText
    }
    if (el.querySelector('#gasprice') && gasPriceValue) {
      el.querySelector('#gasprice').value = gasPriceValue
      onGasPriceChange()
    }
    if (el.querySelector('#maxfee') && network && network.lastBlock && network.lastBlock.baseFeePerGas) {
      el.querySelector('#maxfee').value = Web3.utils.fromWei(Web3.utils.toBN(parseInt(network.lastBlock.baseFeePerGas, 16)), 'Gwei')
      onMaxFeeChange()
    }
    if (gasPriceStatus !== undefined) {
      el.gasPriceStatus = gasPriceStatus
    }
  })

  return el
}

module.exports = confirmDialog
