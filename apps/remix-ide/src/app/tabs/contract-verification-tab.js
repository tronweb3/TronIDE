/*
 * Modifications Copyright © 2022 TronIDE
 * Licensed under the Apache License, Version 2.0
 */

import { ViewPlugin } from '@remixproject/engine-web'
import * as packageJson from '../../../../../package.json'
import { TronWeb } from 'tronweb'

const { uiMessage, t } = require('../../../../../libs/remix-ui/i18n')
const { uiError, uiErrorMessage, joinUiMessages, englishMessage } = require('../../../../../libs/remix-ui/i18n/messages')
const { html: yo, i18nText } = require('../../../../../libs/remix-ui/i18n/dom')
const { helpTooltip } = require('../../../../../libs/remix-ui/helper-tooltip')
const csjs = require('csjs-inject')
const globalRegistry = require('../../global/registry')
const sha256 = require('crypto-js/sha256')
const hexEncoding = require('crypto-js/enc-hex')
const { imports: sourceImports } = require('../lib/solidity-source-scanner')
const modalDialog = require('../ui/modaldialog')
const { readHistoryArray, clearHistoryArray } = require('../lib/verification-history-storage')
const PACKAGE_HISTORY_KEY = 'tronide.contractVerification.history'
const {
  VERIFICATION_STATUS,
  createTronVerificationHistoryEntry,
  listTronVerificationHistory,
  upsertTronVerificationHistory,
  clearTronVerificationHistory
} = require('../lib/tron-verification-history')

// Keep the network selector in the initial plugin shell, but load the bytecode
// transport/comparison code only when a user actually runs verification. This
// keeps the production cold-start bundle below its application-owned budget.
const TRON_NETWORKS = Object.freeze({
  mainnet: Object.freeze({ id: 'mainnet', label: 'Mainnet', rpc: 'https://api.trongrid.io/jsonrpc' }),
  nile: Object.freeze({ id: 'nile', label: 'Nile', rpc: 'https://nile.trongrid.io/jsonrpc' }),
  shasta: Object.freeze({ id: 'shasta', label: 'Shasta', rpc: 'https://api.shasta.trongrid.io/jsonrpc' })
})
const NETWORK_ALIASES = Object.freeze({ main: 'mainnet', mainnet: 'mainnet', nile: 'nile', shasta: 'shasta' })
let contractVerifierPromise

function normalizeNetwork (value) {
  const id = NETWORK_ALIASES[String(value || '').trim().toLowerCase()]
  return id && TRON_NETWORKS[id] ? id : ''
}

function loadContractVerifier () {
  if (!contractVerifierPromise) {
    contractVerifierPromise = import(/* webpackChunkName: "tron-contract-verifier" */ '../lib/tron-contract-verifier').catch(() => {
      // A failed download is not a permanent module result. Let the next
      // explicit verification action load the chunk again without a reload.
      contractVerifierPromise = null
      const error = uiError('Verification tools could not load. Try again.')
      error.code = 'VERIFICATION_MODULE_LOAD_FAILED'
      throw error
    })
  }
  return contractVerifierPromise
}

function isValidTronAddress (address) {
  if (!address || typeof address !== 'string') return false
  try {
    return TronWeb.isAddress(address)
  } catch (error) {
    console.debug('[contractVerification] TronWeb.isAddress threw for', address, error)
    return false
  }
}

function formatVerificationTimestamp (value) {
  const date = new Date(value)
  if (!value || Number.isNaN(date.getTime())) return 'Unknown time'
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')} ${String(date.getUTCHours()).padStart(2, '0')}:${String(date.getUTCMinutes()).padStart(2, '0')}:${String(date.getUTCSeconds()).padStart(2, '0')} UTC`
}

function verificationStatusLabel (status) {
  return {
    __proto__: null,
    pending: 'Package ready',
    submitted: 'Comparison requested',
    verified: 'Verified',
    failed: 'Failed or not found',
    'metadata-differs': 'Metadata differs',
    unknown: 'Unknown'
  }[status] || 'Unknown'
}

const icon = 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="%23888" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l7 3v5c0 4.6-2.8 8.2-7 10-4.2-1.8-7-5.4-7-10V6l7-3z"/><path d="M8.8 12.2l2.1 2.1 4.4-5"/><path d="M8.5 17h7" opacity=".55"/></svg>'

const profile = {
  name: 'contractVerification',
  displayName: 'Contract Verification',
  // `aiCheckVerification` is a read-only FullNode bytecode comparison used by
  // the AI assistant's check_verification tool; no upload or transaction.
  methods: ['aiCheckVerification', 'aiPrepareVerification', 'aiListVerificationHistory', 'aiClearVerificationHistory', 'showChecklist'],
  events: [],
  icon,
  description: 'Compile and verify TRON contract source against on-chain bytecode.',
  kind: 'analysis',
  location: 'sidePanel',
  documentation: 'https://developers.tron.network/docs/tron-ide',
  version: packageJson.version
}

const css = csjs`
  .container {
    /* Use text tokens: --secondary is a surface color, not readable copy. */
    color: var(--ai-text, currentColor);
    padding: 0 12px 24px;
  }
  .intro {
    position: relative;
    overflow: hidden;
    border: 1px solid var(--light);
    background: var(--body-bg);
    border-radius: 6px;
    padding: 12px 12px 12px 14px;
    margin-bottom: 12px;
  }
  .intro::before {
    content: '';
    position: absolute;
    inset: 0 auto 0 0;
    width: 3px;
    background: #C8302D;
  }
  .introHeader {
    display: flex;
    align-items: center;
    gap: 9px;
    margin-bottom: 7px;
  }
  .introIcon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 26px;
    width: 26px;
    height: 26px;
    border-radius: 50%;
    background: rgba(200, 48, 45, .14);
    color: #E05B58;
    font-size: 14px;
    font-weight: 700;
  }
  .introEyebrow {
    color: var(--ai-text, currentColor);
    font-size: 10px;
    font-weight: 600;
    letter-spacing: .08em;
    line-height: 1.2;
    text-transform: uppercase;
  }
  .introTitle {
    color: var(--ai-title, currentColor);
    font-size: 14px;
    font-weight: 600;
    line-height: 1.25;
  }
  .introCopy {
    color: var(--ai-title, currentColor);
    font-size: 12px;
    line-height: 1.45;
  }
  .form {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .statusBlock {
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  .statusLabel {
    color: var(--ai-text, currentColor);
    font-size: 10px;
    font-weight: 600;
    letter-spacing: .06em;
    text-transform: uppercase;
  }
  .section {
    display: flex;
    flex-direction: column;
    gap: 10px;
    border: 1px solid var(--light);
    border-radius: 6px;
    background: var(--body-bg);
    padding: 12px;
  }
  .sectionHeader {
    display: flex;
    align-items: flex-start;
    gap: 9px;
    border-bottom: 1px solid var(--light);
    padding-bottom: 9px;
  }
  .stepNumber {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 24px;
    width: 24px;
    height: 24px;
    border: 1px solid rgba(200, 48, 45, .45);
    border-radius: 50%;
    background: rgba(200, 48, 45, .1);
    color: #E05B58;
    font-size: 11px;
    font-weight: 700;
  }
  .sectionHeading {
    min-width: 0;
  }
  .sectionTitle {
    color: var(--ai-title, currentColor);
    font-size: 13px;
    font-weight: 600;
    line-height: 1.3;
  }
  .sectionDescription {
    color: var(--ai-text, currentColor);
    font-size: 11px;
    line-height: 1.4;
    margin-top: 2px;
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: 5px;
    font-size: 11px;
    font-weight: 600;
    letter-spacing: .02em;
    color: var(--ai-text, currentColor);
  }
  .input,
  .select {
    box-sizing: border-box;
    min-height: 36px;
    border: 1px solid var(--light);
    border-radius: 4px;
    background: var(--ai-input, #35384C);
    color: var(--ai-input-text, currentColor);
    padding: 8px 10px;
    width: 100%;
    font-size: 12px;
    font-weight: 400;
    letter-spacing: normal;
  }
  .input::placeholder {
    color: var(--ai-text, currentColor);
    opacity: .8;
  }
  .input:focus,
  .select:focus {
    border-color: #C8302D;
    background: var(--ai-input, #35384C);
    color: var(--ai-input-text, currentColor);
    outline: 1px solid rgba(200, 48, 45, .25);
  }
  .select:disabled,
  .input:disabled {
    cursor: not-allowed;
    opacity: .65;
  }
  .actionGrid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
  }
  .actionWide {
    grid-column: 1 / -1;
  }
  .button,
  .linkButton {
    box-sizing: border-box;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 100%;
    min-height: 34px;
    border: 1px solid var(--light);
    border-radius: 4px;
    background: var(--body-bg);
    color: var(--ai-title, currentColor);
    padding: 7px 8px;
    cursor: pointer;
    font-size: 12px;
    line-height: 1.25;
    text-align: center;
    text-decoration: none;
  }
  .button:hover,
  .linkButton:hover {
    border-color: #C8302D;
    color: #C8302D;
    text-decoration: none;
  }
  .button:focus-visible,
  .linkButton:focus-visible,
  .guideSummary:focus-visible {
    outline: 2px solid rgba(200, 48, 45, .55);
    outline-offset: 2px;
  }
  .primaryButton {
    border-color: #C8302D;
    background: #C8302D;
    color: #fff;
    font-weight: 600;
  }
  .primaryButton:hover {
    border-color: #E05B58;
    background: #E05B58;
    color: #fff;
  }
  .button:disabled {
    border-color: var(--light);
    background: var(--body-bg);
    color: var(--secondary);
    cursor: not-allowed;
    opacity: .5;
  }
  .status {
    border: 1px solid var(--light);
    border-left: 3px solid var(--secondary);
    border-radius: 4px;
    background: var(--body-bg);
    padding: 9px 10px;
    min-height: 0;
    font-size: 12px;
    line-height: 1.45;
    color: var(--ai-text, currentColor);
    word-break: break-word;
  }
  .status[data-status="ready"] {
    border-color: #28a745;
    color: var(--ai-title, currentColor);
  }
  .status[data-status="error"] {
    border-color: #dc3545;
    color: #dc3545;
  }
  .status[data-status="loading"] {
    border-color: #4C8BF5;
  }
  .note {
    color: var(--ai-text, currentColor);
    font-size: 11px;
    line-height: 1.45;
  }
  .hint {
    border-left: 2px solid var(--secondary);
    padding-left: 8px;
  }
  .subgroup {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .subgroup + .subgroup {
    border-top: 1px solid var(--light);
    padding-top: 10px;
  }
  .subgroupTitle {
    color: var(--ai-title, currentColor);
    font-size: 12px;
    font-weight: 600;
  }
  .subgroupDescription {
    color: var(--ai-text, currentColor);
    font-size: 11px;
    line-height: 1.4;
    margin-top: -4px;
  }
  .noteCallout {
    border-radius: 4px;
    background: rgba(127, 127, 127, .09);
    padding: 8px 9px;
  }
  .guide {
    border: 1px solid var(--light);
    border-radius: 6px;
    background: var(--body-bg);
  }
  .guideSummary {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 11px 12px;
    color: var(--ai-title, currentColor);
    cursor: pointer;
    font-size: 12px;
    font-weight: 600;
    list-style: none;
  }
  .guideSummary::-webkit-details-marker {
    display: none;
  }
  .guideSummary::after {
    content: '+';
    color: var(--ai-text, currentColor);
    font-size: 16px;
    font-weight: 400;
  }
  .guide[open] .guideSummary::after {
    content: '−';
  }
  .guideContent {
    border-top: 1px solid var(--light);
    padding: 10px 12px 12px;
  }
  .checklist {
    padding: 0 0 0 18px;
    margin: 0;
    color: var(--ai-text, currentColor);
    font-size: 11px;
    line-height: 1.5;
  }
  .checklist li {
    margin: 4px 0;
  }
  .scopeNote {
    border-left: 2px solid var(--light);
    padding-left: 9px;
  }
  .historyTitle {
    color: var(--ai-title, currentColor);
    font-weight: 600;
    margin-bottom: 6px;
  }
  .historyList {
    display: flex;
    flex-direction: column;
    gap: 5px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .historyItem {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 2px;
    border-top: 1px solid var(--light);
    padding-top: 5px;
  }
  .historyItem > span {
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .historyTime {
    color: var(--ai-text, currentColor);
    font-size: 10px;
  }
  .metadataCard {
    border: 1px solid var(--light);
    background: var(--body-bg);
    border-radius: 4px;
    padding: 10px;
    color: var(--ai-text, currentColor);
    font-size: 12px;
    line-height: 1.5;
  }
  .metadataCard strong {
    color: var(--ai-title, currentColor);
  }
  .metadataGrid {
    display: grid;
    grid-template-columns: minmax(90px, auto) minmax(0, 1fr);
    gap: 4px 10px;
    margin: 8px 0;
  }
  .metadataValue {
    color: var(--ai-title, currentColor);
    overflow-wrap: anywhere;
  }
`

