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

import { ViewPlugin } from '@remixproject/engine-web'
import * as packageJson from '../../../../../package.json'
import { deletePersistedVMSnapshot, getPersistedVMSnapshot, listPersistedVMSnapshots, persistVMSnapshot } from './vm-snapshot-storage.js'
const { TransactionAttemptLogger } = require('./transaction-attempt-logger')
const { createTronTransactionHistoryEntry, createTronTransactionAttempt, bindTronTransactionAttempt, completeTronTransactionAttempt, listTronTransactionHistory, upsertTronTransactionHistory, clearTronTransactionHistory, exportTronTransactionHistory } = require('../lib/tron-transaction-history')

const $ = require('jquery')
const { html: yo, i18nText } = require('../../../../../libs/remix-ui/i18n/dom')
const { helpTooltip } = require('../../../../../libs/remix-ui/helper-tooltip')
const { uiMessage, getLocale } = require('../../../../../libs/remix-ui/i18n')
const { walletUiMessage } = require('../lib/wallet-ui-message')
const { joinUiMessages, uiError, uiErrorMessage } = require('../../../../../libs/remix-ui/i18n/messages')
const ethJSUtil = require('@tvmjs/util')
const { BN } = require('ethereumjs-util')
const Web3 = require('web3')
let zkTeachingKitPromise
const loadZKTeachingKit = () => {
  zkTeachingKitPromise ||= import(/* webpackChunkName: "zk-groth16-teaching-kit" */ '../../../../../libs/remix-code-reader/src/services/zk-groth16-teaching-kit.js')
    .catch(error => { zkTeachingKitPromise = null; throw error })
  return zkTeachingKitPromise
}
let encryptedSyncModulePromise
const loadEncryptedSyncModule = () => {
  encryptedSyncModulePromise ||= import(/* webpackChunkName: "tron-encrypted-sync" */ '../../../../../libs/remix-code-reader/src/services/tron-encrypted-sync.js')
    .catch(error => { encryptedSyncModulePromise = null; throw error })
  return encryptedSyncModulePromise
}
let deploymentCompatibilityPromise
const loadDeploymentCompatibility = () => {
  deploymentCompatibilityPromise ||= import(/* webpackChunkName: "deployment-compatibility" */ './deployment-compatibility.js')
    .catch(error => { deploymentCompatibilityPromise = null; throw error })
  return deploymentCompatibilityPromise
}
let aiTransactionIntelligencePromise
const loadAITransactionIntelligence = () => {
  aiTransactionIntelligencePromise ||= import(/* webpackChunkName: "ai-transaction-intelligence" */ './ai-transaction-intelligence.js')
    .catch(error => { aiTransactionIntelligencePromise = null; throw error })
  return aiTransactionIntelligencePromise
}
let aiEnergyEstimatesPromise
const loadAIEnergyEstimates = () => {
  aiEnergyEstimatesPromise ||= import(/* webpackChunkName: "ai-energy-estimates" */ './ai-energy-estimates.js').catch(error => { aiEnergyEstimatesPromise = null; throw error })
  return aiEnergyEstimatesPromise
}
let tronBoxFullNodeUiPromise
const loadTronBoxFullNodeUi = () => {
  tronBoxFullNodeUiPromise ||= import(/* webpackChunkName: "tronbox-fullnode-ui" */ './tronbox-fullnode-integration.js')
    .catch(error => { tronBoxFullNodeUiPromise = null; throw error })
  return tronBoxFullNodeUiPromise
}
// The local helper and FullNode diagnostic surface is an opt-in enhancement.
// Keep its runner/diagnostic implementation out of the cold-start Deploy &
// Run entrypoint; the small wizard state helpers remain synchronous so the
// existing panel can render a deterministic placeholder immediately.
let tronBoxTaskRunnerModulePromise
const loadTronBoxTaskRunnerModule = () => {
  tronBoxTaskRunnerModulePromise ||= import(/* webpackChunkName: "tronbox-task-runner" */ '../../../../../libs/remix-code-reader/src/services/tronbox-task-runner.js')
    .catch(error => { tronBoxTaskRunnerModulePromise = null; throw error })
  return tronBoxTaskRunnerModulePromise
}
const normalizeTronFullNodeEndpoint = (value) => {
  try {
    const url = new URL(String(value || ''))
    return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url.origin.slice(0, 200) : ''
  } catch (error) {
    return ''
  }
}
let conditionalCapabilitiesModulePromise
const loadConditionalCapabilitiesModule = () => {
  conditionalCapabilitiesModulePromise ||= import(/* webpackChunkName: "tronide-conditional-capabilities" */ '../../../../../libs/remix-code-reader/src/services/tronide-conditional-capabilities.js')
    .catch(error => { conditionalCapabilitiesModulePromise = null; throw error })
  return conditionalCapabilitiesModulePromise
}
let dappProjectWorkbenchModulePromise
const loadDappProjectWorkbenchModule = () => {
  dappProjectWorkbenchModulePromise ||= import(/* webpackChunkName: "tron-dapp-workbench" */ '../../../../../libs/remix-code-reader/src/services/tron-dapp-workbench.js')
    .catch(error => { dappProjectWorkbenchModulePromise = null; throw error })
  return dappProjectWorkbenchModulePromise
}
let dappWorkbenchUiModulePromise
const loadDappWorkbenchUiModule = () => {
  dappWorkbenchUiModulePromise ||= import(/* webpackChunkName: "tron-dapp-workbench-ui" */ './dapp-workbench-ui.js')
    .catch(error => { dappWorkbenchUiModulePromise = null; throw error })
  return dappWorkbenchUiModulePromise
}
const createFullNodeWizardState = ({ endpoint = '', network = null } = {}) => ({
  step: 'endpoint',
  endpoint: normalizeTronFullNodeEndpoint(endpoint) || '',
  network: String(network == null ? '' : network).trim().slice(0, 32) || null,
  status: 'idle',
  message: 'Enter a FullNode endpoint and run a read-only diagnostic.',
  identity: null,
  health: null,
  destination: 'read-only-node-diagnostic',
  generation: 0
})
const advanceFullNodeWizard = (state = {}, patch = {}) => {
  const current = { ...createFullNodeWizardState(), ...(state || {}) }
  current.endpoint = normalizeTronFullNodeEndpoint(current.endpoint) || ''
  const next = { ...current, ...patch, generation: (Number(current.generation) || 0) + 1, destination: 'read-only-node-diagnostic' }
  if (Object.prototype.hasOwnProperty.call(patch, 'endpoint')) next.endpoint = normalizeTronFullNodeEndpoint(patch.endpoint) || ''
  if (patch.identity) next.step = 'identity'
  if (patch.health) next.step = patch.health.ok === true ? 'ready' : 'health'
  return next
}
const { execution, util } = require('@remix-project/remix-lib')
const EventManager = require('../../lib/events')
const helper = require('../../lib/helper')
const Card = require('../ui/card')
const copyToClipboard = require('../ui/copy-to-clipboard')
const transactionStatus = require('../ui/transaction-status')

const css = require('../tabs/styles/run-tab-styles')
const SettingsUI = require('../tabs/runTab/settings.js')
const Recorder = require('../tabs/runTab/model/recorder.js')
const RecorderUI = require('../tabs/runTab/recorder.js')
const DropdownLogic = require('../tabs/runTab/model/dropdownlogic.js')
const ContractDropdownUI = require('../tabs/runTab/contractDropdown.js')
const toaster = require('../ui/tooltip')
const { requireUserPermission } = require('../ui/permission-security')
const {
  markExternalPluginTransaction,
  verifyPluginTransactionNetwork
} = require('../../blockchain/transaction-network-security')
const { isTrustedHostPluginProfile } = require('../../lib/plugin-trust-security')
const {
  API_CAPABILITY_DEFINITIONS,
  CAPABILITY_STATUS,
  createCheckingProtocolCapabilitySnapshot,
  createProtocolCapabilityDiagnostics,
  createProtocolCapabilitySnapshot,
  evaluateDeploymentCompatibility,
  extractBytecodeObject,
  formatDeploymentCompatibilityMessage,
  scanCompilationArtifacts
} = require('../lib/prague-osaka-compatibility')
const _paq = window._paq = window._paq || []
const walletProviderAdapter = execution.walletProviderAdapter
const walletAdapterManager = execution.walletAdapterManager
const validateTronDeploymentMetadata = execution.tronDeploymentValidation?.validateTronDeploymentMetadata || ((name, builderOptions = {}) => {
  const value = String(name == null ? '' : name)
  const byteLength = typeof TextEncoder === 'function'
    ? new TextEncoder().encode(value).length
    : (() => {
      try { return encodeURIComponent(value).replace(/%[0-9a-f]{2}|./gi, 'x').length } catch (e) { return value.length }
    })()
  const errors = []
  if (byteLength > 32) errors.push(`Contract name exceeds TRON's 32-byte deployment limit (${byteLength} bytes).`)
  for (const field of ['code_hash', 'trx_hash', 'codeHash', 'trxHash']) {
    if (builderOptions[field] !== undefined && builderOptions[field] !== null && String(builderOptions[field]).trim() !== '') errors.push(`Deployment field ${field} must be empty on TRON.`)
  }
  return { valid: errors.length === 0, name: value, nameByteLength: byteLength, errors }
})
const AI_WALLET_WRITE_TIMEOUT_MS = 5 * 60 * 1000
const TRON_NETWORK_LABELS = Object.freeze({ main: 'TRON Mainnet', nile: 'TRON Nile', shasta: 'TRON Shasta' })
const TRONWEB_SAFE_CALL_VALUE_MAX = BigInt(Number.MAX_SAFE_INTEGER)
const summarizeResourcePrice = (payload) => {
  const raw = payload && typeof payload === 'object' && !Array.isArray(payload) && payload.prices !== undefined ? payload.prices : payload
  if (raw === undefined || raw === null) return { present: false }
  const text = String(raw).trim()
  const entries = text.split(/[,;]/).map((entry) => {
    const match = entry.trim().match(/^(\d+)\s*:\s*(\d+)$/)
    if (!match) return null
    const activation = Number(match[1])
    const unitSun = Number(match[2])
    return Number.isSafeInteger(activation) && Number.isSafeInteger(unitSun) ? { activation, unitSun } : null
  }).filter(Boolean)
  const latest = entries.sort((a, b) => a.activation - b.activation).pop()
  return latest ? { present: true, ...latest } : { present: true }
}
const isFailedTransactionResult = (error, txResult) => {
  if (error) return true
  const receipt = txResult && (txResult.receipt || txResult)
  return transactionStatus.isFailedReceipt(receipt)
}
const normalizeTronContractAddress = (address) => {
  const value = typeof address === 'string' ? address.trim() : String(address || '')
  const hexAddress = util.addressToHex(value)
  if (!hexAddress || !/^0x[0-9a-fA-F]{40}$/.test(hexAddress)) throw new Error('Invalid TRON contract address')
  const base58Address = util.addressToBase58(hexAddress)
  if (!/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(base58Address)) throw new Error('Invalid TRON contract address')
  return base58Address
}

const UniversalDAppUI = require('../ui/universal-dapp-ui')

const profile = {
  name: 'udapp',
  displayName: 'Deploy & run transactions',
  icon: 'assets/img/deployAndRun.webp',
  description: 'execute and save transactions',
  kind: 'udapp',
  location: 'sidePanel',
  documentation: 'https://developers.tron.network/docs/tron-ide',
  version: packageJson.version,
  permission: true,
  events: ['newTransaction', 'environmentChanged'],
  methods: ['connectInjectedTronWeb', 'disconnectInjectedTronWeb', 'createVMAccount', 'sendTransaction', 'getAccounts', 'pendingTransactionsCount', 'getSettings', 'setEnvironmentMode', 'aiListContracts', 'aiDeploy', 'aiCallMethod', 'aiListAccounts', 'aiGetBalance', 'aiGetEnvironment', 'aiGetProtocolCapabilities', 'aiGetConditionalCapabilities', 'aiPreflightTransaction', 'aiGetTransactionStatus', 'aiExportTronbox', 'aiSaveScenario', 'aiRunScenario', 'aiRecordingInfo', 'aiSaveVMSnapshot', 'aiListVMSnapshots', 'aiRestoreVMSnapshot', 'aiDeleteVMSnapshot', 'aiExportVMSnapshot', 'aiImportVMSnapshot', 'aiListTransactionHistory', 'aiExportTransactionHistory', 'aiClearTransactionHistory', 'aiBuildDappProject', 'aiWriteDappProject', 'aiInspectDappProject', 'aiExportDappProject', 'aiRunTronBoxTask', 'aiDiagnoseFullNode']
}

export class RunTab extends ViewPlugin {
  constructor (blockchain, config, fileManager, editor, filePanel, compilersArtefacts, networkModule, mainView, fileProvider) {
    super(profile)
    this.event = new EventManager()
    this.config = config
    this.blockchain = blockchain
    this.fileManager = fileManager
    this.editor = editor
    this._debugHistoryTransaction = hash => mainView.getTerminal().debugTransaction(hash)
    this.transactionAttemptLogger = new TransactionAttemptLogger(
      (element) => mainView.getTerminal().logHtml(element),
      () => mainView.getTerminal().updateJournal({ type: 'refresh' }),
      {
        captureRetry: () => require('./transaction-retry-context').captureRetryContext(this),
        capture: () => {
          const environment = this._protocolCapabilityEnvironment()
          return environment.provider !== 'vm' && environment.network?.id && environment.endpoint
            ? JSON.stringify({ provider: environment.provider, networkId: environment.network.id, endpoint: environment.endpoint }) : null
        },
        query: async (hash, context) => {
          const result = await this.aiGetTransactionStatus({ txHash: hash, transactionExpiration: context?.transactionExpiration })
          await this._renderTransactionHistory?.()
          return result
        }
      }
    )
    this.logCallback = (msg, context) => this.transactionAttemptLogger.log(msg, context)
    this.filePanel = filePanel
    this.compilersArtefacts = compilersArtefacts
    this.networkModule = networkModule
    this.fileProvider = fileProvider
    this._externalEventSubscriptions = []
    this._managerEventSubscriptionsRegistered = false
    this._protocolCapabilityCache = new Map()
    this._protocolCapabilityRequestId = 0
    this._protocolCapabilities = null
    this._compiledProtocolScan = { dependencies: [] }
    this._transactionHistoryRefresh = null
    // A native/local helper may register a fixed-command executor.  Until one
    // is present, AI requests receive an explicit not-ready result rather than
    // falling back to shell access or pretending a task ran.
    this._tronBoxTaskRunner = null
    this._tronBoxHelperChannel = null
    this._tronBoxHelperState = { status: 'disconnected', task: null, lastEvent: null, message: '' }
    this._fullNodeWizardState = createFullNodeWizardState()
    this._transactionAttempts = new WeakMap()
    this._pendingDeploymentRecovery = new Map()
    // Keep the recovery key in this tab only. The controller persists only
    // encrypted envelopes and CAS metadata in localStorage; no passphrase is
    // ever written to the workspace, chat transcript, or terminal.
    let syncStorage = null
    try { syncStorage = typeof window !== 'undefined' ? window.localStorage : null } catch (error) {}
    this._encryptedSyncStorage = syncStorage
    this._encryptedSyncController = null
    this.setupEvents()
  }

  async _getEncryptedSyncController () {
    if (!this._encryptedSyncController) {
      const { createEncryptedSyncController, createEncryptedSyncOutbox } = await loadEncryptedSyncModule()
      this._encryptedSyncController = createEncryptedSyncController({ outbox: createEncryptedSyncOutbox({ storage: this._encryptedSyncStorage }) })
    }
    return this._encryptedSyncController
  }

  _createCollapsibleModule ({ id, title, content, actions = [], footer = null } = {}) {
    const titleNode = typeof title === 'string' ? i18nText(title) : title
    const actionNodes = Array.isArray(actions) ? actions.filter(Boolean) : [actions].filter(Boolean)
    const actionContainer = yo`<div class="${css.moduleHeaderActions}"></div>`
    actionNodes.forEach((action) => actionContainer.appendChild(action))
    const toggle = yo`
      <button class="${css.moduleToggle}" type="button" data-id="${id}Toggle"
        aria-expanded="false" data-i18n-title="Expand or collapse" title="Expand or collapse"
        aria-labelledby="${id}Title ${id}ToggleLabel" aria-controls="${id}Body">
        <i class="fas fa-chevron-right" aria-hidden="true"></i>
        <span id="${id}ToggleLabel" class="sr-only">${i18nText('Expand or collapse')}</span>
      </button>`
    actionContainer.appendChild(toggle)
    const header = yo`
      <div class="${css.moduleHeader}">
        <span id="${id}Title" class="font-weight-bold">${titleNode}</span>
        ${actionContainer}
      </div>`
    const body = yo`<div class="${css.moduleBody}" id="${id}Body" data-id="${id}Body" hidden></div>`
    if (content) body.appendChild(content)
    const card = yo`<div class="${css.moduleCard} list-group-item border-0" data-id="${id}">${header}${body}</div>`
    if (footer) card.appendChild(footer)
    toggle.onclick = () => {
      const expanded = toggle.getAttribute('aria-expanded') === 'true'
      toggle.setAttribute('aria-expanded', String(!expanded))
      body.hidden = expanded
    }
    return card
  }

  _setCollapsibleModuleExpanded (id, expanded) {
    const card = this.container?.querySelector(`[data-id="${id}"]`)
    const toggle = card?.querySelector(`[data-id="${id}Toggle"]`)
    const body = card?.querySelector(`[data-id="${id}Body"]`)
    if (!toggle || !body) return
    toggle.setAttribute('aria-expanded', String(Boolean(expanded)))
    body.hidden = !expanded
  }

  registerTronBoxTaskExecutor (execute, options = {}) {
    if (typeof execute !== 'function') {
      this._tronBoxTaskRunner = null
      this._setTronBoxHelperState({ status: 'disconnected', task: null, message: 'No trusted local helper is connected.' })
      return { ok: false, code: 'TRONBOX_HELPER_INVALID', message: 'A trusted local TronBox executor function is required.' }
    }
    const onEvent = (event) => {
      const task = event?.taskId
        ? { taskId: event.taskId, type: event.task?.type || event.type || null, phase: event.type || null }
        : null
      this._setTronBoxHelperState({
        status: event?.type === 'finished' ? 'ready' : 'running',
        task: event?.type === 'finished' ? null : task,
        lastEvent: event,
        message: event?.type === 'finished' ? (event.ok ? 'Task completed.' : (event.cancelled ? 'Task cancelled.' : 'Task failed.')) : ''
      })
      try {
        if (typeof options.onEvent === 'function') options.onEvent(event)
        else this.emit('tronBoxTaskEvent', event)
      } catch (error) {}
    }
    // Construct the actual runner only when the first task is submitted. The
    // facade keeps this legacy registration API synchronous while allowing
    // the sizeable validation/timeout implementation to stay in an async
    // chunk. A disconnect before the import resolves invalidates the facade.
    const facade = { instance: null, instancePromise: null }
    Object.defineProperty(facade, 'active', { enumerable: true, get: () => facade.instance?.active || null })
    facade.ensure = async () => {
      if (!facade.instancePromise) {
        facade.instancePromise = loadTronBoxTaskRunnerModule().then(({ createTronBoxTaskRunner }) => {
          if (this._tronBoxTaskRunner !== facade) return null
          facade.instance = createTronBoxTaskRunner({ ...options, execute, onEvent })
          return facade.instance
        }).catch((error) => {
          facade.instancePromise = null
          throw error
        })
      }
      return facade.instancePromise
    }
    facade.run = async (task, runOptions) => {
      let runner
      try { runner = await facade.ensure() } catch (error) {
        this._setTronBoxHelperState({ status: 'error', task: null, message: 'The local helper integration could not be loaded.' })
        return { ok: false, code: 'TRONBOX_HELPER_UNAVAILABLE', message: 'The local TronBox helper integration could not be loaded; no project script was executed.', userAction: 'Retry after the helper integration is available.' }
      }
      if (!runner) return { ok: false, code: 'TRONBOX_HELPER_UNAVAILABLE', message: 'The local TronBox helper was disconnected before the task could start.' }
      return runner.run(task, runOptions)
    }
    facade.cancel = () => facade.instance?.cancel?.() || { ok: false, message: 'No TronBox task is running.' }
    this._tronBoxTaskRunner = facade
    this._setTronBoxHelperState({ status: this._tronBoxHelperChannel?.state === 'ready' ? 'ready' : 'executor-ready', task: null, message: '' })
    return { ok: true, code: 'TRONBOX_HELPER_READY' }
  }

  // The host owns the authenticated loopback channel. Registering it is an
  // internal lifecycle operation, not an AI-callable capability; disconnects
  // immediately invalidate the runner so a stale approval cannot be replayed
  // after a helper reconnects or a workspace changes.
  async connectTronBoxHelper (channel, options = {}) {
    if (!channel || typeof channel.execute !== 'function') {
      this._setTronBoxHelperState({ status: 'disconnected', message: 'No trusted local helper is connected.' })
      return { ok: false, code: 'TRONBOX_HELPER_INVALID', message: 'A trusted TronBox helper channel is required.' }
    }
    this._setTronBoxHelperState({ status: 'connecting', task: null, message: 'Connecting to the local helper…' })
    try {
      if (typeof channel.connect === 'function') await channel.connect()
      this._tronBoxHelperChannel = channel
      const result = this.registerTronBoxTaskExecutor((task, execution) => channel.execute(task, execution), options)
      this._setTronBoxHelperState({ status: 'ready', message: 'Trusted local helper connected.' })
      return result
    } catch (error) {
      this._tronBoxHelperChannel = null
      this._tronBoxTaskRunner = null
      this._setTronBoxHelperState({ status: 'error', task: null, message: 'The local helper connection failed.' })
      throw error
    }
  }

