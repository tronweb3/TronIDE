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

import { BN } from 'ethereumjs-util'
const $ = require('jquery')
const { html: yo, i18nText, bindAttribute } = require('../../../../../../libs/remix-ui/i18n/dom')
const { uiMessage, t, registerMessages, isUiMessage } = require('../../../../../../libs/remix-ui/i18n/runtime')
registerMessages({
  'zh-CN': {
    'Insufficient TRC10 balance.': 'TRC10 代币余额不足。',
    'Enter a positive Token value, or clear the Token ID.': '请输入大于 0 的 Token value，或清空 Token ID。',
    'Unable to verify the TRC10 balance. Check the network and try again.': '无法核验 TRC10 代币余额，请检查网络后重试。'
  },
  'zh-TW': {
    'Insufficient TRC10 balance.': 'TRC10 代幣餘額不足。',
    'Enter a positive Token value, or clear the Token ID.': '請輸入大於 0 的 Token value，或清空 Token ID。',
    'Unable to verify the TRC10 balance. Check the network and try again.': '無法核驗 TRC10 代幣餘額，請檢查網路後重試。'
  }
})
const remixLib = require('@remix-project/remix-lib')
const txIntegerUtils = remixLib.execution.txIntegerUtils
const walletProviderAdapter = remixLib.execution.walletProviderAdapter
const EventManager = remixLib.EventManager
const css = require('../styles/run-tab-styles')
const copyToClipboard = require('../../ui/copy-to-clipboard')
const modalDialogCustom = require('../../ui/modal-dialog-custom')
const modalDialog = require('../../ui/modaldialog')
const addTooltip = require('../../ui/tooltip')
const helper = require('../../../lib/helper.js')
const { hashPersonalMessage } = require('../../../lib/helper')
const globalRegistry = require('../../../global/registry')

const { accountResourceSummary, accountPermissionSummary, isEmptyNodeReply } = require('../../lib/wallet-account-summary')

const ZERO = new BN('0', 10)
const SAFE_INTEGER_MAX = new BN(Number.MAX_SAFE_INTEGER.toString(), 10)
const TRC10_MIN_TOKEN_ID = new BN(txIntegerUtils.TRC10_MIN_TOKEN_ID.toString(), 10)
const TRX_TO_SUN = new BN('1000000', 10)
const INSUFFICIENT_TRX_ERROR = 'Insufficient TRX'
const ACCOUNT_BALANCE_POLL_INTERVAL = 30000
const BALANCE_RATE_LIMIT_BACKOFF = 60000

class SettingsUI {
  constructor (blockchain, networkModule) {
    this.blockchain = blockchain
    this.event = new EventManager()
    this._components = {}
    this._intervals = []
    this._timeouts = []
    this._blockchainEventHandlers = []
    this._selectExEnvChangeHandler = null
    this._destroyed = false
    this._transactionDrafts = new WeakMap()
    this._registerBlockchainEvent('initiatingTransaction', (_timestamp, tx) => {
      if (tx && !tx.useCall && this.el) this._transactionDrafts.set(tx, { values: this.transactionValueDraft(), context: this.accountContext() })
    })

    this._onTransactionExecuted = (error, from, to, data, lookupOnly, txResult, timestamp, payload, tx) => {
      if (this._destroyed) return
      // Failures now reach this event too (the recorder needs them to stamp
      // reverted steps). Keep the pre-existing behavior for this panel: a
      // failed/rejected tx leaves the value fields as the user typed them.
      if (error) { this._transactionDrafts.delete(tx); return }
      if (!lookupOnly && this.el) this.resetSubmittedValueDraft(tx)
      this.updateAccountBalances()
    }
    this._registerBlockchainEvent('transactionExecuted', this._onTransactionExecuted)
    this._components = {
      registry: globalRegistry,
      networkModule: networkModule
    }
    this._components.registry = globalRegistry
    this._deps = {
      config: this._components.registry.get('config').api
    }

    this._onPersonalModeChanged = this.onPersonalChange.bind(this)
    this._deps.config.events.on('settings/personal-mode_changed', this._onPersonalModeChanged)

    this._accountBalanceInterval = setInterval(() => {
      this.updateAccountBalances()
    }, ACCOUNT_BALANCE_POLL_INTERVAL)
    this._intervals.push(this._accountBalanceInterval)
    this._lastBalanceRateLimitAt = 0

    this.accountListCallId = 0
    this.loadedAccounts = {}
    this.loadedAccountsProvider = null
    this.pendingAccountsProvider = null
    this.lastAccountListError = null
    this._balanceEpoch = 0
    this._balanceRequest = 0
  }

  _registerBlockchainEvent (eventName, handler) {
    this._blockchainEventHandlers.push({ eventName, handler })
    this.blockchain.event.register(eventName, handler)
  }

  transactionValueDraft () {
    return JSON.stringify(['value', 'tokenId', 'tokenValue', 'unit', 'txorigin'].map(id => this.el?.querySelector(`#${id}`)?.value))
  }

  resetSubmittedValueDraft (tx) {
    const submitted = this._transactionDrafts.get(tx)
    this._transactionDrafts.delete(tx)
    // A receipt belongs to its submitted form, not to a later draft or account.
    if (!submitted || submitted.values !== this.transactionValueDraft() || !this.sameAccountContext(submitted.context)) return
    for (const id of ['value', 'tokenId', 'tokenValue']) {
      this.el.querySelector(`#${id}`).value = 0
      this.setFieldValidationError(id)
    }
  }

  _isDestroyed () {
    return this._destroyed
  }

  _isRateLimitError (err) {
    if (!err) return false
    const status = err.status || err.statusCode || err.code
    const message = String(err.message || err.toString ? err.toString() : err).toLowerCase()
    return status === 429 || message.includes('429') || message.includes('too many requests') || message.includes('rate limit')
  }

  accountContext () {
    let web3
    try { web3 = this.blockchain.web3() } catch (e) { /* disconnected */ }
    return { provider: this.blockchain.getProvider(), web3, host: web3?.fullNode?.host || '', network: this.netUI?.textContent || '' }
  }

  sameAccountContext (left, right = this.accountContext()) {
    return left && left.provider === right.provider && left.web3 === right.web3 && left.host === right.host && left.network === right.network
  }

  invalidateAccountData () {
    this._balanceEpoch++
    this._lastBalanceRateLimitAt = 0
    this._balanceContext = this.accountContext()
    const accounts = this.el?.querySelectorAll('#txorigin option') || []
    accounts.forEach(account => { account.textContent = helper.shortenAddress(account.value) + ' (— TRX)' })
    this.renderAccountSummary(null, null, true)
  }