export class ContractVerificationTab extends ViewPlugin {
  constructor (blockchain = null) {
    super(profile)
    this.blockchain = blockchain
    this.el = null
    this.state = {
      network: '',
      contractAddress: '',
      status: 'Compile and select the deployed main contract, then choose its network before comparing runtime bytecode.',
      statusType: 'idle',
      workspaceReady: false,
      compiling: false,
      compileNeedsSuccess: false,
      sourceStale: false,
      checking: false,
      checkContext: '',
      contractSelection: '',
      packageText: '',
      packageFingerprint: '',
      packageContext: '',
      flattenText: '',
      flattenName: '',
      flattenFingerprint: ''
    }
    this._compileTimeout = null
    this._compileRunStarted = false
    this._compileTarget = ''
    this._compileWorkspace = ''
    this._compileSourceHash = ''
    this._sourceRevision = 0
    this._verificationEvidence = null
    this._onSourceEdited = () => {
      this._sourceRevision++
      if (this.hasEditedSources(this.getLatestCompilation())) this.markSourcesStale()
    }
    this._onSourceSaved = () => {
      const compilation = this.getLatestCompilation()
      if (compilation && !this.state.compiling) this.ensureFreshCompilation(compilation).catch(() => {})
    }
    this._statusRequestId = 0
    this._verificationRequestId = 0
    this._acceptCompilerEvents = false
    this._active = false
    this._workspaceName = ''
    this._workspaceEventsRegistered = false
    this._savedFlatten = null
    this._compilerEventsRegistered = false
    this._onSidePanelFocusChanged = (name) => {
      if (name === profile.name) this.resetScrollPosition()
    }
    this._onCompilationFinished = (finishedTarget, source) => {
      // Plugin event registration replays its remembered value synchronously.
      // Ignore that replay, then match a panel compile by target, workspace and
      // source content so an older/timed-out job cannot complete a newer one.
      if (!this._acceptCompilerEvents) return
      const eventSourceHash = this.compilationSourceHash(source, finishedTarget)
      const startedHere = this.state.compiling && this._compileRunStarted &&
        this.sameCompileTarget(finishedTarget, this._compileTarget) &&
        this._compileWorkspace === this._workspaceName &&
        !!eventSourceHash && eventSourceHash === this._compileSourceHash
      if (this.state.compiling && this._compileRunStarted && !startedHere) return
      if (!startedHere && this.state.compileNeedsSuccess) return
      if (startedHere) {
        this.state.compiling = false
        this._compileRunStarted = false
        this.clearCompileTimeout()
        this.clearCompileIdentity()
      }
      // Compiler artefacts are populated by another compilationFinished
      // consumer. Defer this read by one task so the picker sees that freshly
      // stored result regardless of listener registration order.
      setTimeout(() => {
        // A compile started from this panel replaces the workflow's selected
        // input, so discard outputs made from an older compilation. For an
        // external compile, reconcile the picker and generated previews against
        // the new compiler artifact. The overwrite flow keeps its own scoped
        // snapshot instead of exempting every same-named flattened path.
        const compilation = this.getLatestCompilation()
        if (startedHere && compilation) this.state.compileNeedsSuccess = false
        this.state.sourceStale = false
        this._verificationEvidence = null
        if (startedHere) this.clearGeneratedArtifacts({ preserveSelection: true })
        else this.reconcileGeneratedArtifacts(compilation)
        if (startedHere) {
          if (compilation && compilation.deployable) {
            this.state.status = uiMessage('Compiled {file}. {contract} is selected and ready to flatten.', { file: compilation.fileName, contract: compilation.contractName })
            this.state.statusType = 'ready'
          } else if (compilation) {
            this.state.status = 'Compilation finished, but it contains only interfaces or abstract contracts. Compile the deployed implementation contract.'
            this.state.statusType = 'error'
          } else {
            this.state.status = 'Compilation finished, but no Solidity contract artifact was found.'
            this.state.statusType = 'error'
          }
        }
        this._onSourceSaved()
        this.update()
        if (!this._active && !this.state.compiling) {
          this.unregisterCompilerEvents()
          this.unregisterWorkspaceEvents()
        }
      }, 0)
    }
    this._onCompilationFailed = (data, failedTarget, source, context) => {
      if (!this._acceptCompilerEvents) return
      // Ignore a remembered failure replayed by the plugin engine when this
      // listener is first registered. It only belongs to this workflow after
      // compileCurrentFile has set the in-progress flag.
      if (!this.state.compiling || !this._compileRunStarted) return
      const eventSourceHash = this.compilationSourceHash(source, failedTarget)
      const hasCompileContext = !!failedTarget || !!eventSourceHash
      if (hasCompileContext && (!this.sameCompileTarget(failedTarget, this._compileTarget) || !eventSourceHash || eventSourceHash !== this._compileSourceHash || this._compileWorkspace !== this._workspaceName)) return
      this.state.compiling = false
      this._compileRunStarted = false
      this.clearCompileIdentity()
      this.clearCompileTimeout()
      this.setStatus(context?.compilerLoadFailure
        ? 'The compiler could not be loaded. Wait for recovery or select an available compiler, then compile again.'
        : 'Compilation failed. Fix the Solidity compiler errors, then compile again.', 'error')
      if (!this._active) {
        this.unregisterCompilerEvents()
        this.unregisterWorkspaceEvents()
      }
    }
    this._onWorkspaceChanged = (workspace) => this.applyWorkspaceContext(workspace)
    this.tronNetworks = TRON_NETWORKS
  }

  render () {
    if (this.el) return this.el
    this.el = this.renderComponent()
    return this.el
  }

  async showChecklist () {
    this._checklistOpen = true
    this.update()
    // Run after selection's existing scroll reset; keep ordinary panel-open
    // behavior unchanged and focus the existing keyboard-accessible summary.
    await new Promise(resolve => window.requestAnimationFrame(resolve))
    if (!this._active) return
    const details = this.el?.querySelector('[data-id="contractVerificationPackageChecklist"]')?.closest('details')
    details?.querySelector('summary')?.focus()
    details?.scrollIntoView?.({ block: 'nearest' })
  }

  onActivation () {
    this._active = true
    this.state.workspaceReady = false
    this.reconcileGeneratedArtifacts(this.getLatestCompilation())
    this.registerCompilerEvents()
    if (!this._workspaceEventsRegistered) {
      this.on('filePanel', 'setWorkspace', this._onWorkspaceChanged)
      this.on('editor', 'contentChanged', this._onSourceEdited)
      this.on('fileManager', 'fileSaved', this._onSourceSaved)
      this.on('fileManager', 'fileRemoved', this._onSourceSaved)
      this.on('fileManager', 'fileRenamed', this._onSourceSaved)
      this._workspaceEventsRegistered = true
    }
    this.off('sidePanel', 'focusChanged')
    this.on('sidePanel', 'focusChanged', this._onSidePanelFocusChanged)
    this.update()
    this.resetScrollPosition()
    this.refreshWorkspaceContext().then((ready) => {
      if (!ready && this._active) this.setStatus('Could not determine the current workspace. Verification output actions stay disabled.', 'error')
      else { this._onSourceSaved(); this.update() }
    })
  }

  resetScrollPosition () {
    window.requestAnimationFrame(() => {
      if (this._active && this.el) this.el.scrollTop = 0
    })
  }

  onDeactivation () {
    this._active = false
    this.off('sidePanel', 'focusChanged')
    // Keep compiler tracking alive while a panel-started compile is in flight;
    // otherwise reopening the panel could start a second compile and attribute
    // the first job's completion to it.
    if (!this.state.compiling) {
      this.unregisterCompilerEvents()
      this.unregisterWorkspaceEvents()
    }
    if (this.state.checking) {
      this.state.checking = false
      this.state.checkContext = ''
      this._statusRequestId++
      if (!this.state.compiling) {
        this.state.status = 'On-chain verification stopped when the panel closed. Run the check again.'
        this.state.statusType = 'idle'
      }
    }
  }

  registerCompilerEvents () {
    if (this._compilerEventsRegistered) return
    this._acceptCompilerEvents = false
    this.on('solidity', 'compilationFinished', this._onCompilationFinished)
    this.on('solidity', 'compilationFailed', this._onCompilationFailed)
    this._compilerEventsRegistered = true
    this._acceptCompilerEvents = true
  }

  unregisterCompilerEvents () {
    if (!this._compilerEventsRegistered) return
    this.off('solidity', 'compilationFinished')
    this.off('solidity', 'compilationFailed')
    this._acceptCompilerEvents = false
    this._compilerEventsRegistered = false
  }

  unregisterWorkspaceEvents () {
    if (!this._workspaceEventsRegistered) return
    this.off('filePanel', 'setWorkspace')
    this.off('editor', 'contentChanged')
    this.off('fileManager', 'fileSaved')
    this.off('fileManager', 'fileRemoved')
    this.off('fileManager', 'fileRenamed')
    this._workspaceEventsRegistered = false
  }

  workspaceName (workspace) {
    return typeof workspace === 'string' ? workspace : (workspace && workspace.name) || ''
  }

  applyWorkspaceContext (workspace) {
    const name = this.workspaceName(workspace)
    if (!name) return
    const changed = !!this._workspaceName && name !== this._workspaceName
    this._workspaceName = name
    this.state.workspaceReady = true
    if (!changed) return
    this._historyVisibleCount = 8
    if (this.state.compiling) {
      this.state.compiling = false
      this._compileRunStarted = false
      this.clearCompileTimeout()
      this.clearCompileIdentity()
    }
    this._savedFlatten = null
    this._verificationEvidence = null
    this._sourceRevision++
    this.clearGeneratedArtifacts()
    this.state.compileNeedsSuccess = true
    this.state.checking = false
    this.state.checkContext = ''
    this._statusRequestId++
    this.setStatus('Workspace changed. Use “Compile current .sol” here before generating verification outputs.', 'idle')
    if (!this._active && !this.state.compiling) {
      this.unregisterCompilerEvents()
      this.unregisterWorkspaceEvents()
    }
  }

  async refreshWorkspaceContext () {
    try {
      const workspace = await this.call('filePanel', 'getCurrentWorkspace')
      this.applyWorkspaceContext(workspace)
      return !!this.workspaceName(workspace)
    } catch (error) {
      this.state.workspaceReady = false
      console.debug('[contractVerification] could not read current workspace', error)
      return false
    }
  }

  async getCurrentWorkspaceName () {
    try {
      const workspace = await this.call('filePanel', 'getCurrentWorkspace')
      this.applyWorkspaceContext(workspace)
      return this.workspaceName(workspace)
    } catch (error) {
      this.state.workspaceReady = false
      console.debug('[contractVerification] could not resolve workspace for flattened source', error)
      return ''
    }
  }

  getTarget (network = this.state.network) {
    const id = normalizeNetwork(network)
    return id ? this.tronNetworks[id] : null
  }

  update () {
    if (this.el) yo.update(this.el, this.renderComponent())
  }

  setStatus (status, statusType = 'idle') {
    this.state.status = status
    this.state.statusType = statusType
    this.update()
  }