  disconnectTronBoxHelper () {
    this._tronBoxTaskRunner = null
    const channel = this._tronBoxHelperChannel
    this._tronBoxHelperChannel = null
    try { channel?.close?.() } catch (error) {}
    this._setTronBoxHelperState({ status: 'disconnected', task: null, message: 'No trusted local helper is connected.' })
    return { ok: true, code: 'TRONBOX_HELPER_DISCONNECTED' }
  }

  async aiRunTronBoxTask ({ task } = {}) {
    await requireUserPermission(this, 'aiRunTronBoxTask', 'run a controlled local TronBox task')
    if (!this._tronBoxTaskRunner) return { ok: false, code: 'TRONBOX_HELPER_UNAVAILABLE', message: 'No trusted local TronBox helper is connected. The browser will not execute project scripts or shell commands.', userAction: 'Local helper execution is not available in this public version. Use Solidity compiler and Deploy & Run, or export the TronBox project for your own terminal.' }
    return this._tronBoxTaskRunner.run(task, { signal: this.currentRequest?.signal })
  }

  async aiDiagnoseFullNode () {
    await requireUserPermission(this, 'aiDiagnoseFullNode', 'diagnose the active TRON FullNode')
    const requestId = this._fullNodeRequestId = (this._fullNodeRequestId || 0) + 1
    const contextKey = this._protocolCapabilityContextKey()
    let tronWeb = null
    try { tronWeb = this.blockchain.web3() } catch (error) {}
    let environment = null
    try { environment = this._protocolCapabilityEnvironment() } catch (error) { environment = null }
    this._fullNodeWizardState = advanceFullNodeWizard(this._fullNodeWizardState, {
      endpoint: environment?.endpoint || tronWeb?.fullNode?.host || tronWeb?.fullNode?.url || '',
      network: environment?.networkId || environment?.network?.id || null,
      status: 'checking',
      message: 'Reading node identity and chain parameters…'
    })
    this._renderFullNodeWizardState()
    const { diagnoseFullNode } = await loadTronBoxTaskRunnerModule()
    const result = await diagnoseFullNode({ tronWeb, signal: this.currentRequest?.signal })
    if (requestId !== this._fullNodeRequestId || contextKey !== this._protocolCapabilityContextKey()) return { ok: false, code: 'STALE_CONTEXT', message: 'Execution environment changed. Run the check again.' }
    this._fullNodeWizardState = advanceFullNodeWizard(this._fullNodeWizardState, result.ok
      ? { endpoint: result.endpoint || this._fullNodeWizardState.endpoint, identity: result.nodeInfo || null, health: { ok: true, chainParameterCount: result.chainParameterCount }, status: 'ready', message: 'Read-only FullNode diagnostics completed.' }
      : { health: { ok: false }, status: result.code === 'FULLNODE_TIMEOUT' ? 'timeout' : 'error', message: result.message || 'FullNode diagnostics failed.' })
    this._renderFullNodeWizardState()
    return { ...result, wizard: { ...this._fullNodeWizardState, identity: this._fullNodeWizardState.identity ? { ...this._fullNodeWizardState.identity } : null, health: this._fullNodeWizardState.health ? { ...this._fullNodeWizardState.health } : null } }
  }

  _refreshExecutionPanels (force = false) {
    const key = this._protocolCapabilityContextKey() + ':' + this._activeWorkspaceName()
    if (!force && key === this._executionPanelsKey) return
    if (this._executionPanelsKey && key !== this._executionPanelsKey) {
      // These controls belong to the previous provider/network epoch. Drop
      // them without emitting clearInstance, which also erases the recorder.
      this._pendingDeploymentRecovery?.clear()
      if (this.instanceContainer && this.noInstancesText) this.instanceContainer.replaceChildren(this.noInstancesText)
    }
    this._executionPanelsKey = key
    this._fullNodeRequestId = (this._fullNodeRequestId || 0) + 1
    const environment = this._protocolCapabilityEnvironment()
    this._fullNodeWizardState = createFullNodeWizardState({ endpoint: environment.endpoint, network: environment.network?.id || environment.networkId })
    this._renderFullNodeWizardState()
    this._renderTransactionHistory?.()
    this._renderVMSnapshots?.()
  }

  _withUserPermission (method, message, action) {
    if (!this.currentRequest) return action()
    return requireUserPermission(this, method, message).then(action)
  }

  _assertReviewModeAllowsChainWrite (action = 'Chain writes') {
    let reviewMode
    try { reviewMode = this.fileManager?._getReviewModeState?.() } catch (error) { reviewMode = null }
    if (reviewMode?.enabled === true) {
      const error = new Error(`${action} are blocked while Review mode is enabled. Disable Review mode or switch to a copy before making changes.`)
      error.code = 'REVIEW_MODE'
      throw error
    }
  }

  isReviewModeEnabled () {
    try { return this.fileManager?._getReviewModeState?.()?.enabled === true } catch (error) { return false }
  }

  _createAITransactionCancelState (taskId) {
    const request = taskId ? this.currentRequest : null
    const reviewContext = this.fileManager?._getReviewModeState?.() || null
    const fingerprint = (state) => JSON.stringify(state && [state.enabled, state.provider, state.workspace, state.generation])
    const approvedContext = fingerprint(reviewContext)
    // Even native writes must not survive a Review on/off round trip. The
    // runner rechecks this handle after wallet signing and before broadcast.
    return {
      isCancelled: () => {
        if (request && this.currentRequest !== request) return true
        try {
          const current = this.fileManager?._getReviewModeState?.() || null
          return current?.enabled === true || fingerprint(current) !== approvedContext
        } catch (error) { return true }
      }
    }
  }

  _assertAITransactionActive (cancelState) {
    if (cancelState && cancelState.isCancelled()) {
      throw new Error('Transaction stopped before signing or broadcast.')
    }
  }

  async _isTrustedHostCaller (caller) {
    if (!caller) return false
    try {
      const callerProfile = await this.call('manager', 'getProfile', caller)
      return Boolean(callerProfile && callerProfile.name === caller && isTrustedHostPluginProfile(callerProfile))
    } catch (e) {
      return false
    }
  }

  async _assertExternalTransactionNetworkAllowed () {
    const caller = this.currentRequest && this.currentRequest.from
    if (!caller || await this._isTrustedHostCaller(caller)) return false

    await verifyPluginTransactionNetwork((callback) => this.blockchain.detectNetwork(callback))
    // true means the transaction must retain this untrusted-caller provenance
    // all the way to Blockchain.runTx's commit-time network recheck.
    return true
  }

  // --- Programmatic deploy/interact for the AI assistant ---------------------
  // These expose the SAME blockchain pipeline the Deploy & Run UI drives
  // (compile artifact -> constructor/tx encoding -> sign -> receipt), so an AI
  // action deploys/calls exactly as a manual click would: on Injected the
  // wallet still prompts for every signature; on the JavaScript VM it runs
  // free. The AI panel gates every deploy and every state-changing call behind
  // an explicit user confirmation before it calls these.

  _aiDropdownLogic () {
    if (!this._aiDL) this._aiDL = new DropdownLogic(this.compilersArtefacts, this.config, this.editor, this)
    return this._aiDL
  }

  // The tx encoder (txFormat.encodeParams) expects the UI's STRING form:
  // it does `JSON.parse('[' + params + ']')`, so a raw args array throws
  // ("str.charAt is not a function"). Turn [7, "T..."] into `7, "T..."` —
  // JSON.stringify per element gives numbers/bools bare and strings quoted,
  // matching what the input fields produce. A string is passed through as-is.
  _aiEncodeArgs (args) {
    if (typeof args === 'string') return args
    if (!Array.isArray(args) || args.length === 0) return ''
    return args.map((a) => {
      try { return JSON.stringify(a) } catch (e) { return String(a) }
    }).join(', ')
  }

  // Normalize the optional money fields of an AI deploy/call. Amounts are
  // integer strings — `value` in SUN (1 TRX = 1,000,000 SUN), `tokenValue` in
  // the TRC10 token's raw units. AI calls always carry an explicit value,
  // including zero, so a stale Deploy & Run panel amount cannot leak into the
  // approved transaction when the model omits `value`.
  _aiTxMeta ({ value, tokenId, tokenValue } = {}) {
    // The runner input contract differs per field: `value` (SUN) is parsed
    // radix-10, but tokenId/tokenValue are parsed radix-16 on the injected
    // runner (txRunnerWeb3.runInTron) — matching the panel's getExtendValue,
    // which emits "0x"+hex. A bare decimal there is silently reinterpreted as
    // hex on a real wallet (e.g. "20" -> 0x20 = 32). So keep value decimal and
    // emit the TRC10 fields as 0x-hex.
    const norm = (v, label, radix) => {
      if (v === undefined || v === null || v === '') return undefined
      let n
      try { n = BigInt(v) } catch (e) { throw new Error(`${label} must be a plain integer (got "${v}").`) }
      if (n < BigInt(0)) throw new Error(`${label} cannot be negative.`)
      if (n === BigInt(0)) return undefined
      return radix === 16 ? '0x' + n.toString(16) : n.toString()
    }
    const normValue = norm(value, 'value (in SUN)', 10)
    const normTokenId = norm(tokenId, 'token_id', 16)
    const normTokenValue = norm(tokenValue, 'token_value', 16)
    if (normTokenValue && !normTokenId) throw new Error('token_value needs token_id (the TRC10 token to send).')
    if (normTokenId && !normTokenValue) throw new Error('token_id needs token_value (how much of the token to send).')
    // Omitted and zero tokens are an explicit no-transfer instruction, never
    // permission to inherit stale manual-panel amounts.
    return { value: normValue || '0', tokenId: normTokenId || '0x0', tokenValue: normTokenValue || '0x0' }
  }

  // Validate an AI-supplied sender against the environment's accounts and
  // return the canonical form to send FROM. undefined => use the account
  // selected in the Deploy & Run panel (the existing default).
  async _aiResolveFrom (from) {
    if (from === undefined || from === null || String(from).trim() === '') return undefined
    const wanted = String(from).trim()
    let accounts = []
    try { accounts = await this.blockchain.getAccounts() || [] } catch (e) { accounts = [] }
    const match = (accounts || []).find((a) => String(a).toLowerCase() === wanted.toLowerCase())
    if (!match) throw new Error(`"${wanted}" is not one of the available accounts — use list_accounts to see them.`)
    return match
  }

  // List the environment's accounts with balances (TRX). VM gives the
  // deterministic set; injected gives the connected wallet's address(es).
  async aiListAccounts () {
    await requireUserPermission(this, 'aiListAccounts', 'read accounts and balances')
    let accounts = []
    try { accounts = await this.blockchain.getAccounts() || [] } catch (e) { accounts = [] }
    if (!accounts.length) return { ok: false, message: 'No accounts available — on Injected, connect your wallet first.' }
    const out = []
    for (const address of accounts) {
      const balance = await new Promise((resolve) => {
        try { this.blockchain.getBalanceInEther(address, (err, b) => resolve(err ? null : b)) } catch (e) { resolve(null) }
      })
      out.push({ address, balanceTrx: balance })
    }
    return { ok: true, environment: this.blockchain.getProvider(), accounts: out }
  }

  // Balance (in TRX) of a single address in the current environment.
  async aiGetBalance ({ address } = {}) {
    await requireUserPermission(this, 'aiGetBalance', 'read an account balance')
    if (!address) throw new Error('Provide an address to check the balance of.')
    const balance = await new Promise((resolve, reject) => {
      try { this.blockchain.getBalanceInEther(String(address).trim(), (err, b) => err ? reject(err) : resolve(b)) } catch (e) { reject(e) }
    })
    return { ok: true, address: String(address).trim(), balanceTrx: balance }
  }

  _aiDetectNetworkStatus () {
    return new Promise((resolve) => {
      let settled = false
      const done = (value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(value)
      }
      const timer = setTimeout(() => {
        const cached = this.blockchain.getCurrentNetworkStatus && this.blockchain.getCurrentNetworkStatus()
        done(cached || { error: new Error('Network detection timed out') })
      }, 10000)
      try {
        this.blockchain.detectNetwork((error, network) => done({ network, error }))
      } catch (error) {
        done({ error })
      }
    })
  }

  async _aiEnvironmentSnapshot () {
    const aiTransactionIntelligence = await loadAITransactionIntelligence()
    const providerTransition = await aiTransactionIntelligence.waitForAIExecutionContext({
      getActiveProvider: () => this.blockchain.getProvider(),
      getSelectedProvider: () => this.settingsUI && this.settingsUI.selectExEnv && this.settingsUI.selectExEnv.value
    })
    const provider = providerTransition.activeProvider || this.blockchain.getProvider()
    const networkStatus = await this._aiDetectNetworkStatus()
    let accounts = []
    try { accounts = await this.blockchain.getAccounts() || [] } catch (e) { accounts = [] }
    let selectedAccount = null
    try { selectedAccount = this.settingsUI && this.settingsUI.getSelectedAccount() } catch (e) { selectedAccount = null }
    if (selectedAccount && !accounts.some((account) => String(account).toLowerCase() === String(selectedAccount).toLowerCase())) selectedAccount = null
    let endpoint = null
    try {
      const web3 = this.blockchain.web3()
      endpoint = (web3 && web3.fullNode && web3.fullNode.host) || (web3 && web3.currentProvider && web3.currentProvider.host) || null
    } catch (e) { endpoint = null }
    const walletState = provider === 'injected'
      ? walletProviderAdapter.getInjectedWalletStatus(window)
      : (provider === 'vm' ? 'not_applicable' : (accounts.length ? 'connected' : 'unknown'))
    const environment = aiTransactionIntelligence.normalizeAIEnvironment({
      provider,
      networkStatus,
      walletState,
      accounts,
      selectedAccount,
      endpoint,
      vmProfile: this.blockchain.getCurrentVMProfile ? this.blockchain.getCurrentVMProfile() : null
    })
    if (!providerTransition.settled) {
      environment.providerTransition = {
        pending: true,
        selectedProvider: providerTransition.selectedProvider,
        activeProvider: provider
      }
    }
    return environment
  }

  // Read-only execution context snapshot. A missing genesis-derived network ID
  // stays Unknown; callers must not guess a chain from a node URL or old task.
  async aiGetEnvironment () {
    await requireUserPermission(this, 'aiGetEnvironment', 'read the active transaction environment')
    const environment = await this._aiEnvironmentSnapshot()
    return { ok: true, ...environment }
  }

  // Read-only protocol and node capability snapshot. The result is deliberately
  // bounded and excludes raw RPC responses so an AI caller can inspect upgrade
  // activation, node versions, resource-price availability and compiled
  // artifact dependencies without receiving peer lists or transaction data.
  async aiGetProtocolCapabilities () {
    await requireUserPermission(this, 'aiGetProtocolCapabilities', 'read protocol and node capabilities')
    const snapshot = await this._requestProtocolCapabilities(false)
    const { assessConditionalCapabilities } = await loadConditionalCapabilitiesModule()
    const conditional = this._conditionalCapabilities?.loading
      ? (this._conditionalCapabilities = assessConditionalCapabilities())
      : (this._conditionalCapabilities || (this._conditionalCapabilities = assessConditionalCapabilities()))
    return { ok: true, ...await createProtocolCapabilityDiagnostics({ snapshot, artifactScan: this._compiledProtocolScan }), conditional }
  }

  async aiGetConditionalCapabilities () {
    await requireUserPermission(this, 'aiGetConditionalCapabilities', 'read conditional TRON capability diagnostics')
    const { assessConditionalCapabilities } = await loadConditionalCapabilitiesModule()
    this._conditionalCapabilities = assessConditionalCapabilities()
    return { ok: true, ...this._conditionalCapabilities }
  }

  _aiPanelFeeLimit () {
    try {
      const el = this.settingsUI && this.settingsUI.el && this.settingsUI.el.querySelector('#gasLimit')
      return el && el.value !== '' ? String(el.value) : null
    } catch (e) { return null }
  }

  _aiInteger (value, label, optional = false) {
    if ((value === undefined || value === null || value === '') && optional) return null
    if (!/^\d+$/.test(String(value == null ? '' : value))) throw new Error(`${label} must be a non-negative integer.`)
    return BigInt(String(value))
  }

  async _aiBalance (address) {
    if (!address) return null
    return new Promise((resolve) => {
      try { this.blockchain.getBalanceInEther(address, (error, value) => resolve(error ? null : value)) } catch (e) { resolve(null) }
    })
  }

  // Account resources are optional on custom providers.  Read them when the
  // endpoint is available, but keep every missing field as unknown so a
  // preflight can explain the degradation instead of inventing zero values.
  async _aiResourceSnapshot (input) {
    const estimates = await loadAIEnergyEstimates().catch(() => null)
    return estimates ? estimates._aiResourceSnapshot.call(this, input) : null
  }

  async _aiEstimateWriteEnergy (input) {
    const estimates = await loadAIEnergyEstimates().catch(() => null)
    return estimates ? estimates._aiEstimateWriteEnergy.call(this, input) : { status: 'unavailable', reason: 'Energy estimation could not be loaded.' }
  }

  async _aiEstimateDeploymentEnergy (input) {
    const estimates = await loadAIEnergyEstimates().catch(() => null)
    return estimates ? estimates._aiEstimateDeploymentEnergy.call(this, input) : { status: 'unavailable', reason: 'Energy estimation could not be loaded.' }
  }

  _aiArtifactFingerprint (abi, bytecode = '') {
    const encoded = JSON.stringify({ abi: abi || [], bytecode: bytecode || '' })
    return Web3.utils.sha3(encoded) || null
  }