  updateAccountBalances () {
    if (this._destroyed || !this.el) return
    if (!this.sameAccountContext(this._balanceContext)) this.invalidateAccountData()
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
    if (Date.now() - this._lastBalanceRateLimitAt < BALANCE_RATE_LIMIT_BACKOFF) return
    const context = this.accountContext()
    const epoch = this._balanceEpoch
    const request = ++this._balanceRequest
    this.updateAccountSummary()
    this.el.querySelectorAll('#txorigin option').forEach(account => {
      this.blockchain.getBalanceInEther(account.value, (err, balance) => {
        if (this._destroyed || epoch !== this._balanceEpoch || request !== this._balanceRequest || !this.sameAccountContext(context) || !account.isConnected) return
        if (err) {
          if (this._isRateLimitError(err)) this._lastBalanceRateLimitAt = Date.now()
          account.textContent = helper.shortenAddress(account.value) + ' (— TRX)'
          return
        }
        account.textContent = helper.shortenAddress(account.value, String(balance))
      })
    })
  }

  renderAccountSummary (resources, account, loading = false) {
    const root = this.el?.querySelector('#accountSummary')
    if (!root) return
    root.hidden = this.blockchain.getProvider() !== 'injected'
    const resource = accountResourceSummary(resources)
    const permission = accountPermissionSummary(account)
    const permissionsOpen = Boolean(root.querySelector('details')?.open)
    yo.update(root, yo`<div id="accountSummary" class="small text-muted" hidden=${this.blockchain.getProvider() !== 'injected'}>
      <div data-id="walletResources">${loading ? i18nText('Loading account details…') : i18nText('Available: {energy} Energy · {bandwidth} Bandwidth', resource)}</div>
      ${!loading && isEmptyNodeReply(resources) && isEmptyNodeReply(account) ? yo`<div data-id="walletAccountInactive">${i18nText('Account not activated.')}</div>` : ''}
      <details open=${permissionsOpen}>
        <summary>${i18nText('Account permissions')}</summary>
        <div>${loading ? i18nText('Loading…') : permission ? i18nText('Owner threshold: {ownerThreshold} · Active permissions: {activeCount}', permission) : i18nText('Account permissions unavailable.')}</div>
        <div>${i18nText('Review signing permissions in TronLink. This is not a multisig transaction builder.')}</div>
      </details>
    </div>`)
  }

  async updateAccountSummary () {
    const account = this.el?.querySelector('#txorigin')?.value
    const context = this.accountContext()
    const epoch = this._balanceEpoch
    const request = this._summaryRequest = (this._summaryRequest || 0) + 1
    if (!account || context.provider !== 'injected') return this.renderAccountSummary(null, null)
    const read = async (method) => {
      try {
        const trx = context.web3?.trx
        if (typeof trx?.[method] !== 'function') return null
        return await walletProviderAdapter.withWalletTimeout(Promise.resolve(trx[method](account)), walletProviderAdapter.WALLET_NODE_TIMEOUT_MS, walletProviderAdapter.WALLET_ERROR_CODES.WALLET_REQUEST_TIMEOUT)
      } catch (e) { return null }
    }
    const [resources, details] = await Promise.all([read('getAccountResources'), read('getAccount')])
    if (this._destroyed || epoch !== this._balanceEpoch || request !== this._summaryRequest || !this.sameAccountContext(context) || account !== this.el?.querySelector('#txorigin')?.value) return
    this.renderAccountSummary(resources, details)
  }

  updateFeeHint () {
    const input = this.el?.querySelector('#gasLimit')
    const hint = this.el?.querySelector('#gasLimitHint')
    if (!input || !hint) return
    const valid = !this.getFieldValidationError('gasLimit')
    const sun = valid ? BigInt(input.value || '0') : null
    const trx = sun === null ? '—' : `${sun / 1000000n}${sun % 1000000n ? '.' + String(sun % 1000000n).padStart(6, '0').replace(/0+$/, '') : ''}`
    hint.replaceChildren(i18nText('Energy fee cap: {trx} TRX; bandwidth is extra.', { trx }))
  }

  isZeroOnlyValue (value = '') {
    return /^0*$/.test(value)
  }

  normalizeIntegerInput (id) {
    const valueEl = this.el.querySelector(`#${id}`)
    if (!valueEl.value) {
      valueEl.value = 0
      return ZERO
    }

    // Validation must run before normalization: never turn an invalid amount
    // into a valid zero and send a different transaction than the user entered.
    if (this.getFieldValidationError(id)) return null
    const value = new BN(valueEl.value, 10)
    valueEl.value = value.toString(10)
    return value
  }

  // Chromium's native spinner auto-repeats on press-and-hold and keeps firing
  // while the cursor is dragged out of the button (v2.2.0 runaway bug). We
  // intercept mousedown in the right-edge spinner zone, fire exactly one
  // stepUp/stepDown, and call preventDefault so the browser never starts
  // its repeat timer or drag-scrub.
  handleSpinnerMousedown (e) {
    const inputEl = e.currentTarget
    if (!inputEl || inputEl.disabled || inputEl.readOnly) return
    const rect = inputEl.getBoundingClientRect()
    if (e.clientX < rect.right - 18) return
    e.preventDefault()
    try {
      if (e.clientY < rect.top + rect.height / 2) inputEl.stepUp()
      else inputEl.stepDown()
    } catch (err) {
      console.debug('[runTabSettings] numeric spinner step failed', err)
    }
    inputEl.dispatchEvent(new Event('input', { bubbles: true }))
    inputEl.dispatchEvent(new Event('change', { bubbles: true }))
  }

  getFieldLabel (id) {
    switch (id) {
      case 'value':
        return 'Transaction value'
      case 'gasLimit':
        return 'Fee limit'
      case 'tokenId':
        return 'Token ID'
      case 'tokenValue':
        return 'Token value'
      case 'userFeePer':
        return 'User fee percentage'
      case 'originEnergy':
        return 'Origin energy limit'
      default:
        return id
    }
  }

  getValueUnitMultiplier () {
    const unitEl = this.el.querySelector('#unit')
    const option = unitEl?.options?.[unitEl.selectedIndex]
    return option?.dataset?.unit === 'mwei' ? TRX_TO_SUN : new BN('1', 10)
  }

  getValueInSunBN () {
    const valueEl = this.el.querySelector('#value')
    return new BN(txIntegerUtils.parseTransactionValueToSun(valueEl.value || '0', this.getValueUnitMultiplier().eq(TRX_TO_SUN) ? 'trx' : 'sun'), 10)
  }