  _setHistoryStorageError (operation, error) {
    this._historyStorageErrors = this._historyStorageErrors || {}
    if (error) this._historyStorageErrors[operation] = error
    else delete this._historyStorageErrors[operation]
    this._historyStorageError = Object.keys(this._historyStorageErrors).length > 0
  }

  _displayHistory (entries, operation, fields) {
    // Never rewrite untrusted stored metadata just to keep recovery reachable.
    const visible = entries.filter(item => item && typeof item === 'object' && !Array.isArray(item) &&
      (fields || !item.address || typeof item.address === 'string') &&
      !(fields ? fields.map(field => item[field]) : Object.values(item)).some(value => value && typeof value === 'object'))
    this._setHistoryStorageError(operation, visible.length === entries.length ? null : { code: 'VERIFICATION_HISTORY_INVALID_DATA' })
    return visible
  }

  savePackageHistory (packageText) {
    try {
      const packageData = JSON.parse(packageText)
      const history = readHistoryArray(PACKAGE_HISTORY_KEY, { recover: true })
      const next = {
        network: packageData.network,
        contractAddress: packageData.contractAddress,
        contractName: packageData.contractName,
        compilerVersion: packageData.compilerVersion,
        generatedAt: packageData.generatedAt
      }
      const distinct = history.filter((item) => !(item && item.network === next.network && item.contractAddress === next.contractAddress && item.contractName === next.contractName && item.compilerVersion === next.compilerVersion))
      window.localStorage.setItem(PACKAGE_HISTORY_KEY, JSON.stringify([next].concat(distinct).slice(0, 5)))
      this._setHistoryStorageError('packages.write', null)
      this._setHistoryStorageError('packages.read', null)
      return true
    } catch (error) {
      this._setHistoryStorageError('packages.write', error)
      console.debug('[contractVerification] failed to persist package history', error)
      return false
    }
  }

  getPackageHistory () {
    try {
      // Retain original storage bytes until an explicit Clear. Invalid members
      // must not prevent opening the panel that contains the recovery action.
      return this._displayHistory(readHistoryArray(PACKAGE_HISTORY_KEY), 'packages.read', ['contractName', 'network', 'contractAddress', 'generatedAt'])
    } catch (error) {
      this._setHistoryStorageError('packages.read', error)
      return []
    }
  }

  clearPackageHistory () {
    if (!window.confirm(t('Clear recent verification exports? This does not change any contract or source.'))) return false
    try {
      clearHistoryArray(PACKAGE_HISTORY_KEY)
      this._setHistoryStorageError('packages.read', null)
      this._setHistoryStorageError('packages.write', null)
      this.update()
      return true
    } catch (error) {
      this._setHistoryStorageError('packages.write', error)
      this.update()
      return false
    }
  }

  _recordVerificationHistory (input = {}) {
    try {
      const compilation = input.compilation || this.getLatestCompilation()
      const preview = this.getPackagePreview()
      const entry = createTronVerificationHistoryEntry({
        ...input,
        workspace: this._workspaceName,
        network: input.network || this.state.network,
        address: input.address || this.state.contractAddress,
        contractName: input.contractName || compilation?.contractName || preview?.contractName,
        sourceFile: input.sourceFile || compilation?.fileName || preview?.sourceFile,
        sourceFingerprint: input.sourceFingerprint || this.state.packageFingerprint || null,
        compilerVersion: input.compilerVersion || compilation?.compilerVersion || preview?.compilerVersion,
        optimizer: input.optimizer !== undefined ? input.optimizer : preview?.optimization?.enabled,
        nodeEndpoint: input.nodeEndpoint || null,
        verificationMode: input.verificationMode || 'local-runtime-bytecode-match'
      })
      const saved = upsertTronVerificationHistory(entry)
      this._setHistoryStorageError('tasks.write', saved ? null : new Error('Local verification history is unavailable.'))
      if (saved) this._setHistoryStorageError('tasks.read', null)
      return saved ? entry : null
    } catch (error) {
      this._setHistoryStorageError('tasks.write', error)
      console.debug('[contractVerification] failed to persist verification task history', error)
      return null
    }
  }

  getVerificationHistory (filters = {}) {
    try {
      // Stored history is untrusted display metadata. Keep the original bytes
      // for recovery while omitting entries that could break the only Clear UI.
      return this._displayHistory(listTronVerificationHistory(filters), 'tasks.read')
    } catch (error) { this._setHistoryStorageError('tasks.read', error); return [] }
  }

  clearVerificationHistory () {
    const ok = typeof window !== 'undefined' && typeof window.confirm === 'function'
      ? window.confirm(t('Clear local on-chain verification task history? This does not change any contract or source.'))
      : true
    if (!ok) return false
    return this._clearVerificationHistory()
  }

  _clearVerificationHistory () {
    const cleared = clearTronVerificationHistory()
    this._setHistoryStorageError('tasks.write', cleared ? null : new Error('Local verification history could not be cleared.'))
    if (cleared) {
      this._historyVisibleCount = 8
      this._setHistoryStorageError('tasks.read', null)
    }
    this.update()
    return cleared
  }

  contractChoiceId (fileName, contractName) {
    return `${encodeURIComponent(fileName)}::${encodeURIComponent(contractName)}`
  }

  hasDeployableBytecode (contract) {
    const bytecode = contract && contract.evm && contract.evm.bytecode && contract.evm.bytecode.object
    return typeof bytecode === 'string' && bytecode.replace(/^0x/, '').length > 0
  }

  getCompilationChoices (contracts) {
    const choices = []
    for (const fileName of Object.keys(contracts || {})) {
      for (const contractName of Object.keys(contracts[fileName] || {})) {
        const contract = contracts[fileName][contractName]
        choices.push({
          id: this.contractChoiceId(fileName, contractName),
          fileName,
          contractName,
          contract,
          deployable: this.hasDeployableBytecode(contract)
        })
      }
    }
    return choices
  }

  getLatestCompilation (usePanelSelection = true) {
    const artefacts = globalRegistry.get('compilersartefacts')
    const compilerData = artefacts && artefacts.api && artefacts.api.get ? artefacts.api.get('__last') : null
    if (!compilerData || !compilerData.getContracts) return null
    const contracts = compilerData.getContracts() || {}
    const source = compilerData.getSourceCode ? compilerData.getSourceCode() : {}
    const choices = this.getCompilationChoices(contracts)
    if (!choices.length) return null

    // A compilation often enumerates imported interfaces before the user's
    // actual contract (for example IERC1155Errors). Prefer a deployable contract
    // defined in a root source file, then any deployable contract. Once the user
    // explicitly selects a contract, keep that exact artifact for package and
    // flatten operations.
    const sources = source && source.sources ? source.sources : {}
    const roots = this.findSourceRoots(sources)
    const requested = usePanelSelection && choices.find((choice) => choice.id === this.state.contractSelection && choice.deployable)
    const selected = requested || choices.find((choice) => choice.deployable && roots.includes(choice.fileName)) || choices.find((choice) => choice.deployable) || choices[0]
    return {
      compilerVersion: compilerData.languageversion,
      contractName: selected.contractName,
      fileName: selected.fileName,
      contract: selected.contract,
      selection: selected.id,
      deployable: selected.deployable,
      choices,
      contracts,
      asts: compilerData.getAsts ? compilerData.getAsts() : {},
      source
    }
  }

  selectContract (selection) {
    this.state.contractSelection = selection
    this._verificationEvidence = null
    this.state.checkContext = ''
    this.state.checking = false
    this._statusRequestId++
    // These artifacts describe one exact compiled contract. Never leave a
    // previous contract's metadata or flattened preview visible after switching.
    this.state.packageText = ''
    this.state.packageFingerprint = ''
    this.state.packageContext = ''
    this.state.flattenText = ''
    this.state.flattenName = ''
    this.state.flattenFingerprint = ''
    this.setStatus('Contract selection changed. Preview or download a fresh flattened Solidity file and settings reference.', 'idle')
  }

  clearGeneratedArtifacts ({ preserveSelection = false } = {}) {
    if (!preserveSelection) this.state.contractSelection = ''
    this.state.packageText = ''
    this.state.packageFingerprint = ''
    this.state.packageContext = ''
    this.state.flattenText = ''
    this.state.flattenName = ''
    this.state.flattenFingerprint = ''
  }

  clearCompileTimeout () {
    if (!this._compileTimeout) return
    clearTimeout(this._compileTimeout)
    this._compileTimeout = null
  }

  hashText (value) {
    const text = String(value || '')
    let hash = 2166136261
    for (let i = 0; i < text.length; i++) {
      hash ^= text.charCodeAt(i)
      hash = Math.imul(hash, 16777619)
    }
    return (hash >>> 0).toString(16)
  }