  // Read-only transaction preflight. It validates the exact environment,
  // account, value and ABI before any wallet prompt or broadcast can happen.
  async aiPreflightTransaction ({ operation, contractName, sourceFile, address, method, args = [], abi: explicitAbi, from, value, tokenId, tokenValue, feeLimit, skipResourceEstimate = false } = {}) {
    await requireUserPermission(this, 'aiPreflightTransaction', 'inspect a proposed transaction')
    const kind = String(operation || '').toLowerCase()
    if (!['deploy', 'write'].includes(kind)) throw new Error('operation must be "deploy" or "write".')
    const environment = await this._aiEnvironmentSnapshot()
    const aiTransactionIntelligence = await loadAITransactionIntelligence()
    const issues = []
    const blocker = (code, message) => issues.push({ severity: 'blocker', code, message })
    const warning = (code, message) => issues.push({ severity: 'warning', code, message })
    if (!environment.network.known) blocker('NETWORK_UNKNOWN', 'The current network is unknown; select and verify a TRON network before sending.')
    if (environment.network.stale) blocker('NETWORK_STALE', 'The network identity is from a stale cached probe; wait for a fresh network check before sending.')
    if (environment.provider === 'injected' && environment.walletState !== 'connected') blocker('WALLET_NOT_CONNECTED', `Injected wallet state is ${environment.walletState}.`)

    let sender = from || environment.selectedAccount || null
    if (sender) {
      try { sender = await this._aiResolveFrom(sender) } catch (error) { blocker('ACCOUNT_UNAVAILABLE', error.message); sender = null }
    } else {
      blocker('ACCOUNT_UNAVAILABLE', 'No sender account is available in the current environment.')
    }

    let valueSun = BigInt(0)
    let feeLimitSun = null
    let normalizedTokenId = null
    let normalizedTokenValue = null
    try {
      valueSun = this._aiInteger(value == null || value === '' ? '0' : value, 'value')
      feeLimitSun = this._aiInteger(feeLimit == null || feeLimit === '' ? this._aiPanelFeeLimit() : feeLimit, 'fee_limit', true)
      normalizedTokenId = this._aiInteger(tokenId, 'token_id', true)
      normalizedTokenValue = this._aiInteger(tokenValue, 'token_value', true)
      if ((normalizedTokenId == null) !== (normalizedTokenValue == null)) blocker('TOKEN_PAIR_INVALID', 'token_id and token_value must be provided together.')
    } catch (error) { blocker('AMOUNT_INVALID', error.message) }
    if (environment.provider === 'injected' && valueSun > TRONWEB_SAFE_CALL_VALUE_MAX) {
      blocker('INJECTED_VALUE_PRECISION_UNSUPPORTED', 'Injected TronWeb cannot serialize transaction values above the JavaScript safe-integer range without changing the amount.')
    }
    const runtimeValidation = execution.runtimeFacade.createRuntimeFacade({
      kind: 'tvm',
      environment: environment.provider,
      account: sender
    }).validateTransaction({
      tokenId: normalizedTokenId == null ? undefined : normalizedTokenId.toString(),
      tokenValue: normalizedTokenValue == null ? undefined : normalizedTokenValue.toString(),
      feeLimit: feeLimitSun == null ? undefined : feeLimitSun.toString(),
      callValue: valueSun.toString(),
      from: sender,
      to: address
    })
    runtimeValidation.errors.forEach((message) => blocker('RUNTIME_VALIDATION_FAILED', message))
    runtimeValidation.warnings.forEach((message) => warning('RUNTIME_VALIDATION_WARNING', message))
    if (feeLimitSun == null) warning('FEE_LIMIT_UNAVAILABLE', 'No fee limit is available; review it in Deploy & Run before sending.')

    const balanceTrx = await this._aiBalance(sender)
    const balanceSun = aiTransactionIntelligence.trxBalanceToSun(balanceTrx)
    if (sender && balanceSun == null) warning('BALANCE_UNAVAILABLE', 'The sender balance could not be read.')
    if (balanceSun != null && valueSun > BigInt(balanceSun)) blocker('INSUFFICIENT_VALUE_BALANCE', 'The sender balance is lower than the transaction value.')

    let target = { contractName: contractName || null, address: address || null, method: method || null, args }
    let resourceEstimate = { status: 'unavailable', reason: 'No estimator was run.' }
    try {
      if (kind === 'deploy') {
        if (!contractName) throw new Error('contract_name is required for a deployment preflight.')
        const deploymentMetadata = validateTronDeploymentMetadata(contractName)
        if (!deploymentMetadata.valid) throw new Error(deploymentMetadata.errors.join(' '))
        const selected = this._aiSelectedContract(contractName, sourceFile)
        if (!selected.bytecodeObject || selected.bytecodeObject.length === 0) throw new Error(`"${contractName}" has no deployable bytecode.`)
        const constructorABI = (selected.abi || []).find((entry) => entry.type === 'constructor') || { inputs: [], stateMutability: 'nonpayable' }
        if ((constructorABI.inputs || []).length !== args.length) throw new Error(`Constructor expects ${(constructorABI.inputs || []).length} argument(s), received ${args.length}.`)
        execution.txHelper.encodeParams(constructorABI, args.slice())
        if (valueSun > BigInt(0) && constructorABI.stateMutability !== 'payable') throw new Error(`The ${contractName} constructor is not payable.`)
        let metadata = null
        try { metadata = await this.call('compilerMetadata', 'deployMetadataOf', selected.name, selected.contract.file) } catch (_) {}
        // Bind explicit library targets to the approval, not a mutable third
        // metadata read after the user has approved the deployment.
        const libraryDeployment = metadata?.autoDeployLib === false
          ? { autoDeployLib: false, linkReferences: metadata.linkReferences || {} }
          : null
        target = { ...target, sourceFile: selected.contract?.file || null, artifactFingerprint: this._aiArtifactFingerprint(selected.abi, selected.bytecodeObject), libraryDeployment }
        resourceEstimate = skipResourceEstimate
          ? { status: 'unavailable', reason: 'Energy estimation was skipped during the final approval-context recheck.' }
          : await this._aiEstimateDeploymentEnergy({ environment, selectedContract: selected, args, from: sender, valueSun, tokenId: normalizedTokenId, tokenValue: normalizedTokenValue })
      } else {
        if (!address || !contractName || !method) throw new Error('address, contract_name and method are required for a write preflight.')
        const resolved = this._aiResolveCallTarget({ address, contractName, abi: explicitAbi })
        const funABI = this._aiResolveMethod(resolved.abi, method)
        if (!funABI) throw new Error(`No function "${method}" on ${contractName}.`)
        const readOnly = funABI.stateMutability === 'view' || funABI.stateMutability === 'pure' || funABI.constant === true
        if (readOnly) throw new Error(`"${method}" is read-only; use read_contract instead.`)
        if ((funABI.inputs || []).length !== args.length) throw new Error(`${method} expects ${(funABI.inputs || []).length} argument(s), received ${args.length}.`)
        execution.txHelper.encodeParams(funABI, args.slice())
        if (valueSun > BigInt(0) && funABI.stateMutability !== 'payable') throw new Error(`"${method}" is not payable.`)
        target = { ...target, artifactFingerprint: this._aiArtifactFingerprint(resolved.abi) }
        resourceEstimate = skipResourceEstimate
          ? { status: 'unavailable', reason: 'Energy estimation was skipped during the final approval-context recheck.' }
          : await this._aiEstimateWriteEnergy({ environment, address, funABI, args, from: sender, valueSun, tokenId: normalizedTokenId, tokenValue: normalizedTokenValue, feeLimitSun })
      }
    } catch (error) {
      blocker('TRANSACTION_INVALID', error.message || String(error))
    }
    if (resourceEstimate.status === 'unavailable') warning('ENERGY_ESTIMATE_UNAVAILABLE', resourceEstimate.reason)
    const affordabilityIssue = aiTransactionIntelligence.getAIAffordabilityIssue({ balanceSun, valueSun, resourceEstimate, networkId: environment.network.id })
    if (affordabilityIssue) issues.push(affordabilityIssue)

    const report = {
      ok: true,
      ready: !issues.some((issue) => issue.severity === 'blocker'),
      operation: kind,
      environment,
      target,
      from: sender,
      valueSun: valueSun.toString(),
      balanceTrx,
      feeLimitSun: feeLimitSun == null ? null : feeLimitSun.toString(),
      resourceEstimate,
      issues
    }
    report.approvalSnapshot = aiTransactionIntelligence.createAIApprovalSnapshot({
      environment,
      operation: kind,
      target,
      from: sender,
      valueSun,
      tokenId: normalizedTokenId,
      tokenValue: normalizedTokenValue,
      feeLimitSun,
      resourceEstimate,
      reviewContext: this.fileManager?._getReviewModeState?.() || null
    })
    report.summary = aiTransactionIntelligence.formatAIPreflightSummary(report)
    return report
  }

  async _aiAssertApprovalSnapshot (approved, intent, approvalDeadline) {
    if (!approved) throw new Error('The transaction has no approval snapshot. Run preflight and approve it again.')
    if (!Number.isFinite(approvalDeadline) || approvalDeadline < Date.now() || approvalDeadline > Date.now() + 2 * 60 * 1000) {
      throw new Error('The transaction approval is missing, expired, or has an invalid lifetime. Approve a fresh preflight.')
    }
    const current = await this.aiPreflightTransaction({ ...intent, skipResourceEstimate: true })
    const aiTransactionIntelligence = await loadAITransactionIntelligence()
    if (Date.now() > approvalDeadline) throw new Error('The transaction approval expired during the final context check. Approve a fresh preflight.')
    if (!current.ready) throw new Error(`Transaction context is no longer safe: ${current.summary}`)
    const estimate = approved.resourceEstimate
    if (estimate && Number.isSafeInteger(estimate.expiresAt) && Date.now() > estimate.expiresAt) throw new Error('The resource estimate expired before signing. Run preflight again to refresh account resources and prices.')
    if (estimate?.contextFingerprint) {
      const currentFingerprint = JSON.stringify(aiTransactionIntelligence.createAITransactionEnvironmentFingerprint(current.environment))
      if (estimate.contextFingerprint !== currentFingerprint) throw new Error('The provider or network changed after resource estimation. Run preflight again before signing.')
    }
    const approvedComparable = { ...approved, resourceEstimate: null }
    const currentComparable = { ...current.approvalSnapshot, resourceEstimate: null }
    const comparison = aiTransactionIntelligence.compareAIApprovalSnapshots(approvedComparable, currentComparable)
    if (!comparison.ok) throw new Error(`${comparison.reason} Run preflight and approve the updated transaction again.`)
    // The final context check intentionally skips a second estimateenergy RPC.
    // Keep the exact estimate that the user approved so the transaction journal
    // can reconcile it with the eventual receipt instead of replacing it with
    // the check's expected `unavailable` placeholder.
    const reconciled = estimate && current.resourceEstimate?.status === 'unavailable'
      ? { ...current, resourceEstimate: estimate }
      : current
    const affordabilityIssue = aiTransactionIntelligence.getAIAffordabilityIssue({
      balanceSun: aiTransactionIntelligence.trxBalanceToSun(reconciled.balanceTrx),
      valueSun: reconciled.valueSun,
      resourceEstimate: reconciled.resourceEstimate,
      networkId: reconciled.environment?.network?.id
    })
    if (affordabilityIssue?.severity === 'blocker') throw new Error(affordabilityIssue.message)
    // The recheck intentionally skips the estimator; replace its placeholder
    // warnings with the assessment of the approved estimate and fresh balance.
    reconciled.issues = (reconciled.issues || []).filter(issue => !['ENERGY_ESTIMATE_UNAVAILABLE', 'AFFORDABILITY_UNKNOWN', 'INSUFFICIENT_TOTAL_BALANCE'].includes(issue.code))
    if (reconciled.resourceEstimate?.status === 'unavailable') reconciled.issues.push({ severity: 'warning', code: 'ENERGY_ESTIMATE_UNAVAILABLE', message: reconciled.resourceEstimate.reason })
    if (affordabilityIssue) reconciled.issues.push(affordabilityIssue)
    reconciled.summary = aiTransactionIntelligence.formatAIPreflightSummary(reconciled)
    return reconciled
  }

  _aiWeb3Lookup (method, hash, boundWeb3 = null) {
    return new Promise((resolve, reject) => {
      let settled = false
      const done = (error, value) => {
        if (settled) return
        settled = true
        error ? reject(error) : resolve(value)
      }
      try {
        const web3 = boundWeb3 || this.blockchain.web3()
        const fn = web3 && web3.eth && web3.eth[method]
        if (typeof fn !== 'function') return done(new Error(`Provider does not expose eth.${method}.`))
        // VM RPC wrappers can shadow Function.prototype.call with their own
        // metadata. Invoke the callable itself without reading that property.
        const returned = Reflect.apply(fn, web3.eth, [hash, done])
        if (returned && typeof returned.then === 'function') returned.then((value) => done(null, value)).catch(done)
      } catch (error) { done(error) }
    })
  }

  _aiTransactionRpcContext () {
    const provider = this.blockchain.web3()
    if (!provider) throw new Error('No active RPC provider is available.')
    const node = provider.fullNode || provider.currentProvider || provider.solidityNode || null
    const endpoint = String((node && node.host) || '')
    let epoch = null
    if (typeof this.blockchain.getProviderContextEpoch === 'function') {
      const value = this.blockchain.getProviderContextEpoch()
      if (Number.isSafeInteger(value) && value >= 0) epoch = value
    }
    return { provider, node, endpoint, epoch }
  }

  _aiCompareTransactionRpcContexts (expected, current) {
    if (!expected || !current || expected.provider !== current.provider || expected.node !== current.node) {
      return { ok: false, reason: 'The active RPC provider changed during transaction status lookup.' }
    }
    if (expected.endpoint !== current.endpoint) {
      return { ok: false, reason: 'The active RPC endpoint changed during transaction status lookup.' }
    }
    if (expected.epoch != null && current.epoch !== expected.epoch) {
      return { ok: false, reason: 'The RPC provider context changed during transaction status lookup.' }
    }
    return { ok: true, reason: null }
  }

  // Read-only resolution for TX_UNKNOWN. It never retries or resubmits a write;
  // pending/unknown explicitly instructs the caller to query the same hash.
  async aiGetTransactionStatus ({ txHash, transactionExpiration } = {}) {
    await requireUserPermission(this, 'aiGetTransactionStatus', 'read a transaction status')
    const hash = String(txHash || '').trim().replace(/^0x/, '')
    if (!/^[0-9a-fA-F]{64}$/.test(hash)) throw new Error('Provide a 64-character TRON transaction hash.')
    const environment = await this._aiEnvironmentSnapshot()
    const aiTransactionIntelligence = await loadAITransactionIntelligence()
    const initialFingerprint = aiTransactionIntelligence.createAITransactionEnvironmentFingerprint(environment)
    const stateChangedResult = (currentEnvironment, reason) => ({
      environment: currentEnvironment || environment,
      ...aiTransactionIntelligence.normalizeAITransactionStatus({ txHash: hash, networkId: null, error: new Error(reason) }),
      code: 'STATE_CHANGED',
      userAction: 'The provider or network changed during this lookup. Select the original network and query the same transaction hash again. Do not resubmit the transaction.'
    })
    if (!initialFingerprint.valid) {
      return { ...stateChangedResult(environment, 'The active provider or network could not be verified before transaction status lookup.'), lookupAttempts: 0 }
    }
    let initialRpcContext
    try {
      initialRpcContext = this._aiTransactionRpcContext()
    } catch (error) {
      return { ...stateChangedResult(environment, 'The active RPC provider could not be bound before transaction status lookup.'), lookupAttempts: 0 }
    }
    const lookup = async () => {
      let currentEnvironment
      try {
        currentEnvironment = await this._aiEnvironmentSnapshot()
      } catch (error) {
        return stateChangedResult(environment, 'The active provider or network could not be rechecked before transaction status lookup.')
      }
      let fingerprintComparison = aiTransactionIntelligence.compareAITransactionEnvironmentFingerprints(
        initialFingerprint,
        aiTransactionIntelligence.createAITransactionEnvironmentFingerprint(currentEnvironment)
      )
      if (!fingerprintComparison.ok) return stateChangedResult(currentEnvironment, fingerprintComparison.reason)
      let rpcContextComparison
      try {
        rpcContextComparison = this._aiCompareTransactionRpcContexts(initialRpcContext, this._aiTransactionRpcContext())
      } catch (error) {
        return stateChangedResult(currentEnvironment, 'The active RPC provider could not be rechecked before transaction status lookup.')
      }
      if (!rpcContextComparison.ok) return stateChangedResult(currentEnvironment, rpcContextComparison.reason)

      let transaction = null
      let receipt = null
      let lookupError = null
      try {
        // Use the provider object bound at lookup start rather than re-reading
        // whichever live wallet object happens to be active for this attempt.
        const web3 = initialRpcContext.provider
        if (environment.provider !== 'vm' && web3 && web3.trx) {
          const guarded = (operation) => walletProviderAdapter.withWalletTimeout(
            operation,
            walletProviderAdapter.WALLET_NODE_TIMEOUT_MS,
            walletProviderAdapter.WALLET_ERROR_CODES.WALLET_REQUEST_TIMEOUT
          )
          // TronWeb's getTransactionInfo() intentionally reads the Solidity
          // node (walletsolidity/gettransactioninfobyid). That endpoint can
          // lag behind a transaction that is already included on the full
          // node, which leaves the UI stuck at PENDING. Resolve the receipt
          // from the full node instead; getUnconfirmedTransactionInfo is
          // TronWeb's public wrapper for wallet/gettransactioninfobyid and
          // also returns the receipt after inclusion.
          const getFullNodeTransactionInfo = () => {
            if (typeof web3.trx.getUnconfirmedTransactionInfo === 'function') {
              return web3.trx.getUnconfirmedTransactionInfo(hash)
            }
            if (web3.fullNode && typeof web3.fullNode.request === 'function') {
              return web3.fullNode.request('wallet/gettransactioninfobyid', { value: hash }, 'post')
            }
            throw new Error('Provider does not expose a full-node transaction-info method.')
          }
          const results = await Promise.allSettled([
            guarded(web3.trx.getTransaction(hash)),
            guarded(getFullNodeTransactionInfo())
          ])
          if (results[0].status === 'fulfilled') transaction = results[0].value
          if (results[1].status === 'fulfilled') receipt = results[1].value
          // TronWeb rejects an empty successful gettransactionbyid response
          // instead of resolving {}. Only that exact adapter diagnostic proves
          // absence; transport errors (including the receipt read) stay unknown.
          const rejected = results.find((result, index) => result.status === 'rejected' &&
            !(index === 0 && result.reason?.message === 'Transaction not found'))
          if (rejected && (!receipt || !Object.keys(receipt).length)) lookupError = rejected.reason
        } else {
          const results = await Promise.allSettled([
            this._aiWeb3Lookup('getTransaction', '0x' + hash, web3),
            this._aiWeb3Lookup('getTransactionReceipt', '0x' + hash, web3)
          ])
          if (results[0].status === 'fulfilled') transaction = results[0].value
          if (results[1].status === 'fulfilled') receipt = results[1].value
          const rejected = results.find((result) => result.status === 'rejected')
          if (rejected && (!receipt || !Object.keys(receipt).length)) lookupError = rejected.reason
        }
      } catch (error) { lookupError = error }

      // The wallet can switch while either full-node request is in flight.
      // Recheck after both reads and discard their data on drift, so a response
      // from the new network can never inherit the old explorer/metadata.
      try {
        currentEnvironment = await this._aiEnvironmentSnapshot()
      } catch (error) {
        return stateChangedResult(environment, 'The active provider or network could not be rechecked after transaction status lookup.')
      }
      fingerprintComparison = aiTransactionIntelligence.compareAITransactionEnvironmentFingerprints(
        initialFingerprint,
        aiTransactionIntelligence.createAITransactionEnvironmentFingerprint(currentEnvironment)
      )
      if (!fingerprintComparison.ok) return stateChangedResult(currentEnvironment, fingerprintComparison.reason)
      try {
        rpcContextComparison = this._aiCompareTransactionRpcContexts(initialRpcContext, this._aiTransactionRpcContext())
      } catch (error) {
        return stateChangedResult(currentEnvironment, 'The active RPC provider could not be rechecked after transaction status lookup.')
      }
      if (!rpcContextComparison.ok) return stateChangedResult(currentEnvironment, rpcContextComparison.reason)

      return {
        environment,
        ...aiTransactionIntelligence.normalizeAITransactionStatus({ txHash: hash, networkId: initialFingerprint.networkId, transaction, receipt, error: lookupError, transactionExpiration })
      }
    }
    const final = await aiTransactionIntelligence.waitForAITransactionFinality({ lookup })
    // Persist the read-only lookup against the same provider/network/hash. A
    // refresh can therefore resume a pending broadcast without ever creating
    // a second transaction or mixing a new wallet context into the record.
    try {
      if (initialFingerprint.valid && final?.status && !['not_found', 'expired'].includes(final.status)) {
        const statusResult = final.status === 'reverted' ? 'FAILED' : (final.status === 'success' ? 'SUCCESS' : undefined)
        const usage = final.resourceUsage || {}
        const receipt = {
          txID: hash,
          ...(statusResult ? { result: statusResult } : {}),
          ...(final.blockNumber != null ? { blockNumber: final.blockNumber } : {}),
          ...(final.feeSun != null ? { fee: final.feeSun } : {}),
          ...(final.receiptEvidence?.logs ? { logs: final.receiptEvidence.logs } : {}),
          ...(final.receiptEvidence?.contractAddress ? { contractAddress: final.receiptEvidence.contractAddress } : {}),
          receipt: {
            ...(usage.energyUsageTotal != null ? { energy_usage_total: usage.energyUsageTotal } : {}),
            ...(usage.netUsage != null ? { net_usage: usage.netUsage } : {}),
            ...(usage.energyFeeSun != null ? { energy_fee: usage.energyFeeSun } : {}),
            ...(usage.netFeeSun != null ? { net_fee: usage.netFeeSun } : {}),
            ...(usage.feeSun != null ? { fee: usage.feeSun } : {})
          }
        }
        const lifecycleStatus = final.status === 'success'
          ? (final.solidified ? 'solidified' : 'success')
          : final.status === 'reverted' ? 'failed' : final.blockNumber != null ? 'packed' : 'pending'
        const entry = createTronTransactionHistoryEntry({ hash }, receipt, { ...this._transactionHistoryContext(), lifecycleStatus, evidence: { source: 'node', blockNumber: final.blockNumber, rpcEndpoint: initialRpcContext.endpoint } })
        if (entry && Array.isArray(final.receiptEvidence?.logs)) {
          entry.eventLogCount = final.receiptEvidence.eventLogCount
          entry.eventsTruncated = final.receiptEvidence.eventsTruncated
        }
        if (entry) upsertTronTransactionHistory(entry, { statusOnly: true, receiptEvidence: final.receiptEvidence })
      }
    } catch (error) { console.debug('[udapp] transaction status history update failed:', error) }
    try { this._recoverConfirmedDeployment?.(hash, final) } catch (error) {
      // A failed UI reconstruction must not discard confirmed chain evidence.
      console.debug('[udapp] confirmed deployment instance recovery failed:', error)
    }
    return final
  }

  _recoverConfirmedDeployment (hash, result) {
    const key = String(hash).replace(/^0x/i, '').toLowerCase()
    const pending = this._pendingDeploymentRecovery?.get(key)
    if (!pending || result?.status !== 'success' || String(result.txHash).replace(/^0x/i, '').toLowerCase() !== key ||
      !this._isDeploymentContextCurrent(pending.context) || pending.endpoint !== this._protocolCapabilityEnvironment().endpoint) return
    let address
    try { address = normalizeTronContractAddress(result.receiptEvidence?.contractAddress) } catch (_) { return }
    if (!address || !this.contractDropdownUI) return
    // Reconstruct only the interaction UI from the original approved ABI.
    // Never rerun the deployment callback, signer, recorder or transaction.
    this._pendingDeploymentRecovery.delete(key)
    this.contractDropdownUI.event.trigger('clearInstance')
    this.contractDropdownUI.event.trigger('newContractABIAdded', [pending.abi, util.addressToHex(address), pending.name])
    this._onContractDeploymentCompleted?.(null, null, null, null, false, { transactionHash: key, receipt: { contractAddress: address } }, pending.timestamp, pending.payload)
  }

  _aiSelectedContract (contractName, sourceFile) {
    const dl = this._aiDropdownLogic()
    if (!this.compilersArtefacts || !this.compilersArtefacts.__last) {
      throw new Error('Nothing compiled yet — compile a contract first.')
    }
    if (sourceFile != null && (typeof sourceFile !== 'string' || !sourceFile)) throw new Error('source_file must be an exact, non-empty compiler source key.')
    const selected = dl.getSelectedContract(contractName, '__last', sourceFile)
    if (!selected) {
      const matches = dl.getCompiledContracts(this.compilersArtefacts.__last).filter(contract => contract.name === contractName)
      if (sourceFile == null && matches.length > 1) throw new Error(`Several compiled files define "${contractName}": ${matches.map(contract => contract.file).join(', ')}. Pass source_file.`)
      throw new Error(`No compiled contract named "${contractName}"${sourceFile != null ? ` in "${sourceFile}"` : ''}. Compile it, then check the exact contract name and source_file.`)
    }
    return selected
  }

  // Export the recorded deploy/interaction flow as a TronBox project. The
  // recorder UI is a sub-component of this tab (not an engine-registered plugin),
  // so the AI tool routes through udapp (which IS registered) and delegates.
  async aiExportTronbox (opts = {}) {
    await requireUserPermission(this, 'aiExportTronbox', 'export the recorded transactions')
    if (!this.recorderInterface || !this.recorderInterface.aiExportTronbox) return { ok: false, message: 'The recorder is not available.' }
    return this.recorderInterface.aiExportTronbox(opts)
  }

