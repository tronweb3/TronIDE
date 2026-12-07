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

import publishToStorage from '../../../publishToStorage'
const { html: yo, i18nText, bindAttribute } = require('../../../../../../libs/remix-ui/i18n/dom')
const { t } = require('../../../../../../libs/remix-ui/i18n')
const { uiMessage } = require('../../../../../../libs/remix-ui/i18n/runtime')
const ethJSUtil = require('@tvmjs/util')
const css = require('../styles/run-tab-styles')
const modalDialogCustom = require('../../ui/modal-dialog-custom')
const remixLib = require('@remix-project/remix-lib')
const EventManager = remixLib.EventManager
const confirmDialog = require('../../ui/confirmDialog')
const modalDialog = require('../../ui/modaldialog')
const MultiParamManager = require('../../ui/multiParamManager')
const helper = require('../../../lib/helper')
const QueryParams = require('../../../lib/query-params')
const { bindTransactionAttempt } = require('../../lib/transaction-attempt-context')
const addTooltip = require('../../ui/tooltip')
const {
  abiSignature,
  createUpgradeCall,
  createVersionCall,
  encodeInitializerCall,
  getInitializers,
  isEnabledURLFlag,
  isModernUpgradeResponse,
  isUUPSContract,
  normalizeContractAddress,
  proxyConstructorArguments,
  validateConstructorArguments
} = require('./model/uups-proxy')
const _paq = window._paq = window._paq || []

function compilationSnapshot (compiler) {
  if (typeof compiler?.getData !== 'function' || typeof compiler?.getSourceCode !== 'function') return undefined
  try {
    const data = compiler.getData(); const source = compiler.getSourceCode()
    if (!data || !source) return null
    // This is the compiler scheduler's counter, not an input or an artifact.
    // All actual sources, target, compiler settings and output remain bound.
    const { generation, ...content } = source
    return JSON.stringify([compiler.languageversion, data, content])
  } catch (_) { return null }
}

class ContractDropdownUI {
  constructor (blockchain, dropdownLogic, logCallback, runView) {
    this.blockchain = blockchain
    this.dropdownLogic = dropdownLogic
    this.logCallback = logCallback
    this.runView = runView
    this.event = new EventManager()

    this.listenToEvents()
    this.exEnvironment = blockchain.getProvider()
    this.listenToContextChange()
    this.loadType = 'other'
    this.proxyPreferences = new Map()
    this.proxyDeploymentInProgress = false
    const queryParams = (new QueryParams()).get()
    this.deployProxyRequested = isEnabledURLFlag(queryParams.deployProxy)
    this.upgradeProxyRequested = isEnabledURLFlag(queryParams.upgradeProxy)
  }

  setCompFailsVisible (visible) {
    if (!this.compFails) return
    this.compFails.style.display = visible ? 'inline-block' : 'none'
    if (visible) {
      bindAttribute(this.compFails, 'title', 'No contract compiled yet or compilation failed. Please check the compile tab for more information.')
      bindAttribute(this.compFails, 'aria-label', 'No contract compiled yet or compilation failed. Please check the compile tab for more information.')
    } else {
      bindAttribute(this.compFails, 'title', null)
      bindAttribute(this.compFails, 'aria-label', null)
      this.compFails.removeAttribute('title')
      this.compFails.removeAttribute('aria-label')
    }
  }

  listenToEvents () {
    this.dropdownLogic.event.register('newlyCompiled', (success, data, source, compiler, compilerFullName, file) => {
      this.updateCompiledContracts(success, compiler, compilerFullName)
    })
  }

  updateCompiledContracts (success, compiler, compilerFullName) {
    if (!this.selectContractNames) return
    this.selectContractNames.innerHTML = ''
    if (success && compiler) {
      const contracts = this.dropdownLogic.getCompiledContracts(compiler, compilerFullName)
      contracts.forEach((contract) => {
        const key = contracts.filter(item => item.name === contract.name).length > 1 ? `${contract.file}:${contract.name}` : contract.name
        this.selectContractNames.appendChild(yo`<option value="${key}" data-contract-name="${contract.name}" data-contract-file="${contract.file}" compiler="${compilerFullName}">${contract.name} - ${contract.file}</option>`)
      })
    }
    this.enableAtAddress(success)
    this.enableContractNames(success)
    this.setInputParamsPlaceHolder()

    this.setCompFailsVisible(!success)
  }

  syncLastCompilation () {
    const compiler = this.dropdownLogic && this.dropdownLogic.compilersArtefacts && this.dropdownLogic.compilersArtefacts.__last
    if (!compiler) return
    // M3: only reuse the cached __last compilation when it actually corresponds
    // to the file currently open in the editor. Otherwise a fast file switch
    // would briefly render the previous file's contract list against this file.
    if (!this.lastCompilationMatchesCurrentFile(compiler)) return
    const compilerFullName = Object.keys(this.dropdownLogic.compilersArtefacts).find((name) => name !== '__last' && this.dropdownLogic.compilersArtefacts[name] === compiler)
    this.updateCompiledContracts(true, compiler, compilerFullName)
  }

  lastCompilationMatchesCurrentFile (compiler) {
    const config = this.dropdownLogic && this.dropdownLogic.config
    if (!config || typeof config.get !== 'function') return true
    const currentFile = config.get('currentFile')
    // No file open yet: nothing to mismatch against, keep prior behaviour.
    if (!currentFile) return true
    // An .abi file uses the At Address flow, not the cached .sol compilation.
    if (/\.abi$/i.test(currentFile || '')) return false
    const source = compiler && typeof compiler.getSourceCode === 'function' ? compiler.getSourceCode() : null
    const compiledFile = source && source.target
    // If we can't determine which file the cached compilation came from, fall
    // back to the legacy behaviour rather than hiding a valid contract list.
    if (!compiledFile) return true
    return compiledFile === currentFile
  }

  listenToContextChange () {
    this.blockchain.event.register('networkStatus', ({ error, network }) => {
      if (error) {
        console.log('can\'t detect network')
        return
      }
      this.exEnvironment = this.blockchain.getProvider()
      this.networkName = network.name
    })
  }

  enableContractNames (enable) {
    this.selectContractNames.removeAttribute('data-i18n-title')
    if (enable) {
      if (this.selectContractNames.value === '') return
      this.selectContractNames.removeAttribute('disabled')
      bindAttribute(this.selectContractNames, 'title', 'Select contract for Deploy or At Address.')
    } else {
      this.selectContractNames.setAttribute('disabled', true)
      if (this.loadType === 'sol') {
        bindAttribute(this.selectContractNames, 'title', '⚠ Select and compile *.sol file to deploy or access a contract.')
      } else {
        bindAttribute(this.selectContractNames, 'title', '⚠ Selected *.abi file allows accessing contracts, select and compile *.sol file to deploy and access one.')
      }
    }
  }

  showAddressError (message = '') {
    if (this.atAddressError) this.atAddressError.replaceChildren(message ? i18nText(message) : '')
    this.atAddressButtonInput?.setAttribute('aria-invalid', message ? 'true' : 'false')
  }