  normalizeCompileTarget (value) {
    return String(value || '').replace(/^browser\//, '').replace(/^\/+/, '')
  }

  sameCompileTarget (left, right) {
    return this.normalizeCompileTarget(left) === this.normalizeCompileTarget(right)
  }

  compilationSourceHash (source, target) {
    const sources = source && source.sources ? source.sources : {}
    const key = Object.keys(sources).find((fileName) => this.sameCompileTarget(fileName, target || (source && source.target)))
    const entry = key && sources[key]
    return entry && typeof entry.content === 'string' ? this.hashText(entry.content) : ''
  }

  clearCompileIdentity () {
    this._compileTarget = ''
    this._compileWorkspace = ''
    this._compileSourceHash = ''
  }

  currentSourcePath (path) {
    const manager = globalRegistry.get && globalRegistry.get('filemanager')?.api
    return manager?.fileProviderOf(path)?.getPathFromUrl(path) || path
  }

  hasEditedSources (compilation) {
    const editor = globalRegistry.get && globalRegistry.get('editor')?.api
    if (!editor || !compilation) return false
    const sources = compilation.source?.sources || {}
    return Object.keys(sources).some(path => {
      const sessionPath = Object.keys(editor.sessions || {}).find(key => this.sameCompileTarget(key, this.currentSourcePath(path)))
      const current = sessionPath && editor.get(sessionPath)
      return typeof current === 'string' && current !== sources[path].content
    })
  }

  markSourcesStale () {
    const alreadyStale = this.state.sourceStale
    this.state.sourceStale = true
    this._verificationRequestId++
    this.clearPackageReference()
    this.clearFlattenedOutput()
    this._verificationEvidence = null
    this.state.checkContext = ''
    this.state.checking = false
    this._statusRequestId++
    if (!alreadyStale) this.setStatus('Source changed. Compile current .sol again before verifying or exporting.', 'error')
    else this.update()
  }

  async ensureFreshCompilation (compilation, currentCompilation = compilation) {
    const revision = this._sourceRevision
    const workspace = this._workspaceName
    const fingerprint = this.getCompilationFingerprint(currentCompilation)
    const sources = compilation?.source?.sources || {}
    let unchanged = !this.hasEditedSources(compilation)
    for (const [path, source] of Object.entries(sources)) {
      try {
        if (await this.call('fileManager', 'readFile', this.currentSourcePath(path)) !== source.content) unchanged = false
      } catch (error) { unchanged = false }
    }
    if (workspace !== this._workspaceName || fingerprint !== this.getCompilationFingerprint(this.getLatestCompilation())) {
      throw uiError('Compilation or workspace changed. Try again with the current contract.')
    }
    if (!unchanged || revision !== this._sourceRevision || this.hasEditedSources(compilation)) {
      this.markSourcesStale()
      throw uiError('Source changed. Compile current .sol again before verifying or exporting.')
    }
    this.state.sourceStale = false
    return compilation
  }

  getCompilationFingerprint (compilation) {
    if (!compilation) return ''
    const sources = compilation.source && compilation.source.sources ? compilation.source.sources : {}
    const sourceText = Object.keys(sources).sort().map((fileName) => `${fileName}\n${(sources[fileName] && sources[fileName].content) || ''}`).join('\n---\n')
    const contractText = compilation.contract && compilation.contract.metadata
      ? compilation.contract.metadata
      : JSON.stringify(compilation.contract || {})
    return [compilation.compilerVersion || '', this.hashText(compilation.selection || this.contractChoiceId(compilation.fileName || '', compilation.contractName || '')), this.hashText(sourceText), this.hashText(contractText)].join(':')
  }

  getPackageContext () {
    return `${this.state.network}:${String(this.state.contractAddress || '').trim()}`
  }

  clearPackageReference () {
    this.state.packageText = ''
    this.state.packageFingerprint = ''
    this.state.packageContext = ''
  }

  clearFlattenedOutput () {
    this.state.flattenText = ''
    this.state.flattenName = ''
    this.state.flattenFingerprint = ''
  }

  reconcileGeneratedArtifacts (compilation = this.getLatestCompilation()) {
    const fingerprint = this.getCompilationFingerprint(compilation)
    let changed = false
    if (this.state.packageText && (this.state.packageFingerprint !== fingerprint || this.state.packageContext !== this.getPackageContext())) {
      this.clearPackageReference()
      changed = true
    }
    if (this.state.flattenText && this.state.flattenFingerprint !== fingerprint) {
      this.clearFlattenedOutput()
      changed = true
    }
    if (changed) {
      this.state.status = 'Compilation or verification inputs changed. Generate fresh outputs before copying, downloading, or saving.'
      this.state.statusType = 'idle'
    }
    return changed
  }

  setNetwork (network) {
    const normalized = normalizeNetwork(network)
    if (!normalized || normalized === this.state.network) return
    this.state.network = normalized
    this._verificationEvidence = null
    const invalidated = !!this.state.packageText || this.state.checking || !!this.state.checkContext
    this.clearPackageReference()
    this.state.checkContext = ''
    this.state.checking = false
    this._statusRequestId++
    if (invalidated) {
      this.state.status = 'Network changed. Run the on-chain comparison and regenerate the verification package for this network.'
      this.state.statusType = 'idle'
    }
    this.update()
  }

  setContractAddress (address) {
    const changed = address !== this.state.contractAddress
    this.state.contractAddress = address
    if (!changed) return
    this._verificationEvidence = null
    const invalidated = !!this.state.packageText || this.state.checking || !!this.state.checkContext
    this.clearPackageReference()
    this.state.checkContext = ''
    this.state.checking = false
    this._statusRequestId++
    if (invalidated) {
      this.state.status = 'Contract address changed. Run the on-chain comparison and regenerate the verification package for this address.'
      this.state.statusType = 'idle'
    }
    this.update()
  }

  async compileCurrentFile () {
    if (!this.state.workspaceReady || this.state.compiling || this.state.checking) return
    let currentFile = ''
    // Disable every action immediately. Resolving the current file and waking
    // the compiler are asynchronous, and an old artifact must not remain usable
    // during that preparation window.
    this.state.compiling = true
    this._verificationEvidence = null
    this.state.compileNeedsSuccess = true
    // Keep the selected contract identity, never its stale compiled outputs.
    // getLatestCompilation falls back safely if that identity no longer exists.
    this.clearGeneratedArtifacts({ preserveSelection: true })
    this.setStatus('Preparing the current Solidity file for compilation...', 'loading')
    this.clearCompileTimeout()
    this._compileTimeout = setTimeout(() => {
      if (!this.state.compiling) return
      this.state.compiling = false
      this._compileRunStarted = false
      this.clearCompileIdentity()
      this._compileTimeout = null
      const subject = currentFile ? uiMessage('Compilation of {file}', { file: currentFile }) : uiMessage('Compiler preparation')
      this.setStatus(uiMessage('{subject} did not finish within two minutes. Compile again after the Solidity compiler is available.', { subject }), 'error')
      if (!this._active) {
        this.unregisterCompilerEvents()
        this.unregisterWorkspaceEvents()
      }
    }, 120000)
    try {
      try {
        currentFile = await this.call('fileManager', 'getCurrentFile')
      } catch (error) {
        console.debug('[contractVerification] no current file to compile', error)
      }
      if (!currentFile) throw uiError('Open the deployed contract\'s .sol file in the editor first.')
      if (!/\.sol$/i.test(currentFile)) throw uiError('The current file is not Solidity: {file}', { file: currentFile })
      const workspace = await this.getCurrentWorkspaceName()
      if (!workspace) throw uiError('Could not determine the current workspace. Compilation was not started.')
      // The compiler API reads persisted files, not the Ace buffer. Flush the
      // explicit Compile action before binding its source identity.
      await this.call('fileManager', 'saveCurrentFileChecked')
      if (workspace !== await this.getCurrentWorkspaceName() || currentFile !== await this.call('fileManager', 'getCurrentFile')) throw uiError('Compilation or workspace changed. Try again with the current contract.')
      const sourceText = await this.call('fileManager', 'readFile', currentFile)
      this._compileTarget = currentFile
      this._compileWorkspace = workspace
      this._compileSourceHash = this.hashText(sourceText)

      const compilerActive = await this.call('manager', 'isActive', 'solidity').catch(() => false)
      if (!compilerActive) await this.call('manager', 'activatePlugin', 'solidity')

      this.setStatus(uiMessage('Compiling {file}...', { file: currentFile }), 'loading')
      // The compile API starts an asynchronous solc run; the event handlers
      // above update the picker only after that run succeeds or fails.
      this._compileRunStarted = true
      await this.call('solidity', 'compile', currentFile)
    } catch (error) {
      this.state.compiling = false
      this._compileRunStarted = false
      this.clearCompileIdentity()
      this.clearCompileTimeout()
      this.setStatus(uiErrorMessage(error), 'error')
      if (!this._active) {
        this.unregisterCompilerEvents()
        this.unregisterWorkspaceEvents()
      }
    }
  }

  readCompilationSettings (contract) {
    try {
      const metadata = contract && contract.metadata ? JSON.parse(contract.metadata) : null
      return metadata && metadata.settings ? metadata.settings : {}
    } catch (error) {
      console.debug('[contractVerification] failed to parse contract metadata', error)
      return {}
    }
  }

  // --- Flatten ------------------------------------------------------------
  // Resolve an import spec against the importing file's directory so a './X.sol'
  // / '../lib/Y.sol' maps back to a key in the compiler's resolved sources map.
  resolveImportPath (importerPath, spec, sourceKeys, warnings, warningMessages) {
    const normalize = (p) => {
      const parts = []
      for (const seg of p.split('/')) {
        if (seg === '' || seg === '.') continue
        if (seg === '..') parts.pop()
        else parts.push(seg)
      }
      return parts.join('/')
    }
    // Resolving by basename is ambiguous when two distinct source paths share
    // the same file name: we would silently inline whichever one `find` returns
    // first, which may be the wrong file. Surface a warning in that case.
    const byBasename = (base, exclude) => {
      const matches = sourceKeys.filter((k) => k.endsWith('/' + base) || k === base)
      if (matches.length > 1 && warnings) {
        const distinct = Array.from(new Set(matches))
        const warning = uiMessage('Ambiguous import "{spec}" in {importer}: {count} source files share the basename "{base}" ({paths}). Inlined "{selected}"; verify this is the intended file.', {
          spec, importer: importerPath || exclude, count: distinct.length, base, paths: distinct.join(', '), selected: matches[0]
        })
        const message = englishMessage(warning)
        warnings.push(message)
        if (warningMessages) warningMessages.set(message, warning)
      }
      return matches[0]
    }
    if (spec.startsWith('.')) {
      const dir = importerPath.indexOf('/') >= 0 ? importerPath.slice(0, importerPath.lastIndexOf('/')) : ''
      const resolved = normalize(`${dir}/${spec}`)
      if (sourceKeys.includes(resolved)) return resolved
      // Fallback: match by basename (handles minor path-shape differences).
      const base = resolved.slice(resolved.lastIndexOf('/') + 1)
      return byBasename(base, importerPath) || resolved
    }
    if (sourceKeys.includes(spec)) return spec
    const base = spec.slice(spec.lastIndexOf('/') + 1)
    return byBasename(base, importerPath) || spec
  }

  extractImports (content) {
    return sourceImports(content)
  }

  findSourceRoots (sources, warnings = [], warningMessages) {
    const keys = Object.keys(sources || {})
    const importedBySomeone = new Set()
    for (const key of keys) {
      const content = (sources[key] && sources[key].content) || ''
      for (const spec of this.extractImports(content)) {
        const dependency = this.resolveImportPath(key, spec, keys, warnings, warningMessages)
        if (sources[dependency] && dependency !== key) importedBySomeone.add(dependency)
      }
    }
    return keys.filter((key) => !importedBySomeone.has(key))
  }

  async flattenSources () {
    const compilation = this.getLatestCompilation()
    if (!compilation) {
      throw uiError('Compile a Solidity contract first, then flatten its sources.')
    }
    const sources = compilation.source && compilation.source.sources ? compilation.source.sources : {}
    const keys = Object.keys(sources)
    if (!keys.length) throw uiError('No source files found in the latest compilation.')
    const warnings = []
    const warningMessages = new Map()
    // Flatten from the explicitly selected contract's source file. Falling back
    // to a root is only defensive for malformed/stale compiler artifacts.
    const roots = this.findSourceRoots(sources, warnings, warningMessages)
    const entry = keys.includes(compilation.fileName) ? compilation.fileName : (roots[0] || keys[0])
    // Keep the selected contract name when its source file is the entry. This is
    // important when one file defines multiple contracts.
    const contractsByFile = compilation.contracts || {}
    const entryContracts = contractsByFile[entry] ? Object.keys(contractsByFile[entry]) : []
    const entryContractName = entry === compilation.fileName ? compilation.contractName : (entryContracts[0] || compilation.contractName)

    const { flattenSolidity } = await import(/* webpackChunkName: "solidity-flattener" */ '../lib/solidity-flattener')
    const flattened = flattenSolidity({
      sources,
      asts: compilation.asts,
      compilerVersion: compilation.compilerVersion,
      entry,
      resolveImport: (path, spec) => this.resolveImportPath(path, spec, keys, warnings, warningMessages)
    })
    if (flattened.mixedLicenses) {
      const warning = uiMessage('Source licenses differ. Original licenses are listed per file; no combined license is inferred. Use JSON to keep the originals.')
      warnings.push(englishMessage(warning))
      warningMessages.set(englishMessage(warning), warning)
    }
    const result = { entry, contractName: entryContractName, content: flattened.content, warnings: Array.from(new Set(warnings)) }
    Object.defineProperty(result, 'warningMessages', { value: Array.from(warningMessages.values()) })
    return result
  }

  async flatten () {
    try {
      if (!this.state.workspaceReady || this.state.compileNeedsSuccess || this.state.compiling) throw uiError('Compile the deployed contract successfully in the current workspace before flattening its sources.')
      const compilation = this.getLatestCompilation()
      if (!compilation || !compilation.deployable) throw uiError('Compile and select a deployable Solidity contract before flattening its sources.')
      await this.ensureFreshCompilation(compilation)
      const result = await this.flattenSources()
      await this.ensureFreshCompilation(compilation)
      this.state.flattenText = result.content
      this.state.flattenName = `${result.contractName || 'Contract'}_flat.sol`
      this.state.flattenFingerprint = this.getCompilationFingerprint(compilation)
      const warns = result.warnings || []
      const base = uiMessage('Flattened {file} into a single file. Preview below — copy or save it for source review.', { file: result.entry })
      this.setStatus(warns.length ? uiMessage('{message} Warning: {warnings}', { message: base, warnings: joinUiMessages(result.warningMessages || warns) }) : base, warns.length ? 'idle' : 'ready')
      this.update()
    } catch (error) {
      this.setStatus(uiErrorMessage(error), 'error')
      this.update()
    }
  }

  async copyFlatten () {
    let snapshot = null
    try {
      await this.ensureFreshCompilation(this.getLatestCompilation())
      this.reconcileGeneratedArtifacts()
      if (!this.state.flattenText) await this.flatten()
      if (!this.state.flattenText) return
      snapshot = {
        content: this.state.flattenText,
        fingerprint: this.getCompilationFingerprint(this.getLatestCompilation())
      }
      await navigator.clipboard.writeText(snapshot.content)
      if (snapshot.content !== this.state.flattenText || snapshot.fingerprint !== this.getCompilationFingerprint(this.getLatestCompilation())) return
      this.setStatus('Flattened source copied to clipboard.', 'ready')
    } catch (error) {
      if (snapshot && (snapshot.content !== this.state.flattenText || snapshot.fingerprint !== this.getCompilationFingerprint(this.getLatestCompilation()))) return
      this.setStatus(uiErrorMessage(error), 'error')
    }
  }

  async downloadFlatten () {
    try {
      await this.ensureFreshCompilation(this.getLatestCompilation())
      this.reconcileGeneratedArtifacts()
      if (!this.state.flattenText) await this.flatten()
      if (!this.state.flattenText) return
      const node = document.createElement('a')
      const requestedName = this.state.flattenName || 'Contract_flat.sol'
      node.download = requestedName.replace(/[^a-zA-Z0-9_.-]/g, '_')
      node.rel = 'noopener'
      node.href = URL.createObjectURL(new Blob([this.state.flattenText], { type: 'text/plain;charset=utf-8' }))
      document.body.appendChild(node)
      node.click()
      node.remove()
      setTimeout(function () { URL.revokeObjectURL(node.href) }, 4E4)
      this.setStatus('Flattened Solidity file downloaded. It can be reviewed or shared with the verification package.', 'ready')
    } catch (error) {
      this.setStatus(uiErrorMessage(error), 'error')
    }
  }

  async saveFlatten () {
    try {
      const workspace = await this.getCurrentWorkspaceName()
      if (this.state.compileNeedsSuccess || this.state.compiling) throw uiError('Compile the deployed contract successfully in this workspace before saving a flattened source.')
      const compilation = this.getLatestCompilation()
      // Bind the save intent before regenerating the preview or opening an
      // overwrite confirmation. A Git checkout changes the workspace
      // provider's generation even when the workspace name stays the same, so
      // comparing this context also catches same-workspace branch switches.
      let mutationContext
      try {
        mutationContext = await this.call('fileManager', 'captureWorkspaceMutationContext', 'flattened')
      } catch (error) {
        throw uiError('Could not bind the current workspace version. Nothing was saved.')
      }
      if (!mutationContext || mutationContext.workspace !== workspace || !Number.isInteger(mutationContext.generation)) {
        throw uiError('Could not bind the current workspace version. Nothing was saved.')
      }
      const assertMutationContext = async () => {
        let currentContext
        try {
          currentContext = await this.call('fileManager', 'captureWorkspaceMutationContext', 'flattened')
        } catch (error) {
          throw uiError('Could not re-check the workspace version after confirmation. Nothing was saved.')
        }
        if (!currentContext || currentContext.workspace !== mutationContext.workspace || currentContext.generation !== mutationContext.generation) {
          throw uiError('The workspace or Git branch changed while the save confirmation was open. Nothing was saved.')
        }
      }
      // Keep the last generated source only for the explicit overwrite flow.
      // Copy/download always reconcile against the current compilation, while
      // Save may restore a hand-edited generated file after confirmation.
      const hasFreshPreview = !!(this.state.flattenText && this.state.flattenFingerprint === this.getCompilationFingerprint(compilation))
      const saved = !hasFreshPreview && workspace && this._savedFlatten && this._savedFlatten.workspace === workspace && compilation && compilation.fileName === this._savedFlatten.path
        ? this._savedFlatten
        : null
      if (!saved) {
        await this.ensureFreshCompilation(compilation)
        this.reconcileGeneratedArtifacts(compilation)
        if (!this.state.flattenText) await this.flatten()
        if (!this.state.flattenText) return
      }
      const flattenName = saved ? saved.name : (this.state.flattenName || 'Contract_flat.sol')
      const path = `flattened/${flattenName}`
      const content = saved ? saved.content : this.state.flattenText
      const writeAndOpen = async (expected) => {
        if (!saved) await this.ensureFreshCompilation(compilation)
        await assertMutationContext()
        const currentWorkspace = await this.getCurrentWorkspaceName()
        if (!workspace || currentWorkspace !== workspace) throw uiError('Workspace changed before the flattened source could be saved. Generate it again in the current workspace.')
        const existsNow = await this.call('fileManager', 'exists', path)
        if (!!existsNow !== expected.exists) throw uiError('{path} changed while the save confirmation was open. Nothing was overwritten.', { path })
        if (expected.exists) {
          const contentNow = await this.call('fileManager', 'readFile', path)
          if (contentNow !== expected.content) throw uiError('{path} changed while the save confirmation was open. Nothing was overwritten.', { path })
        }
        await assertMutationContext()
        await this.call('fileManager', 'writeFile', path, content, mutationContext)
        await this.call('fileManager', 'open', path)
        this._savedFlatten = { workspace, path, name: flattenName, content }
        const message = uiMessage('Saved flattened source to {path}.', { path })
        this.setStatus(this.state.sourceStale ? joinUiMessages([message, uiMessage('Source changed. Compile current .sol again before verifying or exporting.')]) : message, 'ready')
      }
      // contractVerification is a native plugin, so fileManager.writeFile no
      // longer prompts. Never silently clobber a flat file the user has edited
      // (v2.3.0 pattern e / DEF-R1-1): confirm the overwrite when the target
      // exists and differs. Identical or absent targets write straight through.
      let exists = false
      try {
        exists = await this.call('fileManager', 'exists', path)
      } catch (error) {
        throw uiError('Could not check whether {path} already exists. Nothing was saved.', { path })
      }
      let existing = null
      if (exists) {
        try {
          existing = await this.call('fileManager', 'readFile', path)
        } catch (error) {
          throw uiError('Could not read the existing {path}. Nothing was overwritten.', { path })
        }
        if (existing !== content) {
          modalDialog(uiMessage('Overwrite {path}?', { path }), yo`
            <div data-id="contractVerificationOverwriteBody">${i18nText('{path} already exists and differs from the freshly flattened source. Overwrite it?', { path })}</div>`,
          { label: 'Overwrite', fn: () => { writeAndOpen({ exists: true, content: existing }).catch((error) => this.setStatus(uiErrorMessage(error), 'error')) } },
          { label: 'Cancel', fn: () => { this.setStatus(uiMessage('Kept the existing {path}; flattened source not saved.', { path }), 'idle') } })
          return
        }
      }
      await writeAndOpen({ exists, content: existing })
    } catch (error) {
      this.setStatus(uiErrorMessage(error), 'error')
    }
  }
  // --------------------------------------------------------------------------

  // Build reference verification metadata JSON for a given address from a
  // compilation object (getLatestCompilation()'s shape). Address-parameterized
  // so both the panel (state.contractAddress) and the AI tool can call it.
  buildVerificationPackage (contractAddress, compilation, network = this.state.network) {
    if (!contractAddress) {
      throw uiError('Enter the deployed TRON contract address before showing or downloading its verification package.')
    }
    if (!isValidTronAddress(contractAddress)) {
      throw uiError('Invalid TRON contract address. Enter a base58check T... or 41... hex address before showing or downloading the verification package.')
    }
    if (!compilation.deployable && !this.hasDeployableBytecode(compilation.contract)) {
      throw uiError('"{name}" has no deployable bytecode. Select the actual deployed main contract, not an interface or abstract contract.', { name: compilation.contractName })
    }
    const settings = { ...this.readCompilationSettings(compilation.contract) }
    // compilationTarget belongs to output metadata, not Standard JSON input.
    delete settings.compilationTarget
    settings.outputSelection = { '*': { '*': ['abi', 'metadata', 'evm.bytecode', 'evm.deployedBytecode'], '': ['ast'] } }
    const sourceFiles = compilation.source && compilation.source.sources ? compilation.source.sources : {}
    const target = this.getTarget(network)
    if (!target) throw uiError('Unsupported TRON network: {network}. Use mainnet, nile, or shasta.', { network })
    return JSON.stringify({
      tool: 'TronIDE Contract Verification',
      schemaVersion: 2,
      network: target.label,
      networkId: target.id,
      contractAddress,
      contractName: compilation.contractName,
      sourceFile: compilation.fileName,
      compilerVersion: compilation.compilerVersion,
      optimization: settings.optimizer || null,
      evmVersion: settings.evmVersion || null,
      libraries: settings.libraries || null,
      standardJsonInput: {
        language: 'Solidity',
        sources: sourceFiles,
        settings
      },
      abi: compilation.contract.abi || [],
      bytecode: compilation.contract.evm && compilation.contract.evm.bytecode ? compilation.contract.evm.bytecode.object : '',
      verificationMode: 'local-runtime-bytecode-match',
      runtimeBytecode: compilation.contract.evm && compilation.contract.evm.deployedBytecode ? compilation.contract.evm.deployedBytecode.object : '',
      runtimeBytecodeReferences: {
        immutableReferences: compilation.contract.evm && compilation.contract.evm.deployedBytecode ? compilation.contract.evm.deployedBytecode.immutableReferences || null : null,
        linkReferences: compilation.contract.evm && compilation.contract.evm.deployedBytecode ? compilation.contract.evm.deployedBytecode.linkReferences || null : null
      },
      nodeEndpoint: target.rpc,
      verificationEvidence: this.getVerificationEvidence(compilation, network, contractAddress),
      generatedAt: new Date().toISOString(),
      note: 'Local verification record. TronIDE compares this compiled runtime with the bytecode returned by the selected TRON FullNode; no explorer upload or API key is required.'
    }, null, 2)
  }

  async createVerificationPackage () {
    if (!this.state.workspaceReady || this.state.compileNeedsSuccess || this.state.compiling) {
      throw uiError('Compile the deployed contract successfully before showing or downloading its verification package.')
    }
    const compilation = this.getLatestCompilation()
    if (!compilation) {
      throw uiError('Compile a Solidity contract first, then show or download its verification package.')
    }
    const context = this.getPackageContext()
    await this.ensureFreshCompilation(compilation)
    if (context !== this.getPackageContext()) throw uiError('Verification inputs changed. Try again.')
    return this.buildVerificationPackage((this.state.contractAddress || '').trim(), compilation)
  }

  setPackageReference (packageText, compilation = this.getLatestCompilation()) {
    this.state.packageText = packageText
    this.state.packageFingerprint = this.getCompilationFingerprint(compilation)
    this.state.packageContext = this.getPackageContext()
    // Preparing files is not a verification attempt and must not replace a
    // previous comparison result or its checked-at timestamp.
    const existing = this.getVerificationHistory({ network: this.state.network, address: this.state.contractAddress, limit: 50 })
      .some(entry => entry.sourceFingerprint === this.state.packageFingerprint)
    // A previous unreadable store also prevented recording this intent. Retry
    // that operation once readable; upsert preserves an existing checked result.
    if (!existing || this._historyStorageErrors?.['tasks.write']) {
      this._recordVerificationHistory({
        status: VERIFICATION_STATUS.PENDING,
        statusMessage: 'Verification package prepared; run the local FullNode bytecode comparison.',
        compilation,
        sourceFingerprint: this.state.packageFingerprint
      })
    }
  }

  getVerificationEvidence (compilation, network, address) {
    const sourceFingerprint = this.getCompilationFingerprint(compilation)
    const evidence = this._verificationEvidence
    if (evidence && evidence.networkId === network && evidence.address === address && evidence.sourceFingerprint === sourceFingerprint) return evidence
    return { status: 'not-checked', networkId: network, address, sourceFingerprint, checkedAt: null }
  }

  getPackagePreview () {
    try {
      return this.state.packageText ? JSON.parse(this.state.packageText) : null
    } catch (error) {
      console.debug('[contractVerification] failed to parse generated settings reference', error)
      return null
    }
  }

  // Build the same package used by the panel for the AI assistant. The package
  // is self-contained: it records the compiler input and runtime artifact that
  // the local verifier compares with a FullNode response.
  // `input`: { address, network, contractName?, sourceFile? }.
  async aiPrepareVerification (input) {
    const opts = (input && typeof input === 'object') ? input : { address: input }
    const address = String(opts.address || '').trim()
    const network = normalizeNetwork(opts.network)
    if (!address) return { ok: false, message: 'Provide the deployed TRON contract address.' }
    if (!isValidTronAddress(address)) return { ok: false, message: 'Invalid TRON address — use a base58 "T..." (34 chars) or a 41... hex address.' }
    const target = this.getTarget(network)
    if (!target) return { ok: false, message: 'Provide the TRON network: mainnet, nile, or shasta.' }
    // The tool's explicit inputs are authoritative. Keep the revealed panel in
    // sync, but do not let an old panel contract selection choose the AI default.
    this.setNetwork(network)
    this.setContractAddress(address)
    const workspace = await this.getCurrentWorkspaceName()
    if (!workspace) return { ok: false, message: 'Could not determine the current workspace. Verification package was not prepared.' }
    if (this.state.compileNeedsSuccess || this.state.compiling) return { ok: false, message: 'Compile the contract successfully before preparing a verification package.' }
    const compilation = this.getLatestCompilation(false)
    if (!compilation) return { ok: false, message: 'Compile the contract first, then prepare the verification package.' }
    let { contractName, contract, fileName } = compilation
    if (opts.contractName) {
      const matches = []
      for (const f of Object.keys(compilation.contracts || {})) {
        if (compilation.contracts[f] && compilation.contracts[f][opts.contractName] && (!opts.sourceFile || opts.sourceFile === f)) matches.push({ contract: compilation.contracts[f][opts.contractName], fileName: f })
      }
      if (!matches.length) {
        const names = Object.keys(compilation.contracts || {}).flatMap((f) => Object.keys(compilation.contracts[f] || {}))
        return { ok: false, message: `No compiled contract named "${opts.contractName}"${opts.sourceFile ? ` in ${opts.sourceFile}` : ''}. Compiled: ${names.join(', ') || '(none)'}.` }
      }
      if (matches.length > 1) return { ok: false, message: `More than one source defines "${opts.contractName}". Provide source_file (${matches.map((match) => match.fileName).join(', ')}).` }
      contractName = opts.contractName; contract = matches[0].contract; fileName = matches[0].fileName
    }
    try {
      const selection = this.contractChoiceId(fileName, contractName)
      const preparedCompilation = { compilerVersion: compilation.compilerVersion, contractName, fileName, contract, source: compilation.source, selection }
      this.state.contractSelection = compilation.selection
      await this.ensureFreshCompilation(compilation)
      const pkg = this.buildVerificationPackage(address, preparedCompilation, network)
      this.state.contractSelection = selection
      this.setPackageReference(pkg, preparedCompilation)
      this.state.status = uiMessage('Verification package prepared for {contract} on {network}. It can be checked directly against the selected FullNode.', { contract: contractName, network: target.label })
      this.state.statusType = 'ready'
      this.update()
      return { ok: true, network: target.label, contractName, compilerVersion: compilation.compilerVersion, verificationMode: 'local-runtime-bytecode-match', package: pkg }
    } catch (e) { return { ok: false, message: (e && e.message) || String(e) } }
  }

  async generatePackage () {
    try {
      const packageText = await this.createVerificationPackage()
      this.setPackageReference(packageText)
      this.savePackageHistory(packageText)
      this.setStatus('Verification package shown below. It contains the source/settings and runtime artifact used by the local FullNode comparison.', 'ready')
    } catch (error) {
      this.setStatus(uiErrorMessage(error), 'error')
    }
  }

  async copyPackage () {
    let snapshot = null
    try {
      const packageText = await this.createVerificationPackage()
      this.setPackageReference(packageText)
      this.savePackageHistory(packageText)
      snapshot = {
        content: packageText,
        context: this.getPackageContext(),
        fingerprint: this.getCompilationFingerprint(this.getLatestCompilation())
      }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(packageText)
        if (snapshot.content !== this.state.packageText || snapshot.context !== this.getPackageContext() || snapshot.fingerprint !== this.getCompilationFingerprint(this.getLatestCompilation())) return
        this.setStatus('Verification package JSON copied. It can be audited or checked again against the selected FullNode.', 'ready')
      } else {
        this.downloadPackage()
      }
    } catch (error) {
      if (snapshot && (snapshot.content !== this.state.packageText || snapshot.context !== this.getPackageContext() || snapshot.fingerprint !== this.getCompilationFingerprint(this.getLatestCompilation()))) return
      this.setStatus(uiErrorMessage(error), 'error')
    }
  }