  getFieldValidationError (id) {
    const valueEl = this.el.querySelector(`#${id}`)
    if (!valueEl) return ''
    if (id === 'value' && !valueEl.validity?.badInput) {
      try { this.getValueInSunBN(); return '' } catch (error) { return error.message }
    }
    if (valueEl.validity?.badInput || (valueEl.value !== '' && !/^\d+$/.test(valueEl.value))) {
      return `${this.getFieldLabel(id)} must be a non-negative integer.`
    }
    if (valueEl.value === '') return ''

    let value
    try {
      value = new BN(valueEl.value, 10)
    } catch (e) {
      return `${this.getFieldLabel(id)} must be a non-negative integer.`
    }

    if (value.lt(ZERO)) {
      return `${this.getFieldLabel(id)} must be a non-negative integer.`
    }

    if (id === 'value') {
      value = value.mul(this.getValueUnitMultiplier())
    }

    // Transaction value is a 256-bit SUN quantity and can exceed the
    // JavaScript safe-integer limit; the execution runners preserve it as a
    // decimal string/BigInt. Fee and TRC10 fields still use the legacy
    // number-based APIs and must remain within the safe range.
    if (['gasLimit', 'tokenId', 'tokenValue'].includes(id) && value.gt(SAFE_INTEGER_MAX)) {
      return txIntegerUtils.formatSafeIntegerRangeError(this.getFieldLabel(id))
    }

    if (id === 'tokenId' && value.gt(ZERO) && value.lt(TRC10_MIN_TOKEN_ID)) {
      return `Token ID must be 0 or greater than ${txIntegerUtils.TRC10_MIN_TOKEN_ID}.`
    }

    return ''
  }

  async validateTrxBalance () {
    const request = this._valueValidationId = (this._valueValidationId || 0) + 1
    const rangeError = this.validateValue()
    if (rangeError) return rangeError

    const value = this.getValueInSunBN()
    if (value.isZero()) return ''

    const draft = this.transactionValueDraft()
    const context = this.accountContext()
    const current = () => !this._destroyed && request === this._valueValidationId && draft === this.transactionValueDraft() && this.sameAccountContext(context)

    try {
      const account = this.getSelectedAccount()
      const balance = await new Promise((resolve, reject) => {
        this.blockchain.getBalanceInEther(account, (err, balance) => {
          if (err) return reject(err)
          resolve(balance)
        })
      })
      const balanceInSun = new BN(this.blockchain.toWei(String(balance), 'mwei'), 10)
      const message = value.gt(balanceInSun) ? INSUFFICIENT_TRX_ERROR : ''
      if (!current()) return t('Transaction inputs changed. Check the current values and try again.')
      this.setFieldValidationError('value', message)
      return message
    } catch (e) {
      if (!current()) return t('Transaction inputs changed. Check the current values and try again.')
      console.warn(`Unable to validate TRX balance: ${e.message || e}`)
      return ''
    }
  }

  setFieldValidationError (id, message = '') {
    const inputEl = this.el.querySelector(`#${id}`)
    const errorEl = this.el.querySelector(`#${id}Error`)

    if (inputEl) {
      inputEl.classList.toggle('is-invalid', Boolean(message))
      inputEl.style.backgroundImage = message ? 'none' : ''
      inputEl.style.paddingRight = message ? '0.75rem' : ''
    }
    if (inputEl) inputEl.setAttribute('aria-invalid', String(Boolean(message)))
    if (errorEl) errorEl.replaceChildren(i18nText(message))
    if (id === 'gasLimit') this.updateFeeHint()
  }

  validateInputRange (id) {
    const message = this.getFieldValidationError(id)
    this.setFieldValidationError(id, message)
    return message
  }

  validateInputKey (e) {
    if (e.key === '.' && this.getValueUnitMultiplier().eq(TRX_TO_SUN)) return
    // preventing not numeric keys
    // preventing 000 case
    if (!helper.isNumeric(e.key) ||
      (e.key === '0' && this.isZeroOnlyValue(this.el.querySelector('#value').value) && this.el.querySelector('#value').value.length > 0)) {
      e.preventDefault()
      e.stopImmediatePropagation()
    }
  }

  validateValue () {
    const error = this.validateInputRange('value')
    if (error) return error
    const input = this.el.querySelector('#value')
    if (!input.value) input.value = '0'
    return ''
  }

  validateInputKeyExtend (e, id) {
    const qs = `#${id}`
    // preventing not numeric keys
    // preventing 000 case
    if (!helper.isNumeric(e.key) ||
      (e.key === '0' && this.isZeroOnlyValue(this.el.querySelector(qs).value) && this.el.querySelector(qs).value.length > 0)) {
      e.preventDefault()
      e.stopImmediatePropagation()
    }
  }

  validateValueExtend (id) {
    const valueEl = this.el.querySelector(`#${id}`)
    const error = this.validateInputRange(id)
    if (error) return error
    const v = this.normalizeIntegerInput(id)

    if (id === 'userFeePer') {
      if (v.gtn(100)) valueEl.value = 100
    }
    if (id === 'originEnergy') {
      if (v.gtn(10000000)) valueEl.value = 10000000
    }

    return this.validateInputRange(id)
  }

  async validateTrc10Fields () {
    const request = this._tokenValidationId = (this._tokenValidationId || 0) + 1
    let validationError = this.validateValueExtend('tokenId')
    if (validationError) {
      this.setFieldValidationError('tokenValue')
      return validationError
    }

    validationError = this.validateValueExtend('tokenValue')
    if (validationError) return validationError

    const tokenId = new BN(String(this.el.querySelector('#tokenId').value || '0'), 10)
    const tokenValue = new BN(String(this.el.querySelector('#tokenValue').value || '0'), 10)
    const draft = this.transactionValueDraft()
    const context = this.accountContext()
    validationError = await this.validateTrc10Transfer(tokenId, tokenValue)
    if (this._destroyed || request !== this._tokenValidationId || draft !== this.transactionValueDraft() || !this.sameAccountContext(context)) return t('Transaction inputs changed. Check the current values and try again.')
    this.setFieldValidationError('tokenValue', validationError)
    // The active UI field keeps its source descriptor for language changes;
    // transaction callbacks are a string-only boundary.
    return isUiMessage(validationError) ? t(validationError) : validationError
  }

  async validateTrc10Transfer (tokenId, tokenValue) {
    const validationError = txIntegerUtils.validateTrc10Inputs(tokenId, tokenValue)
    // This diagnostic is authored by our integer validator, not provider data.
    if (validationError) return validationError === 'No asset' ? uiMessage('Enter a positive Token value, or clear the Token ID.') : validationError

    if (tokenValue.lten(0)) return ''

    try {
      const tokenBalance = await this.blockchain.getTokenBalance(this.getSelectedAccount(), tokenId.toString(10))
      if (tokenBalance.lt(tokenValue)) return uiMessage('Insufficient TRC10 balance.')
    } catch (e) {
      const provider = this.blockchain.getProvider()
      const shouldBlockTransfer = provider === 'vm' || provider === 'injected'
      console.warn(`Unable to validate TRC10 balance for token ${tokenId.toString(10)} on ${provider}: ${e.message || e}`)
      if (shouldBlockTransfer) return uiMessage('Unable to verify the TRC10 balance. Check the network and try again.')
    }

    return ''
  }

  getAddress () {
    const address = document.querySelector('#runTabView #txorigin').value
    return remixLib.util.addressToBase58(address)
  }

  activateIconButtonFromKeyboard (event, action) {
    if (!event || (event.key !== 'Enter' && event.key !== ' ')) return
    event.preventDefault()
    if (event.currentTarget && event.currentTarget.getAttribute('aria-disabled') === 'true') return
    action()
  }