  enableAtAddress (enable) {
    const buttonToModify = this.actualAtAddressButton || this.atAddress
    if (!buttonToModify || typeof buttonToModify.removeAttribute !== 'function') return
    buttonToModify.replaceChildren(i18nText(this._loadingAddress ? 'Checking…' : 'At Address'))
    if (!this.atAddressButtonInput.value) {
      buttonToModify.setAttribute('disabled', true)
      this.showAddressError()
      return
    }

    if (enable && !this._loadingAddress) {
      let address = this.atAddressButtonInput.value
      try {
        const addressHex = remixLib.util.addressToHex(address)
        if (address !== addressHex) {
          address = ethJSUtil.toChecksumAddress(addressHex)
        }
      } catch (error) {
        this.showAddressError('Enter a valid TRON address (T… or hex).')
        this.enableAtAddress(false)
        return
      }
      if (!address || !ethJSUtil.isValidAddress(address)) {
        this.showAddressError('Enter a valid TRON address (T… or hex).')
        this.enableAtAddress(false)
        return
      }
      buttonToModify.removeAttribute('disabled')
      // this.atAddress.removeAttribute('disabled')
      // this.atAddress.setAttribute('title', 'Interact with the given contract.')
    } else {
      buttonToModify.setAttribute('disabled', true)
      // this.atAddress.setAttribute('disabled', true)
      if (this.atAddressButtonInput.value === '') {
        // this.atAddress.setAttribute('title', '⚠ Compile *.sol file or select *.abi file & then enter the address of deployed contract.')
      } else {
        // this.atAddress.setAttribute('title', '⚠ Compile *.sol file or select *.abi file.')
      }
    }
  }

  render () {
    this.compFails = yo`<i class="m-2 ml-3 fas fa-times-circle ${css.errorIcon}" aria-hidden="true"></i>`

    const buttonText = 'At Address'
    const tooltipText = 'Interact with the deployed contract - requires the .abi file or compiled .sol file tobe selected in the editor (with the same compiler configuration)'
    const atAddressButtonWithTooltip = yo`
      <div class="${css.tooltipContainer}" style="position: relative; display: inline-block;">
        <button 
          class="${css.atAddress} btn btn-sm btn-info" 
          id="runAndDeployAtAdressButton" 
          onclick=${this.loadFromAddress.bind(this)}
        >
          ${i18nText(buttonText)}
        </button>
        <span class="${css.tooltipTextCss}">${i18nText(tooltipText)}</span>
      </div>
    `

    this.atAddressButtonInput = yo`<input class="${css.input} ${css.ataddressinput} ataddressinput form-control" data-i18n-placeholder="Load contract from Address" placeholder="Load contract from Address" data-i18n-title="address of contract" title="address of contract" oninput=${this.atAddressChanged.bind(this)} />`
    this.atAddressError = yo`<div id="atAddressError" class="small text-danger" role="alert"></div>`
    this.atAddressButtonInput.setAttribute('aria-describedby', 'atAddressError')
    this.selectContractNames = yo`<select class="${css.contractNames} custom-select" disabled data-i18n-title="Please compile *.sol file to deploy or access a contract" title="Please compile *.sol file to deploy or access a contract"></select>`
    this.abiLabel = yo`<span class="py-1">${i18nText('ABI file selected')}</span>`
    if (this.exEnvironment === 'vm') this.networkName = 'JavaScript VM (Tron)'
    // this.enableAtAddress(false)
    this.abiLabel.style.display = 'none'

    this.createPanel = yo`<div class="${css.deployDropdown}"></div>`
    this.orLabel = yo`<div class="${css.orLabel} mt-2">${i18nText('or')}</div>`

    const contractNamesContainer = yo`
      <div class="${css.container}" data-id="contractDropdownContainer">
        <label class="${css.settingsLabel}">${i18nText('Contract')}</label>
        <div class="${css.subcontainer}">
          ${this.selectContractNames} ${this.compFails}
          ${this.abiLabel}
        </div>
        <div>
          ${this.createPanel}
          ${this.orLabel}
          <div class="${css.button} ${css.atAddressSect}">
            ${atAddressButtonWithTooltip}
            ${this.atAddressButtonInput}
          </div>
          ${this.atAddressError}
        </div>
      </div>
    `
    this.selectContractNames.addEventListener('change', this.setInputParamsPlaceHolder.bind(this))
    this.setInputParamsPlaceHolder()
    if (!this.contractNamesContainer) {
      this.contractNamesContainer = contractNamesContainer
    }

    const actualButton = atAddressButtonWithTooltip.querySelector('button')
    this.actualAtAddressButton = actualButton
    this.enableAtAddress(false)
    this.setCompFailsVisible(false)
    this.syncLastCompilation()
    return contractNamesContainer
  }

  atAddressChanged (event) {
    this._addressRequest = (this._addressRequest || 0) + 1
    this._loadingAddress = false
    this.showAddressError()
    if (!this.atAddressButtonInput.value) {
      this.enableAtAddress(false)
    } else {
      if ((this.selectContractNames && !this.selectContractNames.getAttribute('disabled') && this.loadType === 'sol') ||
        this.loadType === 'abi') {
        this.enableAtAddress(true)
      } else {
        this.enableAtAddress(false)
      }
    }
  }

  changeCurrentFile (currentFile) {
    if (!this.selectContractNames) return
    if (/\.abi$/i.test(currentFile || '')) {
      this.createPanel.style.display = 'none'
      this.orLabel.style.display = 'none'
      this.setCompFailsVisible(false)
      this.loadType = 'abi'
      this.contractNamesContainer.style.display = 'block'
      this.abiLabel.style.display = 'block'
      this.abiLabel.textContent = currentFile
      this.selectContractNames.style.display = 'none'
      this.enableContractNames(true)
    } else if (/.(.sol)$/.exec(currentFile) ||
        /.(.vy)$/.exec(currentFile) || // vyper
        /.(.lex)$/.exec(currentFile) || // lexon
        /.(.contract)$/.exec(currentFile)) {
      this.createPanel.style.display = 'block'
      this.orLabel.style.display = 'block'
      this.contractNamesContainer.style.display = 'block'
      this.loadType = 'sol'
      this.selectContractNames.style.display = 'block'
      this.abiLabel.style.display = 'none'
    } else {
      this.loadType = 'other'
      this.createPanel.style.display = 'none'
      this.orLabel.style.display = 'none'
      this.setCompFailsVisible(false)
      this.contractNamesContainer.style.display = 'none'
      this.abiLabel.style.display = 'none'
    }
    // M3: the file (and therefore loadType / the available compilation) just
    // changed, so re-evaluate the At Address button against the *new* file's
    // context instead of leaving it enabled from the previous file. Routing
    // through atAddressChanged() keeps a single source of truth for the gating
    // (empty input, sol-needs-compiled-contract, abi-always-allowed).
    this.atAddressChanged()
  }