  async downloadPackage () {
    try {
      const packageText = await this.createVerificationPackage()
      this.setPackageReference(packageText)
      this.savePackageHistory(packageText)
      const node = document.createElement('a')
      node.download = 'tronide-verification-package.json'
      node.rel = 'noopener'
      node.href = URL.createObjectURL(new Blob([packageText], { type: 'application/json' }))
      document.body.appendChild(node)
      node.click()
      node.remove()
      setTimeout(function () { URL.revokeObjectURL(node.href) }, 4E4)
      this.setStatus('Verification package JSON downloaded. It is a local evidence record and does not require an explorer upload.', 'ready')
    } catch (error) {
      this.setStatus(uiErrorMessage(error), 'error')
    }
  }

  activeFullNode (network) {
    if (this.blockchain && typeof this.blockchain.getProvider === 'function' && this.blockchain.getProvider() === 'vm') return null
    let web3 = null
    try { web3 = this.blockchain && typeof this.blockchain.web3 === 'function' ? this.blockchain.web3() : null } catch (error) { console.debug('[contractVerification] active provider unavailable', error) }
    if (!web3 && typeof window !== 'undefined') web3 = window.tronWeb || null
    const fullNode = web3 && web3.fullNode
    if (!fullNode || typeof fullNode.request !== 'function') return null
    const host = String(fullNode.host || '').toLowerCase()
    const hostNetwork = host.includes('nile') ? 'nile' : (host.includes('shasta') ? 'shasta' : (host.includes('trongrid.io') && !host.includes('nile') && !host.includes('shasta') ? 'mainnet' : ''))
    let providerNetwork = ''
    try {
      const status = this.blockchain && typeof this.blockchain.getCurrentNetworkStatus === 'function'
        ? this.blockchain.getCurrentNetworkStatus()
        : null
      const identity = status && status.network
      providerNetwork = normalizeNetwork(identity && (identity.id || identity.name || identity.label))
    } catch (error) { /* fall back to the endpoint hostname below */ }
    // A provider with a host we cannot classify must not silently win over the
    // explicitly selected network. A validated network identity from the
    // active provider is sufficient for custom/private FullNodes; otherwise
    // fall back to that network's official read-only endpoint.
    if (hostNetwork && hostNetwork !== network) return null
    if (!hostNetwork && providerNetwork !== network) return null
    return { fullNode, endpoint: fullNode.host || null, source: 'active-provider' }
  }