  render () {
    this.netUI = yo`<span class="${css.network} badge badge-secondary"></span>`

    var environmentEl = yo`
      <div class="${css.crow}">
        <label id="selectExEnv" for="selectExEnvOptions" class="${css.settingsLabel}"> ${i18nText('Environment')} </label>
        <div class="${css.environment}">
          <select id="selectExEnvOptions" data-id="settingsSelectEnvOptions" class="form-control ${css.select} custom-select">
            <option id="vm-mode-tron" data-id="settingsVMLondonMode"
              data-i18n-title="Execution environment does not connect to any node, everything is local and in memory only." title="Execution environment does not connect to any node, everything is local and in memory only."
              value="vm-tron" name="executionContext" fork="tron"> ${i18nText('JavaScript VM (Tron)')} </option>
            <option id="vm-mode-tron-node-constraints" data-id="settingsVMNodeConstraintsMode"
              data-i18n-title="Local TVM mode with a contract-size constraint; node activation and resource rules still require a real FullNode." title="Local TVM mode with a contract-size constraint; node activation and resource rules still require a real FullNode."
              value="vm-tron-node" name="executionContext" fork="tron" profile="node-constraints"> ${i18nText('JavaScript VM (Tron · node constraints)')} </option>
            <option id="injected-mode" data-id="settingsInjectedMode"
              data-i18n-title="Execution environment has been provided by TronLink or similar provider." title="Execution environment has been provided by TronLink or similar provider."
              value="injected" name="executionContext"> ${i18nText('Injected TronWeb')} </option>
          </select>
        </div>
      </div>
    `
    const networkEl = yo`
    <div class="${css.crow}">
        <div class="${css.settingsLabel}">
        </div>
        <div class="${css.environment}" data-id="settingsNetworkEnv">
          ${this.netUI}
        </div>
      </div>
    `
    const accountEl = yo`
      <div class="${css.crow}">
        <div>
          <label class="${css.settingsLabel}" for="txorigin">${i18nText('Account')}</label>
          <span id="remixRunPlusWrapper" onload=${this.updatePlusButton.bind(this)}>
            <i id="remixRunPlus" class="fas fa-plus-circle ${css.icon} tooltip-above ta-add" role="button" tabindex="0" data-i18n-aria-label="Create a new account" aria-label="Create a new account" aria-disabled="false" onclick=${this.newAccount.bind(this)} onkeydown=${(event) => this.activateIconButtonFromKeyboard(event, () => this.newAccount())}  data-i18n-title="Create a new account" title="Create a new account"></i>
          </span>
        </div>
        <div class="${css.account}">
          <select data-id="runTabSelectAccount" name="txorigin" class="form-control ${css.select} custom-select pr-4" id="txorigin" onchange=${() => { this.validateTrxBalance(); this.validateTrc10Fields(); this.renderAccountSummary(null, null, true); this.updateAccountSummary() }}></select>
          <div>${copyToClipboard(this.getAddress)}</div>
          <i id="remixRunSignMsg" data-id="settingsRemixRunSignMsg" class="mx-1 fas fa-edit ${css.icon} tooltip-above ta-right" role="button" tabindex="0" data-i18n-aria-label="Sign using this account" aria-label="Sign using this account" onclick=${this.signMessage.bind(this)} onkeydown=${(event) => this.activateIconButtonFromKeyboard(event, () => this.signMessage())} data-i18n-data-title="Sign using this account" data-title="Sign using this account" data-i18n-title="Sign using this account" title="Sign using this account"></i>
        </div>
        <div id="accountSummary" class="small text-muted" hidden></div>
      </div>
    `

    const gasPriceEl = yo`
      <div class="${css.crow}">
        <label class="${css.settingsLabel}" for="gasLimit">${i18nText('Fee limit')} (SUN)</label>
        <input
          type="number"
          min="0"
          pattern="^[0-9]"
          step="1"
          class="form-control ${css.gasNval} ${css.col2}"
          id="gasLimit"
          aria-describedby="gasLimitHint gasLimitError"
          data-i18n-aria-label="Fee limit" aria-label="Fee limit"
          value="400000000"
          data-i18n-title="Enter the fee limit" title="Enter the fee limit"
          onmousedown=${(e) => this.handleSpinnerMousedown(e)}
          onkeypress=${(e) => this.validateInputKeyExtend(e, 'gasLimit')}
          oninput=${() => this.validateInputRange('gasLimit')}
          onchange=${() => this.validateValueExtend('gasLimit')}
        >
        <div id="gasLimitError" class="${css.inputError}"></div>
        <div id="gasLimitHint" class="small text-muted">${i18nText('Energy fee cap: {trx} TRX; bandwidth is extra.', { trx: '400' })}</div>
      </div>
    `

    const valueEl = yo`
      <div class="${css.crow}">
        <label class="${css.settingsLabel}" data-id="remixDRValueLabel" for="value">${i18nText('Value')}</label>
        <div class="${css.gasValueContainer}">
          <input
            type="number"
            min="0"
            pattern="^[0-9]"
            step="1"
            class="form-control ${css.gasNval} ${css.col2}"
            id="value"
            data-id="dandrValue"
            data-i18n-aria-label="Value" aria-label="Value"
            value="0"
            data-i18n-title="Enter the value and choose the unit" title="Enter the value and choose the unit"
            onmousedown=${(e) => this.handleSpinnerMousedown(e)}
            onkeypress=${(e) => this.validateInputKey(e)}
            oninput=${() => this.validateInputRange('value')}
            onchange=${() => this.validateTrxBalance()}
          >
          <select name="unit" data-i18n-aria-label="Value unit" aria-label="Value unit" class="form-control ${css.gasNvalUnit} ${css.col2_2} custom-select" id="unit" onchange=${() => { this.el.querySelector('#value').step = this.getValueUnitMultiplier().eq(TRX_TO_SUN) ? '0.000001' : '1'; this.validateTrxBalance() }}>
            <option data-unit="wei">sun</option>
            <option data-unit="mwei">trx</option>
          </select>
        </div>
        <div id="valueError" class="${css.inputError}"></div>
      </div>
    `

    const extendEl = yo`
      <div class="${css.crow}">
        <div class="${css.gasValueContainer}">
          <div class="${css.gasNTid}">
            <div>
              <label class="${css.settingsLabel}" data-id="remixDRTokenIdLabel" for="tokenId">${i18nText('Token ID')}</label>
              <span id="remixTokenPlusWrapper" data-i18n-title="Add a trc10 token" title="Add a trc10 token" onload=${this.updateTokenPlusButton.bind(this)}>
                <i id="remixTokenPlus" class="fas fa-plus-circle ${css.icon}" role="button" tabindex="0" data-i18n-aria-label="Add a TRC10 token" aria-label="Add a TRC10 token" aria-disabled="false" onclick=${this.newToken.bind(this)} onkeydown=${(event) => this.activateIconButtonFromKeyboard(event, () => this.newToken())}></i>
              </span>
            </div>
            <input
              type="number"
              min="1000001"
              pattern="^[0-9]"
              step="1"
              class="form-control ${css.col2}"
              id="tokenId"
              data-id="dandrTokenId"
              data-i18n-aria-label="Token ID" aria-label="Token ID"
              value="0"
              data-i18n-title="Enter the trc10 id" title="Enter the trc10 id"
              onmousedown=${(e) => this.handleSpinnerMousedown(e)}
              onkeypress=${(e) => this.validateInputKeyExtend(e, 'tokenId')}
              oninput=${() => this.validateInputRange('tokenId')}
              onchange=${() => this.validateTrc10Fields()}
            >
            <div id="tokenIdError" class="${css.inputError}"></div>
          </div>
          <div class="${css.gasNTval}">
            <label class="${css.settingsLabel}" data-id="remixDRTokenValueLabel" for="tokenValue">${i18nText('Token value')}</label>
            <input
              type="number"
              min="0"
              pattern="^[0-9]"
              step="1"
              class="form-control ${css.col2}"
              id="tokenValue"
              data-id="dandrTokenValue"
              data-i18n-aria-label="Token value" aria-label="Token value"
              value="0"
              data-i18n-title="Enter the trc10 value" title="Enter the trc10 value"
              onmousedown=${(e) => this.handleSpinnerMousedown(e)}
              onkeypress=${(e) => this.validateInputKeyExtend(e, 'tokenValue')}
              oninput=${() => this.validateInputRange('tokenValue')}
              onchange=${() => this.validateTrc10Fields()}
            >
            <div id="tokenValueError" class="${css.inputError}"></div>
          </div>
        </div>
      </div>
      <div id="userFeePerWrapper" class="${css.crow}">
        <label class="${css.settingsLabel}" data-id="remixDRFeePerLabel" for="userFeePer">${i18nText('User Fee Percentage')}</label>
        <div class="${css.gasValueContainer}">
          <input
            type="number"
            min="0"
            pattern="^[0-9]"
            step="1"
            class="form-control ${css.gasNval} ${css.col2}"
            id="userFeePer"
            data-id="dandrFeePerValue"
            data-i18n-aria-label="User Fee Percentage" aria-label="User Fee Percentage"
            value="100"
            data-i18n-title="Enter the user fee percentage" title="Enter the user fee percentage"
            onkeypress=${(e) => this.validateInputKeyExtend(e, 'userFeePer')}
            oninput=${() => this.validateInputRange('userFeePer')}
            onchange=${() => this.validateValueExtend('userFeePer')}
          >
        </div>
        <div id="userFeePerError" class="${css.inputError}"></div>
      </div>
      <div id="originEnergyWrapper" class="${css.crow}">
        <label class="${css.settingsLabel}" data-id="remixDROriginEnergyLabel" for="originEnergy">${i18nText('Origin Energy Limit')}</label>
        <div class="${css.gasValueContainer}">
          <input
            type="number"
            min="0"
            pattern="^[0-9]"
            step="1"
            class="form-control ${css.gasNval} ${css.col2}"
            id="originEnergy"
            data-id="dandrOriginEnergyValue"
            data-i18n-aria-label="Origin Energy Limit" aria-label="Origin Energy Limit"
            value="10000000"
            data-i18n-title="Enter the origin energy limit" title="Enter the origin energy limit"
            onkeypress=${(e) => this.validateInputKeyExtend(e, 'originEnergy')}
            oninput=${() => this.validateInputRange('originEnergy')}
            onchange=${() => this.validateValueExtend('originEnergy')}
          >
        </div>
        <div id="originEnergyError" class="${css.inputError}"></div>
      </div>
    `

    const extendWrapperEl = yo`
      <div>
        <div id="extendwrapper" class="${css.extendWrapper}">
          ${extendEl}
        </div>
        <button type="button" id="extendbtn" class="btn btn-link btn-sm ${css.extendBtn}" aria-expanded="false" aria-controls="extendwrapper" onclick=${() => showExtend()}>
          ${i18nText('Advanced settings')} <i class="fas fa-angle-down" aria-hidden="true"></i>
        </button>
      </div>
    `

    const el = yo`
      <div class="${css.settings}">
        ${environmentEl}
        ${networkEl}
        ${accountEl}
        ${gasPriceEl}
        ${valueEl}
        ${extendWrapperEl}
      </div>
    `

    var showExtend = () => {
      var extendBtn = extendWrapperEl.querySelector('#extendbtn')
      var extendWrapper = extendWrapperEl.querySelector('#extendwrapper')

      const expanded = extendBtn.getAttribute('aria-expanded') !== 'true'
      extendBtn.setAttribute('aria-expanded', String(expanded))
      extendBtn.querySelector('i').className = expanded ? 'fas fa-angle-up' : 'fas fa-angle-down'
      extendWrapper.style.display = expanded ? 'block' : 'none'
    }

    var selectExEnv = environmentEl.querySelector('#selectExEnvOptions')
    this.setDropdown(selectExEnv)

    this._onContextChanged = (context, silent) => {
      if (this._isDestroyed()) return
      this.invalidateAccountData()
      this.setFinalContext()
      this.updateAccountBalances()
    }
    this._registerBlockchainEvent('contextChanged', this._onContextChanged)

    this._onNetworkStatus = ({ error, network }) => {
      if (this._isDestroyed()) return
      if (error) {
        this.netUI.replaceChildren(i18nText('Unknown network'))
        this.invalidateAccountData()
        this.renderAccountSummary(null, null)
        return
      }
      const networkProvider = this._components.networkModule.getNetworkProvider.bind(this._components.networkModule)
      const label = (networkProvider() === 'vm') ? network.name : `${network.name} (${network.id || '-'}) network`
      if (this.netUI.textContent !== label) {
        this.netUI.textContent = label
        this.invalidateAccountData()
        this.updateAccountBalances()
      }
    }
    this._registerBlockchainEvent('networkStatus', this._onNetworkStatus)

    this._accountListInterval = setInterval(() => {
      this._safeFillAccountsList()
    }, 1000)
    this._intervals.push(this._accountListInterval)

    this.el = el

    this._safeFillAccountsList()
    this.setFinalContextAfterLoad()
    return el
  }