  setInputParamsPlaceHolder () {
    // Deep links can be opened in the same tab after this UI was constructed.
    // Read one-shot deployment preferences at render time instead of freezing
    // the flags from the page's first URL forever.
    const queryParams = (new QueryParams()).get()
    this.deployProxyRequested = isEnabledURLFlag(queryParams.deployProxy)
    this.upgradeProxyRequested = isEnabledURLFlag(queryParams.upgradeProxy)
    this.createPanel.innerHTML = ''
    if (this.selectContractNames.selectedIndex < 0 || this.selectContractNames.children.length <= 0) {
      this.createPanel.replaceChildren(i18nText('No compiled contracts'))
      return
    }

    const selectedContract = this.getSelectedContract()
    const clickCallback = async (valArray, inputsValues) => {
      var selectedContract = this.getSelectedContract()
      this.createInstance(selectedContract, inputsValues)
      window?.gtag('event', 'click', { event_category: 'deploy_user_action', event_label: 'deploy' })
    }
    const createConstructorInstance = new MultiParamManager(
      0,
      selectedContract.getConstructorInterface(),
      clickCallback,
      selectedContract.getConstructorInputs(),
      'Deploy',
      selectedContract.bytecodeObject,
      true
    )
    const standardDeployment = createConstructorInstance.render()

    if (!isUUPSContract(selectedContract)) {
      this.createPanel.appendChild(standardDeployment)
      return
    }

    const initializers = getInitializers(selectedContract.abi)
    const preferenceKey = `${selectedContract.contract.file}:${selectedContract.name}`
    const defaultMode = this.proxyPreferences.has(preferenceKey)
      ? this.proxyPreferences.get(preferenceKey)
      : (this.deployProxyRequested && initializers.length > 0
        ? 'deploy'
        : (this.upgradeProxyRequested ? 'upgrade' : 'standard'))
    const proxyToggle = yo`<input type="checkbox" class="mr-2" data-id="uupsDeployProxyToggle">`
    const upgradeToggle = yo`<input type="checkbox" class="mr-2" data-id="uupsUpgradeProxyToggle">`
    proxyToggle.checked = defaultMode === 'deploy' && initializers.length > 0
    upgradeToggle.checked = defaultMode === 'upgrade'
    const proxyPanel = yo`<div class="mt-2" data-id="uupsProxyDeploymentPanel"></div>`
    const upgradePanel = yo`<div class="mt-2" data-id="uupsProxyUpgradePanel"></div>`
    const proxyNotice = initializers.length > 0
      ? yo`<small class="d-block text-muted mt-1">${i18nText('Deploys the implementation, then an ERC1967 proxy initialized in a second transaction.')}</small>`
      : yo`<small class="d-block text-warning mt-1" data-id="uupsMissingInitializer">${i18nText('Proxy deployment is unavailable because this contract has no initialize(...) function.')}</small>`
    const proxyControls = yo`
      <div class="mt-2 p-2 border rounded" data-id="uupsProxyControls">
        <label class="mb-0 d-flex align-items-center">
          ${proxyToggle}
          <span>${i18nText('Deploy with ERC1967 Proxy')}</span>
        </label>
        ${proxyNotice}
        ${proxyPanel}
        <label class="mb-0 mt-2 d-flex align-items-center">
          ${upgradeToggle}
          <span>${i18nText('Upgrade existing ERC1967 Proxy')}</span>
        </label>
        <small class="d-block text-muted mt-1">${i18nText('Deploys this implementation, then upgrades the supplied proxy in a second transaction.')}</small>
        ${upgradePanel}
      </div>
    `

    if (initializers.length === 0) proxyToggle.setAttribute('disabled', true)

    const constructorABI = selectedContract.getConstructorInterface()
    let constructorArgsInput = null
    if (constructorABI.inputs && constructorABI.inputs.length > 0) {
      constructorArgsInput = yo`
        <input class="form-control mt-2" data-id="uupsImplementationConstructorArgs"
          placeholder="${selectedContract.getConstructorInputs()}"
          data-i18n-title="Implementation constructor arguments" title="Implementation constructor arguments">
      `
      proxyPanel.appendChild(yo`
        <div>
          <label class="mb-1">${i18nText('Implementation constructor arguments')}</label>
          ${constructorArgsInput}
        </div>
      `)
    }

    let initializerSelect = null
    const initializerHost = yo`<div data-id="uupsInitializerArguments"></div>`
    if (initializers.length > 1) {
      initializerSelect = yo`<select class="custom-select mt-2" data-id="uupsInitializerSelect"></select>`
      initializers.forEach((initializer, index) => {
        initializerSelect.appendChild(yo`<option value="${index}">${abiSignature(initializer)}</option>`)
      })
      proxyPanel.appendChild(yo`<div><label class="mb-1 mt-2">${i18nText('Initializer')}</label>${initializerSelect}</div>`)
    }
    proxyPanel.appendChild(initializerHost)

    const renderInitializer = () => {
      initializerHost.innerHTML = ''
      if (initializers.length === 0) return
      const initializerABI = initializers[initializerSelect ? Number(initializerSelect.value) : 0]
      const proxyClickCallback = async (valArray, inputsValues) => {
        const currentContract = this.getSelectedContract()
        this.createProxyInstance(
          currentContract,
          constructorArgsInput ? constructorArgsInput.value : '',
          initializerABI,
          inputsValues
        )
        window?.gtag('event', 'click', { event_category: 'deploy_user_action', event_label: 'deploy_proxy' })
      }
      const initializeInstance = new MultiParamManager(
        0,
        initializerABI,
        proxyClickCallback,
        this.blockchain.getInputs(initializerABI),
        'Deploy with Proxy',
        null,
        true
      )
      initializerHost.appendChild(initializeInstance.render())
    }
    if (initializerSelect) initializerSelect.addEventListener('change', renderInitializer)
    renderInitializer()

    const proxyAddressInput = yo`
      <input class="form-control mt-2" data-id="uupsProxyAddress"
        data-i18n-placeholder="Existing proxy address" placeholder="Existing proxy address" data-i18n-title="Existing ERC1967 proxy address" title="Existing ERC1967 proxy address">
    `
    const upgradeClickCallback = async (valArray, inputsValues) => {
      const currentContract = this.getSelectedContract()
      this.createUpgradeInstance(currentContract, inputsValues, proxyAddressInput.value)
      window?.gtag('event', 'click', { event_category: 'deploy_user_action', event_label: 'upgrade_proxy' })
    }
    const upgradeInstance = new MultiParamManager(
      0,
      constructorABI,
      upgradeClickCallback,
      selectedContract.getConstructorInputs(),
      'Upgrade Proxy',
      null,
      true
    )
    upgradePanel.appendChild(proxyAddressInput)
    upgradePanel.appendChild(yo`<small class="d-block text-warning mt-1">${i18nText('Verify storage-layout compatibility before upgrading. TronIDE does not prove upgrade safety.')}</small>`)
    upgradePanel.appendChild(upgradeInstance.render())

    const syncProxyMode = (changedMode) => {
      if (changedMode === 'deploy' && proxyToggle.checked) upgradeToggle.checked = false
      if (changedMode === 'upgrade' && upgradeToggle.checked) proxyToggle.checked = false
      const deployEnabled = proxyToggle.checked && initializers.length > 0
      const upgradeEnabled = upgradeToggle.checked
      const mode = deployEnabled ? 'deploy' : (upgradeEnabled ? 'upgrade' : 'standard')
      this.proxyPreferences.set(preferenceKey, mode)
      standardDeployment.style.display = mode === 'standard' ? 'block' : 'none'
      proxyPanel.style.display = deployEnabled ? 'block' : 'none'
      upgradePanel.style.display = upgradeEnabled ? 'block' : 'none'
    }
    proxyToggle.addEventListener('change', () => syncProxyMode('deploy'))
    upgradeToggle.addEventListener('change', () => syncProxyMode('upgrade'))

    this.createPanel.appendChild(proxyControls)
    this.createPanel.appendChild(standardDeployment)
    syncProxyMode()
  }