  // Save the current recording to a workspace scenario.json (delegates to the
  // recorder sub-component; see aiExportTronbox for why this routes through udapp).
  async aiSaveScenario (opts = {}) {
    await requireUserPermission(this, 'aiSaveScenario', 'save the recorded transactions')
    if (!this.recorderInterface || !this.recorderInterface.aiSaveScenario) return { ok: false, message: 'The recorder is not available.' }
    return this.recorderInterface.aiSaveScenario(opts)
  }

  // Replay a scenario.json — re-execute its recorded transactions.
  async aiRunScenario (opts = {}) {
    await requireUserPermission(this, 'aiRunScenario', 'replay recorded transactions')
    this._assertReviewModeAllowsChainWrite()
    const externalPluginTransaction = await this._assertExternalTransactionNetworkAllowed()
    if (!this.recorderInterface || !this.recorderInterface.aiRunScenario) return { ok: false, message: 'The recorder is not available.' }
    // Copy only string-keyed connector data. The internal Symbol marker cannot
    // be supplied or cleared through the external payload.
    const replayOptions = { ...opts }
    if (externalPluginTransaction) markExternalPluginTransaction(replayOptions)
    return this.recorderInterface.aiRunScenario(replayOptions)
  }

  // Live recording journal info (tx count) — read-only; lets the chat warn
  // before a replay clears the journal and put real counts in write confirms.
  async aiRecordingInfo () {
    await requireUserPermission(this, 'aiRecordingInfo', 'read transaction recording information')
    if (!this.recorderInterface || !this.recorderInterface.aiRecordingInfo) return { ok: false, message: 'The recorder is not available.' }
    return this.recorderInterface.aiRecordingInfo()
  }

  _vmSnapshotMetadata (snapshot, source = 'vm') {
    if (!snapshot) return null
    return {
      id: snapshot.id,
      label: snapshot.label,
      createdAt: snapshot.createdAt,
      execution: snapshot.execution,
      stateRoot: snapshot.stateRoot,
      contentHash: snapshot.contentHash,
      accountCount: Array.isArray(snapshot.accounts) ? snapshot.accounts.length : snapshot.coverage?.observedAddresses,
      storageSlotCount: snapshot.coverage?.observedStorageSlots,
      source
    }
  }

  async aiSaveVMSnapshot ({ label } = {}) {
    await requireUserPermission(this, 'aiSaveVMSnapshot', 'save the JavaScript VM state')
    this._assertReviewModeAllowsChainWrite('VM snapshot changes')
    let snapshot
    try {
      snapshot = await this.blockchain.createVMSnapshot(String(label || 'VM snapshot').trim() || 'VM snapshot')
    } catch (error) {
      if (error?.code === 'VM_SNAPSHOT_INCOMPLETE_STORAGE') throw uiError('VM snapshot storage could not be captured completely. Nothing was saved; try saving again.')
      if (error?.code === 'VM_SNAPSHOT_CAPTURE_UNAVAILABLE') throw uiError('VM snapshot tools could not be loaded. Check your connection and try saving again.')
      throw error
    }
    const { persisted, evicted } = persistVMSnapshot(snapshot)
    return {
      ok: true,
      snapshot: this._vmSnapshotMetadata(snapshot, persisted ? 'vm+localStorage' : 'vm'),
      persisted,
      message: persisted ? (evicted.length ? 'VM snapshot saved locally. The oldest saved copy was replaced; download snapshots to keep them.' : 'VM snapshot saved locally. It contains no private keys.') : 'VM snapshot saved for this session, but browser storage was unavailable or full.'
    }
  }

  async aiListVMSnapshots () {
    await requireUserPermission(this, 'aiListVMSnapshots', 'read saved JavaScript VM snapshots')
    const inMemory = await this.blockchain.listVMSnapshots()
    let persisted = []
    let message
    try { persisted = listPersistedVMSnapshots() } catch (error) { message = error.message }
    const seen = new Set()
    const snapshots = []
    for (const snapshot of [...inMemory, ...persisted]) {
      if (!snapshot || seen.has(snapshot.id)) continue
      seen.add(snapshot.id)
      const inVM = inMemory.some((item) => item.id === snapshot.id)
      const inStorage = persisted.some((item) => item.id === snapshot.id)
      snapshots.push(this._vmSnapshotMetadata(snapshot, inVM ? (inStorage ? 'vm+localStorage' : 'vm') : 'localStorage'))
    }
    return { ok: !message, snapshots, ...(message ? { message } : {}) }
  }

  async aiRestoreVMSnapshot ({ id, snapshot } = {}) {
    await requireUserPermission(this, 'aiRestoreVMSnapshot', 'restore a JavaScript VM snapshot')
    this._assertReviewModeAllowsChainWrite('VM snapshot changes')
    let source = snapshot || null
    if (!source && id) {
      const inMemory = await this.blockchain.getVMSnapshot(id)
      source = inMemory
    }
    if (!source && id) source = getPersistedVMSnapshot(id)
    if (!source && !id) {
      const persisted = listPersistedVMSnapshots()
      source = persisted[0] || null
    }
    if (!source) return { ok: false, message: id ? 'The requested VM snapshot is no longer available. Refresh the list and try again.' : 'No VM snapshot is available.' }
    this._assertReviewModeAllowsChainWrite('VM snapshot changes')
    const restored = await this.blockchain.restoreVMSnapshot(source)
    this.event.trigger('clearInstance', [])
    this._clearPublishedDeployment('vm-snapshot-restored')
    this._renderTransactionHistory?.()
    return { ok: true, id: restored.id, mode: restored.mode, snapshot: this._vmSnapshotMetadata(restored.snapshot, 'restored') }
  }

  async aiDeleteVMSnapshot ({ id } = {}) {
    await requireUserPermission(this, 'aiDeleteVMSnapshot', 'delete a saved JavaScript VM snapshot')
    this._assertReviewModeAllowsChainWrite('VM snapshot changes')
    if (!id) throw new Error('Provide a snapshot id.')
    const localDeleted = deletePersistedVMSnapshot(id)
    const memoryDeleted = this.blockchain.deleteVMSnapshot(id)
    return { ok: memoryDeleted || localDeleted, id, memoryDeleted, localDeleted }
  }

  async aiExportVMSnapshot ({ id } = {}) {
    await requireUserPermission(this, 'aiExportVMSnapshot', 'export a JavaScript VM snapshot')
    let snapshot = id ? await this.blockchain.getVMSnapshot(id) : null
    if (!snapshot && id) snapshot = getPersistedVMSnapshot(id)
    if (!snapshot && !id) {
      const persisted = listPersistedVMSnapshots()
      snapshot = persisted[0] || null
    }
    if (!snapshot) return { ok: false, message: id ? 'The requested VM snapshot is no longer available. Refresh the list and try again.' : 'No VM snapshot is available.' }
    return { ok: true, snapshot }
  }

  async aiImportVMSnapshot ({ snapshot } = {}) {
    await requireUserPermission(this, 'aiImportVMSnapshot', 'import and restore a JavaScript VM snapshot')
    this._assertReviewModeAllowsChainWrite('VM snapshot changes')
    if (!snapshot || typeof snapshot !== 'object') throw new Error('Provide a VM snapshot JSON object.')
    const restored = await this.blockchain.importVMSnapshot(snapshot)
    const { persisted, evicted } = persistVMSnapshot(restored.snapshot)
    this.event.trigger('clearInstance', [])
    this._clearPublishedDeployment('vm-snapshot-imported')
    this._renderTransactionHistory?.()
    return { ok: true, id: restored.id, mode: restored.mode, persisted, snapshot: this._vmSnapshotMetadata(restored.snapshot, persisted ? 'vm+localStorage' : 'vm'), message: persisted ? (evicted.length ? 'VM state restored. The oldest saved copy was replaced; download snapshots to keep them.' : 'VM state restored. Use At Address to reopen contracts.') : 'VM state restored for this session, but browser storage was unavailable or full. Download a snapshot to keep a copy.' }
  }

  _transactionHistoryContext () {
    const status = this.blockchain.getCurrentNetworkStatus?.()
    const network = status?.network || null
    this._historyPageId ||= `${Date.now()}-${Math.random().toString(36).slice(2)}`
    // Switching providers does not necessarily reset the local VM.
    const vm = this.blockchain.providers?.vm?.RemixSimulatorProvider
    if (vm !== this._historyVMProvider) {
      this._historyVMProvider = vm
      this._historyVMSession = (this._historyVMSession || 0) + 1
    }
    return {
      provider: this.blockchain.getProvider?.() || 'unknown',
      networkId: this.blockchain.getProvider?.() === 'vm' ? 'vm' : (network?.id || null),
      networkName: network?.name || null,
      // A restore forks the VM timeline without replacing the provider. Keep
      // earlier rows, but do not offer their traces as current-session data.
      sessionId: `${this._historyPageId}:${this._historyVMSession || 0}:${vm?.snapshotRevision || 0}`,
      workspace: this._activeWorkspaceName?.() || null
    }
  }

  async aiListTransactionHistory ({ status, lifecycleStatus, networkId, limit = 50, allNetworks = false } = {}) {
    await requireUserPermission(this, 'aiListTransactionHistory', 'read transaction history')
    const context = this._transactionHistoryContext()
    // Do not synthesize a scope without the sender address.  History entries
    // include `provider|network|from`; a provider/network-only scope would
    // silently filter every entry out after a wallet switch.  The provider and
    // network filters below keep records isolated while retaining all accounts.
    const scope = undefined
    const entries = listTronTransactionHistory({
      scope: allNetworks ? undefined : scope,
      provider: allNetworks ? undefined : context.provider,
      networkId: allNetworks ? networkId : (networkId || context.networkId),
      status,
      lifecycleStatus,
      limit
    })
    return { ok: true, context, scope, entries }
  }

  async aiExportTransactionHistory ({ status, lifecycleStatus, networkId, limit = 200, allNetworks = false, format = 'json' } = {}) {
    await requireUserPermission(this, 'aiExportTransactionHistory', 'export transaction history')
    const context = this._transactionHistoryContext()
    const scope = undefined
    const filters = {
      scope,
      provider: allNetworks ? undefined : context.provider,
      networkId: allNetworks ? networkId : (networkId || context.networkId),
      status,
      lifecycleStatus,
      limit
    }
    return { ok: true, format, context, content: exportTronTransactionHistory(filters, { format }) }
  }

  async aiClearTransactionHistory () {
    await requireUserPermission(this, 'aiClearTransactionHistory', 'clear transaction history')
    const cleared = clearTronTransactionHistory()
    this._renderTransactionHistory?.()
    return { ok: cleared, message: cleared ? 'Transaction history cleared.' : 'Transaction history storage is unavailable.' }
  }