  setDropdown (selectExEnv) {
    this.selectExEnv = selectExEnv

    const addProvider = (network) => {
      if (this._isDestroyed()) return
      selectExEnv.appendChild(yo`<option
        title="provider name: ${network.name}"
        value="${network.name}"
        name="executionContext"
      >
        ${network.name}
      </option>`)
      addTooltip(yo`<span><b>${network.name}</b> ${i18nText('provider added')}</span>`)
    }

    const removeProvider = (name) => {
      if (this._isDestroyed()) return
      var env = selectExEnv.querySelector(`option[value="${name}"]`)
      if (env) {
        selectExEnv.removeChild(env)
        addTooltip(yo`<span><b>${name}</b> ${i18nText('provider removed')}</span>`)
      }
    }
    this._onProviderAdded = provider => addProvider(provider)
    this._onProviderRemoved = name => removeProvider(name)
    this._registerBlockchainEvent('addProvider', this._onProviderAdded)
    this._registerBlockchainEvent('removeProvider', this._onProviderRemoved)

    this._selectExEnvChangeHandler = (event) => {
      if (this._destroyed || !this.el) return
      const provider = selectExEnv.options[selectExEnv.selectedIndex]
      const fork = provider.getAttribute('fork') // can be undefined if connected to an external source (web3 provider / injected)
      const profile = provider.getAttribute('profile') || 'fast'
      let context = provider.value
      context = context.startsWith('vm') ? 'vm' : context // context has to be 'vm', 'web3' or 'injected'
      if (this.loadedAccountsProvider && this.loadedAccountsProvider !== context) {
        this.clearAccountsList()
      }
      this.pendingAccountsProvider = context
      this.loadedAccountsProvider = context
      this.setExecutionContext({ context, fork, profile })
    }
    selectExEnv.addEventListener('change', this._selectExEnvChangeHandler)

    selectExEnv.value = this._getProviderDropdownValue()
  }