  getSelectedContract () {
    var contract = this.selectContractNames.children[this.selectContractNames.selectedIndex]
    var contractName = contract.getAttribute('data-contract-name') || contract.getAttribute('value')
    var compilerAtributeName = contract.getAttribute('compiler')

    return this.dropdownLogic.getSelectedContract(contractName, compilerAtributeName, contract.getAttribute('data-contract-file'))
  }

  createProxyInstance (selectedContract, constructorArgs, initializerABI, initializerArgs) {
    if (this.proxyDeploymentInProgress) {
      return modalDialogCustom.alert('A proxy deployment is already in progress. Wait for both transactions to finish before starting another one.')
    }

    let initializerData
    try {
      validateConstructorArguments(selectedContract, constructorArgs)
      initializerData = encodeInitializerCall(initializerABI, initializerArgs)
    } catch (error) {
      return modalDialogCustom.alert('Invalid proxy deployment arguments', error.message || String(error))
    }

    modalDialog('Deploy implementation and proxy', yo`
      <div>
        <p>${i18nText('This flow sends two transactions: first the {contract} implementation, then an ERC1967 proxy that calls {initializer}.', { contract: selectedContract.name, initializer: abiSignature(initializerABI) })}</p>
        <p class="mb-0">${i18nText('Your wallet may request two confirmations. If the proxy transaction fails, the implementation remains deployed and the proxy step can be retried.')}</p>
      </div>
    `, {
      label: 'Proceed',
      fn: () => {
        if (!this._beginProxyDeployment()) return
        this.createInstance(selectedContract, constructorArgs, { type: 'deploy', initializerABI, initializerArgs, initializerData })
      }
    }, {
      label: 'Cancel',
      fn: () => {}
    })
  }

  async createUpgradeInstance (selectedContract, constructorArgs, proxyAddress) {
    if (this.proxyDeploymentInProgress || this._proxyTargetRead || this._manualDeployment) {
      return modalDialogCustom.alert('A proxy operation is already in progress. Wait for both transactions to finish before starting another one.')
    }

    try {
      validateConstructorArguments(selectedContract, constructorArgs)
    } catch (error) {
      return modalDialogCustom.alert('Invalid proxy upgrade arguments', error.message || String(error))
    }
    let normalizedProxyAddress
    try {
      normalizedProxyAddress = normalizeContractAddress(proxyAddress)
    } catch (error) {
      // This is the supplied existing proxy, before any implementation is sent.
      return modalDialogCustom.alert('Invalid proxy upgrade arguments', uiMessage('Enter a valid proxy contract address (T… or hex).'))
    }

    const context = this._proxyExecutionContext()
    const reading = {}; this._proxyTargetRead = reading
    let target
    try { target = await this._readProxyTarget(normalizedProxyAddress, context) } finally {
      if (this._proxyTargetRead === reading) this._proxyTargetRead = null
    }
    if (!target || this._manualDeployment || this.proxyDeploymentInProgress) return
    let approved = false

    modalDialog('Deploy implementation and upgrade proxy', yo`
      <div>
        <p>${i18nText('This flow sends two transactions: first the new {contract} implementation, then an upgrade call to {address}.', { contract: selectedContract.name, address: normalizedProxyAddress })}</p>
        <p class="text-warning">${i18nText('TronIDE cannot prove storage-layout compatibility. Verify the new implementation against the current proxy before proceeding.')}</p>
        <p class="mb-0">${i18nText('Your wallet may request two confirmations. If the upgrade transaction fails, the new implementation remains deployed and the upgrade step can be retried.')}</p>
      </div>
    `, {
      label: 'Proceed',
      fn: async () => {
        if (approved) return
        approved = true
        if (!this._beginProxyDeployment()) return
        const current = await this._readProxyTarget(normalizedProxyAddress, context, false, target)
        if (!current) { this.proxyDeploymentInProgress = false; return }
        return this.createInstance(selectedContract, constructorArgs, { type: 'upgrade', proxyAddress: normalizedProxyAddress, targetContext: context, expectedImplementation: target })
      }
    }, {
      label: 'Cancel',
      fn: () => { approved = true }
    })
  }

  async _readProxyTarget (address, context, afterImplementation = false, expectedImplementation, onFailure) {
    let tools
    try {
      tools = await import(/* webpackChunkName: "execution-tools-ui" */ './model/proxy-target')
      return await tools.inspectProxyTarget(this.blockchain, address, () => {
        if (!this._isProxyExecutionContextCurrent(context)) throw new Error('Proxy context changed')
      }, expectedImplementation)
    } catch (error) {
      // Chunk-load failures also fail before a transaction. Never classify an
      // upstream provider message by English text or forward its secrets.
      const message = tools
        ? tools.proxyTargetMessage(error, afterImplementation)
        : (afterImplementation
          ? 'Proxy deployment tools could not be loaded. The implementation may already be deployed. No upgrade transaction was sent.'
          : 'Proxy deployment tools could not be loaded. No transaction was sent. Try again.')
      if (onFailure) onFailure(message, error)
      modalDialogCustom.alert('Proxy upgrade not sent', message)
      return null
    }
  }

  _beginProxyDeployment () {
    // A review dialog may stay open while another deployment starts. Claim
    // only at approval, without setting a busy flag owned by the other request.
    if (this._manualDeployment || this.proxyDeploymentInProgress || this._proxyTargetRead) {
      modalDialogCustom.alert('Deployment already in progress', 'Wait for the current deployment to finish before starting another one. No additional transaction was sent.')
      return false
    }
    this.proxyDeploymentInProgress = true
    return true
  }

  registerContractInstance (contractObject, address, displayName) {
    this.event.trigger('clearInstance')
    this.event.trigger('newContractInstanceAdded', [contractObject, address, displayName || contractObject.name])
    const data = this.runView.compilersArtefacts.getCompilerAbstract(contractObject.contract.file)
    let resolvedAddress
    try { resolvedAddress = normalizeContractAddress(address) } catch (e) { resolvedAddress = helper.addressToString(address) }
    this.runView.compilersArtefacts.addResolvedContract(resolvedAddress, data)
  }

  _proxyExecutionContext () {
    const context = this.runView._deploymentExecutionContext()
    const walletProvider = context.provider === 'injected' ? this.blockchain.web3?.() : null
    let account = null
    try { account = this.runView.settingsUI?.getSelectedAccount?.() || null } catch (e) { /* disconnected account list */ }
    return {
      ...context,
      account,
      walletProvider,
      walletAccount: walletProvider?.defaultAddress?.base58 || null
    }
  }

  _isProxyExecutionContextCurrent (captured) {
    const current = this._proxyExecutionContext()
    return this.runView._isDeploymentContextCurrent(captured) &&
      captured.account === current.account && captured.walletProvider === current.walletProvider &&
      captured.walletAccount === current.walletAccount
  }