  async readOnChainRuntime (address, network) {
    const target = this.getTarget(network)
    if (!target) throw new Error('Select mainnet, nile, or shasta before checking on-chain bytecode.')
    const { fetchRuntimeBytecode } = await loadContractVerifier()
    const active = this.activeFullNode(network)
    const converter = (value) => TronWeb.address.toHex(value)
    if (active) {
      return fetchRuntimeBytecode({
        request: active.fullNode.request.bind(active.fullNode),
        address,
        addressToHex: converter
      }).then((result) => ({ ...result, endpoint: active.endpoint, source: active.source }))
    }
    if (typeof window === 'undefined' || typeof window.fetch !== 'function') throw new Error('No browser fetch implementation is available for the TRON FullNode.')
    return fetchRuntimeBytecode({
      fetchFn: (url, options) => window.fetch(target.rpc, options),
      rpc: target.rpc,
      address,
      addressToHex: converter
    }).then((result) => ({ ...result, endpoint: target.rpc, source: 'official-fullnode' }))
  }

  async verifyCompilationAgainstChain ({ address, network, compilation } = {}) {
    if (!compilation || !compilation.contract) throw new Error('Compile and select the deployed contract before checking its runtime bytecode.')
    const verifier = await loadContractVerifier()
    if (!verifier.extractRuntimeBytecode(compilation.contract)) throw new Error('The selected artifact has no runtime bytecode. Select a deployable implementation contract, not an interface or abstract contract.')
    const onChain = await this.readOnChainRuntime(address, network)
    return { ...verifier.verifyRuntimeBytecode({ contract: compilation.contract, onChainBytecode: onChain.bytecode, network, address }), endpoint: onChain.endpoint, source: onChain.source }
  }

  verificationMessage (result, localized = false) {
    const format = (message, values) => localized ? uiMessage(message, values) : englishMessage(uiMessage(message, values))
    if (!result.found) return format('No contract runtime bytecode was found at {address} on {network}. Check the address and network.', result)
    if (result.verified) {
      return format(result.matchMode === 'exact'
        ? 'Verified locally: the compiled runtime bytecode exactly matches the code on {network}.'
        : 'Verified locally: the compiled runtime bytecode matches the code on {network} after masking linked-library/immutable values.', result)
    }
    if (result.matchMode === 'embedded-metadata') return format('Differences are confined to compiler-shaped metadata regions, including embedded contract data on {network}. Comments or source paths can cause this. This is not proof of executable equality or full source verification.', result)
    if (result.matchMode === 'metadata-only') return format('Executable code matches on {network}, but metadata differs (source paths, comments, or recorded compiler settings). This is not a full source verification.', result)
    return format('Source mismatch on {network} (compiled {expectedLength} bytes, chain {actualLength} bytes). Re-check the compiler, optimizer, libraries, and selected contract.', result)
  }

  recordVerificationResult (result, { sourceFingerprint, statusMessage, compilation } = {}) {
    const status = result && result.verified
      ? VERIFICATION_STATUS.VERIFIED
      : result && result.found === false
        ? VERIFICATION_STATUS.FAILED
        : result && result.ok === false
          ? VERIFICATION_STATUS.UNKNOWN
          : ['metadata-only', 'embedded-metadata'].includes(result?.matchMode) ? VERIFICATION_STATUS.METADATA : VERIFICATION_STATUS.FAILED
    const bytecode = result?.onChainBytecode
    this._verificationEvidence = {
      status: result?.ok === false ? 'unavailable' : (result?.verified ? 'verified' : (['metadata-only', 'embedded-metadata'].includes(result?.matchMode) ? 'metadata-only' : (result?.found ? 'mismatch' : 'not-deployed'))),
      networkId: result?.networkId || this.state.network,
      address: result?.address || this.state.contractAddress,
      sourceFingerprint,
      checkedAt: new Date().toISOString(),
      nodeEndpoint: result?.endpoint || null,
      // The RPC reads latest, not a historical state pinned to a block. Do not
      // imply a block-height/hash guarantee that eth_getCode did not return.
      blockTag: 'latest',
      blockNumber: null,
      verified: result?.verified ?? null,
      found: result?.found ?? null,
      matchMode: result?.matchMode || null,
      reason: result?.reason || result?.message || null,
      dynamicRanges: result?.dynamicRanges || [],
      onChainRuntimeBytecode: typeof bytecode === 'string' ? bytecode : null,
      onChainRuntimeSha256: typeof bytecode === 'string' ? sha256(hexEncoding.parse(bytecode)).toString() : null
    }
    this.clearPackageReference()
    this._recordVerificationHistory({
      compilation,
      network: result?.networkId || this.state.network,
      address: result?.address || this.state.contractAddress,
      status,
      found: result?.found === true ? true : (result?.found === false ? false : null),
      verified: result?.verified === true ? true : (result?.verified === false ? false : null),
      statusMessage: statusMessage || result?.message || this.verificationMessage(result),
      lastCheckedAt: Date.now(),
      sourceFingerprint: sourceFingerprint || this.state.packageFingerprint || null,
      nodeEndpoint: result?.endpoint || null,
      verificationMode: 'local-runtime-bytecode-match'
    })
    return status
  }