  setExecutionContext (context, done) {
    if (this._isDestroyed()) {
      if (done) done('UI destroyed')
      return
    }
    let completed = false
    const finish = (error) => {
      if (completed) return
      completed = true
      if (done) done(error)
    }
    this.blockchain.changeExecutionContext(context, () => {
      modalDialogCustom.prompt('External node request', this.web3ProviderDialogBody(), 'http://127.0.0.1:8545', (target) => {
        this.blockchain.setProviderFromEndpoint(target, context, (alertMsg) => {
          if (this._isDestroyed()) return finish('UI destroyed')
          if (alertMsg) addTooltip(alertMsg)
          this.setFinalContext()
          finish(alertMsg)
        })
      }, () => {
        if (this._isDestroyed()) return finish('UI destroyed')
        this.setFinalContext()
        finish('Canceled by user.')
      })
    }, (alertMsg) => {
      if (this._isDestroyed()) return finish('UI destroyed')
      addTooltip(alertMsg)
      finish(alertMsg)
    }, () => {
      if (this._isDestroyed()) return finish('UI destroyed')
      this.setFinalContext()
      finish()
    })
  }

  web3ProviderDialogBody () {
    const thePath = '<path/to/local/folder/for/test/chain>'

    return yo`
      <div class=""> ${i18nText('Note: To use Geth & https://remix.ethereum.org, configure it to allow requests from Remix:(see')} <a href="https://geth.ethereum.org/docs/rpc/server" target="_blank" rel="noopener noreferrer">${i18nText('Geth Docs on rpc server')}</a>)
        <div class="border p-1">geth --http --http.corsdomain https://remix.ethereum.org</div>
        <br> ${i18nText('To run Remix & a local Geth test node, use this command: (see')} <a href="https://geth.ethereum.org/getting-started/dev-mode" target="_blank" rel="noopener noreferrer">${i18nText('Geth Docs on Dev mode')}</a>)
        <div class="border p-1">geth --http --http.corsdomain="${window.origin}" --http.api web3,eth,debug,personal,net --vmdebug --datadir ${thePath} --dev console</div>
        <br>
        <br>
        <b>${i18nText('WARNING:')}</b> ${i18nText('It is not safe to use the --http.corsdomain flag with a wildcard:')} <b>--http.corsdomain *</b>
        <br>
        <br>${i18nText('For more info:')} <a href="https://remix-ide.readthedocs.io/en/latest/run.html#more-about-web3-provider" target="_blank" rel="noopener noreferrer">${i18nText('Remix Docs on Web3 Provider')}</a>
        <br>
        <br> ${i18nText('Web3 Provider Endpoint')} </div>
    `
  }

  /**
   * generate a value used by the env dropdown list.
   * @return {String} - can return 'vm-berlin, 'vm-london', 'injected' or 'web3'
   */
  _getProviderDropdownValue () {
    const provider = this.blockchain.getProvider()
    const fork = this.blockchain.getCurrentFork()
    if (provider !== 'vm') return provider
    const profile = this.blockchain.getCurrentVMProfile ? this.blockchain.getCurrentVMProfile() : 'fast'
    return profile === 'node-constraints' ? `${provider}-${fork}-node` : provider + '-' + fork
  }

  setFinalContext () {
    if (this._isDestroyed()) return
    // set the final context. Cause it is possible that this is not the one we've originaly selected
    this.selectExEnv.value = this._getProviderDropdownValue()
    this.reconcileAccountsProvider()
    this.event.trigger('clearInstance', [])
    this.updatePlusButton()
    this.updateTokenPlusButton()
  }

  // The env dropdown handler (and connectInjectedTronWeb) optimistically mark the
  // account-list state as the *requested* provider before the switch resolves. But
  // an injected switch can fail and fall back — e.g. the TronLink wallet is locked,
  // so askPermission() rejects and executionContextChange leaves us on 'vm'. In that
  // case pendingAccountsProvider/loadedAccountsProvider stay stuck on 'injected' while
  // the live provider is 'vm', and fillAccountsList's pending-provider guard then
  // returns early forever, leaving the account list blank (WAL-LOCK-1).
  // setFinalContext is the single funnel every context change passes through once it
  // settles, so re-sync the account-list state to the provider that actually took
  // effect here and force a refill when they diverged.
  reconcileAccountsProvider () {
    const provider = this.blockchain.getProvider()
    if (this.pendingAccountsProvider && this.pendingAccountsProvider !== provider) {
      this.pendingAccountsProvider = null
    }
    if (this.loadedAccountsProvider !== provider) {
      this.loadedAccountsProvider = provider
      this.clearAccountsList()
      this._safeFillAccountsList()
    }
  }

  setFinalContextAfterLoad () {
    if (this._destroyed) return
    if (document.getElementById('remixRunPlus')) {
      if (!this.selectExEnv) return
      this.selectExEnv.value = this._getProviderDropdownValue()
      this.updatePlusButton()
      this.updateTokenPlusButton()
    } else {
      if (this._finalContextTimeout) clearTimeout(this._finalContextTimeout)
      this._finalContextTimeout = setTimeout(() => {
        this._finalContextTimeout = null
        this.setFinalContextAfterLoad()
      }, 100)
    }
  }

  destroy () {
    if (this._destroyed) return
    this._destroyed = true
    this._intervals.forEach((intervalId) => clearInterval(intervalId))
    this._intervals = []
    if (this._finalContextTimeout) {
      clearTimeout(this._finalContextTimeout)
      this._finalContextTimeout = null
    }
    this._timeouts.forEach((timeoutId) => clearTimeout(timeoutId))
    this._timeouts = []
    if (this.blockchain && this.blockchain.event && this.blockchain.event.unregister) {
      this._blockchainEventHandlers.forEach(({ eventName, handler }) => {
        this.blockchain.event.unregister(eventName, handler)
      })
    }
    this._blockchainEventHandlers = []
    if (this.selectExEnv && this._selectExEnvChangeHandler) {
      this.selectExEnv.removeEventListener('change', this._selectExEnvChangeHandler)
      this._selectExEnvChangeHandler = null
    }
    if (this._deps && this._deps.config && this._deps.config.events && this._deps.config.events.removeListener) {
      this._deps.config.events.removeListener('settings/personal-mode_changed', this._onPersonalModeChanged)
    }
    this.el = null
  }

