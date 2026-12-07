/* Copyright 2026 [TronIDE]. Licensed under the Apache License, Version 2.0. */

// The TronBox/FullNode card is a post-shell enhancement.  Keep its labels,
// event handlers, and DOM bookkeeping out of the initial RunTab bundle while
// leaving a small, fully safe placeholder in the first paint.  This module
// never executes a project command; it only calls the already-authenticated
// RunTab methods.

import './tronbox-fullnode-locales'
import { uiMessage } from '../../../../../libs/remix-ui/i18n/runtime'
import { html as yo, i18nText } from '../../../../../libs/remix-ui/i18n/dom'

export const renderFullNodeWizardState = (instance) => {
  const state = instance._fullNodeWizardState || {}
  let hasNode = false
  try { hasNode = instance.blockchain.getProvider() !== 'vm' && Boolean(instance.blockchain.web3()?.fullNode) } catch (error) {}
  if (instance.fullNodeWizardRefresh) instance.fullNodeWizardRefresh.disabled = !hasNode || state.status === 'checking'
  if (instance.fullNodeWizardStatus) {
    const status = state.status || 'idle'
    instance.fullNodeWizardStatus.dataset.status = status
    instance.fullNodeWizardStatus.className = `badge badge-pill ${status === 'ready' ? 'badge-success' : status === 'checking' ? 'badge-info' : status === 'timeout' || status === 'error' ? 'badge-danger' : 'badge-secondary'}`
    instance.fullNodeWizardStatus.replaceChildren(i18nText(status === 'ready' ? 'Ready' : status === 'checking' ? 'Checking' : status === 'timeout' ? 'Timed out' : status === 'error' ? 'Failed' : 'Not checked'))
  }
  if (instance.fullNodeWizardEndpoint) instance.fullNodeWizardEndpoint.replaceChildren(i18nText(state.endpoint ? uiMessage('Endpoint: {endpoint}', { endpoint: state.endpoint }) : 'Endpoint unavailable'))
  if (instance.fullNodeWizardNetwork) instance.fullNodeWizardNetwork.replaceChildren(i18nText(state.network ? uiMessage('Network: {network}', { network: state.network }) : 'Network identity unknown'))
  if (instance.fullNodeWizardIdentity) {
    const identity = state.identity || {}
    const versions = [identity.codeVersion && `node ${identity.codeVersion}`, identity.javaVersion && `Java ${identity.javaVersion}`].filter(Boolean)
    instance.fullNodeWizardIdentity.replaceChildren(versions.length ? document.createTextNode(versions.join(' · ')) : i18nText('Node identity unavailable'))
  }
  if (instance.fullNodeWizardHealth) {
    const count = state.health?.chainParameterCount
    instance.fullNodeWizardHealth.replaceChildren(i18nText(state.health?.ok === true
      ? uiMessage('Read-only health passed · {count} chain parameter(s)', { count: Number.isSafeInteger(count) ? count : '—' })
      : (state.health ? 'Read-only health failed' : 'Health check pending')))
  }
  if (instance.fullNodeWizardMessage) instance.fullNodeWizardMessage.replaceChildren(i18nText(!hasNode ? 'Switch to Injected TronWeb with a connected wallet to check its active FullNode.' : (state.message || 'Use the active provider only; a typed network name is never treated as verified.')))
}

export const mountTronBoxFullNodeIntegration = (instance) => {
  const nodeStatus = yo`<span class="badge badge-pill badge-secondary" data-id="fullNodeWizardStatus">${i18nText('Not checked')}</span>`
  const nodeEndpoint = yo`<div class="small text-muted mt-1" data-id="fullNodeWizardEndpoint">${i18nText('Endpoint unavailable')}</div>`
  const nodeNetwork = yo`<div class="small text-muted" data-id="fullNodeWizardNetwork">${i18nText('Network identity unknown')}</div>`
  const nodeIdentity = yo`<div class="small text-muted" data-id="fullNodeWizardIdentity">${i18nText('Node identity unavailable')}</div>`
  const nodeHealth = yo`<div class="small text-muted" data-id="fullNodeWizardHealth">${i18nText('Health check pending')}</div>`
  const nodeMessage = yo`<div class="small text-muted mt-1" data-id="fullNodeWizardMessage"></div>`
  const refreshNode = yo`<button class="btn btn-sm btn-link p-0" type="button" data-id="fullNodeWizardRefresh">${i18nText('Run read-only check')}</button>`
  refreshNode.onclick = async () => {
    const contextKey = instance._protocolCapabilityContextKey()
    refreshNode.disabled = true
    try { await instance.aiDiagnoseFullNode() } catch (error) {
      if (contextKey !== instance._protocolCapabilityContextKey()) return
      instance._fullNodeWizardState = { ...(instance._fullNodeWizardState || {}), status: 'error', health: { ok: false }, message: 'FullNode diagnostics failed.' }
      renderFullNodeWizardState(instance)
    } finally { renderFullNodeWizardState(instance) }
  }
  instance.fullNodeWizardRefresh = refreshNode
  instance.fullNodeWizardStatus = nodeStatus
  instance.fullNodeWizardEndpoint = nodeEndpoint
  instance.fullNodeWizardNetwork = nodeNetwork
  instance.fullNodeWizardIdentity = nodeIdentity
  instance.fullNodeWizardHealth = nodeHealth
  instance.fullNodeWizardMessage = nodeMessage
  const content = yo`
    <div>
      <div class="small mt-2" data-id="tronBoxConnectionHelp">${i18nText('This public version supports TronBox export and read-only FullNode diagnostics. Local compile, test and deploy through a helper are not available here.')}</div>
      <div class="small text-muted mt-1">${i18nText('Use Solidity compiler and Deploy & Run for browser tasks, or download the TronBox project and run it in your own terminal.')}</div>
      <div class="border-top mt-2 pt-2 d-flex justify-content-between align-items-center"><span class="font-weight-bold">${i18nText('FullNode diagnostics')}</span>${nodeStatus}</div>
      ${nodeEndpoint}${nodeNetwork}${nodeIdentity}${nodeHealth}${nodeMessage}
      <div class="mt-1">${refreshNode}</div>
    </div>`
  const card = instance._createCollapsibleModule({ id: 'tronBoxFullNodeIntegrationCard', title: 'TronBox & node diagnostics', actions: [], content })
  renderFullNodeWizardState(instance)
  return card
}