  deployUUPSProxy (implementationContract, implementationAddress, proxyPlan, callbacks, confirmationCb, originContext, preparedProxyContract, retryContext = {}) {
    if (this.runView?.isReviewModeEnabled?.()) {
      this.proxyDeploymentInProgress = false
      return modalDialogCustom.alert('Review mode enabled', 'Proxy deployment is blocked in Review mode. Disable Review mode or switch to a copy before sending a chain write.')
    }
    const deploymentContext = originContext || this._proxyExecutionContext()
    if (originContext && !this._isProxyExecutionContextCurrent(originContext)) {
      this.proxyDeploymentInProgress = false
      throw new Error(t('Wallet or workspace context changed. Start a new proxy operation after reviewing the current network and account.'))
    }
    let proxyContract
    let proxyArgs
    try {
      if (!preparedProxyContract) throw new Error(t('Proxy deployment tools are not ready. Start a new proxy operation.'))
      proxyContract = preparedProxyContract
      proxyArgs = proxyConstructorArguments(implementationAddress, proxyPlan.initializerData)
    } catch (error) {
      this.proxyDeploymentInProgress = false
      return modalDialogCustom.alert('Unable to prepare proxy deployment', error.message || String(error))
    }

    const operation = `creation of ERC1967Proxy for ${implementationContract.name}`
    const attemptContext = {
      operation,
      walletRequest: this.blockchain.getProvider() === 'injected',
      retryOf: retryContext.retryOf,
      retry: context => this.deployUUPSProxy(implementationContract, implementationAddress, proxyPlan, callbacks, confirmationCb, deploymentContext, proxyContract, context)
    }
    const proxyStatusCb = (msg, context) => this.logCallback(msg, Object.assign({}, attemptContext, context))
    const proxyFinalCb = (error, contractObject, proxyAddress) => {
      this.proxyDeploymentInProgress = false
      if (error) return
      if (!this._isProxyExecutionContextCurrent(deploymentContext)) return

      try {
        const proxyInstance = Object.assign({}, implementationContract, {
          implementationAddress: normalizeContractAddress(implementationAddress),
          proxyAddress: normalizeContractAddress(proxyAddress),
          proxyType: 'ERC1967'
        })
        this.registerContractInstance(proxyInstance, proxyAddress, `${implementationContract.name} (ERC1967Proxy)`)
        _paq.push(['trackEvent', 'udapp', 'DeployWithProxy', this.networkName])
      } catch (registrationError) {
        console.error('[uups-proxy] proxy deployed but instance registration failed:', registrationError)
        modalDialogCustom.alert('Proxy deployed', 'The proxy transaction succeeded, but the deployed instance could not be added to the panel. Check the terminal for its address.')
      }
    }

    proxyStatusCb(`deploying ERC1967 ${proxyContract.proxyVersion} proxy for ${implementationContract.name}...`)
    this.blockchain.deployContractAndLibraries(
      proxyContract,
      proxyArgs,
      null,
      {},
      {
        continueCb: callbacks.continueCb,
        promptCb: callbacks.promptCb,
        statusCb: proxyStatusCb,
        finalCb: proxyFinalCb
      },
      confirmationCb
    )
  }

  upgradeUUPSProxy (implementationContract, implementationAddress, proxyPlan, callbacks, confirmationCb, originContext, retryContext = {}) {
    if (this._proxyUpgradeOperation) return modalDialogCustom.alert('A proxy operation is already in progress. Wait for both transactions to finish before starting another one.')
    if (this.runView?.isReviewModeEnabled?.()) {
      this.proxyDeploymentInProgress = false
      return modalDialogCustom.alert('Review mode enabled', 'Proxy upgrades are blocked in Review mode. Disable Review mode or switch to a copy before sending a chain write.')
    }
    const deploymentContext = originContext || this._proxyExecutionContext()
    if (originContext && !this._isProxyExecutionContextCurrent(originContext)) {
      this.proxyDeploymentInProgress = false
      throw new Error(t('Wallet or workspace context changed. Start a new proxy operation after reviewing the current network and account.'))
    }
    let proxyAddress
    let newImplementationAddress
    try {
      proxyAddress = normalizeContractAddress(proxyPlan.proxyAddress)
      newImplementationAddress = normalizeContractAddress(implementationAddress)
    } catch (error) {
      this.proxyDeploymentInProgress = false
      return modalDialogCustom.alert('Unable to prepare proxy upgrade', error.message || String(error))
    }

    const owner = {}; this._proxyUpgradeOperation = owner
    this.proxyDeploymentInProgress = true
    const releaseUpgrade = () => {
      if (this._proxyUpgradeOperation !== owner) return
      this._proxyUpgradeOperation = null
      this.proxyDeploymentInProgress = false
    }
    const operation = `upgrade of ERC1967Proxy to ${implementationContract.name}`
    const attemptContext = {
      operation,
      walletRequest: this.blockchain.getProvider() === 'injected',
      retryOf: retryContext.retryOf,
      retry: context => this.upgradeUUPSProxy(implementationContract, implementationAddress, proxyPlan, callbacks, confirmationCb, deploymentContext, context)
    }
    const upgradeStatusCb = bindTransactionAttempt((msg, context) => this.logCallback(msg, Object.assign({}, attemptContext, context)))

    let upgradeCompleted = false
    const runUpgrade = (modern) => {
      if (!this._isProxyExecutionContextCurrent(deploymentContext)) {
        releaseUpgrade()
        return
      }
      let upgradeCall
      try { upgradeCall = createUpgradeCall(newImplementationAddress, modern) } catch (error) {
        releaseUpgrade()
        return modalDialogCustom.alert('Unable to encode proxy upgrade', error.message || String(error))
      }

      const data = {
        contractABI: implementationContract.abi,
        contract: implementationContract.object,
        contractName: 'ERC1967Proxy',
        dataHex: upgradeCall.dataHex,
        funAbi: upgradeCall.abi,
        funArgs: upgradeCall.args,
        linkReferences: {}
      }
      upgradeStatusCb(`upgrade of ERC1967 ${modern ? '5.x' : '4.x'} proxy pending...`, { phase: 'pending' })
      try {
        this.blockchain.runTx(
          { to: proxyAddress, data, useCall: false, value: '0', tokenId: '0', tokenValue: '0' },
          confirmationCb,
          callbacks.continueCb,
          callbacks.promptCb,
          async (error, txResult) => {
            if (upgradeCompleted) return
            upgradeCompleted = true
            if (error) {
              releaseUpgrade()
              upgradeStatusCb(`upgrade of ERC1967Proxy errored: ${error.message || error}`, { phase: 'error', error, txResult })
              return
            }

            upgradeStatusCb('upgrade of ERC1967Proxy succeeded.', { phase: 'success', txResult })
            if (!this._isProxyExecutionContextCurrent(deploymentContext)) { releaseUpgrade(); return }
            try {
              const tools = await import(/* webpackChunkName: "execution-tools-ui" */ './model/proxy-target')
              await tools.inspectProxyTarget(this.blockchain, proxyAddress, () => {
                if (!this._isProxyExecutionContextCurrent(deploymentContext)) throw new Error('Proxy context changed')
              }, newImplementationAddress)
            } catch (_) {
              releaseUpgrade()
              modalDialogCustom.alert('Proxy upgrade verification incomplete', 'The upgrade transaction completed, but the proxy implementation could not be verified. Check the existing transaction and proxy before retrying. No instance was added.')
              return
            }
            releaseUpgrade()
            if (!this._isProxyExecutionContextCurrent(deploymentContext)) return
            try {
              const proxyInstance = Object.assign({}, implementationContract, {
                implementationAddress: newImplementationAddress,
                proxyAddress,
                proxyType: 'ERC1967'
              })
              this.registerContractInstance(proxyInstance, proxyAddress, `${implementationContract.name} (Upgraded ERC1967Proxy)`)
              _paq.push(['trackEvent', 'udapp', 'UpgradeProxy', this.networkName])
            } catch (registrationError) {
              console.error('[uups-proxy] proxy upgraded but instance registration failed:', registrationError)
              modalDialogCustom.alert('Proxy upgraded', 'The upgrade transaction succeeded, but the upgraded instance could not be added to the panel. Check the terminal for its address.')
            }
          }
        )
      } catch (error) {
        if (upgradeCompleted) return
        upgradeCompleted = true
        releaseUpgrade()
        upgradeStatusCb(`upgrade of ERC1967Proxy errored: ${error.message || error}`, { phase: 'error', error })
      }
    }

    const probeVersion = () => {
      // OpenZeppelin 5.x removes upgradeTo(address), while 4.x does not expose
      // UPGRADE_INTERFACE_VERSION(). Probe the CURRENT implementation through
      // the proxy; if the call is absent or malformed, fall back to the legacy
      // upgrade function. A guard prevents a slow provider from starting both.
      const versionCall = createVersionCall()
      const versionProbeIsVM = this.blockchain.getProvider() === 'vm'
      const versionData = {
        contractABI: [versionCall.abi],
        contractName: 'ERC1967Proxy',
        dataHex: versionCall.dataHex,
        funAbi: versionCall.abi,
        funArgs: [],
        linkReferences: {}
      }
      let versionSettled = false
      const finishVersionProbe = (modern) => {
        if (versionSettled) return
        versionSettled = true
        clearTimeout(versionTimer)
        upgradeStatusCb(`using ERC1967 ${modern ? '5.x upgradeToAndCall' : '4.x upgradeTo'} for the proxy upgrade...`)
        runUpgrade(modern)
      }
      const failVersionProbe = (timedOut = false) => {
        if (versionSettled) return
        versionSettled = true
        clearTimeout(versionTimer)
        releaseUpgrade()
        const error = new Error(timedOut
          ? 'Timed out while detecting the proxy upgrade interface. No upgrade transaction was sent.'
          : 'Unable to detect the proxy upgrade interface. No upgrade transaction was sent.')
        upgradeStatusCb(error.message, { phase: 'error', error })
        modalDialogCustom.alert('Proxy upgrade not sent', 'TronIDE could not determine whether this proxy uses the OpenZeppelin 4.x or 5.x upgrade interface. Check the provider connection and retry; no upgrade transaction was sent.')
      }
      // A slow provider is ambiguous: guessing the legacy function could send a
      // doomed transaction to an OpenZeppelin 5.x proxy after its implementation
      // has already been deployed. Fail closed instead of guessing on timeout.
      const versionTimer = setTimeout(() => failVersionProbe(true), 10000)
      const silentContinueCb = (error, continueTxExecution, cancelCb) => {
        if (!error) return continueTxExecution()
        if (cancelCb) cancelCb()
        failVersionProbe()
      }
      const silentPromptCb = (okCb, cancelCb) => cancelCb()
      const silentConfirmationCb = (network, tx, gasEstimation, continueTxExecution) => continueTxExecution()
      try {
        this.blockchain.runTx(
          { to: proxyAddress, data: versionData, useCall: true, value: '0', tokenId: '0', tokenValue: '0' },
          silentConfirmationCb,
          silentContinueCb,
          silentPromptCb,
          (error, txResult, address, returnValue) => {
            // runTx reports local VM execution errors through checkVMError's
            // canonical message, not through txResult (which only holds the
            // call result/hash). Only that VM revert is a legacy-selector miss;
            // Nile returns an explicit execution REVERT for OZ 4's missing
            // selector. Recognize that exact node outcome, never arbitrary
            // transport errors, rate limits, timeouts or vague 'revert' text.
            const detail = typeof error === 'string' ? error : error?.message
            const legacyRevert = versionProbeIsVM
              ? typeof detail === 'string' && detail.startsWith('VM error: revert.\n')
              : /^(?:Send transaction failed: )?REVERT opcode executed\.?$/.test(detail || '')
            if (error && !legacyRevert) return failVersionProbe()
            finishVersionProbe(!error && isModernUpgradeResponse(returnValue))
          }
        )
      } catch (error) {
        failVersionProbe()
      }
    }
    return this._readProxyTarget(proxyAddress, deploymentContext, true, proxyPlan.expectedImplementation, (message, error) => {
      upgradeStatusCb(message, { phase: 'error', error, txResult: { preflightRejected: true, broadcastStarted: false, nothingSent: true } })
    }).then(target => {
      if (target) return probeVersion()
      releaseUpgrade()
    })
  }