  // Programmatic local verification for the AI assistant. It reads only the
  // selected FullNode and compares the compiled runtime artifact; no explorer
  // account, upload, CAPTCHA, or API key is involved.
  async aiCheckVerification (input) {
    const opts = (input && typeof input === 'object') ? input : { address: input }
    const address = String(opts.address || '').trim()
    const network = normalizeNetwork(opts.network)
    if (!address) return { ok: false, message: 'Provide a deployed TRON contract address.' }
    if (!isValidTronAddress(address)) return { ok: false, message: 'Invalid TRON address — use a base58 "T..." (34 chars) or a 41... hex address.' }
    if (!this.getTarget(network)) return { ok: false, message: 'Provide the TRON network: mainnet, nile, or shasta.' }
    this.setNetwork(network)
    this.setContractAddress(address)
    const panelCompilation = this.getLatestCompilation()
    let compilation = panelCompilation
    if (compilation && (opts.contractName || opts.sourceFile)) {
      const choices = this.getCompilationChoices(compilation.contracts || {}).filter(choice => choice.deployable &&
        (!opts.contractName || choice.contractName === opts.contractName) && (!opts.sourceFile || choice.fileName === opts.sourceFile))
      if (choices.length !== 1) return { ok: false, message: choices.length ? 'More than one compiled contract matches. Provide contract_name and source_file.' : 'No compiled contract matches contract_name and source_file.' }
      const selected = choices[0]
      compilation = { ...compilation, contractName: selected.contractName, fileName: selected.fileName, contract: selected.contract, selection: selected.id }
    }
    if (!compilation || this.state.compileNeedsSuccess || this.state.compiling) return { ok: false, message: 'Compile the deployed contract successfully before checking its source.' }
    const requestId = ++this._verificationRequestId
    const sourceFingerprint = this.getCompilationFingerprint(compilation)
    const panelFingerprint = this.getCompilationFingerprint(panelCompilation)
    const isCurrentRequest = () => requestId === this._verificationRequestId && this.state.network === network && String(this.state.contractAddress || '').trim() === address && this.getCompilationFingerprint(this.getLatestCompilation()) === panelFingerprint
    try {
      await this.ensureFreshCompilation(compilation, panelCompilation)
      const result = await this.verifyCompilationAgainstChain({ address, network, compilation })
      await this.ensureFreshCompilation(compilation, panelCompilation)
      if (!isCurrentRequest()) return { ok: false, code: 'STALE_CONTEXT', message: 'Verification finished after the network, address, or source changed; run it again for the current target.' }
      result.message = this.verificationMessage(result)
      this.recordVerificationResult(result, { sourceFingerprint, statusMessage: result.message, compilation })
      return result
    } catch (error) {
      const result = { ok: false, network, networkId: network, address, message: (error && error.message) || String(error) }
      if (isCurrentRequest()) this.recordVerificationResult(result, { sourceFingerprint, compilation })
      return result
    } finally {
      // Refresh an already-open history, including persistence warnings, but
      // never let a late result render into a different verification context.
      if (isCurrentRequest()) this.update()
    }
  }

  async aiListVerificationHistory ({ network, address, status, limit = 20 } = {}) {
    try {
      const entries = listTronVerificationHistory({ network, address, status, limit })
      this._setHistoryStorageError('tasks.read', null)
      this.update()
      return { ok: true, entries }
    } catch (error) {
      this._setHistoryStorageError('tasks.read', error)
      this.update()
      return { ok: false, entries: [], code: error.code || 'VERIFICATION_HISTORY_UNAVAILABLE', message: error.message }
    }
  }

  async aiClearVerificationHistory () {
    const ok = this._clearVerificationHistory()
    return { ok, message: ok ? 'Local on-chain verification task history cleared.' : 'Local verification history could not be cleared.' }
  }

  async checkStatus () {
    if (this.state.checking || this.state.compiling) return
    const target = this.getTarget()
    if (!target) {
      this.setStatus('Select the network where this contract was deployed before checking on-chain bytecode.', 'error')
      return
    }
    const address = this.state.contractAddress.trim()
    if (!address) {
      this.setStatus('Enter a deployed TRON contract address before checking on-chain bytecode.', 'error')
      return
    }
    if (!isValidTronAddress(address)) {
      this.setStatus('Invalid TRON address. Enter a base58check address starting with "T" (34 chars) or a 41... hex address.', 'error')
      return
    }
    const compilation = this.getLatestCompilation()
    if (!compilation || this.state.compileNeedsSuccess || !compilation.deployable) {
      this.setStatus('Compile and select the deployed implementation contract before checking its runtime bytecode.', 'error')
      return
    }
    const network = this.state.network
    const sourceFingerprint = this.getCompilationFingerprint(compilation)
    const requestContext = `${network}:${address}:${sourceFingerprint}`
    const requestId = ++this._statusRequestId
    this.state.checking = true
    this._verificationEvidence = null
    this.clearPackageReference()
    this.state.checkContext = ''
    this.setStatus(uiMessage('Comparing compiled runtime bytecode with the {network} FullNode...', { network: target.label }), 'loading')
    try {
      await this.ensureFreshCompilation(compilation)
      const result = await this.verifyCompilationAgainstChain({ address, network, compilation })
      await this.ensureFreshCompilation(compilation)
      if (requestId !== this._statusRequestId || this.getCompilationFingerprint(this.getLatestCompilation()) !== sourceFingerprint) return
      result.message = this.verificationMessage(result)
      this.state.checkContext = requestContext
      this.recordVerificationResult(result, { sourceFingerprint: this.getCompilationFingerprint(compilation), statusMessage: result.message, compilation })
      this.setStatus(this.verificationMessage(result, true), result.verified ? 'ready' : (['metadata-only', 'embedded-metadata'].includes(result.matchMode) ? 'idle' : 'error'))
    } catch (error) {
      if (requestId !== this._statusRequestId || this.getCompilationFingerprint(this.getLatestCompilation()) !== sourceFingerprint) return
      const result = { ok: false, network, networkId: network, address, message: (error && error.message) || String(error) }
      this.state.checkContext = requestContext
      this.recordVerificationResult(result, { sourceFingerprint: this.getCompilationFingerprint(compilation), statusMessage: result.message, compilation })
      this.setStatus(error && error.code === 'VERIFICATION_MODULE_LOAD_FAILED'
        ? uiErrorMessage(error)
        : uiMessage('Unable to read the {network} FullNode. {error}', { network: target.label, error: result.message }), 'error')
    } finally {
      if (requestId === this._statusRequestId) {
        this.state.checking = false
        this.update()
      }
    }
  }