  _dappProjectDirectory (dir = 'tronide-dapp') {
    const raw = String(dir || '').trim()
    const browserColon = this.fileManager?.mode === 'browser' && /^[a-z]:[^/\\]/i.test(raw) && !raw.includes('\\')
    if (!browserColon && /^\/*(?:(?:localhost|browser)\/*)*[a-z]:|^\/\/|\\/i.test(raw)) throw new Error('The DApp project directory must be a safe workspace-relative path.')
    const value = String(dir || '').trim().replace(/^\/+/, '').replace(/\/+$/, '')
    if (!value || value.length > 180 || value.split('/').some((segment) => !segment || segment === '.' || segment === '..')) throw new Error('The DApp project directory must be a safe workspace-relative path.')
    return value
  }

  async _readDappProjectFiles (dir) {
    if (!await this.fileManager.exists(dir)) return { files: {}, skipped: [] }
    const files = {}
    const skipped = []
    const maxFiles = 32
    const maxChars = 2 * 1024 * 1024
    const relevant = /(?:^|\/)(?:dapp-manifest\.json|index\.html|app\.js|styles\.css|preview\.html|README\.md)$/i
    const walk = async (current, depth = 0) => {
      if (Object.keys(files).length >= maxFiles || depth > 4) return
      let entries
      try { entries = await this.fileManager.readdir(current) || {} } catch (error) { skipped.push(`${current}: could not list`); return }
      for (const key of Object.keys(entries).sort()) {
        if (Object.keys(files).length >= maxFiles) break
        const path = (entries[key] && entries[key].path) || key
        if (entries[key] && entries[key].isDirectory) { await walk(path, depth + 1); continue }
        if (!relevant.test(path)) continue
        try {
          const content = String((await this.fileManager.readFile(path)) ?? '')
          if (Object.values(files).join('').length + content.length > maxChars) { skipped.push(`${path}: size limit reached`); break }
          const normalizedPath = String(path).replace(/^\/+/, '').replace(/\/+$/, '')
          const normalizedDir = String(dir).replace(/^\/+/, '').replace(/\/+$/, '')
          const relative = normalizedPath === normalizedDir
            ? ''
            : (normalizedPath.startsWith(normalizedDir + '/') ? normalizedPath.slice(normalizedDir.length + 1) : normalizedPath)
          if (relative && !relative.includes('/') && ['dapp-manifest.json', 'index.html', 'app.js', 'styles.css', 'preview.html', 'README.md'].includes(relative)) files[relative] = content
        } catch (error) { skipped.push(`${path}: could not read`) }
      }
    }
    await walk(dir)
    return { files, skipped }
  }

  async aiBuildDappProject ({ address, network, contractName, abi, txHash, source } = {}) {
    await requireUserPermission(this, 'aiBuildDappProject', 'prepare a TRON DApp project preview')
    const { buildDappProject, normalizeAddress: normalizeDappAddress, normalizeNetwork: normalizeDappNetwork } = await loadDappProjectWorkbenchModule()
    const normalizedAddress = normalizeDappAddress(address)
    const normalizedNetwork = normalizeDappNetwork(network)
    if (!normalizedAddress) throw new Error('Provide a valid TRON contract address.')
    if (!normalizedNetwork) throw new Error('Provide an explicit TRON network: mainnet, nile, or shasta.')
    const target = this._aiResolveCallTarget({ address: normalizedAddress, contractName: String(contractName || '').trim(), abi })
    const project = buildDappProject({
      address: normalizedAddress,
      network: normalizedNetwork,
      contractName: contractName || 'TRON Contract',
      abi: target.abi,
      txHash,
      source
    })
    let environment = null
    try { environment = await this._aiEnvironmentSnapshot() } catch (error) { environment = null }
    const activeNetwork = normalizeDappNetwork(environment?.network?.id)
    return {
      ok: true,
      project,
      networkMatch: !activeNetwork || activeNetwork === normalizedNetwork,
      activeNetwork,
      message: activeNetwork && activeNetwork !== normalizedNetwork
        ? `DApp is bound to ${normalizedNetwork}, while the active IDE network is ${activeNetwork}; generated write controls stay disabled until the wallet matches ${normalizedNetwork}.`
        : 'DApp project preview is ready. Writes require TronLink on the exact bound network.'
    }
  }

  async aiInspectDappProject ({ dir = 'tronide-dapp', all = false } = {}) {
    await requireUserPermission(this, 'aiInspectDappProject', 'inspect a DApp project')
    if (all) {
      const workspace = this._activeWorkspaceName()
      const { findDappProjectDirectories } = await import(/* webpackChunkName: "dapp-project-discovery" */ './dapp-project-discovery')
      const directories = await findDappProjectDirectories(this.fileManager)
      const projects = []
      for (const dir of directories) projects.push(await this.aiInspectDappProject({ dir }))
      if (workspace !== this._activeWorkspaceName()) throw new Error('The workspace changed while reading DApp projects.')
      return { ok: projects.length > 0 && projects.every(project => project.ok), projects }
    }
    const { assessDappProjectDelivery, dappProjectSummary, validateDappProject } = await loadDappProjectWorkbenchModule()
    const projectDir = this._dappProjectDirectory(dir)
    const { files, skipped } = await this._readDappProjectFiles(projectDir)
    const validation = validateDappProject(files)
    const summary = dappProjectSummary(files)
    const delivery = assessDappProjectDelivery(files, { activeNetwork: this._transactionHistoryContext().networkId })
    if (skipped.length) validation.warnings = [...validation.warnings, ...skipped]
    return { ok: validation.ok, dir: projectDir, summary, validation, delivery }
  }

  async aiExportDappProject ({ dir = 'tronide-dapp' } = {}) {
    await requireUserPermission(this, 'aiExportDappProject', 'export a DApp project')
    const { assessDappProjectDelivery, validateDappProject } = await loadDappProjectWorkbenchModule()
    const projectDir = this._dappProjectDirectory(dir)
    const { files, skipped } = await this._readDappProjectFiles(projectDir)
    const validation = validateDappProject(files)
    if (skipped.length) validation.warnings = [...validation.warnings, ...skipped]
    const delivery = assessDappProjectDelivery(files, { activeNetwork: this._transactionHistoryContext().networkId })
    return { ok: validation.ok, dir: projectDir, files, manifest: validation.manifest, validation, delivery, message: validation.ok ? 'DApp project is ready to download and serve.' : 'DApp project validation failed; fix the reported files before export.' }
  }

  async _captureDappProjectWriteBaseline (dir, files) {
    const { captureBaseline } = await import(/* webpackChunkName: "dapp-project-files" */ './dapp-project-files')
    return captureBaseline(this.fileManager, this._dappProjectDirectory(dir), files)
  }

  async aiWriteDappProject (input = {}) {
    const request = this.currentRequest
    await requireUserPermission(this, 'aiWriteDappProject', 'write the approved DApp project')
    const { aiWriteProject } = await import(/* webpackChunkName: "dapp-project-files" */ './dapp-project-files')
    return aiWriteProject(this, input, request)
  }

  async _writeDappProjectFiles (dir, files, options = {}) {
    const { writeFiles } = await import(/* webpackChunkName: "dapp-project-files" */ './dapp-project-files')
    return writeFiles(this.fileManager, this._dappProjectDirectory(dir), files, options)
  }

  // List the contracts available to deploy from the last compilation.
  async aiListContracts () {
    await requireUserPermission(this, 'aiListContracts', 'read compiled contract names')
    if (!this.compilersArtefacts || !this.compilersArtefacts.__last) return { ok: false, message: 'Nothing compiled yet — compile a contract first.' }
    const contracts = []
    const contractLabels = []
    try {
      this.compilersArtefacts.__last.visitContracts((c) => { contracts.push(c.name); contractLabels.push(`${c.name} (${c.file})`) })
    } catch (e) { return { ok: false, message: 'Could not read the last compilation.' } }
    return { ok: true, contracts, contractLabels, environment: this.blockchain.getProvider() }
  }

  // Deploy a compiled contract. `args` are the constructor arguments in order.
  // value (SUN) / tokenId+tokenValue fund a payable constructor. `from` picks
  // the sending account (defaults to the panel's selected account).
  async aiDeploy ({ contractName, sourceFile, args = [], value, tokenId, tokenValue, from, approvalSnapshot, approvalDeadline, taskId } = {}) {
    let executionStarted = false
    try {
      await requireUserPermission(this, 'aiDeploy', 'deploy a compiled contract')
      this._assertReviewModeAllowsChainWrite()
      const cancelState = this._createAITransactionCancelState(taskId)
      this._assertAITransactionActive(cancelState)
      const externalPluginTransaction = await this._assertExternalTransactionNetworkAllowed()
      this._assertAITransactionActive(cancelState)
      const approvedContext = await this._aiAssertApprovalSnapshot(approvalSnapshot, { operation: 'deploy', contractName, sourceFile, args, value, tokenId, tokenValue, from }, approvalDeadline)
      this._assertAITransactionActive(cancelState)
      const selectedContract = this._aiSelectedContract(contractName, sourceFile)
      if (!selectedContract.bytecodeObject || selectedContract.bytecodeObject.length === 0) {
        throw new Error(`"${contractName}" has no bytecode (it may be abstract or an interface) — it cannot be deployed.`)
      }
      const txMeta = this._aiTxMeta({ value, tokenId, tokenValue }) || {}
      const expiresAt = approvalSnapshot?.resourceEstimate?.expiresAt
      txMeta.compatibilityApprovalExpiresAt = Math.min(approvalDeadline, Number.isSafeInteger(expiresAt) ? expiresAt : approvalDeadline)
      if (cancelState) txMeta.cancelState = cancelState
      if (approvedContext?.resourceEstimate) txMeta.resourceEstimate = approvedContext.resourceEstimate
      if (approvedContext?.environment) {
        const aiTransactionIntelligence = await loadAITransactionIntelligence()
        txMeta.environmentFingerprint = aiTransactionIntelligence.createAITransactionEnvironmentFingerprint(approvedContext.environment)
      }
      if (externalPluginTransaction) markExternalPluginTransaction(txMeta)
      // _aiTxMeta always carries an explicit string zero so an omitted value
      // cannot inherit a stale panel amount. Treat only a non-zero value as a
      // transfer; string "0" is not truthy money.
      if (txMeta.value !== undefined && txMeta.value !== '0') {
        const ctor = (selectedContract.abi || []).find((f) => f.type === 'constructor')
        if (!ctor || ctor.stateMutability !== 'payable') {
          throw new Error(`The ${contractName} constructor is not payable — deploy without value.`)
        }
      }
      const fromAddr = await this._aiResolveFrom(approvedContext.from)
      if (fromAddr) txMeta.from = fromAddr
      const contractMetadata = approvedContext.target?.libraryDeployment || null
      const compilerContracts = this._aiDropdownLogic().getCompilerContracts()
      const encodedArgs = this._aiEncodeArgs(args)
      const deploymentContext = this._deploymentExecutionContext()

      return await new Promise((resolve, reject) => {
        let settled = false
        let timer = null
        const done = (fn) => {
          if (settled) return
          settled = true
          if (timer) clearTimeout(timer)
          fn()
        }
        const statusCb = (msg, context) => { try { this.logCallback(msg, context) } catch (e) {} }
        const continueCb = (error, continueTxExecution, cancelCb) => {
          if (error) {
            // Let the runner settle its pre-entry refusal with phase evidence.
            // Rejecting here would race that callback and invent TX_UNKNOWN.
            if (typeof cancelCb === 'function') return cancelCb(error)
            return done(() => reject(new Error(typeof error === 'string' ? error : (error.message || 'gas estimation failed'))))
          }
          continueTxExecution()
        }
        // Personal-mode passphrase prompts can't be answered programmatically.
        const promptCb = (okCb, cancelCb) => cancelCb()
        // Gas confirmation: auto-continue. This is NOT the security gate — the AI
        // panel already confirmed with the user, and on Injected the wallet
        // prompts for the real signature next.
        const confirmationCb = (network, tx, gasEstimation, continueTxExecution) => continueTxExecution()
        const finalCb = (error, contractObject, address, txResult) => {
          if (error && transactionStatus.isWalletRejectedBeforeBroadcast(txResult)) {
            return done(() => resolve({ ok: false, code: 'USER_REJECTED', phase: 'before_submission', nothingSent: true, message: 'Transaction cancelled: declined in wallet. Nothing was broadcast.' }))
          }
          // Only local pre-runner evidence, never an error-message match, can
          // turn a started orchestration back into a proven pre-sign refusal.
          if (error && (transactionStatus.isCompatibilityRejectedBeforeBroadcast(txResult) || transactionStatus.isPreflightRejectedBeforeBroadcast(txResult))) executionStarted = false
          if (error) return done(() => reject(new Error(typeof error === 'string' ? error : (error.message || 'deployment failed'))))
          // Register the deployed instance in the Deploy & Run panel exactly as
          // the manual deploy path does (contractDropdown finalCb): otherwise an
          // AI-deployed contract is live on-chain but has no instance card in the
          // panel, so the user can't interact with it through the normal UI.
          // Best-effort — the on-chain deploy has already succeeded either way.
          try {
            if (this._isDeploymentContextCurrent(deploymentContext)) {
              if (this.contractDropdownUI) {
                this.contractDropdownUI.event.trigger('clearInstance') // drops the "no instances" notice
                this.contractDropdownUI.event.trigger('newContractInstanceAdded', [contractObject, address, contractObject.name])
              }
              const data = this.compilersArtefacts.getCompilerAbstract(contractObject.contract.file)
              this.compilersArtefacts.addResolvedContract(helper.addressToString(address), data)
            }
          } catch (e) { console.error('[aiDeploy] instance UI registration failed (deploy still succeeded):', e) }
          const txHash = txResult && (txResult.transactionHash || (txResult.receipt && txResult.receipt.transactionHash) || txResult.txID)
          const rawDeployedAddress = address || (contractObject && contractObject.address) || null
          let deployedAddress = null
          try {
            deployedAddress = rawDeployedAddress ? normalizeTronContractAddress(rawDeployedAddress) : null
          } catch (e) {
            return done(() => reject(new Error('Deployment completed with an invalid TRON contract address. Inspect the transaction receipt before retrying.')))
          }
          done(() => resolve({ ok: true, address: deployedAddress, contractName, txHash: txHash || null }))
        }
        // Safety net: never hang the tool loop if a callback path goes silent.
        timer = setTimeout(() => done(() => reject(new Error('Deployment did not complete in time (the wallet prompt may be waiting, or the network is slow).'))), AI_WALLET_WRITE_TIMEOUT_MS)
        try {
          this._assertAITransactionActive(cancelState)
          executionStarted = true
          if (contractMetadata?.autoDeployLib === false) {
            this.blockchain.deployContractWithLibrary(selectedContract, encodedArgs, contractMetadata, compilerContracts, { continueCb, promptCb, statusCb, finalCb }, confirmationCb, txMeta)
          } else {
            this.blockchain.deployContractAndLibraries(selectedContract, encodedArgs, contractMetadata, compilerContracts, { continueCb, promptCb, statusCb, finalCb }, confirmationCb, txMeta)
          }
        } catch (e) { done(() => reject(e)) }
      })
    } catch (error) {
      if (executionStarted) throw error
      let message = 'Deployment stopped before signing — nothing was sent.'
      try { message = (await loadAITransactionIntelligence()).formatAIPreflightFailure('deploy', error) } catch (_) {}
      return { ok: false, code: 'NOT_READY', phase: 'before_submission', nothingSent: true, message }
    }
  }

  // Resolve the ABI (and, when known, the compiled contract object) for an AI
  // read/write. Order: an explicit `abi` array (works for contracts whose
  // source is NOT in the workspace), the address-registered compilation
  // (aiDeploy registers every deploy there), the last compilation, then any
  // per-file compilation holding the name — so calling contract A keeps
  // working after file B was compiled more recently.
  _aiResolveMethod (abi, method) {
    const unique = new Map()
    const semantics = entry => JSON.stringify({
      readOnly: entry.constant === true || ['view', 'pure'].includes(entry.stateMutability),
      payable: entry.payable === true || entry.stateMutability === 'payable',
      outputs: Web3.utils._jsonInterfaceMethodToString({ name: 'outputs', inputs: entry.outputs || [] })
    })
    for (const entry of abi || []) {
      if (entry.type !== 'function') continue
      // TronWeb preserves omitted inputs on parameterless chain ABI entries.
      const normalized = { ...entry, inputs: entry.inputs || [] }
      const signature = Web3.utils._jsonInterfaceMethodToString(normalized)
      if (entry.name !== method && signature !== method) continue
      const previous = unique.get(signature)
      if (previous && semantics(previous) !== semantics(normalized)) throw new Error(`Function "${signature}" has conflicting ABI definitions. Pass an unambiguous ABI.`)
      if (!previous) unique.set(signature, normalized)
    }
    // Materialize the iterator without relying on Babel's array-only spread.
    const matches = Array.from(unique.values())
    if (matches.length > 1) throw new Error(`Function "${method}" is overloaded. Use its full signature, for example ${Web3.utils._jsonInterfaceMethodToString(matches[0])}.`)
    return matches[0] || null
  }

  _aiResolveCallTarget ({ address, contractName, abi }) {
    if (abi !== undefined && abi !== null) {
      if (!Array.isArray(abi) || abi.length === 0 || abi.some((e) => !e || typeof e !== 'object' || !e.type)) {
        throw new Error('abi must be a non-empty JSON ABI array (objects with a "type" field).')
      }
      return { abi, object: null }
    }
    const findByName = (abstract) => {
      if (!abstract || typeof abstract.visitContracts !== 'function') return null
      const matches = []
      abstract.visitContracts(c => { if (c && c.name === contractName && c.object) matches.push(c) })
      if (matches.length > 1) {
        // Interface copies can differ only in source path or parameter names.
        // Compare callable behavior, not ABI JSON; never choose between a read
        // and a write or between incompatible return decoders implicitly.
        const callableIdentity = ({ object }) => {
          const functions = new Map()
          for (const fn of object.abi || []) {
            if (fn.type !== 'function') continue
            const signature = Web3.utils._jsonInterfaceMethodToString({ ...fn, inputs: fn.inputs || [] })
            const behavior = JSON.stringify([fn.constant === true || ['view', 'pure'].includes(fn.stateMutability), fn.payable === true || fn.stateMutability === 'payable', Web3.utils._jsonInterfaceMethodToString({ name: 'outputs', inputs: fn.outputs || [] })])
            if (functions.has(signature) && functions.get(signature) !== behavior) throw new Error(`Function "${signature}" has conflicting ABI definitions. Pass an unambiguous ABI.`)
            functions.set(signature, behavior)
          }
          return JSON.stringify(Array.from(functions).sort())
        }
        const identity = callableIdentity(matches[0])
        if (matches.slice(1).some(match => callableIdentity(match) !== identity)) throw new Error(`Multiple source files define "${contractName}". Pass the intended contract's ABI explicitly.`)
      }
      return matches[0] || null
    }
    const candidates = []
    if (this.compilersArtefacts) {
      if (address) {
        const forms = [String(address), String(address).toLowerCase()]
        try {
          const hexAddress = util.addressToHex(String(address))
          if (hexAddress) {
            forms.push(hexAddress, String(hexAddress).toLowerCase())
            try { forms.push(helper.addressToString(hexAddress)) } catch (e) { /* keep the normalized hex form */ }
          }
        } catch (e) { /* keep the raw forms */ }
        try { forms.push(helper.addressToString(address)) } catch (e) { /* keep the raw forms */ }
        for (const f of forms) {
          try { const hitAbstract = this.compilersArtefacts.get(f); if (hitAbstract) candidates.push(hitAbstract) } catch (e) {}
        }
      }
      candidates.push(this.compilersArtefacts.__last)
      const perFile = this.compilersArtefacts.compilersArtefactsPerFile || {}
      for (const file of Object.keys(perFile).reverse()) candidates.push(perFile[file])
    }
    for (const cand of candidates) {
      const hit = findByName(cand)
      if (hit) return { abi: hit.object.abi, object: hit }
    }
    throw new Error(`No compiled contract named "${contractName}". Compile its source file first, or pass the contract's ABI in the "abi" parameter.`)
  }

  // Call/transact a method on a deployed contract. Reads (view/pure) return the
  // decoded value; writes return the transaction hash once mined.
  // value (SUN) / tokenId+tokenValue attach money to a payable method.
  // `from` picks the sending account (defaults to the panel's selected one).
  async aiCallMethod ({ address, contractName, method, args = [], readOnly = false, value, tokenId, tokenValue, abi: explicitAbi, from, approvalSnapshot, approvalDeadline, taskId } = {}) {
    let executionStarted = false
    try {
      await requireUserPermission(this, 'aiCallMethod', 'call or transact with a deployed contract')
      if (!address) throw new Error('Provide the deployed contract address.')
      const executionAddress = this.blockchain.getProvider() === 'vm' ? util.addressToHex(String(address)) : address
      if (!executionAddress) throw new Error('Provide a valid deployed contract address.')
      const resolved = this._aiResolveCallTarget({ address, contractName, abi: explicitAbi })
      const abi = resolved.abi
      const funABI = this._aiResolveMethod(abi, method)
      if (!funABI) throw new Error(`No function "${method}" on ${contractName}. Check the ABI / method name.`)
      const lookupOnly = funABI.stateMutability === 'view' || funABI.stateMutability === 'pure' || funABI.constant === true
      const cancelState = lookupOnly ? null : this._createAITransactionCancelState(taskId)
      if (!lookupOnly) this._assertReviewModeAllowsChainWrite()
      const externalPluginTransaction = !lookupOnly && await this._assertExternalTransactionNetworkAllowed()
      this._assertAITransactionActive(cancelState)
      const hasExplicitTransfer = (value !== undefined && value !== null && String(value) !== '') ||
        (tokenId !== undefined && tokenId !== null && String(tokenId) !== '') ||
        (tokenValue !== undefined && tokenValue !== null && String(tokenValue) !== '')
      const txMeta = this._aiTxMeta({ value, tokenId, tokenValue }) || {}
      if (cancelState && !lookupOnly) txMeta.cancelState = cancelState
      if (externalPluginTransaction) markExternalPluginTransaction(txMeta)
      if (hasExplicitTransfer && lookupOnly) throw new Error(`"${method}" is read-only — a call cannot carry value or tokens.`)
      if (txMeta.value !== undefined && txMeta.value !== '0' && funABI.stateMutability !== 'payable') {
        throw new Error(`"${method}" is not payable — send the transaction without value.`)
      }
      const approvedContext = !lookupOnly
        ? await this._aiAssertApprovalSnapshot(approvalSnapshot, { operation: 'write', address, contractName, method, args, abi: explicitAbi, value, tokenId, tokenValue, from }, approvalDeadline)
        : null
      if (approvedContext?.resourceEstimate) txMeta.resourceEstimate = approvedContext.resourceEstimate
      if (approvedContext?.environment) {
        const aiTransactionIntelligence = await loadAITransactionIntelligence()
        txMeta.environmentFingerprint = aiTransactionIntelligence.createAITransactionEnvironmentFingerprint(approvedContext.environment)
      }
      this._assertAITransactionActive(cancelState)
      const fromAddr = await this._aiResolveFrom(approvedContext ? approvedContext.from : from)
      if (fromAddr) txMeta.from = fromAddr
      // read_contract passes readOnly:true — refuse to silently transact a
      // state-changing method (that path belongs to write_contract, which asks
      // the user to confirm the signature/gas first).
      if (readOnly && !lookupOnly) throw new Error(`"${method}" is a state-changing function — use write_contract (it confirms the signature with the user) instead of read_contract.`)
      const logMsg = `${lookupOnly ? 'call' : 'transact'} to ${contractName}.${method}`
      const encodedArgs = this._aiEncodeArgs(args)

      return await new Promise((resolve, reject) => {
        let settled = false
        let timer = null
        let completionTriggered = false
        const done = (fn) => { if (settled) return; settled = true; if (timer) clearTimeout(timer); fn() }
        const logCallback = (msg, context) => {
          try { this.logCallback(msg, context) } catch (e) {}
          // Blockchain invokes completionCb before logging a transaction error.
          // Do not race its deterministic VM-revert result with a generic
          // rejection; build/encoding errors never trigger completionCb and
          // still fail through this guard.
          if (/errored:/.test(String(msg)) && !completionTriggered) done(() => reject(new Error(String(msg))))
        }
        const outputCb = (returnValue) => {
          done(() => resolve({ ok: true, kind: 'read', result: this._aiStringifyReturn(returnValue, funABI) }))
        }
        const continueCb = (error, continueTxExecution, cancelCb) => {
          if (error) {
            // Let the runner settle its pre-entry refusal with phase evidence.
            // Rejecting here would race that callback and invent TX_UNKNOWN.
            if (typeof cancelCb === 'function') return cancelCb(error)
            return done(() => reject(new Error(typeof error === 'string' ? error : (error.message || 'gas estimation failed'))))
          }
          continueTxExecution()
        }
        const promptCb = (okCb, cancelCb) => cancelCb()
        const confirmationCb = (network, tx, gasEstimation, continueTxExecution) => continueTxExecution()

        // Blockchain.runOrCallContractMethod now returns the exact completion
        // callback for writes. Do not infer ownership from a shared
        // transactionExecuted event: a concurrent manual transaction to the same
        // contract must never resolve this AI call.
        const completionCb = (error, txResult) => {
          completionTriggered = true
          const hash = txResult && (txResult.transactionHash || (txResult.receipt && txResult.receipt.transactionHash) || txResult.txID)
          if (error && transactionStatus.isWalletRejectedBeforeBroadcast(txResult)) {
            return done(() => resolve({ ok: false, code: 'USER_REJECTED', phase: 'before_submission', nothingSent: true, message: 'Transaction cancelled: declined in wallet. Nothing was broadcast.' }))
          }
          // An orchestration call is not runner entry. Only authoritative
          // no-broadcast evidence may undo executionStarted; a hash, receipt
          // or prior library effect invalidates this proof. Check before any
          // VM-error text classification.
          if (error && transactionStatus.isPreflightRejectedBeforeBroadcast(txResult)) {
            executionStarted = false
            return done(() => reject(error instanceof Error ? error : new Error(String(error))))
          }
          if (error) {
            // The VM simulator reports a deterministic revert through the
            // callback error path (there is no receipt with status=FAILED). It
            // is a known execution failure, not an uncertain broadcast, so keep
            // it as a failed tool result and let the Task Runtime continue with
            // the canonical EXECUTION_REVERTED status. Injected-wallet/provider
            // errors remain fail-closed and uncertain.
            let provider = null
            try { provider = this.blockchain && this.blockchain.getProvider && this.blockchain.getProvider() } catch (e) {}
            if (provider === 'vm' && /\b(?:VM error|revert|reverted)\b/i.test(String(error))) {
              const message = typeof error === 'string' ? error : (error.message || 'transaction reverted')
              // The simulator has already provided a definitive outcome. When
              // a hash is available, decode the same execution result used by
              // the terminal into the compact custom-error/Panic/reason form;
              // fall back to the verbose message if decoding is unavailable.
              return this._aiRevertReason(hash, abi, resolved.object)
                .then((reason) => done(() => resolve({ ok: false, kind: 'write', txHash: hash || null, message: `${logMsg} ${reason || message}` })))
                .catch(() => done(() => resolve({ ok: false, kind: 'write', txHash: hash || null, message: `${logMsg} ${message}` })))
            }
            return done(() => reject(new Error(typeof error === 'string' ? error : (error.message || 'transaction failed'))))
          }
          const receipt = txResult && (txResult.receipt || txResult)
          const reverted = transactionStatus.isFailedReceipt(receipt)
          if (reverted) {
            this._aiRevertReason(hash, abi, resolved.object).then((reason) => {
              done(() => resolve({
                ok: false,
                kind: 'write',
                txHash: hash || null,
                message: `${logMsg} ${reason || 'reverted (transaction failed on-chain)'}.`
              }))
            }).catch(() => done(() => resolve({
              ok: false,
              kind: 'write',
              txHash: hash || null,
              message: `${logMsg} reverted (transaction failed on-chain).`
            })))
            return
          }
          done(() => resolve({ ok: true, kind: 'write', txHash: hash || null }))
        }

        timer = setTimeout(() => done(() => reject(new Error(`${logMsg} did not complete in time (the wallet prompt may be waiting, or the network is slow).`))), AI_WALLET_WRITE_TIMEOUT_MS)

        try {
          this._assertAITransactionActive(cancelState)
          executionStarted = true
          this.blockchain.runOrCallContractMethod(
            contractName, abi, funABI, resolved.object, encodedArgs, executionAddress, encodedArgs, lookupOnly,
            logMsg, logCallback, outputCb, confirmationCb, continueCb, promptCb, txMeta, completionCb)
        } catch (e) { done(() => reject(e)) }
      })
    } catch (error) {
      if (readOnly || executionStarted) throw error
      let message = 'Transaction stopped before signing — nothing was sent.'
      try { message = (await loadAITransactionIntelligence()).formatAIPreflightFailure('write', error) } catch (_) {}
      return { ok: false, code: 'NOT_READY', phase: 'before_submission', nothingSent: true, message }
    }
  }

  // Decode a reverted write's reason from the VM execution result using the
  // contract ABI (custom errors, Error(string), Panic). Returns a concise
  // one-line reason or null when nothing decodable is available (e.g. the
  // injected path, where the wallet/receipt carries no execResult here).
  // Decode a reverted write's reason (custom error name+args / require string /
  // Panic) into a concise line. On the JS VM the exec result — with the revert
  // return data — is not in the transactionExecuted payload; fetch it from the
  // simulator by tx hash, then reuse checkVMError. Returns null when nothing is
  // decodable (e.g. the injected path, where web3 has no simulator result).
  async _aiRevertReason (hash, abi, contractObject) {
    try {
      if (!hash) return null
      const web3 = this.blockchain && this.blockchain.web3 && this.blockchain.web3()
      if (!web3 || !web3.eth || typeof web3.eth.getExecutionResultFromSimulator !== 'function') return null
      const execResult = await web3.eth.getExecutionResultFromSimulator(hash)
      if (!execResult || !execResult.returnValue) return null
      // contractObject is the compiled contract (its .object holds devdoc/userdoc)
      // — the same shape blockchain.runTx passes as args.data.contract. May be
      // null for explicit-abi calls; checkVMError tolerates that.
      const vmError = execution.txExecution.checkVMError(execResult, abi, contractObject)
      return (vmError && vmError.reason) || null
    } catch (e) { return null }
  }

  _aiStringifyReturn (returnValue, funABI) {
    try {
      if (returnValue == null) return null
      // The VM/injected pipelines deliver the RAW ABI-encoded return bytes
      // (a Buffer/Uint8Array, sometimes a 0x-hex string). Decode them with the
      // same decoder the Deploy & Run cards use — indexing the buffer like a
      // web3-decoded object reads BYTE 0 of the 32-byte word (0 for any small
      // value), which made every read_contract readback report 0 (DEF-AI-2).
      const looksLikeRawBytes = (returnValue instanceof Uint8Array) ||
        (typeof Buffer !== 'undefined' && Buffer.isBuffer(returnValue)) ||
        (typeof returnValue === 'string' && returnValue.startsWith('0x'))
      if (looksLikeRawBytes && funABI && funABI.outputs && funABI.outputs.length > 0) {
        const decoded = execution.txFormat.decodeResponse(returnValue, funABI)
        if (decoded && decoded.error) return decoded.error
        return decoded
      }
      if (typeof returnValue === 'string' || typeof returnValue === 'number' || typeof returnValue === 'boolean') return returnValue
      if (returnValue.toString && returnValue._isBigNumber) return returnValue.toString()
      // web3 decoded object: pick the named/indexed outputs
      const out = {}
      const names = (funABI.outputs || []).map((o, i) => o.name || String(i))
      let any = false
      for (const n of names) { if (returnValue[n] !== undefined) { out[n] = returnValue[n] && returnValue[n].toString ? returnValue[n].toString() : returnValue[n]; any = true } }
      if (any) return out
      return JSON.parse(JSON.stringify(returnValue, (k, v) => (typeof v === 'bigint' ? v.toString() : v)))
    } catch (e) { return String(returnValue) }
  }

  _registerExternalListener (emitter, eventName, handler, scope) {
    if (!emitter || !handler) return
    if (emitter.on) emitter.on(eventName, handler)
    else if (emitter.addListener) emitter.addListener(eventName, handler)
    else if (emitter.register) emitter.register(eventName, handler)
    else return
    this._externalEventSubscriptions.push({ emitter, eventName, handler, scope })
  }

  _removeExternalListeners (filter) {
    const remaining = []
    this._externalEventSubscriptions.forEach((subscription) => {
      const { emitter, eventName, handler } = subscription
      if (filter && !filter(subscription)) {
        remaining.push(subscription)
        return
      }
      if (emitter.removeListener) emitter.removeListener(eventName, handler)
      else if (emitter.off) emitter.off(eventName, handler)
      else if (emitter.unregister) emitter.unregister(eventName, handler)
    })
    this._externalEventSubscriptions = remaining
  }

  _clearRenderSubscriptions () {
    this._removeExternalListeners((subscription) => subscription.scope === 'render')
    // @remixproject/engine stores one callback per listener/emitter/event.
    // off() is event-scoped in this engine version; a handler argument would be ignored.
    this._clearManagerEventSubscriptions()
  }

  _clearManagerEventSubscriptions () {
    if (!this._managerEventSubscriptionsRegistered) return
    this.off('manager', 'pluginActivated')
    this.off('manager', 'pluginDeactivated')
    this.off('filePanel', 'setWorkspace')
    this._managerEventSubscriptionsRegistered = false
  }

  _activeWorkspaceName () {
    try {
      const workspaceProvider = this.fileManager?.getProvider?.('workspace')
      return workspaceProvider?.getWorkspace?.() || null
    } catch (e) {
      return null
    }
  }

  _protocolCapabilityEnvironment () {
    const context = this._deploymentExecutionContext()
    let endpoint = null
    try {
      const tronWeb = this.blockchain.web3()
      endpoint = tronWeb?.fullNode?.host || tronWeb?.fullNode?.url || null
      if (endpoint) endpoint = new URL(endpoint, window.location.href).origin
    } catch (e) {}
    return { ...context, endpoint }
  }

  _protocolCapabilityContextKey () {
    const environment = this._protocolCapabilityEnvironment()
    return JSON.stringify({
      provider: environment.provider,
      networkId: environment.network?.id || null,
      contextEpoch: environment.contextEpoch,
      vmProfile: environment.vmProfile || null,
      endpoint: environment.endpoint
    })
  }

  _setProtocolCapabilities (snapshot) {
    this._protocolCapabilities = snapshot
    this._renderProtocolCapabilityState()
    return snapshot
  }

  _protocolCapabilityStatusLabel (status, capabilityState) {
    if (status === CAPABILITY_STATUS.UNSUPPORTED && /JavaScript VM/i.test(capabilityState?.reason || '')) return 'Not simulated'
    return {
      [CAPABILITY_STATUS.ACTIVE]: 'Active',
      [CAPABILITY_STATUS.INACTIVE]: 'Inactive',
      [CAPABILITY_STATUS.UNKNOWN]: 'Unknown',
      [CAPABILITY_STATUS.UNSUPPORTED]: 'Unsupported',
      [CAPABILITY_STATUS.CHECKING]: 'Checking'
    }[status] || 'Unknown'
  }

  _renderProtocolCapabilityBadge (element, capabilityState) {
    if (!element) return
    const status = capabilityState?.status || CAPABILITY_STATUS.UNKNOWN
    const className = {
      [CAPABILITY_STATUS.ACTIVE]: 'badge-success',
      [CAPABILITY_STATUS.INACTIVE]: 'badge-warning',
      [CAPABILITY_STATUS.UNKNOWN]: 'badge-danger',
      [CAPABILITY_STATUS.UNSUPPORTED]: 'badge-secondary',
      [CAPABILITY_STATUS.CHECKING]: 'badge-info'
    }[status]
    element.className = `badge badge-pill ${className}`
    element.dataset.status = status
    element.replaceChildren(i18nText(this._protocolCapabilityStatusLabel(status, capabilityState)))
  }

  _renderProtocolCapabilityState () {
    if (!this.protocolCapabilitiesCard) return
    const snapshot = this._protocolCapabilities || createCheckingProtocolCapabilitySnapshot(this._protocolCapabilityEnvironment())
    const isVm = snapshot.provider === 'vm'
    this.protocolVmNotice.style.display = isVm ? 'block' : 'none'
    this.protocolNetworkContent.style.display = isVm ? 'none' : 'block'
    // Keep the hidden badges synchronized even for the local VM.  The VM
    // cannot expose node activation flags, but its capability probe completes
    // synchronously with an explicit "unsupported" state.  Leaving the
    // initially-rendered "Checking" text in the hidden DOM made diagnostics
    // and automation observe a permanently pending check after switching
    // providers back to the VM.
    this._renderProtocolCapabilityBadge(this.protocolPragueStatus, snapshot.prague)
    this._renderProtocolCapabilityBadge(this.protocolOsakaStatus, snapshot.osaka)
    // VM execution still works, but it cannot probe a real node's protocol
    // activation. Do not present unavailable RPCs as a wall of warnings.
    if (isVm) return
    const node = snapshot.node || {}
    if (this.protocolNodeVersion) this.protocolNodeVersion.replaceChildren(i18nText(node.codeVersion || 'Node version unavailable'))
    if (this.protocolNodeJavaVersion) this.protocolNodeJavaVersion.replaceChildren(i18nText(node.javaVersion || 'Java version unavailable'))
    if (this.protocolNodeBlock) this.protocolNodeBlock.replaceChildren(i18nText(node.block ? uiMessage('Block {block}', { block: node.block }) : 'Block unavailable'))
    if (this.protocolCapabilitiesEndpoint) this.protocolCapabilitiesEndpoint.replaceChildren(i18nText(snapshot.endpoint ? uiMessage('Endpoint: {endpoint}', { endpoint: snapshot.endpoint }) : 'Endpoint unavailable'))
    if (this.protocolApiCapabilities) {
      const rows = Object.entries(API_CAPABILITY_DEFINITIONS).map(([id, definition]) => {
        const state = snapshot.apis?.[id] || { status: CAPABILITY_STATUS.UNKNOWN, reason: 'The capability was not checked.' }
        const badge = yo`<span class="badge badge-pill badge-secondary" data-id="protocolApiCapabilityStatus-${id}"></span>`
        this._renderProtocolCapabilityBadge(badge, state)
        return yo`<div class="${css.toolHeader} mt-1" data-id="protocolApiCapability-${id}">
          <span>${i18nText(definition.label)}</span>${badge}
        </div>`
      })
      this.protocolApiCapabilities.replaceChildren(...rows)
    }
    if (this.protocolResourcePricing) {
      const priceText = (id, unit, unavailable) => {
        const price = snapshot.apis?.[id]?.value?.unitSun
        return Number.isSafeInteger(price)
          ? uiMessage(unit === 'energy' ? 'Energy price: {price} SUN / energy' : 'Bandwidth price: {price} SUN / byte', { price })
          : unavailable
      }
      this.protocolResourcePricing.replaceChildren(
        i18nText(priceText('energyPrices', 'energy', 'Energy price unavailable')),
        document.createTextNode(' · '),
        i18nText(priceText('bandwidthPrices', 'bandwidth', 'Bandwidth price unavailable'))
      )
    }
    const dependencies = this._compiledProtocolScan?.dependencies || []
    this.protocolArtifactRequirements.replaceChildren(i18nText(dependencies.length
      ? uiMessage('Compiled bytecode uses: {dependencies}.', { dependencies: joinUiMessages(dependencies.map((dependency) => uiMessage(dependency.label)), ', ') })
      : this._compiledProtocolScan?.workLimitReached ? 'Compatibility analysis reached its work limit; some dependencies may not have been detected.' : 'Compiled bytecode: no Prague/Osaka dependency detected.'))

    if (this.protocolCapabilitiesCheckedAt) {
      this.protocolCapabilitiesCheckedAt.replaceChildren(i18nText(snapshot.checkedAt
        ? uiMessage('Checked {time}', { time: new Date(snapshot.checkedAt).toLocaleTimeString(getLocale()) })
        : 'Waiting for provider check'))
    }
  }

  async _downloadProtocolDiagnostics () {
    if (typeof window === 'undefined' || !window.URL || typeof window.URL.createObjectURL !== 'function') return
    const { assessConditionalCapabilities } = await loadConditionalCapabilitiesModule()
    const report = {
      ...await createProtocolCapabilityDiagnostics({ snapshot: this._protocolCapabilities, artifactScan: this._compiledProtocolScan }),
      conditional: this._conditionalCapabilities || assessConditionalCapabilities()
    }
    const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' })
    const url = window.URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = 'tronide-protocol-diagnostics.json'
    link.setAttribute('data-id', 'protocolCapabilitiesDownloadLink')
    document.body.appendChild(link)
    link.click()
    link.remove()
    window.setTimeout(() => window.URL.revokeObjectURL(url), 0)
  }

  _setProtocolCompatibilityMessage (message, kind = 'warning') {
    if (!this.protocolCapabilitiesMessage) return
    this.protocolCapabilitiesMessage.replaceChildren(i18nText(message || ''))
    this.protocolCapabilitiesMessage.className = `mt-2 small ${kind === 'danger' ? 'text-danger' : 'text-warning'}`
    this.protocolCapabilitiesMessage.style.display = message ? 'block' : 'none'
  }

  async _requestProtocolCapabilities (force = false) {
    const environment = this._protocolCapabilityEnvironment()
    const contextKey = this._protocolCapabilityContextKey()
    const cached = this._protocolCapabilityCache.get(contextKey)
    if (!force && cached && cached.checkedAt && Date.now() - cached.checkedAt < 30000) {
      return this._setProtocolCapabilities(cached)
    }

    const requestId = ++this._protocolCapabilityRequestId
    this._setProtocolCapabilities(createCheckingProtocolCapabilitySnapshot(environment))
    if (environment.provider === 'vm') {
      const snapshot = createProtocolCapabilitySnapshot(environment)
      this._protocolCapabilityCache.set(contextKey, snapshot)
      return this._setProtocolCapabilities(snapshot)
    }

    let tronWeb
    try {
      tronWeb = this.blockchain.web3()
    } catch (requestError) {
      tronWeb = null
    }

    const requestNodeCapability = async (id, method, endpoint) => {
      const definition = API_CAPABILITY_DEFINITIONS[id]
      const label = definition?.label || id
      const request = () => {
        if (typeof tronWeb?.trx?.[method] === 'function') return tronWeb.trx[method]()
        if (typeof tronWeb?.fullNode?.request === 'function') return tronWeb.fullNode.request(endpoint, {}, 'post')
        throw new Error(`The current provider does not support ${label.toLowerCase()} lookup.`)
      }
      let timeout
      try {
        const value = await Promise.race([
          Promise.resolve().then(request),
          new Promise((resolve, reject) => { timeout = setTimeout(() => reject(new Error(`${label} lookup timed out.`)), 8000) })
        ])
        return { ok: true, value }
      } catch (error) {
        return { ok: false, error }
      } finally {
        clearTimeout(timeout)
      }
    }

    const [nodeProbe, chainProbe, bandwidthProbe, energyProbe] = await Promise.all([
      requestNodeCapability('nodeInfo', 'getNodeInfo', 'wallet/getnodeinfo'),
      requestNodeCapability('chainParameters', 'getChainParameters', 'wallet/getchainparameters'),
      requestNodeCapability('bandwidthPrices', 'getBandwidthPrices', 'wallet/getbandwidthprices'),
      requestNodeCapability('energyPrices', 'getEnergyPrices', 'wallet/getenergyprices')
    ])
    const nodeInfo = nodeProbe.ok ? nodeProbe.value : undefined
    const apiCapabilities = {
      nodeInfo: nodeProbe.ok
        ? { status: CAPABILITY_STATUS.ACTIVE, value: null, source: 'node' }
        : { status: CAPABILITY_STATUS.UNKNOWN, value: null, reason: nodeProbe.error?.message || 'Node information was not returned.', source: 'node' },
      chainParameters: chainProbe.ok
        ? { status: CAPABILITY_STATUS.ACTIVE, value: { count: Array.isArray(chainProbe.value) ? chainProbe.value.length : (chainProbe.value?.chainParameter?.length || 0) }, source: 'node' }
        : { status: CAPABILITY_STATUS.UNKNOWN, value: null, reason: chainProbe.error?.message || 'Chain parameters were not returned.', source: 'node' },
      bandwidthPrices: bandwidthProbe.ok
        ? { status: CAPABILITY_STATUS.ACTIVE, value: summarizeResourcePrice(bandwidthProbe.value), source: 'node' }
        : { status: CAPABILITY_STATUS.UNKNOWN, value: null, reason: bandwidthProbe.error?.message || 'Bandwidth prices were not returned.', source: 'node' },
      energyPrices: energyProbe.ok
        ? { status: CAPABILITY_STATUS.ACTIVE, value: summarizeResourcePrice(energyProbe.value), source: 'node' }
        : { status: CAPABILITY_STATUS.UNKNOWN, value: null, reason: energyProbe.error?.message || 'Energy prices were not returned.', source: 'node' },
      estimateEnergy: typeof tronWeb?.transactionBuilder?.estimateEnergy === 'function'
        ? { status: CAPABILITY_STATUS.ACTIVE, value: { source: 'client' }, reason: 'The client exposes estimateEnergy for contract writes.', source: 'client' }
        : { status: CAPABILITY_STATUS.UNSUPPORTED, value: null, reason: 'The current provider client does not expose estimateEnergy.', source: 'client' }
    }

    // A provider/network switch while the request was in flight invalidates
    // the response. Never paint or authorize with capability data from the
    // environment that just disappeared.
    if (requestId !== this._protocolCapabilityRequestId || contextKey !== this._protocolCapabilityContextKey()) {
      return this._protocolCapabilities
    }
    const snapshot = createProtocolCapabilitySnapshot({
      ...environment,
      chainParameters: chainProbe.ok ? chainProbe.value : undefined,
      error: chainProbe.ok ? undefined : (chainProbe.error || new Error('Chain parameters were not returned by the provider.')),
      nodeInfo,
      nodeInfoError: nodeProbe.ok ? undefined : nodeProbe.error,
      apiCapabilities
    })
    this._protocolCapabilityCache.set(contextKey, snapshot)
    return this._setProtocolCapabilities(snapshot)
  }

  _scanCompilerProtocolRequirements (compiler) {
    // Compatibility messages describe the artifact that was validated at the
    // time of the deploy attempt. A new compilation replaces that artifact,
    // so retaining the old blocker/warning mislabels the newly selected
    // contract until the user clicks Deploy again.
    this._setProtocolCompatibilityMessage('')
    const dependencyMap = new Map()
    let workLimitReached = false
    if (compiler && typeof compiler.visitContracts === 'function') {
      compiler.visitContracts((contract) => {
        const artifact = contract?.object
        const scan = scanCompilationArtifacts({
          creationBytecode: artifact?.evm?.bytecode,
          runtimeBytecode: artifact?.evm?.deployedBytecode
        })
        workLimitReached ||= scan.workLimitReached
        scan.dependencies.forEach((dependency) => {
          if (!dependencyMap.has(dependency.id)) dependencyMap.set(dependency.id, { ...dependency, scopes: [], matches: [] })
          const aggregate = dependencyMap.get(dependency.id)
          dependency.scopes.forEach((scope) => {
            if (!aggregate.scopes.includes(scope)) aggregate.scopes.push(scope)
          })
          aggregate.matches.push(...dependency.matches)
        })
      })
    }
    this._compiledProtocolScan = { dependencies: Array.from(dependencyMap.values()), workLimitReached }
    this._renderProtocolCapabilityState()
  }

  _deploymentCompatibilityContext (data) {
    return JSON.stringify([this._deploymentExecutionContext(), this._protocolCapabilityContextKey(), $('#txorigin').val(),
      data?.dataHex, data?.contractName, data?.contractBytecode, data?.deployedBytecode, data?.creationSourceMap, data?.runtimeSourceMap])
  }

  _validateDeploymentCompatibility (data, callback, cancelState, expiresAt) {
    let completed = false
    const finish = (...args) => { if (!completed) { completed = true; callback(...args) } }
    let context, provider
    try { context = this._deploymentCompatibilityContext(data); provider = this.blockchain.web3() } catch (error) { return finish(error) }
    const cancellation = { isCancelled: () => cancelState?.isCancelled?.() || context !== this._deploymentCompatibilityContext(data) || provider !== this.blockchain.web3() }
    loadDeploymentCompatibility().then(module => module.validateDeploymentCompatibility.call(this, data, finish, cancellation, expiresAt)).catch(error => finish(error))
  }

  _deploymentExecutionContext () {
    const networkStatus = this.blockchain.getCurrentNetworkStatus?.()
    const network = networkStatus?.network || null
    let contextEpoch = null
    if (typeof this.blockchain.getProviderContextEpoch === 'function') {
      const value = this.blockchain.getProviderContextEpoch()
      if (Number.isSafeInteger(value) && value >= 0) contextEpoch = value
    }
    return {
      provider: this.blockchain.getProvider?.() || null,
      network: network ? { name: network.name || null, id: network.id || null } : null,
      contextEpoch,
      vmProfile: this.blockchain.getCurrentVMProfile ? this.blockchain.getCurrentVMProfile() : null,
      workspace: this._activeWorkspaceName()
    }
  }

  _isDeploymentContextCurrent (captured) {
    if (!captured) return false
    const current = this._deploymentExecutionContext()
    return captured.provider === current.provider && captured.workspace === current.workspace &&
      captured.contextEpoch === current.contextEpoch && captured.vmProfile === current.vmProfile &&
      (!captured.network?.id || !current.network?.id || captured.network.id === current.network.id)
  }

  _clearPublishedDeployment (reason) {
    if (typeof window === 'undefined') return
    delete window.__tronideLastDeployment
    if (typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new CustomEvent('tronideDeploymentContextCleared', { detail: { reason } }))
    }
  }

  _clearPublishedDeploymentIfStale (reason) {
    if (typeof window === 'undefined' || !window.__tronideLastDeployment) return
    const deployment = window.__tronideLastDeployment
    const current = this._deploymentExecutionContext()
    const staleEpoch = deployment.contextEpoch != null && current.contextEpoch != null && deployment.contextEpoch !== current.contextEpoch
    const staleProvider = deployment.provider && current.provider && deployment.provider !== current.provider
    const staleWorkspace = Object.prototype.hasOwnProperty.call(deployment, 'workspace') && deployment.workspace !== current.workspace
    const currentNetworkId = current.provider === 'vm' ? 'vm' : current.network?.id
    const staleNetwork = deployment.networkId && currentNetworkId && deployment.networkId !== currentNetworkId
    if (staleEpoch || staleProvider || staleWorkspace || staleNetwork) this._clearPublishedDeployment(reason)
  }

  setupEvents () {
    this._onTransactionInitiating = (timestamp, tx, payload) => {
      if (!tx || tx.useCall) return
      try {
        const context = this._transactionHistoryContext()
        const from = tx.from || context.from || null
        const attempt = createTronTransactionAttempt({
          ...context,
          provider: context.provider,
          networkId: context.networkId,
          from,
          lifecycleStatus: context.provider === 'vm' ? 'created' : 'awaiting_signature',
          operation: payload?.contractName || payload?.funAbi?.name || 'transaction',
          timestamp
        })
        // Keep this attempt metadata local and bounded. Once the transaction
        // receives a hash, the receipt entry becomes the durable canonical
        // record; the attempt remains useful when a wallet prompt times out.
        upsertTronTransactionHistory(attempt)
        if (tx && typeof tx === 'object') this._transactionAttempts.set(tx, { ...attempt, context: { ...context, networkId: attempt.networkId } })
        this._renderTransactionHistory?.()
      } catch (error) {
        console.debug('[udapp] transaction attempt journal write failed:', error)
      }
    }
    this._registerExternalListener(this.blockchain.event, 'initiatingTransaction', this._onTransactionInitiating)
    // Broadcast and completion carry the original operation object. A FIFO
    // match can attach an out-of-order wallet response to the wrong attempt.
    this._onTransactionBroadcasted = (txHash, networkId, tx) => {
      const attempt = tx && this._transactionAttempts.get(tx)
      if (!attempt) return
      bindTronTransactionAttempt(attempt.id, txHash, 'broadcast', { source: 'wallet' })
      this._renderTransactionHistory?.()
    }
    this._registerExternalListener(this.blockchain.event, 'transactionBroadcasted', this._onTransactionBroadcasted)
    this._onTransactionHistoryCompleted = (_error, from, to, data, call, result, timestamp, payload, tx) => {
      if (call || !tx) return
      const attempt = this._transactionAttempts.get(tx)
      if (!attempt) return
      try {
        completeTronTransactionAttempt(attempt.id, tx, result, attempt.context, _error)
        this._renderTransactionHistory?.()
      } catch (error) {
        console.debug('[udapp] transaction history completion failed:', error)
      } finally {
        this._transactionAttempts.delete(tx)
      }
    }
    this._registerExternalListener(this.blockchain.event, 'transactionExecuted', this._onTransactionHistoryCompleted)
    this._onNewTransaction = (tx, receipt) => {
      this.emit('newTransaction', tx, receipt)
    }
    this._registerExternalListener(this.blockchain.events, 'newTransaction', this._onNewTransaction)
    // Publish one deployment-completed signal for both the manual Deploy
    // button and the AI deployment pipeline. The AI panel consumes this same
    // signal to render its five explicit post-deployment actions, so a normal
    // Deploy & Run deployment no longer has a separate, missing next-step UX.
    this._onContractDeploymentStarted = (timestamp, tx, payload) => {
      if (!tx || tx.useCall || tx.to || !payload || !payload.contractName) return
      // Bind the eventual receipt to the workspace/provider/network that
      // initiated it. A late receipt must never repopulate a new context.
      payload.tronideDeploymentContext = { ...this._deploymentExecutionContext(), endpoint: this._protocolCapabilityEnvironment().endpoint }
    }
    this._registerExternalListener(this.blockchain.event, 'initiatingTransaction', this._onContractDeploymentStarted)
    this._onContractDeploymentCompleted = (error, from, to, data, call, txResult, timestamp, payload) => {
      if (!call && !to && (txResult?.broadcastUncertain || txResult?.receiptPending) && Array.isArray(payload?.contractABI)) {
        const hash = String(txResult.transactionHash || '').replace(/^0x/i, '').toLowerCase()
        const context = payload.tronideDeploymentContext
        if (/^[a-f0-9]{64}$/.test(hash) && context && this._isDeploymentContextCurrent(context)) {
          this._pendingDeploymentRecovery.set(hash, { context, endpoint: context.endpoint, abi: JSON.parse(JSON.stringify(payload.contractABI)), name: payload.contractName || 'Contract', timestamp, payload: { contractName: payload.contractName, tronideDeploymentContext: context } })
          if (this._pendingDeploymentRecovery.size > 50) this._pendingDeploymentRecovery.delete(this._pendingDeploymentRecovery.keys().next().value)
        }
      }
      // A failed VM deployment can still carry a deterministic contractAddress
      // in its receipt. Only publish a deployment context after a successful
      // creation; otherwise the AI panel offers success-oriented next steps
      // for a transaction that actually reverted.
      if (isFailedTransactionResult(error, txResult) || call || to) return
      const receipt = txResult && (txResult.receipt || txResult)
      const rawAddress = receipt && (receipt.contractAddress || receipt.contract_address)
      if (!rawAddress) return

      const capturedContext = payload?.tronideDeploymentContext || null
      const currentContext = this._deploymentExecutionContext()
      if (capturedContext?.contextEpoch != null && currentContext.contextEpoch != null && capturedContext.contextEpoch !== currentContext.contextEpoch) return
      if (capturedContext && capturedContext.workspace !== currentContext.workspace) return

      let contractAddress = null
      try {
        contractAddress = normalizeTronContractAddress(rawAddress)
      } catch (e) {
        console.debug('[udapp] could not normalize deployed contract address:', e)
        return
      }
      if (!contractAddress) return

      const transactionHash = receipt.transactionHash || txResult.transactionHash || txResult.txID || txResult.txid || null
      const provider = capturedContext?.provider || currentContext.provider
      const networkInfo = capturedContext?.network || currentContext.network
      const networkId = provider === 'vm' ? 'vm' : ((networkInfo && networkInfo.id) || null)
      const deployment = {
        contractAddress,
        contractName: (payload && payload.contractName) || (data && data.contractName) || 'Contract',
        transactionHash: transactionHash || null,
        network: provider === 'vm' ? 'JavaScript VM (Tron)' : (TRON_NETWORK_LABELS[networkId] || (networkInfo && (networkInfo.name || networkInfo.id)) || 'network pending'),
        networkId,
        provider: provider || null,
        contextEpoch: capturedContext?.contextEpoch ?? currentContext.contextEpoch,
        workspace: capturedContext?.workspace ?? currentContext.workspace,
        timestamp: timestamp || Date.now()
      }
      if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return
      window.__tronideLastDeployment = deployment
      window.dispatchEvent(new CustomEvent('tronideDeploymentCompleted', { detail: deployment }))
    }
    this._registerExternalListener(this.blockchain.event, 'transactionExecuted', this._onContractDeploymentCompleted)
    this._publishEnvironmentChanged = (networkStatus = null) => {
      const network = networkStatus?.network || this.blockchain.getCurrentNetworkStatus?.()?.network || null
      // Network listeners exist before plugin activation completes. Engine
      // emit() rejects during that interval; a UI notification must never
      // escape into detectNetwork and poison its successful RPC cache.
      try {
        this.emit('environmentChanged', {
          provider: this.blockchain.getProvider(),
          network: network ? { name: network.name || null, id: network.id || null } : null
        })
      } catch (error) {
        console.debug('[udapp] environment event unavailable while plugin is inactive')
      }
    }
    this._onBlockchainContextChanged = (networkStatus = null) => {
      this._refreshExecutionPanels(true)
      this._clearPublishedDeployment('execution-context-changed')
      this._publishEnvironmentChanged(networkStatus)
      this._requestProtocolCapabilities(true).catch((error) => console.debug('[udapp] protocol capability refresh failed:', error))
    }
    this._onBlockchainNetworkStatus = (networkStatus = null) => {
      this._publishEnvironmentChanged(networkStatus)
      this._refreshExecutionPanels()
      this._clearPublishedDeploymentIfStale('network-changed')
      this._requestProtocolCapabilities(false).catch((error) => console.debug('[udapp] protocol capability refresh failed:', error))
    }
    this._registerExternalListener(this.blockchain.event, 'contextChanged', this._onBlockchainContextChanged)
    this._registerExternalListener(this.blockchain.event, 'networkStatus', this._onBlockchainNetworkStatus)
  }

  getSettings () {
    return this._withUserPermission('getSettings', 'read deployment settings', () => {
      return new Promise((resolve, reject) => {
        if (!this.container) reject(new Error('UI not ready'))
        else {
          resolve({
            selectedAccount: this.settingsUI.getSelectedAccount(),
            selectedEnvMode: this.blockchain.getProvider(),
            networkEnvironment: this.container.querySelector('*[data-id="settingsNetworkEnv"]').textContent
          }
          )
        }
      })
    })
  }

  async setEnvironmentMode (env) {
    await requireUserPermission(this, 'setEnvironmentMode', 'change the environment used')
    toaster(yo`
        <div>
          <i class="fas fa-exclamation-triangle text-danger mr-1"></i>
          <span>
            ${(this.currentRequest && this.currentRequest.from) || i18nText('TronIDE')}
            <span class="font-weight-bold text-warning"> ${i18nText('is changing your environment to')} </span> ${env}
          </span>
        </div>
      `, '', { time: 3000 })
    this.settingsUI.setExecutionContext(env)
  }

  async connectInjectedTronWeb () {
    await requireUserPermission(this, 'connectInjectedTronWeb', 'connect the injected wallet')
    if (!this.settingsUI) throw new Error('Deploy & Run is not ready')
    const injectedAtStart = typeof window !== 'undefined' ? walletProviderAdapter.getInjectedWalletProvider(window) : { tronWeb: null }
    const hadInjectedAccount = Boolean(injectedAtStart.tronWeb && injectedAtStart.tronWeb.defaultAddress && injectedAtStart.tronWeb.defaultAddress.base58)

    if (this.blockchain.getProvider() === 'injected') {
      try {
        const accounts = await this.blockchain.getAccounts()
        if (accounts && accounts[0]) {
          await this.settingsUI.fillAccountsList()
          toaster(uiMessage('TronLink is already connected.'))
          return { connected: true, alreadyConnected: true, account: accounts[0] }
        }
      } catch (e) {
        this.settingsUI.clearAccountsList()
      }
    }

    if (this.blockchain.getProvider() !== 'injected') this.settingsUI.clearAccountsList()
    this.settingsUI.pendingAccountsProvider = 'injected'
    this.settingsUI.loadedAccountsProvider = 'injected'

    const walletState = walletAdapterManager.createWalletAdapterManagerState(window)
    const tronlinkAdapter = walletState.adapters && walletState.adapters.find((adapter) => adapter.kind === 'tronlink')
    if (!tronlinkAdapter || tronlinkAdapter.status === walletProviderAdapter.WALLET_STATUS.unavailable) {
      const error = (tronlinkAdapter && tronlinkAdapter.reason) || walletProviderAdapter.WALLET_ERROR_MESSAGES.WALLET_UNAVAILABLE
      this.settingsUI.clearAccountsList()
      toaster(uiMessage('Cannot connect TronLink: {error}', { error: walletUiMessage(error, walletProviderAdapter.WALLET_ERROR_MESSAGES) }))
      return { connected: false, error, code: walletProviderAdapter.WALLET_ERROR_CODES.WALLET_UNAVAILABLE }
    }

    try {
      await walletAdapterManager.connectWalletAdapter('tronlink', window)
    } catch (error) {
      const normalized = walletProviderAdapter.normalizeWalletError(error)
      this.settingsUI.clearAccountsList()
      toaster(uiMessage('Cannot connect TronLink: {error}', { error: walletUiMessage(normalized.message, walletProviderAdapter.WALLET_ERROR_MESSAGES) }))
      return { connected: false, error: normalized.message, code: normalized.code }
    }

    return new Promise((resolve) => {
      this.settingsUI.setExecutionContext({ context: 'injected' }, async (error) => {
        if (error) {
          const normalized = walletProviderAdapter.normalizeWalletError(error)
          this.settingsUI.clearAccountsList()
          toaster(uiMessage('Cannot connect TronLink: {error}', { error: walletUiMessage(normalized.message, walletProviderAdapter.WALLET_ERROR_MESSAGES) }))
          return resolve({ connected: false, error: normalized.message, code: normalized.code })
        }

        await this.settingsUI.fillAccountsList()

        try {
          const accounts = await this.blockchain.getAccounts()
          if (accounts && accounts[0]) {
            toaster(uiMessage(hadInjectedAccount ? 'TronLink is already connected.' : 'TronLink connected.'))
            return resolve({ connected: true, alreadyConnected: Boolean(hadInjectedAccount), account: accounts[0] })
          }
        } catch (e) {
          const normalized = walletProviderAdapter.normalizeWalletError(e)
          this.settingsUI.clearAccountsList()
          toaster(walletUiMessage(normalized.message, walletProviderAdapter.WALLET_ERROR_MESSAGES))
          return resolve({ connected: false, error: normalized.message, code: normalized.code })
        }

        const status = walletProviderAdapter.getInjectedWalletStatus(window)
        const message = status === walletProviderAdapter.WALLET_STATUS.locked
          ? walletProviderAdapter.WALLET_ERROR_MESSAGES.WALLET_LOCKED
          : walletProviderAdapter.WALLET_ERROR_MESSAGES.WALLET_UNAUTHORIZED
        toaster(walletUiMessage(message, walletProviderAdapter.WALLET_ERROR_MESSAGES))
        resolve({ connected: false, error: message, status })
      })
    })
  }

  async disconnectInjectedTronWeb () {
    await requireUserPermission(this, 'disconnectInjectedTronWeb', 'disconnect the injected wallet')
    // Provider events can repeat or race with a user changing environments.
    // Only tear down an injected context; an existing VM/custom context must
    // keep its accounts and state intact.
    if (!this.settingsUI || this.blockchain.getProvider() !== 'injected') return { disconnected: true }
    this.settingsUI.clearAccountsList()
    this.settingsUI.pendingAccountsProvider = 'vm'
    this.settingsUI.loadedAccountsProvider = 'vm'

    return new Promise((resolve) => {
      this.settingsUI.setExecutionContext({ context: 'vm', fork: 'tron', profile: 'fast' }, (error) => {
        if (error) return resolve({ disconnected: false, error })
        this.settingsUI.clearAccountsList()
        resolve({ disconnected: true })
      })
    })
  }

  createVMAccount (newAccount) {
    return this._withUserPermission('createVMAccount', 'create a virtual machine account', () => {
      this._assertReviewModeAllowsChainWrite('VM account changes')
      return this.blockchain.createVMAccount(newAccount)
    })
  }

  sendTransaction (tx) {
    return this._withUserPermission('sendTransaction', 'send a transaction', () => {
      this._assertReviewModeAllowsChainWrite()
      _paq.push(['trackEvent', 'udapp', 'sendTx'])
      return this.blockchain.sendTransaction(tx)
    })
  }

  getAccounts (cb) {
    return this._withUserPermission('getAccounts', 'read available accounts', () => {
      return this.blockchain.getAccounts(cb)
    })
  }

  pendingTransactionsCount () {
    return this._withUserPermission('pendingTransactionsCount', 'read the pending transaction count', () => {
      return this.blockchain.pendingTransactionsCount()
    })
  }

  renderProtocolCapabilities () {
    this.protocolPragueStatus = yo`<span class="badge badge-pill badge-info" data-id="protocolPragueStatus" data-status="checking">${i18nText('Checking')}</span>`
    this.protocolOsakaStatus = yo`<span class="badge badge-pill badge-info" data-id="protocolOsakaStatus" data-status="checking">${i18nText('Checking')}</span>`
    this.protocolNodeVersion = yo`<span data-id="protocolNodeVersion">${i18nText('Node version unavailable')}</span>`
    this.protocolNodeJavaVersion = yo`<span data-id="protocolNodeJavaVersion">${i18nText('Java version unavailable')}</span>`
    this.protocolNodeBlock = yo`<span data-id="protocolNodeBlock">${i18nText('Block unavailable')}</span>`
    this.protocolCapabilitiesEndpoint = yo`<div class="small text-muted mt-1" style="overflow-wrap: anywhere" data-id="protocolCapabilitiesEndpoint">${i18nText('Endpoint unavailable')}</div>`
    this.protocolApiCapabilities = yo`<div class="small mt-2" data-id="protocolApiCapabilities"></div>`
    this.protocolResourcePricing = yo`<div class="small text-muted mt-1" data-id="protocolResourcePricing"></div>`
    this.protocolArtifactRequirements = yo`<div class="small text-muted mt-2" data-id="protocolArtifactRequirements"></div>`
    this.protocolCapabilitiesCheckedAt = yo`<span class="small text-muted" data-id="protocolCapabilitiesCheckedAt">${i18nText('Waiting for provider check')}</span>`
    this.protocolVmNotice = yo`<div class="small text-muted mt-1" data-id="protocolVmNotice">${i18nText('Protocol checks are unavailable in the local VM; connect to a TRON node to check compatibility.')}</div>`
    this.protocolCapabilitiesMessage = yo`<div class="mt-2 small text-warning" data-id="protocolCapabilitiesMessage" style="display: none"></div>`
    this.protocolDiagnostics = yo`
      <div class="mt-2" data-id="protocolDiagnostics">
        <div class="small text-muted mt-2" style="overflow-wrap: anywhere">
          <div>${i18nText('Node')}: ${this.protocolNodeVersion}</div>
          <div>${i18nText('Java')}: ${this.protocolNodeJavaVersion}</div>
          <div>${this.protocolNodeBlock}</div>
        </div>
        ${this.protocolCapabilitiesEndpoint}
        ${this.protocolApiCapabilities}
        ${this.protocolResourcePricing}
        ${this.protocolArtifactRequirements}
        <div class="mt-1">${this.protocolCapabilitiesCheckedAt}</div>
        <button class="btn btn-sm btn-link p-0 mt-2" type="button" data-id="protocolCapabilitiesDownload"
          onclick=${() => this._downloadProtocolDiagnostics().catch(() => toaster(uiMessage('Unable to load tools. Try again.')))}>
          <i class="fas fa-download" aria-hidden="true"></i> ${i18nText('Export compatibility report')}</button>${helpTooltip('Download a local JSON report for troubleshooting; nothing is uploaded automatically.', { dataId: 'protocolReportHelp' })}
      </div>`
    this.protocolNetworkContent = yo`
      <div data-id="protocolNetworkContent">
        <div class="${css.toolActions} mt-2">
          <span class="text-nowrap">Prague ${this.protocolPragueStatus}</span>
          <span class="text-nowrap">Osaka ${this.protocolOsakaStatus}</span>${helpTooltip('Activation is read from the selected TRON node.')}
        </div>
        <div class="${css.toolActions} mt-2">
          <button class="btn btn-sm btn-link p-0" type="button" data-id="protocolCapabilitiesRefresh"
            data-i18n-title="Refresh Prague and Osaka chain parameters" title="Refresh Prague and Osaka chain parameters"
            onclick=${() => this._requestProtocolCapabilities(true)}>
            <i class="fas fa-sync-alt" aria-hidden="true"></i> ${i18nText('Refresh')}</button>
        </div>
        ${this.protocolDiagnostics}
      </div>`
    this.protocolCapabilitiesCard = yo`
      <div class="border-0 list-group-item" data-id="protocolCapabilitiesCard">
        <details class="${css.protocolDetails}" data-id="protocolCompatibilityDetails">
          <summary class="${css.protocolSummary}">${i18nText('Protocol compatibility')}</summary>
          ${this.protocolVmNotice}
          ${this.protocolNetworkContent}
        </details>
        <!-- Deployment blockers must stay visible even when diagnostics are collapsed. -->
        ${this.protocolCapabilitiesMessage}
      </div>`
    this._renderProtocolCapabilityState()
  }

  _setTronBoxHelperState (patch = {}) {
    this._tronBoxHelperState = { ...(this._tronBoxHelperState || {}), ...patch }
    this._renderTronBoxHelperState()
    return this._tronBoxHelperState
  }

  _renderTronBoxHelperState () {
    this._tronBoxFullNodeUiModule?.renderTronBoxHelperState?.(this)
  }

  _renderFullNodeWizardState () {
    this._tronBoxFullNodeUiModule?.renderFullNodeWizardState?.(this)
  }

  renderTronBoxFullNodeIntegration () {
    const content = yo`<div class="small text-muted mt-1">${i18nText('Loading…')}</div>`
    const placeholder = this._createCollapsibleModule({ id: 'tronBoxFullNodeIntegrationCard', title: 'TronBox & node diagnostics', actions: [], content })
    this.tronBoxFullNodeCard = placeholder
    const generation = (this._tronBoxFullNodeUiGeneration || 0) + 1
    this._tronBoxFullNodeUiGeneration = generation
    loadTronBoxFullNodeUi().then((ui) => {
      if (generation !== this._tronBoxFullNodeUiGeneration || this.tronBoxFullNodeCard !== placeholder) return
      const wasExpanded = placeholder.querySelector('[data-id="tronBoxFullNodeIntegrationCardToggle"]')?.getAttribute('aria-expanded') === 'true'
      const hadFocus = placeholder.contains(document.activeElement)
      this._tronBoxFullNodeUiModule = ui
      const card = ui.mountTronBoxFullNodeIntegration(this)
      if (placeholder.parentNode) placeholder.parentNode.replaceChild(card, placeholder)
      this.tronBoxFullNodeCard = card
      if (wasExpanded) this._setCollapsibleModuleExpanded('tronBoxFullNodeIntegrationCard', true)
      if (hadFocus) card.querySelector('[data-id="tronBoxFullNodeIntegrationCardToggle"]')?.focus()
    }).catch(() => {
      if (generation !== this._tronBoxFullNodeUiGeneration || this.tronBoxFullNodeCard !== placeholder) return
      content.replaceChildren(i18nText('Unable to load tools. Try again.'))
      this._tronBoxFullNodeUiModule = null
      this._setTronBoxHelperState({ status: 'disconnected', message: 'The local helper integration is unavailable; no project script was executed.' })
      this._offerExecutionToolRetry(placeholder, 'renderTronBoxFullNodeIntegration', 'tronBoxFullNodeCard')
    })
  }

  _offerExecutionToolRetry (placeholder, method, property) {
    if (this[property] !== placeholder || !placeholder.parentNode) return
    const id = placeholder.getAttribute('data-id')
    const retry = yo`<button type="button" class="btn btn-sm btn-secondary mt-2" data-id="executionToolRetry">${i18nText('Retry')}</button>`
    retry.onclick = () => {
      if (this[property] !== placeholder || !placeholder.parentNode) return
      const expanded = placeholder.querySelector(`[data-id="${id}Toggle"]`)?.getAttribute('aria-expanded') === 'true'
      this[method]()
      const replacement = this[property]
      placeholder.replaceWith(replacement)
      const toggle = replacement.querySelector(`[data-id="${id}Toggle"]`)
      if (toggle && (toggle.getAttribute('aria-expanded') === 'true') !== expanded) toggle.click()
      toggle?.focus()
    }
    placeholder.querySelector(`[data-id="${id}Body"]`)?.append(retry)
  }

  _mountDeferredExecutionTool (method, property, id, title) {
    const placeholder = this._createCollapsibleModule({ id, title, content: yo`<div>${i18nText('Loading…')}</div>` })
    this[property] = placeholder
    import(/* webpackChunkName: "execution-tools-ui" */ './execution-tools-ui').then((module) => {
      if (!placeholder.parentNode || this[property] !== placeholder) return
      const expanded = placeholder.querySelector(`[data-id="${id}Toggle"]`)?.getAttribute('aria-expanded') === 'true'
      const hadFocus = placeholder.contains(document.activeElement)
      module[method].call(this, { loadEncryptedSyncModule, loadZKTeachingKit })
      placeholder.replaceWith(this[property])
      // Contextual help also has aria-expanded. Restore the module's own
      // control, not the first expandable button in its replacement header.
      const toggle = this[property].querySelector(`[data-id="${id}Toggle"]`)
      if (toggle && (toggle.getAttribute('aria-expanded') === 'true') !== expanded) toggle.click()
      if (hadFocus) toggle?.focus()
    }).catch(() => {
      placeholder.querySelector(`[data-id="${id}Body"]`)?.replaceChildren(i18nText('Unable to load tools. Try again.'))
      this._offerExecutionToolRetry(placeholder, method, property)
    })
  }

  renderVMSnapshots () {
    this._mountDeferredExecutionTool('renderVMSnapshots', 'vmSnapshotCard', 'vmSnapshotsCard', 'VM snapshots')
  }

  renderTransactionHistory () {
    this._mountDeferredExecutionTool('renderTransactionHistory', 'transactionHistoryCard', 'transactionHistoryCard', 'Transaction history')
  }

  renderZKTeaching () {
    this._mountDeferredExecutionTool('renderZKTeaching', 'zkTeachingCard', 'zkTeachingCard', 'Local ZK educational package')
  }

  renderEncryptedSync () {
    this._mountDeferredExecutionTool('renderEncryptedSync', 'encryptedSyncCard', 'encryptedSyncCard', 'Single-user encrypted sync')
  }

  renderDappWorkbench () {
    const placeholder = this._createCollapsibleModule({
      id: 'dappWorkbenchCard',
      title: 'TRON DApp Workbench',
      content: yo`<div class="small text-muted" role="status" aria-live="polite">${i18nText('Loading…')}</div>`
    })
    this.dappWorkbenchCard = placeholder
    loadDappWorkbenchUiModule().then(({ renderDappWorkbench }) => {
      if (!placeholder.parentNode) return
      const wasExpanded = placeholder.querySelector('[data-id="dappWorkbenchCardToggle"]')?.getAttribute('aria-expanded') === 'true'
      const hadFocus = placeholder.contains(document.activeElement)
      const card = renderDappWorkbench.call(this)
      placeholder.parentNode.replaceChild(card, placeholder)
      if (this.dappWorkbenchCard === placeholder) this.dappWorkbenchCard = card
      if (wasExpanded) this._setCollapsibleModuleExpanded('dappWorkbenchCard', true)
      if (hadFocus) card.querySelector('[data-id="dappWorkbenchCardToggle"]')?.focus()
    }).catch((error) => {
      const status = placeholder.querySelector('[data-id="dappWorkbenchCardBody"] [role="status"]')
      if (status) status.replaceChildren(i18nText('DApp workbench could not be loaded: {error}', { error: error.message || error }))
      this._offerExecutionToolRetry(placeholder, 'renderDappWorkbench', 'dappWorkbenchCard')
    })
  }

  renderContainer () {
    this.container = yo`<div class="${css.runTabView} run-tab" id="runTabView" data-id="runTabView"></div>`

    var el = yo`
    <div class="list-group list-group-flush">
      ${this.settingsUI.render()}
      ${this.contractDropdownUI.render()}
      ${this.recorderCard.render()}
      ${this.instanceCard}
      ${this.protocolCapabilitiesCard}
      ${this.tronBoxFullNodeCard}
      ${this.vmSnapshotCard}
      ${this.transactionHistoryCard}
      ${this.zkTeachingCard}
      ${this.encryptedSyncCard}
      ${this.dappWorkbenchCard}
    </div>
    `
    this.container.appendChild(el)
    return this.container
  }

  renderInstanceContainer () {
    this.instanceContainer = yo`<div class="${css.instanceContainer}"></div>`

    const clearInstancesButton = yo`
      <button class="btn btn-sm btn-link p-0" type="button" data-id="deployAndRunClearInstances"
        data-i18n-title="Clear instances list and reset recorder" title="Clear instances list and reset recorder"
        onclick=${() => this.event.trigger('clearInstance', [])}>
        <i class="far fa-trash-alt" aria-hidden="true"></i>
        <span class="sr-only">${i18nText('Clear')}</span>
      </button>`

    this.noInstancesText = yo`
      <span class="mx-2 mt-3 alert alert-warning" data-id="deployAndRunNoInstanceText" role="alert"> ${i18nText('Currently you have no contract instances to interact with.')} </span>`

    this.event.register('clearInstance', () => {
      this._pendingDeploymentRecovery?.clear()
      this.instanceContainer.innerHTML = '' // clear the instances list
      this.instanceContainer.appendChild(this.noInstancesText)
    })

    this.instanceContainer.appendChild(this.noInstancesText)
    this.instanceCard = this._createCollapsibleModule({
      id: 'deployedContractsCard',
      title: 'Deployed Contracts',
      actions: [clearInstancesButton],
      content: this.instanceContainer
    })
  }

  renderSettings () {
    if (this.settingsUI && this.settingsUI.destroy) this.settingsUI.destroy()
    this.settingsUI = new SettingsUI(this.blockchain, this.networkModule)

    this.settingsUI.event.register('clearInstance', () => {
      this.event.trigger('clearInstance', [])
    })
  }

  renderDropdown (udappUI, fileManager, compilersArtefacts, config, editor, logCallback) {
    const dropdownLogic = new DropdownLogic(compilersArtefacts, config, editor, this)
    this.contractDropdownUI = new ContractDropdownUI(this.blockchain, dropdownLogic, logCallback, this)

    this._onCurrentFileChanged = this.contractDropdownUI.changeCurrentFile.bind(this.contractDropdownUI)
    this._registerExternalListener(fileManager.events, 'currentFileChanged', this._onCurrentFileChanged, 'render')

    // When the last file closes, compile-tab resets its artifacts — the Deploy
    // & Run contract list must follow, or it keeps offering a stale compilation
    // the compiler no longer shows (TC-CMP-010 / TC-IX-CMP-002).
    this._onNoFileSelected = (context) => {
      if (context?.reason === 'navigation') {
        this.contractDropdownUI.changeCurrentFile('')
        return
      }
      this.contractDropdownUI.updateCompiledContracts(false)
      this._scanCompilerProtocolRequirements(null)
    }
    this._registerExternalListener(fileManager.events, 'noFileSelected', this._onNoFileSelected, 'render')

    dropdownLogic.event.register('newlyCompiled', (success, data, source, compiler) => {
      this._scanCompilerProtocolRequirements(success ? compiler : null)
    })
    this._scanCompilerProtocolRequirements(compilersArtefacts.__last)

    this.contractDropdownUI.event.register('clearInstance', () => {
      const noInstancesText = this.noInstancesText
      if (noInstancesText.parentNode) { noInstancesText.parentNode.removeChild(noInstancesText) }
    })
    this.contractDropdownUI.event.register('newContractABIAdded', (abi, address, name = '<at address>') => {
      this.instanceContainer.appendChild(udappUI.renderInstanceFromABI(abi, address, name))
      this._setCollapsibleModuleExpanded('deployedContractsCard', true)
    })
    this.contractDropdownUI.event.register('newContractInstanceAdded', (contractObject, address, value) => {
      this.instanceContainer.appendChild(udappUI.renderInstance(contractObject, address, value))
      this._setCollapsibleModuleExpanded('deployedContractsCard', true)
    })
  }

  renderRecorder (udappUI, fileManager, config, logCallback) {
    this.recorderCount = yo`<span>0</span>`

    const recorder = new Recorder(this.blockchain)
    recorder.event.register('recorderCountChange', (count) => {
      this.recorderCount.innerText = count
    })
    this.event.register('clearInstance', recorder.clearAll.bind(recorder))
    this.event.register('clearInstance', recorder.clearAddressBook.bind(recorder))

    this.recorderInterface = new RecorderUI(this.blockchain, fileManager, recorder, logCallback, config, this.compilersArtefacts)

    this.recorderInterface.event.register('newScenario', (abi, address, contractName) => {
      var noInstancesText = this.noInstancesText
      if (noInstancesText.parentNode) { noInstancesText.parentNode.removeChild(noInstancesText) }
      this.instanceContainer.appendChild(udappUI.renderInstanceFromABI(abi, address, contractName))
      this._setCollapsibleModuleExpanded('deployedContractsCard', true)
    })

    this.recorderInterface.render()
    const updateReplayButton = () => this.recorderInterface.updateReplayButton()
    this._registerExternalListener(fileManager.events, 'currentFileChanged', updateReplayButton, 'render')
    this._registerExternalListener(fileManager.events, 'noFileSelected', updateReplayButton, 'render')
    this._registerExternalListener(recorder.event, 'replayStarted', updateReplayButton, 'render')
    this._registerExternalListener(recorder.event, 'replayEnded', updateReplayButton, 'render')
    this._registerExternalListener(recorder.event, 'cleared', updateReplayButton, 'render')
  }

  renderRecorderCard () {
    const collapsedView = yo`
      <div class="d-flex flex-column">
        <div class="ml-2 badge badge-pill badge-primary" data-i18n-title="The number of recorded transactions" title="The number of recorded transactions">${this.recorderCount}</div>
      </div>`

    // Address book: contracts created by recorded/replayed transactions. The
    // section element is created once and mutated in place (same pattern as
    // the recorderCount badge), so it stays current across expand/collapse.
    const addressBookEntries = yo`<div data-id="recorderAddressBookEntries"></div>`
    const addressBookSection = yo`
      <div class="mt-2 pt-2 border-top" data-id="recorderAddressBook" style="display: none">
        <div class="${css.recorderDescription}" data-i18n-title="Contracts created by the recorded or replayed transactions" title="Contracts created by the recorded or replayed transactions">${i18nText('Deployed contracts')}</div>
        ${addressBookEntries}
      </div>`
    const renderAddressBook = (book) => {
      addressBookSection.style.display = book && book.length ? 'block' : 'none'
      addressBookEntries.innerHTML = ''
      ;(book || []).forEach((entry) => {
        const address = util.addressToBase58(entry.address)
        // both name and address must be allowed to shrink/truncate or a long
        // contract name pushes the address and copy icon out of the sidebar
        const copyIcon = copyToClipboard(() => address, 'Copy the deployed address')
        copyIcon.classList.add('flex-shrink-0')
        addressBookEntries.appendChild(yo`
          <div class="d-flex align-items-center" data-id="recorderAddressBookEntry">
            <span class="mr-1 font-weight-bold text-truncate" style="min-width: 0" data-id="recorderAddressBookName" title="${entry.name}">${entry.name}</span>
            <span class="text-truncate" style="min-width: 0" data-id="recorderAddressBookAddress" title="${address}">${address}</span>
            ${copyIcon}
          </div>`)
      })
    }
    // Deploy flow: per-step status of the last scenario replay. Rows are
    // created on replayStarted and updated in place; a failed step stops the
    // flow there; later rows are explicitly marked as not run.
    const deployFlowSteps = yo`<div data-id="recorderDeployFlowSteps"></div>`
    const deployFlowSummary = yo`<div class="small mt-1" data-id="recorderDeployFlowSummary" role="status"></div>`
    const deployFlowSection = yo`
      <div class="mt-2 pt-2 border-top" data-id="recorderDeployFlow" style="display: none">
        <div class="${css.recorderDescription}" data-i18n-title="Per-step result of the last scenario replay" title="Per-step result of the last scenario replay">${i18nText('Deploy flow')}</div>
        ${deployFlowSteps}
        ${deployFlowSummary}
      </div>`
    const stepIcons = {
      pending: 'far fa-circle text-muted',
      running: 'fas fa-spinner fa-spin',
      success: 'fas fa-check text-success',
      failed: 'fas fa-times text-danger',
      'not-run': 'fas fa-minus text-muted'
    }
    let deployFlowRows = []
    const resetDeployFlow = () => {
      deployFlowSection.style.display = 'none'
      deployFlowSteps.innerHTML = ''
      deployFlowSummary.replaceChildren()
      deployFlowRows = []
    }

    const recorder = this.recorderInterface.recorder
    recorder.event.register('replayStarted', (steps) => {
      resetDeployFlow()
      deployFlowSection.style.display = 'block'
      deployFlowRows = steps.map((step) => {
        const label = step.type === 'constructor' ? i18nText('Deploy {name}', { name: step.contractName || '' }) : (step.name || step.type)
        const row = yo`
          <div class="d-flex align-items-center px-1" data-id="recorderDeployFlowStep" data-status="pending">
            <i class="mr-1 ${stepIcons.pending}" aria-hidden="true"></i>
            <span class="text-truncate" style="min-width: 0">${step.index + 1}. ${label}</span>
          </div>`
        deployFlowSteps.appendChild(row)
        return row
      })
    })
    recorder.event.register('replayStepUpdated', (index, status, error) => {
      const row = deployFlowRows[index]
      if (!row || !stepIcons[status]) return
      row.setAttribute('data-status', status)
      row.querySelector('i').className = `mr-1 ${stepIcons[status]}`
      if (status === 'failed') {
        row.classList.add('alert-danger', 'font-weight-bold')
        if (error) row.title = error
      }
    })
    recorder.event.register('replayEnded', (error, result) => {
      if (!result || !deployFlowRows.length) return
      for (const row of deployFlowRows) {
        if (row.getAttribute('data-status') !== 'pending') continue
        row.setAttribute('data-status', 'not-run')
        row.querySelector('i').className = `mr-1 ${stepIcons['not-run']}`
        row.appendChild(yo`<span class="small text-muted ml-1">${i18nText('Not run')}</span>`)
      }
      deployFlowSummary.replaceChildren(error
        ? i18nText('Replay stopped at step {step}/{total}. {remaining} step(s) not run. Reason: {reason}', {
          step: result.failedIndex === null ? result.completed : result.failedIndex + 1,
          total: result.total,
          remaining: Math.max(0, result.total - result.completed - (result.failedIndex === null ? 0 : 1)),
          reason: uiErrorMessage(error)
        })
        : i18nText('Replay completed: {count}/{total} steps.', { count: result.completed, total: result.total }))
    })
    this.event.register('clearInstance', resetDeployFlow)

    recorder.event.register('addressBookUpdated', renderAddressBook)
    renderAddressBook(recorder.getAddressBook())

    // Bridge to TronBox: download the recorded flow as a ready-to-migrate
    // TronBox project (complementary export, not an in-browser CLI).
    const exportTronboxButton = yo`
      <button class="btn btn-sm btn-secondary mt-2 align-self-start" data-id="recorderExportTronbox"
        data-i18n-title="Download this deploy flow as a TronBox project (contracts, migrations, network config)" title="Download this deploy flow as a TronBox project (contracts, migrations, network config)"
        onclick=${() => this.recorderInterface.exportTronboxProject()}> ${i18nText('Export to TronBox')} </button>`

    const expandedView = yo`
      <div class="d-flex flex-column">
        <div class="${css.recorderDescription} mt-2"> ${i18nText('Transactions created in JavaScript VM (Tron) can be replayed in Injected TronWeb. Transactions created in Injected TronWeb cannot be replayed in JavaScript VM (Tron) yet.')} </div>
        <div class="${css.transactionActions}">
          ${this.recorderInterface.recordButton}
          ${this.recorderInterface.runButton}
        </div>
        <div class="${css.recorderDescription} small">${i18nText('Save records to JSON, then select that file to replay.')}</div>
        ${deployFlowSection}
        ${addressBookSection}
        ${exportTronboxButton}
      </div>`

    this.recorderCard = new Card({}, {}, { title: i18nText('Transactions recorded'), collapsedView: collapsedView })
    this.recorderCard.event.register('expandCollapseCard', (arrow, body, status) => {
      body.innerHTML = ''
      status.innerHTML = ''
      if (arrow === 'down') {
        status.appendChild(collapsedView)
        body.appendChild(expandedView)
      } else if (arrow === 'up') {
        status.appendChild(collapsedView)
      }
    })
  }

  render () {
    this._clearRenderSubscriptions()
    this.instanceCard = null
    this.udappUI = new UniversalDAppUI(this.blockchain, this.logCallback)
    this.blockchain.resetAndInit(this.config, {
      getReviewContext: () => this.fileManager._getReviewModeState(),
      getAddress: (cb) => {
        let called = false
        const cbOnce = (err, res) => {
          if (called) return
          called = true
          cb(err, res)
        }
        ;(async () => {
          // Read from the active Settings instance rather than a document-wide
          // jQuery id lookup. Provider switches can leave a stale/hidden
          // #txorigin node around briefly; selecting that node returned
          // undefined even while the visible VM account selector was ready.
          let selectedAddress
          try { selectedAddress = this.settingsUI && this.settingsUI.getSelectedAccount() } catch (e) {
            const accountSelect = document.querySelector('#runTabView #txorigin')
            selectedAddress = accountSelect && accountSelect.value
          }
          if (this.blockchain.getProvider() !== 'injected') {
            if (selectedAddress) return cbOnce(null, selectedAddress)
            try {
              const accounts = await this.blockchain.getAccounts()
              if (accounts && accounts[0]) return cbOnce(null, accounts[0])
            } catch (e) { return cbOnce(e) }
            return cbOnce(new Error('No account is available in the selected environment.'))
          }

          try {
            const accounts = await this.blockchain.getAccounts()
            if (accounts && accounts[0]) return cbOnce(null, accounts[0])
          } catch (e) {
            this.settingsUI.clearAccountsList()
          }

          this.settingsUI.setExecutionContext({ context: 'injected' }, async (error) => {
            if (error) {
              const normalized = walletProviderAdapter.normalizeWalletError(error)
              return cbOnce(normalized.message)
            }
            await this.settingsUI.fillAccountsList()
            try {
              const accounts = await this.blockchain.getAccounts()
              if (accounts && accounts[0]) return cbOnce(null, accounts[0])
            } catch (e) {
              this.settingsUI.clearAccountsList()
              const normalized = walletProviderAdapter.normalizeWalletError(e)
              return cbOnce(normalized.message)
            }
            cbOnce(walletProviderAdapter.WALLET_ERROR_MESSAGES.WALLET_DISCONNECTED)
          })
        })().catch((error) => cbOnce(error))
      },
      getValue: (cb) => {
        let called = false
        const cbOnce = (err, res) => {
          if (called) return
          called = true
          cb(err, res)
        }
        ;(async () => {
          try {
            const validationError = await this.settingsUI.validateTrxBalance()
            if (validationError) return cbOnce(validationError)

            cbOnce(null, this.settingsUI.getValueInSunBN().toString(10))
          } catch (e) {
            cbOnce(e)
          }
        })()
      },
      getGasLimit: (cb) => {
        let called = false
        const cbOnce = (err, res) => {
          if (called) return
          called = true
          cb(err, res)
        }
        try {
          const validationError = this.settingsUI.validateValueExtend('gasLimit')
          if (validationError) return cbOnce(validationError)

          cbOnce(null, '0x' + new BN($('#gasLimit').val(), 10).toString(16))
        } catch (e) {
          cbOnce(e.message)
        }
      },
      getExtendValue: (cb, { explicitPayment = false } = {}) => {
        let called = false
        const cbOnce = (err, res) => {
          if (called) return
          called = true
          cb(err, res)
        }
        ;(async () => {
          try {
            // Programmatic callers supply a complete approved payment pair.
            // Hidden manual tokens are unrelated; fees/energy still apply.
            let validationError
            if (!explicitPayment) {
              validationError = await this.settingsUI.validateTrc10Fields()
              if (validationError) return cbOnce(validationError)
            }

            for (const field of ['userFeePer', 'originEnergy']) {
              validationError = this.settingsUI.validateValueExtend(field)
              if (validationError) return cbOnce(validationError)
            }

            const tokenIdValue = new BN(explicitPayment ? '0' : String($('#tokenId').val() || '0'), 10)
            const tokenValueValue = new BN(explicitPayment ? '0' : String($('#tokenValue').val() || '0'), 10)

            const tokenId = '0x' + tokenIdValue.toString(16)
            const tokenValue = '0x' + tokenValueValue.toString(16)
            const userFeePercentage = new BN($('#userFeePer').val(), 10).toNumber()
            const originEnergyLimit = new BN($('#originEnergy').val(), 10).toNumber()

            cbOnce(null, {
              tokenId,
              tokenValue,
              userFeePercentage,
              originEnergyLimit
            })
          } catch (e) {
            cbOnce(e.message)
          }
        })()
      },
      getDeploymentCompatibilityContext: () => this._deploymentCompatibilityContext(),
      validateDeploymentCompatibility: (data, cb, cancelState, expiresAt) => this._validateDeploymentCompatibility(data, cb, cancelState, expiresAt),
      confirmAutomaticLibraryDeployment: async (plan, assertCurrent) => (await loadDeploymentCompatibility()).confirmAutomaticLibraryDeployment(plan, assertCurrent)
    })
    this.renderInstanceContainer()
    this.renderSettings()
    this.renderProtocolCapabilities()
    this.renderTronBoxFullNodeIntegration()
    this.renderVMSnapshots()
    this.renderTransactionHistory()
    this.renderZKTeaching()
    this.renderEncryptedSync()
    this.renderDappWorkbench()
    this.renderDropdown(this.udappUI, this.fileManager, this.compilersArtefacts, this.config, this.editor, this.logCallback)
    this.renderRecorder(this.udappUI, this.fileManager, this.config, this.logCallback)
    this.renderRecorderCard()

    const addPluginProvider = (profile) => {
      if (profile.kind === 'provider') {
        ((profile, app) => {
          const web3Provider = {
            async sendAsync (payload, callback) {
              try {
                const result = await app.call(profile.name, 'sendAsync', payload)
                callback(null, result)
              } catch (e) {
                callback(e)
              }
            }
          }
          app.blockchain.addProvider({ name: profile.displayName, provider: web3Provider })
        })(profile, this)
      }
    }
    const removePluginProvider = (profile) => {
      if (profile.kind === 'provider') this.blockchain.removeProvider(profile.displayName)
    }
    this._addPluginProvider = (profile) => addPluginProvider(profile)
    this._removePluginProvider = (profile) => removePluginProvider(profile)
    this.on('manager', 'pluginActivated', this._addPluginProvider)
    this.on('manager', 'pluginDeactivated', this._removePluginProvider)
    // A deployed-instance card is bound to the workspace (and network) it was
    // created in; switching workspace must clear them — otherwise the old
    // workspace's instances stay visible and the user can fire transactions at a
    // stale address/network. Mirrors compile-tab resetting results on switch.
    this._onWorkspaceChanged = () => {
      // Engine keeps one callback per plugin/event. Invalidate here, rather
      // than subscribing from DropdownLogic and replacing this cleanup.
      ;(this.contractDropdownUI?.dropdownLogic || this._aiDL)?.invalidateCompilation()
      this.event.trigger('clearInstance', [])
      this._refreshExecutionPanels(true)
      this._clearPublishedDeployment('workspace-changed')
      this.dappWorkbenchCard?.resetProject?.()
    }
    this.on('filePanel', 'setWorkspace', this._onWorkspaceChanged)
    this._managerEventSubscriptionsRegistered = true
    const container = this.renderContainer()
    this._requestProtocolCapabilities(false).catch((error) => console.debug('[udapp] protocol capability refresh failed:', error))
    return container
  }

  onDeactivation () {
    this._protocolCapabilityRequestId++
    this.disconnectTronBoxHelper()
    this._clearManagerEventSubscriptions()
    this._removeExternalListeners()
    if (this.settingsUI && this.settingsUI.destroy) this.settingsUI.destroy()
    this._onNewTransaction = null
    this._onContractDeploymentStarted = null
    this._onContractDeploymentCompleted = null
    this._onBlockchainContextChanged = null
    this._onBlockchainNetworkStatus = null
    this._onWorkspaceChanged = null
    this._onCurrentFileChanged = null
    this._addPluginProvider = null
    this._removePluginProvider = null
  }
}