  async createInstance (selectedContract, args, proxyPlan, retryContext = {}) {
    if (this._manualDeployment || this._proxyTargetRead || (!proxyPlan && this.proxyDeploymentInProgress)) {
      return modalDialogCustom.alert('Deployment already in progress', 'Wait for the current deployment to finish before starting another one. No additional transaction was sent.')
    }
    const request = { waiting: false, started: false }
    this._manualDeployment = request
    request.current = () => this._manualDeployment === request
    request.release = () => {
      const owned = request.current()
      if (owned) this._manualDeployment = null
      return owned
    }
    request.start = () => {
      if (!request.current() || request.started) return false
      request.started = true
      request.waiting = true
      return true
    }
    try {
      return await this._prepareInstance(selectedContract, args, proxyPlan, retryContext, request)
    } catch (error) {
      if (request.release()) this.proxyDeploymentInProgress = false
      throw error
    } finally {
      if (!request.waiting) request.release()
    }
  }

  async _prepareInstance (selectedContract, args, proxyPlan, retryContext, request) {
    if (selectedContract.bytecodeObject.length === 0) {
      this.proxyDeploymentInProgress = false
      return modalDialogCustom.alert('This contract may be abstract, not implement an abstract parent\'s methods completely or not invoke an inherited contract\'s constructor correctly.')
    }

    var continueCb = (error, continueTxExecution, cancelCb) => {
      if (error) {
        var msg = typeof error !== 'string' ? error.message : error
        modalDialog('Gas estimation failed', yo`<div>${i18nText('Gas estimation errored with the following message (see below). The transaction execution will likely fail. Do you want to force sending?')} <br>
        ${msg}
        </div>`,
        {
          label: 'Send Transaction',
          fn: () => {
            continueTxExecution()
          }
        }, {
          label: 'Cancel Transaction',
          fn: () => {
            cancelCb()
          }
        })
      } else {
        continueTxExecution()
      }
    }

    const self = this

    var promptCb = (okCb, cancelCb) => {
      modalDialogCustom.promptPassphrase('Passphrase requested', 'Personal mode is enabled. Please provide passphrase of account', '', okCb, cancelCb)
    }

    const operation = proxyPlan
      ? `${proxyPlan.type === 'upgrade' ? 'upgrade' : 'deployment'} of ${selectedContract.name} with ERC1967 proxy`
      : `creation of ${selectedContract.name}`
    const attemptContext = {
      operation,
      walletRequest: this.blockchain.getProvider() === 'injected',
      retryOf: retryContext.retryOf,
      retry: context => this.createInstance(selectedContract, args, proxyPlan, context)
    }
    var statusCb = (msg, context) => {
      return this.logCallback(msg, Object.assign({}, attemptContext, context))
    }

    const deploymentContext = this.runView._deploymentExecutionContext()
    // Both transactions belong to the initial approval, including its account.
    // A mined implementation must not authorize a new wallet's proxy step.
    const proxyContext = proxyPlan ? this._proxyExecutionContext() : null
    let preparedProxyContract
    const settingsDraft = () => JSON.stringify([
      this.runView.settingsUI?.transactionValueDraft?.(),
      this.runView.settingsUI?.el?.querySelector('#gasLimit')?.value
    ])
    const originalDraft = settingsDraft()
    const originalCompilation = compilationSnapshot(selectedContract.compiler)
    // Metadata, estimation and the size-warning dialog are asynchronous. Bind
    // the click before them; the transaction runner only starts afterwards.
    const validateContext = () => {
      if (!request.current()) return false
      const currentCompiler = this.dropdownLogic.compilersArtefacts.__last
      // An equivalent compiler result can arrive twice for the same source.
      // Object replacement alone must not cancel a click; changed bytes,
      // sources or compiler version still invalidate it, including in-place edits.
      const sameCompilation = originalCompilation === undefined
        ? currentCompiler === selectedContract.compiler
        : originalCompilation !== null && compilationSnapshot(currentCompiler) === originalCompilation
      if (this.runView._isDeploymentContextCurrent(deploymentContext) &&
        (!proxyContext || this._isProxyExecutionContextCurrent(proxyContext)) &&
        settingsDraft() === originalDraft &&
        sameCompilation) return true
      this.proxyDeploymentInProgress = false
      request.release()
      modalDialogCustom.alert('Deployment cancelled', 'Deployment settings changed. Check the current settings and click Deploy again.')
      return false
    }
    let finalSettled = false
    var finalCb = (error, contractObject, address) => {
      if (finalSettled) return
      finalSettled = true
      request.release()
      // createContract reports both error and success through statusCb so the
      // terminal can close the exact Attempt card. Avoid logging the same error
      // a second time here.
      if (error) {
        self.proxyDeploymentInProgress = false
        return
      }
      if (!self.runView._isDeploymentContextCurrent(deploymentContext)) {
        self.proxyDeploymentInProgress = false
        return
      }
      self.registerContractInstance(contractObject, address, contractObject.name)
      if (self.ipfsCheckedState) {
        _paq.push(['trackEvent', 'udapp', 'DeployAndPublish', this.networkName])
        publishToStorage('ipfs', self.runView.fileProvider, self.runView.fileManager, selectedContract)
      } else {
        _paq.push(['trackEvent', 'udapp', 'DeployOnly', this.networkName])
      }

      if (proxyContext && !self._isProxyExecutionContextCurrent(proxyContext)) {
        self.proxyDeploymentInProgress = false
        // The first transaction already succeeded. Keep its instance and
        // success receipt; report the unsent second step separately.
        return modalDialogCustom.alert('Implementation deployed', 'The implementation is deployed. The proxy step was not sent because the wallet or workspace changed. Review the current network and account before starting a new proxy operation.')
      }
      if (proxyPlan && proxyPlan.type === 'upgrade') {
        self.upgradeUUPSProxy(selectedContract, address, proxyPlan, { continueCb, promptCb }, confirmationCb, proxyContext)
      } else if (proxyPlan) {
        self.deployUUPSProxy(selectedContract, address, proxyPlan, { continueCb, promptCb }, confirmationCb, proxyContext, preparedProxyContract)
      }
    }

    if (proxyPlan?.type === 'upgrade') {
      const target = await this._readProxyTarget(proxyPlan.proxyAddress, proxyPlan.targetContext || proxyContext, false, proxyPlan.expectedImplementation)
      if (!target) { this.proxyDeploymentInProgress = false; return }
      if (!validateContext()) return
    }

    if (proxyPlan?.type === 'deploy') {
      try {
        // This immutable artifact is needed only for a new proxy. Load it
        // before the implementation transaction, never between the two writes.
        const { createProxyContract } = await import(/* webpackChunkName: "execution-tools-ui" */ './model/uups-proxy-contract')
        if (!validateContext()) return
        preparedProxyContract = createProxyContract(selectedContract, remixLib.execution.txHelper)
      } catch (error) {
        this.proxyDeploymentInProgress = false
        return modalDialogCustom.alert('Unable to prepare proxy deployment', 'Proxy deployment tools could not be loaded. No transaction was sent. Try again.')
      }
    }

    let contractMetadata
    try {
      contractMetadata = await this.runView.call('compilerMetadata', 'deployMetadataOf', selectedContract.name, selectedContract.contract.file)
    } catch (error) {
      this.proxyDeploymentInProgress = false
      return statusCb(`creation of ${selectedContract.name} errored: ` + (error.message ? error.message : error))
    }

    if (!validateContext()) return
    const compilerContracts = this.dropdownLogic.getCompilerContracts()
    const confirmationCb = this.getConfirmationCb(modalDialog, confirmDialog)

    // Deployment estimation is read-only. Run it immediately before the
    // existing deploy flow so the terminal contains the same resource evidence
    // that the AI preflight reports, without changing feeLimit or opening a
    // wallet prompt. Normal and expanded inputs both use the shared encoder's
    // string syntax. Raw ABI calldata cannot safely be treated as parsed args.
    if (!(typeof args === 'string' && args.startsWith('raw:0x')) && this.runView._aiEstimateDeploymentEnergy && this.runView._aiEnvironmentSnapshot) {
      try {
        const estimateArgs = Array.isArray(args) ? args : remixLib.execution.txFormat.parseFunctionParams(args)
        const environment = await this.runView._aiEnvironmentSnapshot()
        const settings = this.runView.settingsUI
        const from = settings && typeof settings.getSelectedAccount === 'function' ? settings.getSelectedAccount() : null
        const valueSun = settings && typeof settings.getValueInSunBN === 'function' ? settings.getValueInSunBN().toString(10) : '0'
        const readSetting = (id) => settings && settings.el && settings.el.querySelector(`#${id}`)?.value
        const estimate = await this.runView._aiEstimateDeploymentEnergy({
          environment,
          selectedContract,
          args: estimateArgs,
          from,
          valueSun,
          tokenId: readSetting('tokenId') || '0',
          tokenValue: readSetting('tokenValue') || '0'
        })
        if (estimate && estimate.status === 'available') {
          const cost = estimate.estimatedTotalCostSun != null
            ? uiMessage('Estimated total resource burn: {cost} SUN.', { cost: estimate.estimatedTotalCostSun })
            : estimate.estimatedEnergyCostSun != null
              ? uiMessage('Estimated energy burn only: {cost} SUN. Bandwidth is not included.', { cost: estimate.estimatedEnergyCostSun })
              : uiMessage('Resource burn estimate unavailable: usage or price data is incomplete.')
          statusCb(uiMessage('Deployment resource estimate: {energy} Energy; bandwidth: {bandwidth}; account energy available: {available}; {cost}', {
            energy: estimate.energyRequired ?? uiMessage('Unknown'),
            bandwidth: estimate.bandwidthBytes ?? uiMessage('Unknown'),
            available: estimate.energyAvailable ?? uiMessage('Unknown'),
            cost
          }), { phase: 'estimate', resourceEstimate: estimate })
        }
      } catch (error) {
        // Estimation is advisory. The normal gas/fee confirmation path remains
        // authoritative when the provider does not expose deployment probing.
        console.debug('[runTab] deployment resource estimate unavailable:', error)
      }
    }

    if (!validateContext()) return
    if (selectedContract.isOverSizeLimit()) {
      request.waiting = true
      return modalDialog('Contract code size over limit', yo`<div>${i18nText('Contract creation initialization returns data with length of more than 24576 bytes. The deployment will likely fails.')} <br> ${i18nText('More info:')} <a href="https://github.com/ethereum/EIPs/blob/master/EIPS/eip-170.md" target="_blank" rel="noopener noreferrer">eip-170</a>
      </div>`,
      {
        label: 'Force Send',
        fn: () => {
          this.deployContract(selectedContract, args, contractMetadata, compilerContracts, { continueCb, promptCb, statusCb, finalCb, validateContext, startDeployment: request.start, releaseDeployment: request.release }, confirmationCb)
        }
      }, {
        label: 'Cancel',
        fn: () => {
          if (!request.current()) return
          this.proxyDeploymentInProgress = false
          request.release()
          this.logCallback(`creation of ${selectedContract.name} canceled by user.`)
        }
      })
    }
    this.deployContract(selectedContract, args, contractMetadata, compilerContracts, { continueCb, promptCb, statusCb, finalCb, validateContext, startDeployment: request.start, releaseDeployment: request.release }, confirmationCb)
  }