  clearAccountsList () {
    const txOrigin = this.el && this.el.querySelector('#txorigin')
    this.invalidateAccountData()
    if (txOrigin) txOrigin.innerHTML = ''
    this.loadedAccounts = {}
  }

  updatePlusButton () {
    if (this._isDestroyed()) return
    // enable/disable + button
    const plusBtn = document.getElementById('remixRunPlus')
    const plusTitle = document.getElementById('remixRunPlusWrapper')
    const value = this.selectExEnv.value.split('-')[0]
    switch (value) {
      case 'injected':
        plusBtn.classList.add(css.disableMouseEvents)
        plusBtn.setAttribute('aria-disabled', 'true')
        plusBtn.setAttribute('tabindex', '-1')
        bindAttribute(plusTitle, 'title', "Unfortunately it's not possible to create an account using injected TronWeb. Please create the account directly from your provider (i.e TronLink or other of the same type).")

        break
      case 'vm':
        plusBtn.classList.remove(css.disableMouseEvents)
        plusBtn.setAttribute('aria-disabled', 'false')
        plusBtn.setAttribute('tabindex', '0')
        bindAttribute(plusTitle, 'title', 'Create a new account')

        break
      case 'web3':
        this.onPersonalChange()

        break
      default: {
        plusBtn.classList.add(css.disableMouseEvents)
        plusBtn.setAttribute('aria-disabled', 'true')
        plusBtn.setAttribute('tabindex', '-1')
        bindAttribute(plusTitle, 'title', uiMessage("Unfortunately it's not possible to create an account using an external wallet ({wallet}).", { wallet: this.selectExEnv.value }))
      }
    }
  }

  updateTokenPlusButton () {
    if (this._isDestroyed()) return
    // enable/disable + button
    const plusBtn = document.getElementById('remixTokenPlus')
    const plusTitle = document.getElementById('remixTokenPlusWrapper')
    const userFeeEl = document.getElementById('userFeePerWrapper')
    const originEnergyEl = document.getElementById('originEnergyWrapper')

    const value = this.selectExEnv.value.split('-')[0]
    switch (value) {
      case 'injected':
        plusBtn.classList.add(css.disableMouseEvents)
        plusBtn.setAttribute('aria-disabled', 'true')
        plusBtn.setAttribute('tabindex', '-1')
        bindAttribute(plusTitle, 'title', 'Do not support adding a trc10 token')

        userFeeEl.style.display = 'block'
        originEnergyEl.style.display = 'block'

        break
      case 'vm':
        plusBtn.classList.remove(css.disableMouseEvents)
        plusBtn.setAttribute('aria-disabled', 'false')
        plusBtn.setAttribute('tabindex', '0')
        bindAttribute(plusTitle, 'title', 'Add a trc10 token')

        userFeeEl.style.display = 'none'
        originEnergyEl.style.display = 'none'

        break
      default: {
        plusBtn.classList.add(css.disableMouseEvents)
        plusBtn.setAttribute('aria-disabled', 'true')
        plusBtn.setAttribute('tabindex', '-1')
        bindAttribute(plusTitle, 'title', uiMessage("Unfortunately it's not possible to set TRC10 balance using an external wallet ({wallet}).", { wallet: this.selectExEnv.value }))

        userFeeEl.style.display = 'block'
        originEnergyEl.style.display = 'block'
      }
    }
  }

  onPersonalChange () {
    if (this._isDestroyed()) return
    const plusBtn = document.getElementById('remixRunPlus')
    const plusTitle = document.getElementById('remixRunPlusWrapper')
    if (!this._deps.config.get('settings/personal-mode')) {
      plusBtn.classList.add(css.disableMouseEvents)
      plusBtn.setAttribute('aria-disabled', 'true')
      plusBtn.setAttribute('tabindex', '-1')
      bindAttribute(plusTitle, 'title', 'Creating an account is possible only in Personal mode. Please go to Settings to enable it.')
    } else {
      plusBtn.classList.remove(css.disableMouseEvents)
      plusBtn.setAttribute('aria-disabled', 'false')
      plusBtn.setAttribute('tabindex', '0')
      bindAttribute(plusTitle, 'title', 'Create a new account')
    }
  }

  newAccount () {
    this.blockchain.newAccount(
      '',
      (cb) => {
        modalDialogCustom.promptPassphraseCreation((error, passphrase) => {
          if (error) {
            return modalDialogCustom.alert(error)
          }
          cb(passphrase)
        }, () => { })
      },
      (error, address) => {
        if (error) {
          return addTooltip(uiMessage('Cannot create an account: {error}', { error: String(error) }))
        }
        addTooltip(uiMessage('Account {address} created.', { address: remixLib.util.addressToBase58(address) }))
      }
    )
  }

  newToken () {
    const provider = this.blockchain.getProvider()
    if (provider !== 'vm') return

    const address = document.querySelector('#runTabView #txorigin').value
    const curProvider = this.blockchain.getCurrentProvider()
    curProvider.getAccount(address, (error, account) => {
      if (error) {
        return modalDialogCustom.alert(error)
      }
      modalDialogCustom.promptTRC10Creation(address, account.asset, curProvider, (error) => {
        if (error) {
          return addTooltip(error)
        }
      })
    })
  }

  getSelectedAccount () {
    return this.el.querySelector('#txorigin').selectedOptions[0].value
  }

  getEnvironment () {
    return this.blockchain.getProvider()
  }

  getSignMessageContext (account) {
    return {
      provider: this.blockchain.getProvider(),
      network: this.netUI ? this.netUI.innerText : '',
      account,
      walletProvider: this.blockchain.getProvider() === 'injected' ? this.blockchain.web3() : null
    }
  }

  assertSignMessageContextUnchanged (expectedContext) {
    const txOrigin = this.el.querySelector('#txorigin')
    const currentAccount = txOrigin && txOrigin.selectedOptions[0] ? txOrigin.selectedOptions[0].value : ''
    const currentContext = this.getSignMessageContext(currentAccount)
    const injected = currentContext.provider === 'injected' && typeof window !== 'undefined'
      ? walletProviderAdapter.getInjectedWalletProvider(window)
      : { tronWeb: null }
    const liveWalletAccount = currentContext.provider === 'injected'
      ? injected.tronWeb?.defaultAddress?.base58 || ''
      : currentAccount
    return currentContext.provider === expectedContext.provider &&
      currentContext.network === expectedContext.network &&
      currentContext.account === expectedContext.account &&
      liveWalletAccount === expectedContext.account &&
      currentContext.walletProvider === expectedContext.walletProvider
  }