  renderComponent () {
    const compilation = this.getLatestCompilation()
    const compilationChoices = compilation ? compilation.choices : []
    const hasDeployableContract = compilationChoices.some((choice) => choice.deployable)
    const target = this.getTarget()
    const workflowDisabled = !this.state.workspaceReady || this.state.compiling || this.state.compileNeedsSuccess || this.state.sourceStale || !hasDeployableContract
    const packagePreview = this.getPackagePreview()
    const optimizer = packagePreview && packagePreview.optimization
    const trimmedAddress = this.state.contractAddress.trim()
    const addressInvalid = !!trimmedAddress && !isValidTronAddress(trimmedAddress)
    const addressErrorId = 'contractVerificationAddressError'
    const allVerificationHistory = this.getVerificationHistory({ limit: 50 })
    const packageHistory = this.getPackageHistory()
    const historyErrors = this._historyStorageErrors || {}
    const historyWarning = Object.values(historyErrors).some(error => error.code === 'VERIFICATION_HISTORY_INVALID_DATA')
      ? 'Local verification history contains invalid data. Clear the affected history to restart, or retry saving to retain a recovery copy.'
      : 'Local verification history is unavailable or could not be saved. Keep the exported package and retry after freeing browser storage.'
    const filteredHistory = this._historyCurrentWorkspaceOnly ? allVerificationHistory.filter(item => item.workspace === this._workspaceName) : allVerificationHistory
    const verificationHistory = filteredHistory.slice(0, this._historyVisibleCount || 8)
    return yo`
      <div class=${css.container} data-id="contractVerificationPlugin">
        <div class=${css.intro}>
          <div class=${css.introHeader}>
            <span class=${css.introIcon} aria-hidden="true">✓</span>
            <div>
              <div class=${css.introEyebrow}>${i18nText('FullNode verification')}</div>
              <div class=${css.introTitle}>${i18nText('Verify a deployed contract')}${helpTooltip('Compile locally, read the deployed runtime from a TRON FullNode, and verify the source without an explorer upload.', { dataId: 'verificationIntroHelp' })}</div>
            </div>
          </div>
          <div class=${css.introCopy}>${i18nText('Local bytecode comparison. Does not publish source to an explorer.')}</div>
        </div>
        <div class=${css.form} data-i18n-aria-label="TRON contract verification" aria-label="TRON contract verification">
          <div class=${css.statusBlock}>
            <div class=${css.statusLabel}>${i18nText('Workflow status')}</div>
            <div class=${css.status} data-id="contractVerificationStatusResult" data-status=${this.state.statusType} role="status" aria-live="polite" aria-busy=${this.state.compiling || this.state.checking}>${i18nText(this.state.status)}</div>
          </div>

          <section class=${css.section} data-id="contractVerificationStepCompile">
            <div class=${css.sectionHeader}>
              <span class=${css.stepNumber} aria-hidden="true">1</span>
              <div class=${css.sectionHeading}>
                <div class=${css.sectionTitle}>${i18nText('Compile the deployed source')}${helpTooltip('Use the same implementation contract and compiler configuration as the deployment.')}</div>
              </div>
            </div>
            <label class=${css.field}> ${i18nText('Compiled main contract')} <select class=${css.select} data-id="contractVerificationContractSelect" disabled=${workflowDisabled} onchange=${(event) => this.selectContract(event.target.value)}>
                ${hasDeployableContract
                  ? compilationChoices.map((choice) => yo`<option value=${choice.id} selected=${choice.id === compilation.selection} disabled=${!choice.deployable}>${choice.contractName} — ${choice.fileName}${choice.deployable ? '' : i18nText(' (interface/abstract — no bytecode)')}</option>`)
                  : yo`<option value="">${compilationChoices.length ? i18nText('No deployable contract found') : i18nText('Compile a contract first')}</option>`}
              </select>
            </label>
            <div class=${css.actionGrid}>
              <button class="${css.button} ${css.primaryButton} ${css.actionWide}" data-id="contractVerificationCompileCurrent" disabled=${!this.state.workspaceReady || this.state.compiling || this.state.checking} onclick=${() => this.compileCurrentFile()}>${this.state.compiling ? i18nText('Compiling...') : i18nText('Compile current .sol')}</button>
            </div>
            ${this.state.compileNeedsSuccess && !this.state.compiling
              ? yo`<div class="${css.note} ${css.hint}" data-id="contractVerificationCompileHint">${this.state.statusType === 'error' ? i18nText(this.state.status) : i18nText('No compiled artifact is available for this workspace. Compile the deployed contract before generating verification outputs.')}</div>`
              : (!hasDeployableContract ? yo`<div class="${css.note} ${css.hint}" data-id="contractVerificationCompileHint">${compilationChoices.length ? i18nText('Only interfaces or abstract contracts were compiled. Open and compile the deployed implementation.') : i18nText('No compiled artifact is available. Open and compile the deployed contract.')}</div>` : '')}
          </section>

          <section class=${css.section} data-id="contractVerificationStepStatus">
            <div class=${css.sectionHeader}>
              <span class=${css.stepNumber} aria-hidden="true">2</span>
              <div class=${css.sectionHeading}>
                <div class=${css.sectionTitle}>${i18nText('Verify against the chain')}${helpTooltip('Choose the exact network and compare the selected runtime bytecode with the deployed code.')}</div>
              </div>
            </div>
            <label class=${css.field}> ${i18nText('Network')} <select class=${css.select} data-id="contractVerificationNetworkSelect" onchange=${(event) => this.setNetwork(event.target.value)}>
                <option value="" selected=${!this.state.network} disabled>${i18nText('Select deployed network')}</option>
                ${Object.keys(this.tronNetworks).map((key) => yo`<option value=${key} selected=${this.state.network === key}>${this.tronNetworks[key].label}</option>`)}
              </select>
            </label>
            <label class=${css.field}> ${i18nText('Contract address')} <input class=${css.input} data-id="contractVerificationAddressInput" data-i18n-placeholder="Base58 T... or 41... hex" placeholder="Base58 T... or 41... hex" value=${this.state.contractAddress} aria-invalid=${addressInvalid ? 'true' : 'false'} aria-describedby=${addressInvalid ? addressErrorId : null} oninput=${(event) => this.setContractAddress(event.target.value)} />
            </label>
            ${addressInvalid ? yo`<div id=${addressErrorId} data-id="contractVerificationAddressError" class="text-danger" role="alert">${i18nText('Invalid TRON address. Use a base58 T... address or a 41... hex address.')}</div>` : ''}
            <div class=${css.actionGrid}>
              <button class="${css.button} ${css.primaryButton}" data-id="contractVerificationCheckStatus" disabled=${workflowDisabled || !target || !trimmedAddress || addressInvalid || this.state.checking} onclick=${() => this.checkStatus()}>${this.state.checking ? i18nText('Comparing...') : i18nText('Verify locally')}</button>
              <div class=${css.note} data-id="contractVerificationNodeEndpoint">${target ? i18nText('Read-only source: {endpoint}', { endpoint: target.rpc }) : i18nText('Select a network to choose its official FullNode.')}</div>
            </div>
          </section>

          <section class=${css.section} data-id="contractVerificationStepFiles">
            <div class=${css.sectionHeader}>
              <span class=${css.stepNumber} aria-hidden="true">3</span>
              <div class=${css.sectionHeading}>
                <div class=${css.sectionTitle}>${i18nText('Prepare verification files')}${helpTooltip('Export the source and a portable evidence package for review or repeat verification.')}</div>
              </div>
            </div>
            <div class=${css.subgroup}>
              <div class=${css.subgroupTitle}>${i18nText('Flattened Solidity source')}${helpTooltip('This is the flattened source used for review and reproducible builds.')}</div>
              <div class=${css.actionGrid} data-i18n-aria-label="Flatten sources" aria-label="Flatten sources">
                <button class=${css.button} data-id="contractVerificationFlatten" disabled=${workflowDisabled} onclick=${() => this.flatten()}>${i18nText('Preview source')}</button>
                <button class=${css.button} data-id="contractVerificationCopyFlatten" disabled=${workflowDisabled} onclick=${() => this.copyFlatten()}>${i18nText('Copy source')}</button>
                <button class=${css.button} data-i18n-aria-label="Download flattened .sol" aria-label="Download flattened .sol" data-id="contractVerificationDownloadFlatten" disabled=${workflowDisabled} onclick=${() => this.downloadFlatten()}>${i18nText('Download .sol')}</button>
                <button class=${css.button} data-i18n-aria-label="Save flattened .sol to workspace" aria-label="Save flattened .sol to workspace" data-id="contractVerificationSaveFlatten" disabled=${workflowDisabled} onclick=${() => this.saveFlatten()}>${i18nText('Save to workspace')}</button>
              </div>
            </div>
            <div class=${css.subgroup}>
              <div class=${css.subgroupTitle}>${i18nText('Verification package')}${helpTooltip(joinUiMessages([uiMessage('Includes compiler settings, source input, and the runtime artifact used by the local comparison.'), uiMessage('The package is evidence for a local bytecode comparison; it is never uploaded or sent with credentials.')]), { dataId: 'verificationPackageHelp' })}</div>
              <div class=${css.actionGrid} data-i18n-aria-label="Verification metadata" aria-label="Verification metadata">
                <button class="${css.button} ${css.actionWide}" data-id="contractVerificationGeneratePackage" disabled=${workflowDisabled || !target || !trimmedAddress || addressInvalid || this.state.checking} onclick=${() => this.generatePackage()}>${i18nText('Preview package')}</button>
                <button class=${css.button} data-id="contractVerificationCopyPackage" disabled=${workflowDisabled || !target || !trimmedAddress || addressInvalid || this.state.checking} onclick=${() => this.copyPackage()}>${i18nText('Copy JSON')}</button>
                <button class=${css.button} data-id="contractVerificationDownloadPackage" disabled=${workflowDisabled || !target || !trimmedAddress || addressInvalid || this.state.checking} onclick=${() => this.downloadPackage()}>${i18nText('Download JSON')}</button>
              </div>
            </div>
          ${packagePreview ? yo`
            <div class=${css.metadataCard} data-id="contractVerificationMetadataPreview">
              <strong>${i18nText('Local verification package')}</strong>
              <div data-id="contractVerificationEvidenceStatus">${i18nText('Comparison result')}: ${i18nText(({ verified: 'Verified', 'metadata-only': 'Metadata differs', mismatch: 'Source mismatch', 'not-deployed': 'No deployed contract', unavailable: 'Unavailable', 'not-checked': 'Not checked' })[packagePreview.verificationEvidence?.status] || 'Not checked')}</div>
              <div class=${css.metadataGrid}>
                <span>${i18nText('Network')}</span><span class=${css.metadataValue}>${packagePreview.network || '—'}</span>
                <span>${i18nText('Address')}</span><span class=${css.metadataValue}>${packagePreview.contractAddress || '—'}</span>
                <span>${i18nText('Contract')}</span><span class=${css.metadataValue}>${packagePreview.contractName || '—'} — ${packagePreview.sourceFile || '—'}</span>
                <span>${i18nText('Compiler')}</span><span class=${css.metadataValue}>${packagePreview.compilerVersion || '—'}</span>
                <span>${i18nText('Optimizer')}</span><span class=${css.metadataValue}>${optimizer ? i18nText('{state}{runs}', { state: uiMessage(optimizer.enabled ? 'enabled' : 'disabled'), runs: optimizer.runs !== undefined ? uiMessage(', {count} runs', { count: optimizer.runs }) : '' }) : i18nText('not specified')}</span>
                <span>${i18nText('EVM version')}</span><span class=${css.metadataValue}>${packagePreview.evmVersion || i18nText('default')}</span>
              </div>
              <details>
                <summary>${i18nText('Advanced JSON reference')}</summary>
                <textarea class=${css.input} readonly rows="12" data-id="contractVerificationMetadataText" data-i18n-aria-label="Verification package JSON" aria-label="Verification package JSON" style="width:100%;font-family:monospace;white-space:pre;margin-top:8px">${this.state.packageText}</textarea>
              </details>
            </div>
          ` : ''}
          ${this.state.flattenText ? yo`
            <details class=${css.note} data-id="contractVerificationFlattenPreview" open>
              <summary>${i18nText('Flattened source preview ({file})', { file: this.state.flattenName || 'Contract_flat.sol' })}</summary>
              <textarea class=${css.input} readonly rows="14" data-id="contractVerificationFlattenText" data-i18n-aria-label="Flattened source" aria-label="Flattened source" style="width:100%;font-family:monospace;white-space:pre">${this.state.flattenText}</textarea>
            </details>
          ` : ''}
          </section>

          <details class=${css.guide} open=${!!this._checklistOpen} ontoggle=${event => { this._checklistOpen = event.target.open }}>
            <summary class=${css.guideSummary}>${i18nText('Verification checklist')}</summary>
            <div class=${css.guideContent}>
              <ul class=${css.checklist} data-id="contractVerificationPackageChecklist">
                <li>${i18nText('Compile the exact source that was deployed.')}</li>
                <li>${i18nText('Select the actual deployable main contract — not an imported interface or abstract contract.')}</li>
                <li>${i18nText('Keep the flattened source and package with the exact compiler version, optimizer, VM version, and main contract name.')}</li>
                <li>${i18nText('Run Verify locally and retain the FullNode response as evidence.')}</li>
                <li>${i18nText('A bytecode match proves the selected build matches the deployed runtime; it does not publish source to an explorer.')}</li>
              </ul>
            </div>
          </details>
          ${this._historyStorageError ? yo`<div class="alert alert-warning" role="status" data-id="contractVerificationHistoryWarning">${i18nText(historyWarning)}</div>` : ''}
          ${allVerificationHistory.length || historyErrors['tasks.read'] || historyErrors['tasks.write'] ? yo`
            <div class=${css.note} data-id="contractVerificationTaskHistory">
              <div class="d-flex justify-content-between align-items-center">
                <div class=${css.historyTitle}>${i18nText('Verification task history')}${helpTooltip('Metadata only: no source, credentials, API responses, or signatures are stored.')}</div>
                <button class=${css.linkButton} type="button" data-id="contractVerificationClearHistory" onclick=${() => this.clearVerificationHistory()}>${i18nText('Clear')}</button>
              </div>
              <label class="small d-block mt-1"><input type="checkbox" data-id="contractVerificationHistoryWorkspaceFilter" checked=${!!this._historyCurrentWorkspaceOnly} onchange=${(event) => { this._historyCurrentWorkspaceOnly = event.target.checked; this._historyVisibleCount = 8; this.update() }} /> ${i18nText('Current workspace only')}</label>
              ${!verificationHistory.length ? yo`<div class="small text-muted">${i18nText('No verification history in this workspace.')}</div>` : ''}
              <ul class=${css.historyList}>
                ${verificationHistory.map((item) => yo`
                  <li class=${css.historyItem} data-id="contractVerificationTaskHistoryEntry" data-status=${item.status}>
                    <details>
                      <summary>${item.workspace || i18nText('Unknown workspace')} · ${item.contractName || i18nText('contract')} · ${item.network || i18nText('network')} · ${i18nText(verificationStatusLabel(item.status))}<br /><span title=${item.address || ''}>${item.address ? `${item.address.slice(0, 6)}…${item.address.slice(-6)}` : '—'}</span> · ${item.sourceFingerprint ? this.hashText(item.sourceFingerprint) : '—'}</summary>
                      <div style="overflow-wrap:anywhere;margin-top:6px">
                        <div>${i18nText('Address')}: ${item.address || '—'}</div>
                        <div>${i18nText('Source file')}: ${item.sourceFile || '—'}</div>
                        <div>${i18nText('Compiler')}: ${item.compilerVersion || '—'}</div>
                        <div>${i18nText('Build')}: ${item.sourceFingerprint || '—'}</div>
                        <div>${item.statusMessage || ''}</div>
                      </div>
                    </details>
                    <time class=${css.historyTime} datetime=${Number.isNaN(new Date(item.lastCheckedAt || item.updatedAt).getTime()) ? '' : new Date(item.lastCheckedAt || item.updatedAt).toISOString()}>${formatVerificationTimestamp(item.lastCheckedAt || item.updatedAt)}</time>
                  </li>`)}
              </ul>
              ${filteredHistory.length > verificationHistory.length ? yo`<button type="button" class=${css.linkButton} data-id="contractVerificationShowOlder" onclick=${() => { this._historyVisibleCount = (this._historyVisibleCount || 8) + 8; this.update() }}>${i18nText('Show older records ({shown}/{total})', { shown: verificationHistory.length, total: filteredHistory.length })}</button>` : ''}
            </div>
          ` : ''}
          ${packageHistory.length || historyErrors['packages.read'] || historyErrors['packages.write'] ? yo`
            <details class=${css.note} data-id="contractVerificationPackageHistory">
              <summary class=${css.historyTitle}>${i18nText('Recent exports (not verification results)')}</summary>
              <button class=${css.linkButton} type="button" data-id="contractVerificationClearPackageHistory" onclick=${() => this.clearPackageHistory()}>${i18nText('Clear')}</button>
              <ul class=${css.historyList}>
                ${packageHistory.map((item) => yo`
                  <li class=${css.historyItem}>
                    <span>${item.contractName || i18nText('contract')} · ${item.network || i18nText('network')}<br />${item.contractAddress || '—'}</span>
                    <time class=${css.historyTime} datetime=${item.generatedAt || ''}>${formatVerificationTimestamp(item.generatedAt)}</time>
                  </li>`)}
              </ul>
            </details>
          ` : ''}
          <div class="${css.note} ${css.scopeNote}">${i18nText('Verification is performed locally against a read-only TRON FullNode. TronIDE does not upload source, store API keys, or depend on an explorer receipt.')}<br />${i18nText('The result is reproducible evidence, not a public source publication record.')}</div>
        </div>
      </div>
    `
  }
}

export default ContractVerificationTab