  deployContract (selectedContract, args, contractMetadata, compilerContracts, callbacks, confirmationCb) {
    if (callbacks?.startDeployment && !callbacks.startDeployment()) return
    try {
      if (this.runView?.isReviewModeEnabled?.()) {
        this.proxyDeploymentInProgress = false
        callbacks?.releaseDeployment?.()
        return modalDialogCustom.alert('Review mode enabled', 'Contract deployment is blocked in Review mode. Disable Review mode or switch to a copy before sending a chain write.')
      }
      if (callbacks?.validateContext && !callbacks.validateContext()) return
      _paq.push(['trackEvent', 'udapp', 'DeployContractTo', this.networkName])
      const { statusCb } = callbacks
      if (!contractMetadata || (contractMetadata && contractMetadata.autoDeployLib)) {
        return this.blockchain.deployContractAndLibraries(selectedContract, args, contractMetadata, compilerContracts, callbacks, confirmationCb)
      }
      if (Object.keys(selectedContract.bytecodeLinkReferences).length) statusCb(`linking ${JSON.stringify(selectedContract.bytecodeLinkReferences, null, '\t')} using ${JSON.stringify(contractMetadata.linkReferences, null, '\t')}`)
      this.blockchain.deployContractWithLibrary(selectedContract, args, contractMetadata, compilerContracts, callbacks, confirmationCb)
    } catch (error) {
      if (callbacks?.releaseDeployment?.()) this.proxyDeploymentInProgress = false
      throw error
    }
  }