  showSignMessageConfirmation (context, message, messageHash, okCb, cancelCb) {
    return modalDialog('Confirm message signature', yo`
      <div>
        <div><b>${i18nText('Provider')}</b>: <span>${context.provider}</span></div>
        <div><b>${i18nText('Network')}</b>: <span>${context.network || i18nText('Unknown')}</span></div>
        <div><b>${i18nText('Account')}</b>: <span>${context.account}</span></div>
        <div><b>${i18nText('Message')}</b>: <pre style="white-space: pre-wrap; word-break: break-word;">${message}</pre></div>
        <div><b>${i18nText('Message hash')}</b>: <span>${messageHash}</span></div>
      </div>
    `, { label: 'Sign', fn: okCb }, { label: 'Cancel', fn: cancelCb })
  }

  signMessage () {
    this.blockchain.getAccounts((err, accounts) => {
      if (err) {
        return addTooltip(uiMessage('Cannot get account list: {error}', { error: String(err) }))
      }

      var signMessageDialog = { title: 'Sign a message', text: 'Enter a message to sign', inputvalue: 'Message to sign' }
      var $txOrigin = this.el.querySelector('#txorigin')
      if (!$txOrigin.selectedOptions[0] && (this.blockchain.isInjectedWeb3() || this.blockchain.isWeb3Provider())) {
        return addTooltip(uiMessage('Account list is empty, please make sure the current provider is properly connected to remix'))
      }

      var account = $txOrigin.selectedOptions[0].value

      var promptCb = (passphrase) => {
        const modal = modalDialogCustom.promptMulti(signMessageDialog, (message) => {
          const context = this.getSignMessageContext(account)
          const expectedHash = '0x' + hashPersonalMessage(Buffer.from(message)).toString('hex')
          this.showSignMessageConfirmation(context, message, expectedHash, () => {
            if (!this.assertSignMessageContextUnchanged(context)) {
              return addTooltip(uiMessage('Account, provider, or network changed before signing. Please retry.'))
            }
            this.blockchain.signMessage(message, account, passphrase, (err, msgHash, signedData) => {
              if (err) {
                return addTooltip(err)
              }
              modal.hide()
              const result = { algorithm: 'TRON signMessageV2', message, account, network: context.network, hash: msgHash, signature: signedData }
              modalDialogCustom.alert('Message signed', yo`
                <div style="overflow-wrap: anywhere;">
                  <div>TRON signMessageV2</div>
                  <div><b>${i18nText('Account')}</b>: ${account}</div>
                  <div><b>${i18nText('Network')}</b>: ${context.network}</div>
                  <div><b>${i18nText('Message')}</b>: <pre style="white-space: pre-wrap; word-break: break-word;">${message}</pre></div>
                  <b>${i18nText('hash:')}</b><br>
                  <span id="remixRunSignMsgHash" data-id="settingsRemixRunSignMsgHash">${msgHash}</span>
                  <br><b>${i18nText('signature:')}</b><br>
                  <span id="remixRunSignMsgSignature" data-id="settingsRemixRunSignMsgSignature">${signedData}</span>
                  <div>${copyToClipboard(() => result, 'Copy signing result (JSON)')}${i18nText('Copy signing result (JSON)')}</div>
                </div>
              `)
            })
          }, () => {})
        }, false)
      }

      if (this.blockchain.isWeb3Provider()) {
        return modalDialogCustom.promptPassphrase(
          'Passphrase to sign a message',
          'Enter your passphrase for this account to sign the message',
          '',
          promptCb,
          false
        )
      }
      promptCb()
    })
  }

  // TODO: unclear what's the goal of accountListCallId, feels like it can be simplified
  // fire-and-forget wrapper for the 1s poll / initial call: fillAccountsList
  // is async and talks to the (possibly locked/mid-update) injected wallet; an
  // unawaited rejection would surface in the runtime-error overlay as a phantom
  // IDE P0. Swallow + log — a failed background account refresh is benign.
  _safeFillAccountsList () {
    try {
      const ret = this.fillAccountsList()
      if (ret && typeof ret.catch === 'function') {
        ret.catch((e) => console.warn('[runTab] account list refresh failed:', e))
      }
    } catch (e) {
      console.warn('[runTab] account list refresh failed:', e)
    }
  }

  async fillAccountsList () {
    if (this._isDestroyed()) return
    this.accountListCallId++
    const callid = this.accountListCallId
    const txOrigin = this.el.querySelector('#txorigin')
    if (!txOrigin) return
    const context = this.accountContext()
    const provider = context.provider
    if (this.pendingAccountsProvider && provider !== this.pendingAccountsProvider) return
    this.pendingAccountsProvider = null
    let accounts = []
    try {
      accounts = await this.blockchain.getAccounts()
      if (this._isDestroyed() || !this.sameAccountContext(context)) return
      this.lastAccountListError = null
    } catch (e) {
      if (this._isDestroyed() || !this.sameAccountContext(context) || this.accountListCallId > callid) return
      const message = `Cannot get account list: ${e}`
      if (message !== this.lastAccountListError) {
        addTooltip(uiMessage('Cannot get account list: {error}', { error: String(e) }))
        this.lastAccountListError = message
      }
      if (provider !== 'vm') {
        this.clearAccountsList()
        this.loadedAccountsProvider = provider
        return
      }
      if (this._isDestroyed()) return
      if (this.loadedAccountsProvider !== provider) {
        accounts = []
      } else {
        return
      }
    }
    if (this.loadedAccountsProvider !== provider) {
      this.clearAccountsList()
      this.loadedAccountsProvider = provider
    }
    if (this.accountListCallId > callid) return
    this.accountListCallId++
    if (!accounts || !accounts.length || (accounts.length === 1 && !accounts[0])) accounts = []
    if (!accounts.length && provider !== 'vm') {
      this.clearAccountsList()
      this.loadedAccountsProvider = provider
      return
    }
    let changed = !this.sameAccountContext(this._balanceContext)
    for (const loadedaddress in this.loadedAccounts) {
      if (accounts.indexOf(loadedaddress) === -1) {
        const optionToRemove = txOrigin.querySelector('option[value="' + loadedaddress + '"]')
        if (optionToRemove) {
          txOrigin.removeChild(optionToRemove)
          delete this.loadedAccounts[loadedaddress]
          changed = true
        }
      }
    }
    for (const i in accounts) {
      const address = accounts[i]
      const addressBase58 = remixLib.util.addressToBase58(address)
      if (!this.loadedAccounts[address]) {
        txOrigin.appendChild(yo`<option value="${address}" >${addressBase58}</option>`)
        this.loadedAccounts[address] = 1
        changed = true
      }
    }
    txOrigin.setAttribute('value', accounts[0])
    if (changed) {
      this.invalidateAccountData()
      this.updateAccountBalances()
    }
  }
}

module.exports = SettingsUI