  getConfirmationCb (modalDialog, confirmDialog) {
    // this code is the same as in recorder.js. TODO need to be refactored out
    const confirmationCb = (network, tx, gasEstimation, continueTxExecution, cancelCb) => {
      if (network.name !== 'Main') {
        return continueTxExecution(null)
      }
      const amount = this.blockchain.fromWei(tx.value, true, 'ether')
      const content = confirmDialog(tx, network, amount, gasEstimation, this.blockchain.determineGasFees(tx), this.blockchain.determineGasPrice.bind(this.blockchain))

      modalDialog('Confirm transaction', content,
        {
          label: 'Confirm',
          fn: () => {
            this.blockchain.config.setUnpersistedProperty('doNotShowTransactionConfirmationAgain', content.querySelector('input#confirmsetting').checked)
            // TODO: check if this is check is still valid given the refactor
            if (!content.gasPriceStatus) {
              cancelCb('Given transaction fee is not correct')
            } else {
              continueTxExecution(content.txFee)
            }
          }
        }, {
          label: 'Cancel',
          fn: () => {
            return cancelCb('Transaction canceled by user.')
          }
        }
      )
    }

    return confirmationCb
  }

  async loadFromAddress () {
    if (this._loadingAddress) return
    this.showAddressError()

    let address = this.atAddressButtonInput.value
    try {
      const addressHex = remixLib.util.addressToHex(address)
      if (address !== addressHex) {
        address = ethJSUtil.toChecksumAddress(addressHex)
      }
    } catch (error) {
      return
    }

    if (!ethJSUtil.isValidChecksumAddress(address)) {
      addTooltip(yo`
        <span> ${i18nText('It seems you are not using a checksumed address.')} <br>${i18nText('A checksummed address is an address that contains uppercase letters, as specified in')} <a href="https://eips.ethereum.org/EIPS/eip-55" target="_blank" rel="noopener noreferrer">EIP-55</a>.
          <br>${i18nText('Checksummed addresses are meant to help prevent users from sending transactions to the wrong address.')} </span>`)
      address = ethJSUtil.toChecksumAddress(address)
    }
    const request = this._addressRequest = (this._addressRequest || 0) + 1
    const web3 = this.blockchain.web3()
    const provider = this.blockchain.getProvider()
    const network = this.blockchain.getCurrentNetworkStatus?.()?.network?.id
    const selected = this.selectContractNames.value
    const file = this.dropdownLogic.config.get('currentFile')
    const abiContent = /\.abi$/i.test(file || '') ? this.dropdownLogic.editor.currentContent() : null
    const current = () => (abiContent === null || abiContent === this.dropdownLogic.editor.currentContent()) && request === this._addressRequest && web3 === this.blockchain.web3() && provider === this.blockchain.getProvider() && network === this.blockchain.getCurrentNetworkStatus?.()?.network?.id && selected === this.selectContractNames.value && file === this.dropdownLogic.config.get('currentFile')
    this._loadingAddress = true
    this.enableAtAddress(false)
    try {
      const lookup = provider === 'vm' ? web3.eth.getCode(address) : web3.trx.getContract(remixLib.util.addressToBase58(address))
      const result = await remixLib.execution.walletProviderAdapter.withWalletTimeout(Promise.resolve(lookup), 10000, 'WALLET_REQUEST_TIMEOUT')
      if (!current()) return
      const code = provider === 'vm' ? result : result?.bytecode
      if (!code || !String(code).replace(/^0x/i, '').length) {
        this.showAddressError('No contract at this address on the selected network.')
        return
      }
    } catch (error) {
      if (current()) this.showAddressError(/not exist|not found/i.test(String(error?.message || error)) ? 'No contract at this address on the selected network.' : 'Could not check this address. Please try again.')
      return
    } finally {
      if (request === this._addressRequest) { this._loadingAddress = false; this.enableAtAddress(true) }
    }
    this.dropdownLogic.loadContractFromAddress(address,
      (cb) => {
        modalDialogCustom.confirm('At Address', yo`<span>${i18nText('Use the current ABI to interact with {address}?', { address: remixLib.util.addressToBase58(address) })}</span>`, cb)
      },
      (error, loadType, abi) => {
        if (!current()) return
        if (error) {
          return modalDialogCustom.alert(error)
        }
        this.event.trigger('clearInstance')
        if (loadType === 'abi') {
          return this.event.trigger('newContractABIAdded', [abi, address])
        }
        var selectedContract = this.getSelectedContract()
        this.event.trigger('newContractInstanceAdded', [selectedContract.object, address, selectedContract.name])
      }
    )
  }
}

module.exports = ContractDropdownUI
